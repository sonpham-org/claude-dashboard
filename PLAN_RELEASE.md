# Claude Dashboard - Release Engineering & Packaging Plan

**Author:** GitHub & Release Engineer
**Date:** 2026-02-07
**Version:** 1.0
**Status:** Proposed

---

## 1. Executive Summary

This document covers the complete GitHub repository structure, CI/CD pipeline, packaging, distribution, and installation strategy for claude-dashboard. The project ships as **two complementary distribution channels**:

1. **npm package** (`npx claude-dashboard` / `npm install -g claude-dashboard`) -- the web UI + Node.js daemon. Zero additional dependencies. Works on all three platforms immediately.
2. **Tauri native binaries** -- pre-built installers for Linux (.deb, .AppImage), macOS (.dmg, Universal Binary), and Windows (.msi, .exe). Provides system tray, native notifications, and a polished desktop experience.

Both channels share the same React frontend, the same hook script, and the same settings.json installer logic. The npm package is the quick-start path; the Tauri app is the premium experience.

---

## 2. Repository Structure: Monorepo

A single monorepo with npm workspaces. This keeps shared code (hook script, settings merger, types, frontend) in one place and avoids cross-repo coordination overhead.

```
claude-dashboard/
├── .github/
│   ├── workflows/
│   │   ├── ci.yml                    # PR checks: lint, test, typecheck
│   │   ├── release-npm.yml           # npm publish on tag
│   │   ├── release-tauri.yml         # Tauri binary builds on tag
│   │   └── nightly.yml               # Optional nightly builds
│   ├── ISSUE_TEMPLATE/
│   │   ├── bug_report.yml
│   │   └── feature_request.yml
│   ├── PULL_REQUEST_TEMPLATE.md
│   └── dependabot.yml
├── packages/
│   ├── shared/                       # Shared types, constants, protocol
│   │   ├── package.json
│   │   ├── src/
│   │   │   ├── types.ts              # SessionState, HookEvent, etc.
│   │   │   ├── constants.ts          # Ports, paths, timeouts
│   │   │   ├── protocol.ts           # NDJSON message types
│   │   │   └── settings-merger.ts    # Cross-platform settings.json merge
│   │   └── tsconfig.json
│   ├── hooks/                        # Hook scripts (deployed to user machine)
│   │   ├── package.json
│   │   ├── claude-dashboard-notify.mjs   # Node.js hook (cross-platform)
│   │   └── claude-dashboard-notify.sh    # Bash fast-path (Linux/macOS)
│   ├── server/                       # Node.js backend (for npm package)
│   │   ├── package.json
│   │   ├── src/
│   │   │   ├── index.ts              # Entry point
│   │   │   ├── http-server.ts        # Hook receiver + static files
│   │   │   ├── ws-server.ts          # WebSocket broadcaster
│   │   │   ├── state-machine.ts      # Session state management
│   │   │   ├── notifier.ts           # node-notifier desktop notifications
│   │   │   └── process-scanner.ts    # Fallback session discovery
│   │   └── tsconfig.json
│   ├── cli/                          # CLI entry point
│   │   ├── package.json
│   │   ├── src/
│   │   │   ├── index.ts              # Main CLI (start, install, uninstall)
│   │   │   ├── installer.ts          # Hook installation
│   │   │   └── uninstaller.ts        # Hook removal
│   │   └── tsconfig.json
│   ├── web/                          # React frontend (shared by npm + Tauri)
│   │   ├── package.json
│   │   ├── index.html
│   │   ├── vite.config.ts
│   │   ├── tailwind.config.ts
│   │   ├── src/
│   │   │   ├── main.tsx
│   │   │   ├── App.tsx
│   │   │   ├── components/
│   │   │   │   ├── layout/
│   │   │   │   │   ├── TabBar.tsx
│   │   │   │   │   ├── Tab.tsx
│   │   │   │   │   └── SplitPaneContainer.tsx
│   │   │   │   ├── session/
│   │   │   │   │   ├── SessionPane.tsx
│   │   │   │   │   ├── StatusBadge.tsx
│   │   │   │   │   └── SessionHeader.tsx
│   │   │   │   └── notification/
│   │   │   │       └── NotificationBanner.tsx
│   │   │   ├── hooks/
│   │   │   │   ├── useWebSocket.ts
│   │   │   │   ├── useSessions.ts
│   │   │   │   └── useTabs.ts
│   │   │   └── styles/
│   │   │       └── globals.css
│   │   └── tsconfig.json
│   └── tauri/                        # Tauri native app (Rust backend)
│       ├── package.json              # For frontend build scripts
│       ├── src-tauri/
│       │   ├── Cargo.toml
│       │   ├── tauri.conf.json
│       │   ├── build.rs
│       │   ├── src/
│       │   │   ├── main.rs
│       │   │   ├── hook_server.rs    # HTTP server for hook events
│       │   │   ├── state_machine.rs  # Session state management
│       │   │   ├── notifier.rs       # Native notifications
│       │   │   ├── tray.rs           # System tray management
│       │   │   └── process_scan.rs   # Process discovery
│       │   └── icons/
│       │       ├── icon.ico          # Windows
│       │       ├── icon.icns         # macOS
│       │       ├── icon.png          # Linux / general
│       │       ├── tray-default.png
│       │       ├── tray-blocked.png  # Orange
│       │       └── tray-done.png     # Green
│       └── vite.config.ts            # Points to ../web/src
├── scripts/
│   ├── install.sh                    # curl installer for Linux/macOS
│   ├── install.ps1                   # PowerShell installer for Windows
│   └── bump-version.mjs             # Version sync across workspaces
├── package.json                      # Root workspace configuration
├── pnpm-workspace.yaml               # pnpm workspace definition
├── tsconfig.base.json                # Shared TypeScript config
├── .eslintrc.cjs                     # Shared ESLint config
├── .prettierrc                       # Shared Prettier config
├── LICENSE                           # MIT
├── README.md
├── CHANGELOG.md
└── CONTRIBUTING.md
```

