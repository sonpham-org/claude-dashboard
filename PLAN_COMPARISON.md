# Claude Dashboard - Consolidated Plan Comparison

**Author:** Project Manager
**Date:** 2026-02-07
**Version:** 1.2
**Status:** For user approval

---

## 1. Plans Reviewed

| Plan | Author | File | Approach |
|------|--------|------|----------|
| Web UI | web-engineer | `PLAN_WEB.md` | Node.js server + vanilla JS frontend in browser |
| Native Linux | native-engineer | `PLAN_NATIVE.md` | Node.js daemon + Ink (React CLI) TUI |
| Native macOS | native-engineer-macos | `PLAN_NATIVE_MACOS.md` | Tauri 2.0 + React frontend + menu bar app |
| Native Windows | native-engineer-windows | `PLAN_NATIVE_WINDOWS.md` | Tauri 2.0 + React frontend + system tray + WSL2 support |

---

## 2. Architecture Comparison

### 2.1 Core Detection Layer (All Plans Agree)

Every plan uses the same foundation -- this is not in dispute:

- Claude Code hooks (`Notification`, `Stop`, `SessionStart`, `SessionEnd`) as the primary detection mechanism
- `async: true` on all hooks to avoid blocking Claude
- Node.js hook script for cross-platform compatibility
- `session_id` as the correlation key
- In-memory state machine per session (WORKING / BLOCKED / DONE / ENDED)
- Silent failure when dashboard is not running

### 2.2 IPC: Hook -> Dashboard

| Aspect | Web | Linux Native | macOS Native | Windows Native |
|--------|-----|-------------|--------------|----------------|
| Mechanism | HTTP POST | Unix DGRAM socket | HTTP POST | HTTP POST |
| Latency | 6ms (curl), 45ms (Node.js) | 3.3 us | ~45ms (Node.js) | ~5-10ms |
| Failure mode | curl/Node.js fails silently | socat fails silently | Node.js fails silently | Node.js fails silently |
| Cross-platform? | Yes | Linux only | Yes | Yes (WSL2+native) |

**Analysis:** The Linux native plan's Unix DGRAM socket is 1000x faster than HTTP POST (3us vs 6ms), but the absolute difference is imperceptible. HTTP POST wins on cross-platform consistency. The Linux plan acknowledges this and offers both options.

### 2.3 Frontend Technology

| Aspect | Web | Linux Native | macOS Native | Windows Native |
|--------|-----|-------------|--------------|----------------|
| Framework | Vanilla JS + CSS | Ink (React CLI) | React + Vite + Tailwind | React + Vite + Tailwind |
| Rendering | Browser DOM | Terminal ANSI | Tauri WebView (WebKit) | Tauri WebView (WebView2) |
| Tabbed layout (L1-L7) | Achievable (vanilla JS) | Not addressed | Full support (react-resizable-panels) | Shared with macOS |
| Dependencies | 0 (vanilla) | ink, react | react, vite, tailwind, zustand | Same as macOS |
| Build step | None | None (JSX via Ink) | Vite | Vite |
| Lines of code | ~790 total | ~900 total | ~2000+ (Rust + React) | Shared with macOS |

### 2.4 Notification Delivery

| Aspect | Web | Linux Native | macOS Native | Windows Native |
|--------|-----|-------------|--------------|----------------|
| Desktop notification | node-notifier | notify-send | UNUserNotificationCenter (Tauri plugin) | WinRT toast (Tauri plugin) |
| Browser notification | Notification API | N/A | N/A | N/A |
| System tray | None | None | Menu bar icon (Tauri tray) | System tray (Tauri tray) |
| Taskbar flash | None | None | Dock bounce (NSApplication) | FlashWindowEx (Win32) |
| Always-visible indicator | Browser tab title/favicon | TUI always visible | Menu bar icon always visible | System tray icon always visible |

### 2.5 Installation