### 2.1 Why pnpm Workspaces

- **Strict dependency isolation**: Prevents phantom dependencies (unlike npm workspaces)
- **Fast**: Content-addressable store means shared deps are linked, not duplicated
- **Standard**: Used by Tauri, Turborepo, and most modern monorepos
- **Lockfile**: Single `pnpm-lock.yaml` at root

### 2.2 Package Relationships

```
                    packages/shared
                   /       |        \
                  /        |         \
    packages/hooks  packages/server  packages/web
                  \        |         /
                   \       |        /
                    packages/cli     packages/tauri
```

- `shared` is depended on by all other packages
- `cli` depends on `server`, `hooks`, and `shared`
- `tauri` depends on `web` and `shared` (Rust backend reimplements server logic)
- `web` is the React frontend, consumed by both `server` (as static files) and `tauri` (as Vite source)

---

## 3. Versioning Strategy

### 3.1 Semantic Versioning

All packages share a single version number, bumped in lockstep. This avoids confusion about which CLI version matches which server version.

- **Major**: Breaking changes to hook protocol, settings format, or CLI interface
- **Minor**: New features (new notification types, new platforms, new UI features)
- **Patch**: Bug fixes, performance improvements, dependency updates

### 3.2 Version Sync

The `scripts/bump-version.mjs` script updates `version` in:
- Root `package.json`
- All `packages/*/package.json`
- `packages/tauri/src-tauri/Cargo.toml`
- `packages/tauri/src-tauri/tauri.conf.json`

### 3.3 Git Tags

Tags follow `vX.Y.Z` format (e.g., `v1.0.0`). Tags trigger release workflows.

### 3.4 Changelog