| Aspect | Web | Linux Native | macOS Native | Windows Native |
|--------|-----|-------------|--------------|----------------|
| Install command | `npx claude-dashboard` | `npm install -g claude-dashboard` | DMG drag-to-Applications | `npx claude-dashboard install` + download .exe |
| Dependencies | Node.js only | Node.js + socat (optional) | Rust toolchain (build) or pre-built DMG | WebView2 (pre-installed) |
| Settings merge | Node.js script | Node.js script | First-launch setup | Node.js CLI |
| Auto-start | None (manual browser) | systemd user service | Login Items | Registry entry |

---

## 3. Latency Comparison

| Measurement | Web (Linux fast-path) | Web (cross-platform) | Linux TUI | macOS Native | Windows Native |
|-------------|----------------------|---------------------|-----------|-------------|----------------|
| Hook fire to dashboard UI update | ~7ms | ~47ms | ~2ms | ~50ms | ~50ms |
| Hook fire to desktop notification | ~33ms | ~50ms | ~33ms | ~200ms (macOS notification latency) | ~100ms |
| Acceptance criteria | < 2000ms | < 2000ms | < 2000ms | < 2000ms | < 2000ms |
| Margin | 285x | 42x | 1000x | 40x | 40x |

**All approaches exceed the 2-second requirement by at least 40x.** Latency differences are imperceptible to users.

---

## 4. Resource Usage

| Metric | Web (browser tab) | Linux TUI | Tauri (macOS/Windows) |
|--------|-------------------|-----------|----------------------|
| Memory (viewer) | 100-300 MB | ~20 MB | ~30-50 MB |
| Memory (server/daemon) | ~15 MB | ~15 MB | Built into app |
| Binary size | N/A (npm package) | N/A (npm package) | ~10-15 MB |
| CPU at idle | 0.5-2% | ~0% | < 0.1% |
| Startup time | 1-2s (browser tab load) | ~200ms | < 1s |

---

## 5. VS Code-Style Tabbed Layout (L1-L7)

The user confirmed this as P0. How each plan handles it:

| Plan | Approach | Feasibility |
|------|----------|-------------|
| **Web** | Not explicitly designed for it -- uses a flat CSS Grid of cards. Would need refactoring to add tabs + split panes. Vanilla JS makes this harder than React. | Medium effort -- may need to adopt a framework (React/Svelte) or significant vanilla JS layout code |
| **Linux TUI** | Not addressed. Terminal-based UIs have limited split-pane support. Ink doesn't natively support drag-and-drop or resizable splits. | Hard -- TUI is fundamentally limited for this layout model |
| **macOS Tauri** | Full support planned. Uses `react-resizable-panels` for splits, custom TabBar component, `@dnd-kit/core` for drag-and-drop, Zustand for state. | Ready -- explicitly designed for L1-L7 |
| **Windows Tauri** | Shares the macOS React frontend -- identical support. | Ready -- same codebase |

**Verdict:** The Tauri + React approach (macOS/Windows plans) is the only one that fully addresses the tabbed layout requirement as-is. The web plan would need to adopt React or a similar framework. The TUI plan cannot deliver this.

---

## 6. Cross-Platform Analysis

### 6.1 Code Sharing Matrix

| Component | Web | Tauri (all platforms) | Linux TUI |
|-----------|-----|-----------------------|-----------|
| Hook script (Node.js) | Shared | Shared | Shared |
| Event schema | Shared | Shared | Shared |
| State machine | JS (server.mjs) | Rust (shared across platforms) | JS (daemon) |
| Frontend | Vanilla JS (browser) | React (shared in WebView) | Ink/React (terminal) |
| Desktop notifications | node-notifier (cross-platform) | Tauri plugin (cross-platform) | node-notifier or direct |
| Platform-specific code | ~5% (notification, path) | < 5% (tray icons, OS APIs) | ~15% (IPC, process scan) |

### 6.2 Build & Distribution Complexity

| Approach | Build targets | CI/CD complexity | User install friction |
|----------|---------------|-----------------|----------------------|
| Web | 1 (npm package) | Minimal | `npx` (zero friction) |
| Tauri | 3 (Linux .deb/.AppImage, macOS .dmg, Windows .exe/.msi) | Moderate (3 build targets, code signing for macOS) | Download + install native app |
| Linux TUI | 1 (npm package) | Minimal | `npm install -g` |

---

## 7. Four Strategic Options Evaluated