Use [Conventional Commits](https://www.conventionalcommits.org/) for commit messages:
- `feat:` -> Minor bump
- `fix:` -> Patch bump
- `feat!:` or `BREAKING CHANGE:` -> Major bump

CHANGELOG.md generated automatically by `changelogen` or `conventional-changelog-cli` during release.

---

## 4. CI/CD Pipeline (GitHub Actions)

### 4.1 CI on Pull Request (`ci.yml`)

Runs on every PR and push to `main`.

```yaml
name: CI

on:
  push:
    branches: [main]
  pull_request:
    branches: [main]

concurrency:
  group: ci-${{ github.ref }}
  cancel-in-progress: true

jobs:
  lint-and-typecheck:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm lint
      - run: pnpm typecheck

  test:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm test

  test-cross-platform:
    strategy:
      matrix:
        os: [ubuntu-latest, macos-latest, windows-latest]
    runs-on: ${{ matrix.os }}
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm
      - run: pnpm install --frozen-lockfile
      - run: pnpm test:integration
```

**What gets tested:**
- **Lint**: ESLint for TypeScript, `clippy` for Rust
- **Typecheck**: `tsc --noEmit` across all packages
- **Unit tests**: Vitest for TypeScript packages, `cargo test` for Rust
- **Integration tests** (cross-platform matrix):
  - Settings merger correctly reads/writes settings.json
  - Hook script sends valid JSON via HTTP POST
  - Server receives hook events and updates state
  - WebSocket broadcasts reach connected clients

### 4.2 npm Release (`release-npm.yml`)

Triggered by pushing a version tag (`v*`).

```yaml
name: Release npm

on:
  push:
    tags: ['v*']

jobs:
  publish:
    runs-on: ubuntu-latest
    permissions:
      contents: write
      id-token: write  # For npm provenance
    steps:
      - uses: actions/checkout@v4
      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm
          registry-url: https://registry.npmjs.org
      - run: pnpm install --frozen-lockfile
      - run: pnpm build
      - run: pnpm -r publish --access public --provenance
        env:
          NODE_AUTH_TOKEN: ${{ secrets.NPM_TOKEN }}
```

**What gets published:**

| npm Package | Description | bin Entry |
|-------------|-------------|-----------|
| `claude-dashboard` | Main package (CLI + server + web UI) | `claude-dashboard` |
| `@claude-dashboard/shared` | Shared types/utils (optional, for ecosystem) | none |

The main `claude-dashboard` package bundles everything needed for `npx claude-dashboard`. It includes the pre-built web frontend (Vite output), the server, the CLI, and the hook scripts. Users do not need to install workspace sub-packages.

### 4.3 Tauri Binary Release (`release-tauri.yml`)

Triggered by the same version tag. Builds native binaries for all three platforms in parallel.

```yaml
name: Release Tauri

on:
  push:
    tags: ['v*']

jobs:
  build-tauri:
    permissions:
      contents: write
    strategy:
      fail-fast: false
      matrix:
        include:
          # Linux
          - platform: ubuntu-22.04
            target: x86_64-unknown-linux-gnu
            artifact_suffix: linux-amd64
          # macOS (Universal Binary: arm64 + x86_64)
          - platform: macos-latest
            target: universal-apple-darwin
            artifact_suffix: macos-universal
          # Windows
          - platform: windows-latest
            target: x86_64-pc-windows-msvc
            artifact_suffix: windows-amd64

    runs-on: ${{ matrix.platform }}
    steps:
      - uses: actions/checkout@v4

      - uses: pnpm/action-setup@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
          cache: pnpm

      - name: Install Rust stable
        uses: dtolnay/rust-toolchain@stable
        with:
          targets: ${{ matrix.target }}

      - name: Install Linux dependencies
        if: matrix.platform == 'ubuntu-22.04'
        run: |
          sudo apt-get update
          sudo apt-get install -y libwebkit2gtk-4.1-dev \
            libappindicator3-dev librsvg2-dev patchelf

      - name: Install frontend dependencies
        run: pnpm install --frozen-lockfile

      - name: Build frontend
        run: pnpm --filter @claude-dashboard/web build

      - name: Build Tauri app
        uses: tauri-apps/tauri-action@v0
        env:
          GITHUB_TOKEN: ${{ secrets.GITHUB_TOKEN }}
          # macOS signing (optional for v1)
          # APPLE_CERTIFICATE: ${{ secrets.APPLE_CERTIFICATE }}
          # APPLE_CERTIFICATE_PASSWORD: ${{ secrets.APPLE_CERTIFICATE_PASSWORD }}
          # APPLE_SIGNING_IDENTITY: ${{ secrets.APPLE_SIGNING_IDENTITY }}
          # APPLE_ID: ${{ secrets.APPLE_ID }}
          # APPLE_PASSWORD: ${{ secrets.APPLE_PASSWORD }}
          # APPLE_TEAM_ID: ${{ secrets.APPLE_TEAM_ID }}
        with:
          tagName: ${{ github.ref_name }}
          releaseName: 'Claude Dashboard ${{ github.ref_name }}'
          releaseBody: 'See [CHANGELOG.md](CHANGELOG.md) for details.'
          releaseDraft: true
          prerelease: false
          args: --target ${{ matrix.target }}
```

**What gets built per platform:**

| Platform | Artifacts | Size (est.) |
|----------|-----------|-------------|
| **Linux** | `.deb` (x86_64), `.AppImage` (x86_64), `.rpm` (x86_64) | ~8-12 MB each |
| **macOS** | `.dmg` (Universal: arm64 + x86_64) | ~10-15 MB |
| **Windows** | `.msi` installer, `.exe` (NSIS) | ~8-12 MB each |

The `tauri-apps/tauri-action` automatically:
- Creates a GitHub Release (draft)
- Uploads all artifacts to the release
- Generates a signature file for auto-update (if configured)

### 4.4 Release Workflow Summary

```
Developer pushes tag v1.2.3
  |
  ├── release-npm.yml
  │     └── Build TypeScript -> Publish to npm
  │
  └── release-tauri.yml
        ├── ubuntu-22.04:   Build .deb, .AppImage, .rpm
        ├── macos-latest:   Build .dmg (Universal Binary)
        └── windows-latest: Build .msi, .exe (NSIS)
              |
              └── All artifacts uploaded to GitHub Release (draft)
                    |
                    └── Maintainer reviews and publishes release
```

### 4.5 Optional: Nightly Builds (`nightly.yml`)

Scheduled build from `main` branch at 03:00 UTC. Produces pre-release binaries for testing. Only runs if there were commits since the last nightly.

---

## 5. Packaging Strategy

### 5.1 npm Package

The primary distribution channel. Works immediately on all platforms since Node.js is already a Claude Code prerequisite.

**package.json (root published package):**

```json
{
  "name": "claude-dashboard",
  "version": "1.0.0",
  "description": "Multi-instance Claude Code session manager with notifications",
  "license": "MIT",
  "bin": {
    "claude-dashboard": "./bin/cli.mjs",
    "claude-dashboard-notify": "./bin/claude-dashboard-notify.mjs"
  },
  "files": [
    "bin/",
    "dist/",
    "hooks/",
    "public/"
  ],
  "engines": {
    "node": ">=18"
  },
  "keywords": [
    "claude",
    "claude-code",
    "dashboard",
    "monitoring",
    "notifications"
  ],
  "repository": {
    "type": "git",
    "url": "https://github.com/<owner>/claude-dashboard"
  }
}
```

**Key design decisions:**

1. **Two bin entries**: `claude-dashboard` (main CLI) and `claude-dashboard-notify` (hook script). Both land on the user's PATH via npm global install.

2. **No postinstall hook**: The hook installation into `settings.json` requires explicit `claude-dashboard install` because it modifies user configuration. Silent postinstall modification is bad practice and may fail on CI environments.

3. **Pre-built frontend**: The `public/` directory contains the Vite-built React frontend. Users do not need to build anything.

4. **Minimal runtime dependencies**:
   - `ws` -- WebSocket server
   - `node-notifier` -- Cross-platform desktop notifications
   - No framework dependencies (no Express, no React at runtime -- it's pre-built)

**Usage:**

```bash
# One-command install + setup
npm install -g claude-dashboard && claude-dashboard install

# Or without global install (npx):
npx claude-dashboard install   # Installs hooks
npx claude-dashboard start     # Starts the dashboard server

# Or the absolute quickest path:
npx claude-dashboard            # Installs hooks on first run, starts server
```

### 5.2 Tauri Native Binaries

Pre-built binaries attached to each GitHub Release.

#### Linux

| Format | Target | Install Method |
|--------|--------|---------------|
| `.deb` | Ubuntu/Debian x86_64 | `sudo dpkg -i claude-dashboard_1.0.0_amd64.deb` |
| `.AppImage` | Any distro x86_64 | `chmod +x Claude-Dashboard.AppImage && ./Claude-Dashboard.AppImage` |
| `.rpm` | Fedora/RHEL x86_64 | `sudo rpm -i claude-dashboard-1.0.0.x86_64.rpm` |

The `.deb` and `.rpm` packages:
- Install to `/usr/bin/claude-dashboard`
- Place desktop entry in `/usr/share/applications/`
- Include icons at standard sizes in `/usr/share/icons/hicolor/`
- No root required for the actual app execution (just for package installation)

The `.AppImage`:
- Self-contained, no installation needed
- Download, `chmod +x`, run
- User can place it in `~/.local/bin/` for PATH access
- Desktop integration via `AppImageLauncher` (optional)

#### macOS

| Format | Target | Install Method |
|--------|--------|---------------|
| `.dmg` | Universal Binary (arm64 + x86_64) | Open DMG, drag to /Applications |

The `.dmg`:
- Contains `Claude Dashboard.app` (Universal Binary supporting both Apple Silicon and Intel)
- Drag-to-Applications layout in the DMG window
- First launch triggers hook installation wizard
- Unsigned in v1 (user must right-click -> Open). Future versions will be code-signed and notarized.

**Future: Homebrew cask**

```ruby
cask "claude-dashboard" do
  version "1.0.0"
  sha256 "abc123..."

  url "https://github.com/<owner>/claude-dashboard/releases/download/v#{version}/Claude-Dashboard_#{version}_universal.dmg"
  name "Claude Dashboard"
  desc "Multi-instance Claude Code session manager"
  homepage "https://github.com/<owner>/claude-dashboard"

  app "Claude Dashboard.app"

  postflight do
    system_command "#{appdir}/Claude Dashboard.app/Contents/MacOS/claude-dashboard",
      args: ["--install-hooks"]
  end

  zap trash: [
    "~/.claude-dashboard",
    "~/Library/Caches/com.claude-dashboard.app",
    "~/Library/Preferences/com.claude-dashboard.app.plist",
  ]
end
```

This goes in a custom tap: `brew tap <owner>/claude-dashboard && brew install --cask claude-dashboard`.

#### Windows

| Format | Target | Install Method |
|--------|--------|---------------|
| `.msi` | x86_64 | Standard Windows installer (double-click, next-next-finish) |
| `.exe` (NSIS) | x86_64 | NSIS installer with custom options |

Both installers:
- Install to `%LOCALAPPDATA%\Claude Dashboard\` (no admin required)
- Add Start Menu shortcut
- Register in Windows "Apps & Features" for clean uninstall
- Optionally add to startup (registry `HKCU\...\Run`)
- Bundle WebView2 bootstrapper (auto-downloads if missing, extremely rare on Win 10/11)

The `.msi` is better for enterprise/GPO deployment. The `.exe` (NSIS) is better for individual users (smaller, more customizable UI).

**Future: winget**

```yaml
PackageIdentifier: ClaudeDashboard.ClaudeDashboard
PackageVersion: 1.0.0
PackageName: Claude Dashboard
Publisher: claude-dashboard
License: MIT
InstallerType: msi
Installers:
  - Architecture: x64
    InstallerUrl: https://github.com/<owner>/claude-dashboard/releases/download/v1.0.0/claude-dashboard_1.0.0_x64.msi
    InstallerSha256: abc123...
```

**Future: Chocolatey**

```powershell
choco install claude-dashboard
```

Both winget and Chocolatey require community review processes. These are post-v1 goals.

### 5.3 Install Scripts (curl / PowerShell)

For users who want a one-liner without knowing about npm or Tauri.

#### Linux / macOS

```bash
curl -fsSL https://raw.githubusercontent.com/<owner>/claude-dashboard/main/scripts/install.sh | bash
```

The script (`scripts/install.sh`):

```bash
#!/usr/bin/env bash
set -euo pipefail

# Detect platform
OS=$(uname -s | tr '[:upper:]' '[:lower:]')
ARCH=$(uname -m)

echo "Claude Dashboard Installer"
echo "=========================="

# Strategy: prefer npm if available, fall back to binary download
if command -v npm &>/dev/null; then
    echo "Node.js detected. Installing via npm..."
    npm install -g claude-dashboard
    claude-dashboard install
    echo ""
    echo "Done! Run 'claude-dashboard' to start."
else
    echo "Node.js not found. Downloading pre-built binary..."

    # Determine download URL from latest GitHub release
    REPO="<owner>/claude-dashboard"
    LATEST=$(curl -fsSL "https://api.github.com/repos/$REPO/releases/latest" | grep tag_name | cut -d'"' -f4)

    case "$OS-$ARCH" in
        linux-x86_64)
            URL="https://github.com/$REPO/releases/download/$LATEST/claude-dashboard_${LATEST#v}_amd64.AppImage"
            DEST="$HOME/.local/bin/claude-dashboard"
            mkdir -p "$(dirname "$DEST")"
            curl -fsSL "$URL" -o "$DEST"
            chmod +x "$DEST"
            ;;
        darwin-*)
            URL="https://github.com/$REPO/releases/download/$LATEST/Claude-Dashboard_${LATEST#v}_universal.dmg"
            DEST="/tmp/claude-dashboard.dmg"
            curl -fsSL "$URL" -o "$DEST"
            hdiutil attach "$DEST" -nobrowse
            cp -R "/Volumes/Claude Dashboard/Claude Dashboard.app" /Applications/
            hdiutil detach "/Volumes/Claude Dashboard"
            rm "$DEST"
            ;;
        *)
            echo "Unsupported platform: $OS-$ARCH"
            echo "Please install Node.js and run: npm install -g claude-dashboard"
            exit 1
            ;;
    esac

    echo ""
    echo "Done! Claude Dashboard installed."