The four plans imply four distinct strategies for how to build this product. Each has real trade-offs.

### Option A: Node.js Everywhere (native-engineer's approach)

**What it is:** A Node.js daemon handles state and notifications. A TUI (Ink/React) provides the terminal UI. The daemon also exposes a WebSocket API so a browser-based UI can connect. Everything is npm -- no Rust, no native builds.

| Pros | Cons |
|------|------|
| Zero build step -- `npm install -g` and done | No system tray icon (persistent background presence) |
| 4 npm dependencies total | No taskbar flashing on Windows (`FlashWindowEx` requires Win32) |
| 95%+ shared code across all platforms | No dock bounce on macOS |
| Instant install via npm on all platforms | TUI cannot deliver VS Code tabbed layout (L1-L7) -- terminal is fundamentally limited for resizable split panes, drag-and-drop |
| ~20 MB memory (TUI), ~15 MB (daemon) | `node-notifier` works but is less reliable than native APIs (known issues on Windows with app IDs) |
| 2ms display update latency (TUI) | Browser fallback adds browser's memory overhead (100-300 MB) |
| Daemon architecture is sound -- decouples state from UI | TUI is less discoverable for non-terminal users |

**Verdict on L1-L7:** The TUI cannot deliver the VS Code tabbed layout. However, if the daemon serves a React web UI (which the native-engineer explicitly proposes), then a browser-based React frontend CAN deliver L1-L7. The daemon is the real contribution here -- not the TUI.

### Option B: Tauri Everywhere (macOS + Windows engineers' approach)

**What it is:** Tauri 2.0 with a shared Rust backend and React frontend, built as a native app for each platform. System tray, native notifications, taskbar flash -- all via Tauri plugins.

| Pros | Cons |
|------|------|
| True native feel: system tray, taskbar flash, dock bounce, global hotkeys | Requires Rust toolchain to build from source |
| Shared React frontend handles L1-L7 perfectly | 3 platform-specific build targets (CI/CD complexity) |
| < 15 MB binary, < 50 MB memory | macOS code signing required for distribution without Gatekeeper warnings |
| Native notification APIs (more reliable than node-notifier) | First-time build takes minutes (Rust compilation) |
| < 5% platform-specific code | Users must download and install a binary (vs `npx`) |
| WebView2 (Windows) and WebKit (macOS) are pre-installed | Contributing requires Rust knowledge |

**Verdict on L1-L7:** Full support. The macOS plan already designed the tabbed layout with `react-resizable-panels`, `@dnd-kit/core`, and Zustand. Windows shares the same frontend.

### Option C: Web-First (web-engineer's approach)

**What it is:** Ship a Node.js server + browser-based dashboard immediately. `npx claude-dashboard` and it works. Optionally wrap in Tauri later for native features.

| Pros | Cons |
|------|------|
| Fastest to MVP (web-engineer estimates < 1 day for vanilla JS version) | No system tray, no taskbar flash, no dock bounce in web-only mode |
| Zero install friction: `npx claude-dashboard` | Browser tab consumes 100-300 MB memory |
| Inherently cross-platform (one codebase) | Browser must be open for dashboard to be visible |
| `node-notifier` + Browser Notifications API cover notifications | `node-notifier` has known quirks per platform |
| Can be wrapped in Tauri later (no wasted work) | Vanilla JS frontend would need rewrite to React for L1-L7 |
| 790 lines of code total (auditable) | "Later" Tauri wrap means native features ship significantly after MVP |

**Verdict on L1-L7:** The web-engineer's vanilla JS frontend was NOT designed for tabbed layout. Upgrading to React is required, which adds a build step and increases complexity. But this is a one-time cost and the React frontend then serves both web and Tauri modes.

### Option D: Hybrid -- Node.js Daemon + React Web + Optional Tauri Wrap

**What it is:** Combine the best of all approaches:
1. **Linux native-engineer's daemon** as the universal backend (receives hooks, manages state, serves WebSocket API, sends desktop notifications via node-notifier)
2. **React frontend** (from macOS/Windows plans) serves as the shared UI -- works in browser AND inside Tauri WebView
3. **Web mode** as the default: `npx claude-dashboard` starts daemon + opens browser with React UI
4. **Tauri wrapper** as optional upgrade: same React frontend, adds system tray + taskbar flash + native notifications

| Pros | Cons |
|------|------|
| Fastest to usable MVP (web mode ships first) | React + Vite adds build step (vs vanilla JS) |
| Native features available via Tauri wrapper (no features left on the table) | Two backend implementations (Node.js daemon + Tauri Rust) unless Tauri uses Node.js sidecar |
| Full L1-L7 support (React frontend) | More moving parts than any single approach |
| Node.js daemon decouples state from UI (TUI, web, native all work) | node-notifier less reliable than Tauri native notifications |
| Single React codebase shared between browser and Tauri | Users who want native features must download a separate binary |
| `npx` for web mode, download for native mode -- user chooses | |
| Daemon can run without any UI (headless mode for servers/CI) | |

**Verdict on L1-L7:** Full support via React frontend, identical in browser and Tauri.

### Head-to-Head: The Four Options

| Criterion | A: Node.js | B: Tauri | C: Web-First | D: Hybrid |
|-----------|-----------|---------|-------------|-----------|
| Time to MVP | 1-2 days | 1-2 weeks | < 1 day (vanilla) / 2-3 days (React) | 2-3 days |
| L1-L7 tabbed layout | NO (TUI) / YES (browser fallback) | YES | NO (vanilla) / YES (React) | YES |
| System tray | NO | YES | NO | YES (Tauri mode) |
| Taskbar flash (Windows) | NO | YES | NO | YES (Tauri mode) |
| Dock bounce (macOS) | NO | YES | NO | YES (Tauri mode) |
| Install friction | `npm install -g` | Download binary | `npx` | `npx` (web) / Download (native) |
| Build complexity | None | Moderate (Rust + 3 targets) | None (vanilla) / Low (Vite) | Low (web) / Moderate (Tauri) |
| Memory footprint | 20-35 MB | 30-50 MB | 100-300 MB (browser) | 100-300 MB (web) / 30-50 MB (Tauri) |
| Cross-platform effort | Minimal | Moderate (3 builds) | Minimal | Minimal (web) / Moderate (Tauri) |
| Native notification quality | Medium (node-notifier) | High (OS APIs) | Medium (node-notifier + browser) | Medium (web) / High (Tauri) |
| Dependency count | 4 npm | Rust + 10+ crates + npm | 3 npm (vanilla) / 8+ npm (React) | 8+ npm (web) / + Rust (Tauri) |
| **Packaging/Release** | **Simple**: `npm publish` only | **Complex**: 3 platform builds + code signing (macOS) + WebView2 bundling (Windows) + GitHub Releases | **Simple**: `npm publish` only | **Phased**: npm publish (Phase 1) + Tauri CI/CD for 3 platforms (Phase 2) |
| **One-command install** | `npm install -g claude-dashboard` | Platform-specific: `brew install` / `.msi` / `.deb` | `npx claude-dashboard` | `npx claude-dashboard` (web) / platform installers (native) |
| **CI/CD complexity** | 1 workflow (npm test + publish) | 4+ workflows (test + build Linux + build macOS + build Windows + sign + notarize) | 1 workflow | 1 workflow (Phase 1) + 4 workflows (Phase 2) |

### Packaging Complexity Deep Dive

A dedicated **github-engineer** is handling release packaging. Here is the CI/CD burden per option:

| Task | A: Node.js | B: Tauri | C: Web-First | D: Hybrid |
|------|-----------|---------|-------------|-----------|
| npm package with `bin` entries | Yes | Yes (for hook script) | Yes | Yes |
| GitHub Actions: test + lint | 1 job | 1 job | 1 job | 1 job |
| GitHub Actions: build Linux binary | No | Yes (ubuntu runner) | No | Yes (Phase 2) |
| GitHub Actions: build macOS binary | No | Yes (macos runner, Universal Binary, code signing, notarization) | No | Yes (Phase 2) |
| GitHub Actions: build Windows binary | No | Yes (windows runner, WebView2 bootstrapper) | No | Yes (Phase 2) |
| GitHub Releases with platform binaries | No | Yes (3 assets per release) | No | Yes (Phase 2) |
| Code signing (macOS) | No | Required for Gatekeeper | No | Required (Phase 2) |
| Homebrew/winget/apt distribution | No | Desirable | No | Desirable (Phase 2) |