fi
```

#### Windows (PowerShell)

```powershell
irm https://raw.githubusercontent.com/<owner>/claude-dashboard/main/scripts/install.ps1 | iex
```

The script (`scripts/install.ps1`):

```powershell
# Claude Dashboard Installer for Windows
$ErrorActionPreference = "Stop"

Write-Host "Claude Dashboard Installer" -ForegroundColor Cyan
Write-Host "==========================" -ForegroundColor Cyan

# Prefer npm if available
if (Get-Command npm -ErrorAction SilentlyContinue) {
    Write-Host "Node.js detected. Installing via npm..."
    npm install -g claude-dashboard
    claude-dashboard install
    Write-Host "`nDone! Run 'claude-dashboard' to start." -ForegroundColor Green
} else {
    Write-Host "Node.js not found. Downloading pre-built installer..."

    # Get latest release
    $repo = "<owner>/claude-dashboard"
    $release = Invoke-RestMethod "https://api.github.com/repos/$repo/releases/latest"
    $asset = $release.assets | Where-Object { $_.name -like "*_x64.msi" } | Select-Object -First 1

    if (-not $asset) {
        Write-Error "Could not find Windows installer in latest release."
        exit 1
    }

    $dest = "$env:TEMP\claude-dashboard-setup.msi"
    Invoke-WebRequest -Uri $asset.browser_download_url -OutFile $dest
    Start-Process msiexec.exe -ArgumentList "/i `"$dest`" /qn" -Wait
    Remove-Item $dest

    Write-Host "`nDone! Claude Dashboard installed." -ForegroundColor Green
}
```

---

## 6. Hook Installer Design

The hook installer is the most critical piece of the installation. It must safely merge dashboard hooks into `~/.claude/settings.json` without destroying existing user configuration.

### 6.1 Merge Algorithm

```
Read existing settings.json
  |
  v
Parse JSON (handle missing file, empty file, malformed JSON)
  |
  v
For each hook event (Notification, Stop, SessionStart, SessionEnd):
  |
  ├── If settings.hooks[event] does not exist:
  │     Create it with our hook config
  │
  ├── If settings.hooks[event] exists:
  │     Search for any entry containing "claude-dashboard" in command
  │     ├── Found: Skip (idempotent, already installed)
  │     └── Not found: Append our hook config to the array
  |
  v
Write updated settings.json with JSON.stringify(settings, null, 2)
  |
  v
Print summary of changes
```

### 6.2 Hook Command Resolution

The installer must resolve the absolute path to `claude-dashboard-notify` to avoid PATH issues.

**npm global install path resolution:**

```javascript
import { execSync } from 'node:child_process';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

function resolveHookCommand() {
  // Option 1: Resolve from this package's install location
  const __dirname = dirname(fileURLToPath(import.meta.url));
  const localPath = join(__dirname, '..', 'hooks', 'claude-dashboard-notify.mjs');

  // Option 2: Resolve from npm global prefix
  const npmPrefix = execSync('npm prefix -g', { encoding: 'utf-8' }).trim();
  const globalPath = join(npmPrefix, 'lib', 'node_modules',
    'claude-dashboard', 'hooks', 'claude-dashboard-notify.mjs');

  // Use whichever exists
  const hookPath = existsSync(localPath) ? localPath : globalPath;

  // Resolve node binary path for absolute reference
  const nodePath = process.execPath;

  // Return the full command
  return `${nodePath} ${hookPath}`;
}
```

On Windows, paths use backslashes and must be quoted:
```
"C:\Program Files\nodejs\node.exe" "C:\Users\user\AppData\Roaming\npm\node_modules\claude-dashboard\hooks\claude-dashboard-notify.mjs"
```

On Linux/macOS:
```
/usr/bin/node /usr/lib/node_modules/claude-dashboard/hooks/claude-dashboard-notify.mjs
```

### 6.3 Settings Path Resolution

```javascript
import os from 'node:os';
import path from 'node:path';

function getSettingsPath() {
  // Works on all platforms: os.homedir() returns correct home
  return path.join(os.homedir(), '.claude', 'settings.json');
}
```

On Windows native: `C:\Users\username\.claude\settings.json`
On Linux/macOS: `/home/username/.claude/settings.json`
On WSL2: `/home/username/.claude/settings.json` (inside WSL)

### 6.4 Backup Strategy

Before modifying settings.json:
1. Create backup: `settings.json.bak.<timestamp>`
2. Write new content to `settings.json.tmp`
3. Rename `settings.json.tmp` -> `settings.json` (atomic on most filesystems)
4. Print: "Backup saved to settings.json.bak.20260207183000"

### 6.5 WSL2 Installation (Windows)

No special WSL2 logic is needed in the installer. When `process.platform` is `win32` (native Windows), settings are at `%USERPROFILE%\.claude\settings.json`. When run inside WSL2, `process.platform` returns `linux`, so settings are at `~/.claude/settings.json`. The user simply runs `claude-dashboard install` in each environment where they use Claude Code:

```bash
# In native Windows PowerShell:
npx claude-dashboard install   # Installs hooks at %USERPROFILE%\.claude\settings.json