**Key insight for packaging:** Option D's phased approach means Phase 1 (web mode) ships with simple npm-only packaging. The complex Tauri CI/CD pipeline is built in Phase 2 when the native wrapper is ready. This de-risks the release process -- the product is usable before the complex packaging is needed.

---

## 8. Recommended Strategy: Option D (Hybrid)

The plans converge naturally on Option D. Here is why:

### Unified Architecture

```
Layer 1: Node.js Daemon (from Linux native-engineer's plan)
  - Receives hook events via HTTP POST to localhost:19832
  - Manages session state machine (Map<session_id, SessionState>)
  - Sends desktop notifications via node-notifier
  - Exposes WebSocket API for all frontends (browser, Tauri, TUI)
  - Runs independently of any UI -- headless is fine

Layer 2: Shared React Frontend (from macOS/Windows engineers' plan)
  - VS Code-style tabbed layout (L1-L7) via react-resizable-panels
  - Session panes with color-coded status (orange/green CSS animations)
  - WebSocket connection to daemon
  - Works in browser AND inside Tauri WebView -- zero code changes
  - Zustand for state management, tab persistence

Layer 3: Platform Shell (user's choice)
  - Browser tab (default -- zero install, works everywhere)
  - Tauri wrapper (optional -- adds system tray, taskbar flash, native notifications)
  - TUI via Ink (optional -- for terminal-only users)
```

### Ship ONE product with TWO modes:

**Mode 1: Web Dashboard (Default)**
- `npx claude-dashboard` starts the Node.js daemon + opens browser with React UI
- React frontend with full L1-L7 tabbed layout
- Browser Notifications API + `node-notifier` for desktop notifications
- Zero dependencies beyond Node.js
- Works on all 3 platforms immediately

**Mode 2: Native App (Optional, for power users)**
- Tauri 2.0 wrapping the SAME React frontend
- Adds: system tray icon, taskbar flashing (Windows), dock bounce (macOS), global hotkey, auto-start
- Pre-built binaries for Linux, macOS, Windows
- Connects to the same Node.js daemon (or embeds its own via Tauri sidecar)

### Why Option D Over the Others

1. **Option A (Node.js everywhere) fails on L1-L7**: The TUI cannot deliver the VS Code tabbed layout. But the daemon is excellent -- we adopt it as the backend.
2. **Option B (Tauri everywhere) is slow to MVP**: Requires Rust toolchain, 3-platform builds, code signing. Great for Phase 2 but not the fastest path to a working product.
3. **Option C (Web-first) needs a React upgrade**: The vanilla JS frontend cannot handle L1-L7. Once upgraded to React, the "web-first" approach IS Option D.
4. **Option D combines all strengths**: Node.js daemon (fast, zero build) + React frontend (L1-L7) + web mode (instant ship) + Tauri wrapper (native features when ready).

### What Each Engineer Contributes

| Engineer | Contribution to Unified Product |
|----------|-------------------------------|
| **web-engineer** | Server architecture, HTTP POST IPC, installer, latency benchmarks. Frontend upgrades from vanilla JS to React. |
| **native-engineer (Linux)** | Daemon architecture (hook receiver, state machine, WebSocket API, process scan). This becomes the universal backend. Optional TUI client. |
| **native-engineer-macos** | React frontend design (tabbed layout, react-resizable-panels, Zustand). Tauri macOS wrapper (menu bar, dock bounce, UNUserNotificationCenter). |
| **native-engineer-windows** | Tauri Windows wrapper (FlashWindowEx, WinRT toast, system tray). WSL2 dual-environment handling. |

No engineer's work is wasted. Every plan contributes a piece to the unified product.

### What Changes From the Current Plans