# In WSL2 bash:
npx claude-dashboard install   # Installs hooks at ~/.claude/settings.json
```

Both environments POST to `http://127.0.0.1:19832` which is shared between WSL2 and the Windows host, so a single dashboard instance receives events from both.

### 6.6 Uninstaller

`claude-dashboard uninstall` reverses the installation:

1. Read `settings.json`
2. For each hook event, remove entries where `command` contains `claude-dashboard`
3. If a hook event array becomes empty, remove the key
4. If `settings.hooks` becomes empty, remove the `hooks` key
5. Write updated settings.json
6. Print summary

The uninstaller never removes non-dashboard hooks. It uses the same "contains claude-dashboard" check as the idempotency guard.

---

## 7. Tauri Build Configuration

### 7.1 tauri.conf.json (Key Sections)

```json
{
  "productName": "Claude Dashboard",
  "identifier": "com.claude-dashboard.app",
  "version": "1.0.0",
  "build": {
    "beforeBuildCommand": "pnpm --filter @claude-dashboard/web build",
    "frontendDist": "../web/dist"
  },
  "app": {
    "withGlobalTauri": true,
    "windows": [
      {
        "title": "Claude Dashboard",
        "width": 1200,
        "height": 800,
        "resizable": true,
        "fullscreen": false,
        "visible": false
      }
    ],
    "trayIcon": {
      "iconPath": "icons/tray-default.png",
      "iconAsTemplate": true
    }
  },
  "bundle": {
    "active": true,
    "targets": "all",
    "icon": [
      "icons/32x32.png",
      "icons/128x128.png",
      "icons/128x128@2x.png",
      "icons/icon.icns",
      "icons/icon.ico"
    ],
    "linux": {
      "deb": {
        "depends": ["libwebkit2gtk-4.1-0"],
        "section": "utils"
      },
      "appimage": {
        "bundleMediaFramework": false
      }
    },
    "macOS": {
      "minimumSystemVersion": "13.0"
    },
    "windows": {
      "wix": null,
      "nsis": {
        "installMode": "currentUser"
      },
      "webviewInstallMode": {
        "type": "embedBootstrapper"
      }
    }
  },
  "plugins": {
    "notification": {
      "all": true
    },
    "autostart": {
      "macOSExtraArgs": ["--hidden"]
    }
  }
}
```

### 7.2 Cargo.toml Dependencies

```toml
[dependencies]
tauri = { version = "2", features = ["tray-icon"] }
tauri-plugin-notification = "2"
tauri-plugin-autostart = "2"
tauri-plugin-fs = "2"
tauri-plugin-shell = "2"
axum = "0.7"
tokio = { version = "1", features = ["full"] }
serde = { version = "1", features = ["derive"] }
serde_json = "1"
sysinfo = "0.31"
```

### 7.3 macOS Universal Binary

The CI builds a Universal Binary (arm64 + x86_64) in a single pass:

```yaml
- name: Add Apple Silicon target
  if: matrix.platform == 'macos-latest'
  run: rustup target add aarch64-apple-darwin

# tauri-action with --target universal-apple-darwin handles the rest
```

Tauri's build system:
1. Compiles Rust for `aarch64-apple-darwin`
2. Compiles Rust for `x86_64-apple-darwin`
3. Uses `lipo` to create a Universal Binary
4. Packages into `.dmg`

### 7.4 Code Signing (Post-MVP)

#### macOS

Required for Gatekeeper on macOS. Secrets stored in GitHub:
- `APPLE_CERTIFICATE` -- Developer ID Application certificate (base64 p12)
- `APPLE_CERTIFICATE_PASSWORD`
- `APPLE_SIGNING_IDENTITY` -- e.g., "Developer ID Application: Your Name (TEAMID)"
- `APPLE_ID` -- Apple ID email for notarization
- `APPLE_PASSWORD` -- App-specific password
- `APPLE_TEAM_ID`

The `tauri-apps/tauri-action` handles signing and notarization automatically when these secrets are present.

#### Windows

Authenticode signing with an EV or standard code signing certificate. Stored as:
- `WINDOWS_CERTIFICATE` -- PFX certificate (base64)
- `WINDOWS_CERTIFICATE_PASSWORD`

Tauri's NSIS builder supports `signtool` integration.

---

## 8. GitHub Release Structure

Each release (e.g., `v1.0.0`) contains:

### 8.1 Release Assets

```
claude-dashboard_1.0.0_amd64.deb         # Linux Debian/Ubuntu
claude-dashboard_1.0.0_amd64.AppImage     # Linux universal
claude-dashboard_1.0.0_amd64.rpm          # Linux Fedora/RHEL
Claude-Dashboard_1.0.0_universal.dmg      # macOS (Apple Silicon + Intel)
claude-dashboard_1.0.0_x64-setup.exe      # Windows NSIS installer
claude-dashboard_1.0.0_x64.msi            # Windows MSI installer
latest.json                               # Tauri auto-update manifest
```

### 8.2 Release Notes Template