| Plan | Disposition |
|------|-------------|
| Web (`PLAN_WEB.md`) | Adopt the server architecture but upgrade frontend from vanilla JS to React for tabbed layout support |
| Linux Native (`PLAN_NATIVE.md`) | Adopt the daemon concept as the backend. The TUI becomes an optional bonus, not the primary UI |
| macOS Native (`PLAN_NATIVE_MACOS.md`) | Adopt the Tauri wrapper approach but it wraps the shared React frontend from the web plan |
| Windows Native (`PLAN_NATIVE_WINDOWS.md`) | Same as macOS -- Tauri wrapper with Windows-specific additions (FlashWindowEx, WSL2 dual-env) |

### Port Standardization

The plans propose different ports (7681, 19280, 19832, 3847). **Recommendation: Use port 19832** (macOS plan's choice, unlikely to conflict, not a well-known port).

### Key Implementation Decisions

| Decision | Recommendation | Rationale |
|----------|---------------|-----------|
| Frontend framework | React + TypeScript + Vite | Required for L1-L7 tabbed layout; shared between web and Tauri |
| Backend | Node.js (web mode) / Rust (Tauri mode) | Node.js for zero-install web mode; Rust for native mode performance |
| IPC (hook -> backend) | HTTP POST to localhost:19832 | Cross-platform, works with WSL2, proven by all plans |
| Desktop notifications | node-notifier (web mode) / Tauri plugin (native mode) | Both abstract platform differences |
| State management | Zustand (frontend) + server Map/HashMap (backend) | Lightweight, proven by macOS plan |
| Split panes | react-resizable-panels | Proven by macOS plan for L1-L7 |
| Drag-and-drop | @dnd-kit/core (P2) | Proven by macOS plan for L5 |

---

## 9. Implementation Roadmap

### Phase 1: Web Dashboard MVP (P0)
1. Node.js HTTP server (receives hooks, manages state, serves frontend)
2. React frontend with tabbed layout (L1-L3), session panes, orange/green status
3. WebSocket for real-time updates
4. Cross-platform hook script (Node.js)
5. Cross-platform installer (merge settings.json)
6. Desktop notifications via node-notifier
7. Browser Notifications API

### Phase 2: Tauri Native Wrapper
8. Tauri 2.0 scaffold wrapping the React frontend
9. System tray icon with status indicators (macOS menu bar, Windows system tray, Linux tray)
10. Native notifications via Tauri plugin
11. Taskbar flashing (Windows FlashWindowEx, macOS dock bounce)
12. Global keyboard shortcut
13. Auto-start on login

### Phase 3: Polish (P1/P2)
14. Create/rename/close tabs (L4)
15. Resizable split panes (L6)
16. Click-to-focus, double-click-to-maximize (L7)
17. Drag-and-drop between tabs (L5)
18. WSL2 dual-environment support (Windows)
19. Process scan fallback
20. Tab state persistence
21. TUI client (optional, for terminal users)

---

## 10. Risks

| Risk | Impact | Mitigation |
|------|--------|------------|
| React adds complexity vs vanilla JS for web mode | More dependencies, build step | Vite makes build fast; React is required for L1-L7 anyway |
| Tauri requires Rust toolchain for contributors | Higher barrier to contribution | Pre-built binaries for users; only contributors need Rust |
| Two backend implementations (Node.js + Rust) | Code duplication in state machine | State machine logic is simple (~100 lines); consider Node.js-only backend for both modes using Tauri's sidecar feature |
| Port conflicts | Dashboard unreachable | Auto-detect available port; write to config file; hook script reads it |
| 60-second delay for AskUserQuestion edge case | User waits for idle_prompt notification | Accepted v1 limitation; JSONL fallback in v2 |

---

## 11. Summary

The four plans converge naturally into a single unified product:

- **Web mode**: `npx claude-dashboard` -- zero-install, browser-based, works everywhere
- **Native mode**: Download Tauri app -- system tray, taskbar flash, native feel
- **Shared core**: React frontend, Node.js hook script, HTTP POST IPC, session state machine

This delivers all P0 requirements (multi-instance view, orange/green notifications, tabbed layout, cross-platform) with a clear path from MVP to full-featured native app.

**Recommended next step:** Approve this strategy, then begin Phase 1 (Web Dashboard MVP with React frontend).