```markdown
## Claude Dashboard v1.0.0

### Highlights
- First stable release
- Full cross-platform support (Linux, macOS, Windows)

### Install

**npm (recommended for quick start):**
```bash
npm install -g claude-dashboard && claude-dashboard install
```

**Linux:**
- Debian/Ubuntu: Download `.deb` below
- Universal: Download `.AppImage` below
- One-liner: `curl -fsSL https://... | bash`

**macOS:**
- Download `.dmg` below (Universal Binary: Apple Silicon + Intel)

**Windows:**
- Download `.msi` or `.exe` installer below
- One-liner (PowerShell): `irm https://... | iex`

### What's Changed
<!-- Auto-generated from conventional commits -->

### Checksums
<!-- SHA-256 hashes of all artifacts -->
```

### 8.3 Auto-Update (Tauri)

Tauri's built-in updater checks a `latest.json` endpoint. We serve this from the GitHub Release:

```json
{
  "version": "v1.0.0",
  "notes": "See release notes on GitHub",
  "pub_date": "2026-02-07T00:00:00Z",
  "platforms": {
    "linux-x86_64": {
      "signature": "...",
      "url": "https://github.com/<owner>/claude-dashboard/releases/download/v1.0.0/claude-dashboard_1.0.0_amd64.AppImage.tar.gz"
    },
    "darwin-universal": {
      "signature": "...",
      "url": "https://github.com/<owner>/claude-dashboard/releases/download/v1.0.0/Claude-Dashboard_1.0.0_universal.app.tar.gz"
    },
    "windows-x86_64": {
      "signature": "...",
      "url": "https://github.com/<owner>/claude-dashboard/releases/download/v1.0.0/claude-dashboard_1.0.0_x64-setup.nsis.zip"
    }
  }
}
```

The Tauri app checks this on startup and prompts the user to update if a new version is available.

---

## 9. Port Standardization

The different plans currently propose different ports. We need one standard.

**Decision: Port 19832**

| Component | Port | Rationale |
|-----------|------|-----------|
| Dashboard server (Tauri) | 19832 | Primary. Used by Tauri native app. |
| Dashboard server (npm/web) | 19832 | Same port. Only one instance runs. |
| Fallback range | 19833-19842 | Auto-increment if primary port busy |

The hook script reads the port from a well-known config file (`~/.claude-dashboard/port`) if it exists, otherwise defaults to 19832. This handles port conflicts gracefully.

**Port file location:**
- Linux/macOS: `~/.claude-dashboard/port`
- Windows: `%LOCALAPPDATA%\claude-dashboard\port`

---

## 10. First-Run Experience

### 10.1 npm Package

```
$ npx claude-dashboard

  Claude Dashboard v1.0.0
  ========================

  First-time setup detected.

  This will add hooks to ~/.claude/settings.json so Claude Code
  sessions can report their status to the dashboard.

  Your existing settings will be preserved. A backup will be created.

  Proceed? [Y/n] y

  ✓ Backup created: ~/.claude/settings.json.bak.20260207183000
  ✓ Hooks installed for: Notification, Stop, SessionStart, SessionEnd
  ✓ Hook command: /home/son/.nvm/versions/node/v22.22.0/bin/node /home/son/.npm-global/lib/node_modules/claude-dashboard/hooks/claude-dashboard-notify.mjs

  Starting dashboard server on http://localhost:19832 ...
  ✓ Dashboard running. Open http://localhost:19832 in your browser.
  ✓ Desktop notifications enabled via node-notifier.

  Note: Restart any running Claude Code sessions for hooks to take effect.
  New sessions will be detected automatically.
```

### 10.2 Tauri App

First launch shows a setup dialog in the native window:

```
+--------------------------------------------------+
|  Welcome to Claude Dashboard                      |
|                                                   |
|  To monitor your Claude Code sessions, we need    |
|  to add hooks to your settings.                   |
|                                                   |
|  Current settings:                                |
|  ~/.claude/settings.json                          |
|                                                   |
|  Changes:                                         |
|  + Add Notification hook (BLOCKED detection)      |
|  + Add Stop hook (DONE detection)                 |
|  + Add SessionStart hook (session discovery)      |
|  + Add SessionEnd hook (session cleanup)          |
|                                                   |
|  Existing settings will be preserved.             |
|                                                   |
|  [Install Hooks]    [Skip for Now]                |
+--------------------------------------------------+
```

---

## 11. Development Workflow

### 11.1 Local Development

```bash
# Clone and install
git clone <repo>
cd claude-dashboard
pnpm install

# Develop the web frontend (hot reload)
pnpm --filter @claude-dashboard/web dev

# Develop the server (watch mode)
pnpm --filter @claude-dashboard/server dev

# Develop the Tauri app (hot reload frontend + Rust rebuild)
cd packages/tauri && pnpm tauri dev

# Run all tests
pnpm test

# Lint everything
pnpm lint

# Type-check everything
pnpm typecheck
```

### 11.2 Release Checklist

1. Ensure `main` is green (all CI checks pass)
2. Run `pnpm run bump-version <major|minor|patch>` -- updates all package versions
3. Update CHANGELOG.md (or auto-generate)
4. Commit: `git commit -m "chore: release v1.0.0"`
5. Tag: `git tag v1.0.0`
6. Push: `git push origin main --tags`
7. CI automatically:
   - Publishes to npm
   - Builds Tauri binaries for all platforms
   - Creates draft GitHub Release with all artifacts
8. Review draft release, add notes, publish

### 11.3 Branch Strategy

- `main` -- stable, always releasable
- `dev` -- integration branch (optional, for larger teams)
- `feat/*` -- feature branches (PR into main)
- `fix/*` -- bug fix branches (PR into main)
- `release/*` -- release prep branches (optional, for release candidates)

---

## 12. Security Considerations

### 12.1 npm Provenance

Publish with `--provenance` flag (requires npm 9.5+). This adds a Sigstore-based attestation linking the published package to its source commit and build workflow. Users can verify the package was built from the expected source.

### 12.2 Dependency Auditing

- Dependabot enabled for automated security updates
- `pnpm audit` runs in CI
- Minimal dependency tree reduces attack surface

### 12.3 Hook Script Security

The hook script only:
- Reads from stdin (JSON from Claude Code)
- Makes an HTTP POST to localhost (127.0.0.1, never external)
- Fails silently on error

It never:
- Reads files
- Writes files
- Executes other commands
- Sends data to external servers
- Modifies Claude Code behavior

### 12.4 Binary Signing

- macOS: Code-signed + notarized (post-MVP)
- Windows: Authenticode-signed (post-MVP)
- Linux: Published checksums (SHA-256) in release notes

---

## 13. Platform Test Matrix

Before each release, the following matrix must pass (automated in CI where possible, manual where noted):

| Test | Linux (Ubuntu 24.04) | macOS (Ventura+) | Windows 10/11 | Windows WSL2 |
|------|---------------------|------------------|---------------|-------------|
| `npm install -g` works | CI | CI | CI | Manual |
| `claude-dashboard install` merges hooks | CI | CI | CI | Manual |
| `claude-dashboard install` is idempotent | CI | CI | CI | Manual |
| `claude-dashboard install` preserves existing settings | CI | CI | CI | Manual |
| `claude-dashboard uninstall` removes only our hooks | CI | CI | CI | Manual |
| Hook script sends valid HTTP POST | CI | CI | CI | CI |
| Hook script fails silently when server is down | CI | CI | CI | CI |
| Server receives events and updates state | CI | CI | CI | N/A |
| WebSocket broadcasts reach frontend | CI | CI | CI | N/A |
| Desktop notification appears | Manual | Manual | Manual | Manual |
| Tauri app builds | CI | CI | CI | N/A |
| Tauri installer works | Manual | Manual | Manual | N/A |
| System tray icon updates | Manual | Manual | Manual | N/A |
| WSL2 session events reach Windows dashboard | N/A | N/A | N/A | Manual |

---

## 14. Risks and Mitigations

| Risk | Impact | Mitigation |
|------|--------|------------|
| npm publish fails (credentials, network) | High -- users can't install | CI retries; manual publish fallback; npm access tokens stored as GitHub secrets with limited scope |
| Tauri build fails on one platform | Medium -- that platform has no binary | `fail-fast: false` in matrix; users fall back to npm |
| macOS Gatekeeper blocks unsigned app | Medium -- bad UX on macOS | Document right-click workaround; prioritize code signing |
| Windows Defender flags unsigned exe | Medium -- bad UX on Windows | SmartScreen warning is dismissable; prioritize Authenticode signing |
| Port 19832 conflicts with another app | Low -- obscure port | Auto-increment to next port; port file for hook script |
| pnpm workspace complexity | Low -- team unfamiliarity | Document workspace commands in CONTRIBUTING.md |
| Version drift between npm and Tauri | Low -- manual error | Single version bump script updates all files |
| WebView2 missing on Windows | Very low -- pre-installed since 2021 | Tauri NSIS installer bundles bootstrapper |
| GitHub Actions runner changes break builds | Low -- rare | Pin action versions; test nightly builds |

---

## 15. Post-MVP Roadmap (Packaging)

| Feature | Priority | Description |
|---------|----------|-------------|
| macOS code signing + notarization | P1 | Eliminate Gatekeeper warnings |
| Windows Authenticode signing | P1 | Eliminate SmartScreen warnings |
| Homebrew cask | P2 | `brew install --cask claude-dashboard` |
| winget manifest | P2 | `winget install claude-dashboard` |
| Chocolatey package | P3 | `choco install claude-dashboard` |
| Snap package (Linux) | P3 | `snap install claude-dashboard` |
| Flatpak (Linux) | P3 | Universal Linux sandboxed package |
| AUR package (Arch Linux) | P3 | Community-maintained |
| Tauri auto-update | P2 | In-app update prompts |
| Docker image | P3 | For headless/server monitoring scenarios |
| ARM64 Linux binary | P2 | Raspberry Pi, ARM servers |

---

## 16. Summary

| Channel | Command | Platforms | Dependencies | Best For |
|---------|---------|-----------|-------------|----------|
| **npm** | `npm i -g claude-dashboard` | All | Node.js (already installed) | Quick start, developers |
| **AppImage** | Download + run | Linux | None | Linux users without npm |
| **.deb** | `dpkg -i` | Debian/Ubuntu | webkit2gtk | Ubuntu/Debian users |
| **.dmg** | Drag to /Applications | macOS | None | macOS users |
| **.msi/.exe** | Run installer | Windows | WebView2 (pre-installed) | Windows users |
| **curl script** | `curl ... \| bash` | Linux/macOS | Auto-detects | One-liner enthusiasts |
| **PowerShell** | `irm ... \| iex` | Windows | Auto-detects | Windows one-liner |

The npm package is the universal entry point. Tauri binaries are the premium experience. Both share the same React frontend, hook scripts, and settings installer. One codebase, multiple distribution channels, all three platforms.
