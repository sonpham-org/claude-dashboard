# Claude Dashboard - Native Windows Architecture Plan

**Author:** Windows Native Engineer
**Date:** 2026-02-07
**Status:** Draft

## 1. Executive Summary

This document specifies the Windows-native architecture for the Claude Dashboard -- a multi-instance Claude Code session manager with real-time notifications. The key Windows challenge is dual-environment support: Claude Code runs either **natively on Windows** (via npm) or **inside WSL2**. Both must be supported with a single dashboard instance running on the Windows host.

**Recommended stack:** Tauri 2.0 (shared with Linux/macOS) + Windows-specific notification integrations (WinRT toast notifications, taskbar flashing via `FlashWindowEx`, system tray icon). The hook-to-dashboard IPC uses HTTP POST to localhost, which naturally bridges WSL2 and native Windows.

---

## 2. Windows Runtime Environments

### 2.1 Two Modes of Claude Code on Windows

| Mode | Shell | Settings Path | Hook Execution | Prevalence |
|------|-------|--------------|----------------|------------|
| **Native Windows** | PowerShell / cmd.exe | `%USERPROFILE%\.claude\settings.json` | Runs in cmd.exe/PowerShell | Growing (npm global install) |
| **WSL2** | bash/zsh | `~/.claude/settings.json` (WSL home) | Runs in WSL bash | Very common (recommended setup) |

This is the single most important Windows-specific consideration. The dashboard must handle both environments simultaneously -- a user might have some Claude sessions in WSL2 and others in native PowerShell.

### 2.2 Implications

- **Hook scripts** must work in both bash (WSL2) and cmd/PowerShell (native Windows). A Node.js script is the solution: `node /path/to/script.js` works in both environments.
- **Settings files** are in different locations. The installer must detect which environments are active and configure hooks in both.
- **Localhost networking** is shared between WSL2 and Windows host (WSL2 mirrors localhost by default since Windows 10 build 18945+). HTTP POST to `localhost:3847` works from both WSL2 and native Windows -- this is the key architectural enabler.
- **Process discovery** differs: WSL2 processes appear in Windows as `wsl.exe` children. Native processes appear directly as `node.exe`.

---

## 3. Framework Decision: Tauri 2.0

### 3.1 Why Tauri 2.0

| Criterion | Tauri 2.0 | Electron | .NET WPF/MAUI |
|-----------|-----------|----------|----------------|
| Binary size | ~10 MB | ~150 MB | ~30 MB |
| Memory at idle | ~30-40 MB | ~200+ MB | ~50 MB |
| Cross-platform | Yes (Win/Mac/Linux) | Yes | Partial (MAUI is buggy on Linux) |
| WebView | WebView2 (Edge) | Bundled Chromium | XAML-native |
| System tray | Plugin (built-in) | Third-party | Native |
| Notifications | Plugin (native WinRT) | Third-party | Native |
| Shared codebase | Rust backend + web frontend | JS everything | C# backend, XAML frontend |
| Code sharing with Linux/macOS | Full | Full | Minimal |

**Decision: Tauri 2.0.** It provides the smallest footprint, uses the pre-installed WebView2 on Windows 10/11, and shares the Rust backend + web frontend with the Linux and macOS builds. The notification and system tray plugins give us native Windows integrations without extra dependencies.

### 3.2 WebView2 on Windows

WebView2 (Chromium-based, from Microsoft Edge) is pre-installed on:
- Windows 11: All versions
- Windows 10: Via automatic updates since late 2021

For the rare case where it's missing, the Tauri installer bundles the WebView2 bootstrapper. This is a non-issue for our target audience (Windows 10/11 developers).

---

## 4. Architecture Overview

```
+------------------------------------------------------+
|  WINDOWS HOST                                         |
|                                                       |
|  +-----------------------------------------------+   |
|  | Tauri 2.0 App (claude-dashboard.exe)           |   |
|  |                                                |   |
|  |  +------------------+  +--------------------+  |   |
|  |  | Rust Backend     |  | Web Frontend       |  |   |
|  |  |                  |  | (React + WebSocket) |  |   |
|  |  | - HTTP server    |  |                    |  |   |
|  |  |   :3847          |  | - Session cards    |  |   |
|  |  | - State machine  |  | - Color flashing   |  |   |
|  |  | - Win32 APIs     |  | - Status display   |  |   |
|  |  | - Process scan   |  +--------------------+  |   |
|  |  | - WebSocket srv  |                          |   |
|  |  +------------------+                          |   |
|  +-----------------------------------------------+   |
|       ^  HTTP POST                                    |
|       |  :3847/api/hook-event                         |
|       |                                               |
|  +----+----+         +----------+                     |
|  | Native  |         |  WSL2    |                     |
|  | Claude  |         |  Claude  |                     |
|  | Code    |         |  Code    |                     |
|  | (PS/cmd)|         |  (bash)  |                     |
|  +---------+         +----------+                     |
|  Hook: node           Hook: node                      |
|  script.js            script.js                       |
|  -> POST :3847        -> POST :3847                   |
|       (works because localhost is shared)              |
+------------------------------------------------------+
```

### 4.1 Component Breakdown

1. **Tauri Rust Backend**: HTTP server on port 3847, session state machine, WebSocket server for frontend updates, Windows-specific API calls (FlashWindowEx, WinRT notifications, system tray).
2. **Web Frontend (React)**: Session cards with color-coded status, responsive layout, WebSocket connection to backend.
3. **Hook Script (Node.js)**: Cross-platform `claude-dashboard-notify.js` that reads JSON from stdin and POSTs to `http://localhost:3847/api/hook-event`.
4. **Installer (Node.js CLI)**: Detects Windows/WSL environments, merges hook config into settings.json, places hook script, registers system tray autostart.

---

## 5. Hook System

### 5.1 Hook Script: Cross-Platform Node.js

The hook command in `settings.json`:

```json
{
  "command": "node \"C:\\Users\\<user>\\AppData\\Local\\claude-dashboard\\claude-dashboard-notify.js\""
}
```

For WSL2 `settings.json`:
```json
{
  "command": "node /home/<user>/.local/share/claude-dashboard/claude-dashboard-notify.js"
}
```

Both scripts are identical in content -- only the path differs.

### 5.2 Hook Script Implementation

```javascript
#!/usr/bin/env node
// claude-dashboard-notify.js
// Reads hook event JSON from stdin, POSTs to dashboard backend.

const http = require('http');

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  try {
    const event = JSON.parse(input);
    const payload = JSON.stringify({
      event: event.hook_event_name,
      session_id: event.session_id,
      cwd: event.cwd,
      notification_type: event.notification_type || null,
      message: event.message || event.title || null,
      transcript_path: event.transcript_path || null,
      timestamp: new Date().toISOString(),
      platform: process.platform  // 'win32' or 'linux' (WSL2)
    });

    const req = http.request({
      hostname: '127.0.0.1',
      port: 3847,
      path: '/api/hook-event',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      timeout: 2000
    });

    req.on('error', () => {}); // Fail silently if dashboard is down
    req.write(payload);
    req.end();
  } catch (e) {
    // Fail silently -- never block Claude Code
    process.exit(0);
  }
});
```

### 5.3 Hook Configuration in settings.json

Same structure as defined in REQUIREMENTS.md. The installer merges this into existing settings:

```json
{
  "hooks": {
    "Notification": [{
      "matcher": "permission_prompt|idle_prompt|elicitation_dialog",
      "hooks": [{
        "type": "command",
        "command": "node \"<INSTALL_PATH>/claude-dashboard-notify.js\"",
        "timeout": 5,
        "async": true
      }]
    }],
    "Stop": [{
      "hooks": [{
        "type": "command",
        "command": "node \"<INSTALL_PATH>/claude-dashboard-notify.js\"",
        "timeout": 5,
        "async": true
      }]
    }],
    "SessionStart": [{
      "hooks": [{
        "type": "command",
        "command": "node \"<INSTALL_PATH>/claude-dashboard-notify.js\"",
        "timeout": 5,
        "async": true
      }]
    }],
    "SessionEnd": [{
      "hooks": [{
        "type": "command",
        "command": "node \"<INSTALL_PATH>/claude-dashboard-notify.js\"",
        "timeout": 5,
        "async": true
      }]
    }]
  }
}
```

---

## 6. IPC: Hooks to Dashboard

### 6.1 Why HTTP POST to Localhost

| Criterion | HTTP POST | Named Pipes | File-based |
|-----------|-----------|-------------|------------|
| Cross-platform | Yes | No (different API on Windows) | Yes |
| WSL2 to Windows host | Works (shared localhost) | Requires `\\wsl$` pipe bridging | Requires shared filesystem |
| Latency | ~5-10ms | ~1-2ms | ~20-50ms |
| Failure handling | Timeout + silent fail | Connection refused | File lock contention |
| Concurrent writes | HTTP handles natively | Must handle in code | File locking needed |

**Decision: HTTP POST to `http://127.0.0.1:3847/api/hook-event`.** This is the only approach that works seamlessly across both native Windows and WSL2 without any bridging code. The ~5-10ms latency is well within the <50ms requirement.

### 6.2 Fallback: Dashboard Unavailable

When the dashboard is not running, the hook script's HTTP request times out or gets connection refused. The script catches the error and exits cleanly (exit code 0) so Claude Code is never blocked.

---

## 7. Windows Notification Strategy

### 7.1 Multi-Layer Notification

Windows provides multiple notification channels. We use all of them for maximum visibility:

| Layer | API | When Used | User Configurable |
|-------|-----|-----------|-------------------|
| **Taskbar flash** | `FlashWindowEx` (Win32) | BLOCKED (orange) or DONE (green) | Always on |
| **Toast notification** | WinRT `ToastNotificationManager` | BLOCKED or DONE | On by default, can disable |
| **System tray icon** | `Shell_NotifyIcon` (Win32) | Persistent status indicator | Always on |
| **System tray balloon** | `Shell_NotifyIcon` + `NIIF_INFO` | Fallback if toast fails | Auto-fallback |
| **Dashboard UI** | CSS animation in WebView | Always | Always on |
| **Sound** | `SystemSounds` or custom WAV | BLOCKED state | Off by default |

### 7.2 Taskbar Flashing (PRIMARY -- Most Visible)

The taskbar flash is the most attention-grabbing Windows notification and the **best match** for the user's requirement of "the window should flash ORANGE/GREEN."

```rust
// Tauri Rust backend - Windows-specific
#[cfg(target_os = "windows")]
use windows::Win32::UI::WindowsAndMessaging::{FlashWindowEx, FLASHWINFO, FLASHW_ALL, FLASHW_TIMER};

fn flash_taskbar(hwnd: HWND, count: u32) {
    let mut info = FLASHWINFO {
        cbSize: std::mem::size_of::<FLASHWINFO>() as u32,
        hwnd,
        dwFlags: FLASHW_ALL | FLASHW_TIMER,
        uCount: count,
        dwTimeout: 0, // Use default cursor blink rate
    };
    unsafe { FlashWindowEx(&mut info); }
}
```

`FlashWindowEx` makes the taskbar button flash orange (the standard Windows attention color). This is exactly what the user wants. The flash persists until the user clicks the window or it's programmatically stopped.

**Limitation:** Windows taskbar flashing is always orange -- there's no green option at the OS level. For GREEN (done) notifications, we use:
1. Toast notification with green accent/icon
2. System tray icon change (green checkmark)
3. Dashboard UI green flash

### 7.3 Toast Notifications (WinRT)

Modern Windows 10/11 toast notifications via WinRT:

```rust
// Via tauri-plugin-notification (uses WinRT under the hood)
use tauri_plugin_notification::NotificationExt;

app.notification()
    .builder()
    .title("Claude Dashboard")
    .body("Session 'project-x' needs permission approval")
    .icon("warning") // or "success"
    .show()?;
```

Tauri's notification plugin handles WinRT registration automatically. Toast notifications appear in the Windows Action Center and persist until dismissed.

### 7.4 System Tray

The dashboard lives primarily in the system tray (notification area):

- **Tray icon**: Shows aggregate status
  - Green icon: All sessions working or done
  - Orange icon: One or more sessions blocked
  - Grey icon: No active sessions
- **Tooltip**: Shows summary (e.g., "3 sessions: 2 working, 1 blocked")
- **Left-click**: Opens/focuses dashboard window
- **Right-click menu**:
  - "Show Dashboard"
  - "Sessions" submenu (list of active sessions with status)
  - "Settings"
  - "Quit"

```rust
use tauri::SystemTray;
use tauri::{CustomMenuItem, SystemTrayMenu, SystemTrayMenuItem};

let tray_menu = SystemTrayMenu::new()
    .add_item(CustomMenuItem::new("show", "Show Dashboard"))
    .add_native_item(SystemTrayMenuItem::Separator)
    .add_item(CustomMenuItem::new("quit", "Quit"));

let tray = SystemTray::new().with_menu(tray_menu);
```

### 7.5 Sound Alerts (Optional)

```rust
// Windows-specific sound via PowerShell or Win32
#[cfg(target_os = "windows")]
fn play_alert_sound() {
    // Use Windows system sounds
    std::process::Command::new("powershell")
        .args(["-c", "[System.Media.SystemSounds]::Exclamation.Play()"])
        .spawn()
        .ok();
}
```

---

## 8. Session Discovery on Windows

### 8.1 Primary: Hook-Based (SessionStart/SessionEnd)

When a Claude Code session starts, the `SessionStart` hook fires and POSTs to the dashboard. This is platform-independent and is the primary discovery mechanism.

### 8.2 Fallback: Process Scanning

For sessions started before hooks were installed, or when recovering from a dashboard restart:

**Native Windows Claude Code processes:**
```rust
// Use sysinfo crate (cross-platform, works on Windows)
use sysinfo::{ProcessExt, System, SystemExt};

fn find_claude_processes() -> Vec<SessionInfo> {
    let mut sys = System::new();
    sys.refresh_processes();

    sys.processes()
        .values()
        .filter(|p| {
            let name = p.name().to_lowercase();
            let cmd = p.cmd().join(" ").to_lowercase();
            // Claude Code runs as a Node.js process
            name.contains("node") && cmd.contains("claude")
        })
        .map(|p| SessionInfo {
            pid: p.pid().as_u32(),
            cwd: p.cwd().to_string_lossy().to_string(),
            environment: RuntimeEnvironment::NativeWindows,
        })
        .collect()
}
```

**WSL2 Claude Code processes:**
```rust
fn find_wsl_claude_processes() -> Vec<SessionInfo> {
    // Run command inside WSL to find Claude processes
    let output = std::process::Command::new("wsl")
        .args(["--", "bash", "-c",
            "ps aux | grep '[c]laude' | awk '{print $2, $NF}'"])
        .output()
        .ok();

    // Parse output to extract PIDs and working directories
    // ...
}
```

### 8.3 Stale Session Detection

Sessions are marked as UNKNOWN/CRASHED if no hook event is received for 5 minutes and no matching process is found in a process scan. The dashboard runs a periodic health check (every 60 seconds) that:

1. Scans for processes matching known session PIDs
2. Marks sessions as CRASHED if their process no longer exists
3. Discovers new sessions not yet registered via hooks

---

## 9. State Machine

Shared across all platforms (implemented in Rust backend):

```
                SessionStart
                    |
                    v
    +---------> WORKING <----------+
    |               |              |
    |          Notification        |
    |    (permission_prompt/       |
    |     idle_prompt/             |
    |     elicitation_dialog)      |
    |               |              |
    |               v              |
    |           BLOCKED            |
    |           (orange)           |
    |               |              |
    |            PreToolUse        |
    |          (heartbeat ->       |
    |           user responded)    |
    +---------------+              |
                                   |
              Stop                 |
                |                  |
                v                  |
              DONE -----(new activity)--+
            (green)
                |
           SessionEnd
                |
                v
             ENDED
           (removed)
```

State transitions:
- `WORKING`: Active processing. Set on `SessionStart` and `PreToolUse` events.
- `BLOCKED`: Waiting for user input. Set on `Notification` with `permission_prompt`, `idle_prompt`, or `elicitation_dialog`. Triggers orange taskbar flash + toast.
- `DONE`: Claude finished responding. Set on `Stop`. Triggers green toast + tray icon update.
- `ENDED`: Session terminated. Set on `SessionEnd`. Removed from active view after a delay.

### 9.1 Handling the notification_type Bug

The `notification_type` field is sometimes missing from Notification hook events (known bug). The hook script and backend both handle this:

1. **Hook script level**: If `notification_type` is absent, include the raw `message` field in the POST payload.
2. **Backend level**: If `notification_type` is null, parse the `message` field for keywords:
   - Contains "permission" -> treat as `permission_prompt`
   - Contains "input" or "question" -> treat as `idle_prompt`
   - Default -> treat as `idle_prompt` (safer to over-notify than miss)

---

## 10. Installation on Windows

### 10.1 Install Flow

```
npx claude-dashboard install
```

The installer (Node.js, cross-platform):

1. **Detect environments**: Check if WSL2 is available (`wsl --list --running`). Check if native Claude Code is installed (`where claude`).
2. **Create install directory**:
   - Native Windows: `%LOCALAPPDATA%\claude-dashboard\`
   - WSL2: `~/.local/share/claude-dashboard/` (inside WSL)
3. **Place hook script**: Copy `claude-dashboard-notify.js` to install directory (in both environments if both are active).
4. **Merge hook config**:
   - Native Windows: Read `%USERPROFILE%\.claude\settings.json`, deep-merge hooks, write back.
   - WSL2: Run `wsl -- node /path/to/merge-hooks.js` to merge inside WSL.
   - **Critical**: Preserve all existing settings (env vars, statusLine, existing hooks).
5. **Install Tauri app**: Download pre-built `claude-dashboard.exe` or build from source.
6. **Register autostart** (optional): Add to Windows startup via registry key `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`.
7. **Verify**: Run a test POST to `http://127.0.0.1:3847/api/hook-event` with a synthetic event.

### 10.2 Settings Merge Strategy

```javascript
// Deep merge that preserves existing hooks
function mergeSettings(existing, dashboardHooks) {
  const merged = JSON.parse(JSON.stringify(existing));
  if (!merged.hooks) merged.hooks = {};

  for (const [event, hookConfigs] of Object.entries(dashboardHooks)) {
    if (!merged.hooks[event]) {
      merged.hooks[event] = hookConfigs;
    } else {
      // Append dashboard hooks to existing event hooks
      // Check for duplicates by command string
      for (const config of hookConfigs) {
        const isDuplicate = merged.hooks[event].some(existing =>
          existing.hooks?.some(h =>
            h.command?.includes('claude-dashboard-notify')
          )
        );
        if (!isDuplicate) {
          merged.hooks[event].push(config);
        }
      }
    }
  }
  return merged;
}
```

### 10.3 Uninstall

```
npx claude-dashboard uninstall
```

1. Remove dashboard hooks from `settings.json` (both native and WSL2).
2. Delete install directory.
3. Remove autostart registry entry.
4. Do NOT remove the Tauri app binary (let the user decide via Windows Settings > Apps).

---

## 11. WSL2-Specific Handling

### 11.1 WSL2 Localhost Networking

Since Windows 10 build 18945+, WSL2's localhost mirrors the Windows host. A server on `127.0.0.1:3847` in Windows is accessible as `127.0.0.1:3847` from within WSL2. This means:

- The dashboard runs as a native Windows app
- Claude Code in WSL2 sends hook events to `127.0.0.1:3847`
- No bridging, port forwarding, or inter-process tunneling needed

**Edge case**: Some corporate network configurations or older WSL2 versions use NAT instead of mirrored networking. The installer should test connectivity and warn the user if WSL2 cannot reach the dashboard port. Fallback: configure WSL2 `.wslconfig` to enable `localhostForwarding=true`.

### 11.2 WSL2 File Paths

When a WSL2 session reports its `cwd` as `/home/user/projects/foo`, the dashboard should:
1. Display the path as-is (WSL path)
2. Optionally resolve the Windows equivalent: `\\wsl$\Ubuntu\home\user\projects\foo`
3. Tag the session as "WSL2" in the UI

### 11.3 Multiple WSL Distributions

A user may have multiple WSL distributions (Ubuntu, Debian, etc.). Each has its own `~/.claude/settings.json`. The installer should:
1. List all installed distributions: `wsl --list --verbose`
2. For each running distribution, check if Claude Code is installed
3. Install hooks in each relevant distribution

---

## 12. Windows-Specific Edge Cases

| Scenario | Handling |
|----------|----------|
| Windows Defender blocks hook script | Sign the script or instruct user to add exclusion. Use `node` binary (already trusted) to run the script. |
| Port 3847 in use | Dashboard tries ports 3847-3857. Hook script reads port from a config file at a well-known path. |
| User runs both WSL2 and native Claude | Both POST to same localhost port. The `platform` field in events distinguishes them. |
| Windows Terminal tabs | Each tab is a separate process; hooks work independently per Claude session. |
| UAC elevation | Dashboard and hooks run as standard user. No elevation needed. |
| Antivirus flags HTTP traffic to localhost | Use `127.0.0.1` (not `localhost`) to avoid DNS resolution issues. Extremely rare for AV to block localhost. |
| Long Windows paths (> 260 chars) | Use `\\?\` prefix in Rust for extended-length path support. |
| Windows sleep/hibernate | Dashboard registers for `WM_POWERBROADCAST` to handle resume. Sessions are re-scanned on wake. |
| Multiple user sessions (Remote Desktop) | Each user gets their own dashboard instance on a unique port. Port derived from user SID hash. |

---

## 13. Dashboard UI (Shared Frontend)

The web frontend is shared across all three platforms (Linux/macOS/Windows). It renders inside Tauri's WebView2.

### 13.1 VS Code-Style Tabbed Terminal Groups (Requirements L1-L7)

The UI follows the VS Code integrated terminal layout model. L1-L3 are P0.

#### Tab Bar

```
+------------------------------------------------------------------+
| [frontend (O)] | [backend]  | [data pipeline (G)] |  [+]         |
+------------------------------------------------------------------+
```

- Each tab groups related Claude sessions (e.g., "frontend", "backend", "data pipeline")
- Tab label shows an aggregated status indicator:
  - **Orange dot (O)**: At least one child session is BLOCKED
  - **Green dot (G)**: All child sessions are DONE
  - **Blue dot**: All sessions WORKING
  - **No dot / grey**: Tab empty or all sessions ENDED
- Tabs are created with [+] button, renamed via double-click on label, closed with [x]
- New sessions are added to the currently active tab by default

#### Split Pane Layout Within a Tab

```
+------------------------------------------------------------------+
| Tab: "frontend"                                                    |
+-------------------------------+----------------------------------+
| [session-1]          BLOCKED  | [session-2]           WORKING   |
| /home/user/frontend    (WSL2) | C:\Users\dev\styles   (Windows) |
| Permission: Bash tool  2m ago | Edit tool - theme.css  just now  |
| [orange pulsing border]       | [blue border]                   |
|                               |                                  |
|  [drag handle]                |  [drag handle]                   |
+-------------------------------+----------------------------------+
```

- Sessions within a tab are displayed as **split panes** (vertical or horizontal)
- Panes are **resizable** via drag handles between them (L6, P1)
- **Single-click** on a pane focuses it (highlights border). **Double-click** maximizes it to fill the tab area; double-click again restores (L7, P1)
- **Drag-and-drop** sessions between tabs to reorganize (L5, P2)
- Split direction (horizontal/vertical) toggleable via right-click context menu or toolbar button

#### Tab-Level Status Aggregation (L3, P0)

The tab status is derived from child session states using this priority:

1. If ANY child session is `BLOCKED` -> tab status = **BLOCKED (orange)**
2. Else if ALL child sessions are `DONE` -> tab status = **DONE (green)**
3. Else if ANY child session is `WORKING` -> tab status = **WORKING (blue)**
4. Else -> tab status = **IDLE (grey)**

Tab-level BLOCKED status triggers the same Windows notifications as session-level BLOCKED:
- Taskbar flash (FlashWindowEx)
- Toast notification (identifies which tab AND which session)
- System tray icon change

#### Frontend Component Architecture

```
TabBar
  ├── Tab (with aggregated status badge)
  │     └── SplitPaneContainer (react-resizable-panels or allotment)
  │           ├── SessionPane (individual session card)
  │           ├── ResizeHandle
  │           └── SessionPane
  ├── Tab
  │     └── SplitPaneContainer
  │           └── SessionPane
  └── NewTabButton [+]
```

**Recommended React libraries:**
- `react-resizable-panels` - lightweight, VS Code-style resizable panels
- `@dnd-kit/core` - drag-and-drop between tabs (accessible, performant)
- `zustand` or React Context - tab/session state management

#### State Persistence

Tab layout (which sessions are in which tabs, pane sizes, split directions) is persisted to a local JSON file (`%LOCALAPPDATA%\claude-dashboard\layout.json`) so it survives dashboard restarts. On Windows, this uses Tauri's `app_data_dir()` API.

### 13.2 Color Coding

- **WORKING**: Blue border, subtle animation
- **BLOCKED**: Orange pulsing border, attention-grabbing
- **DONE**: Green highlight that fades over 30 seconds
- **ENDED**: Grey, moved to "Recent" section or removed from pane
- **UNKNOWN**: Yellow dashed border

---

## 14. Performance Targets

| Metric | Target | How Measured |
|--------|--------|-------------|
| Hook fire to dashboard update | < 50ms | Timestamp in hook event vs dashboard receipt |
| Hook fire to taskbar flash | < 100ms | End-to-end including Win32 API call |
| Dashboard memory usage | < 50 MB | Task Manager working set |
| Dashboard CPU at idle | < 0.5% | Task Manager |
| Startup time | < 2s | From launch to system tray icon visible |
| Concurrent sessions | 10+ | No degradation at 10 sessions |

---

## 15. Technology Stack Summary

| Component | Technology | Rationale |
|-----------|-----------|-----------|
| App framework | Tauri 2.0 | Cross-platform, lightweight, native APIs |
| Backend language | Rust | Tauri native, Win32 FFI, performance |
| Frontend framework | React | Widely known, good ecosystem |
| WebView | WebView2 (Edge) | Pre-installed on Windows 10/11 |
| Hook script | Node.js | Cross-platform, Claude Code prerequisite |
| IPC | HTTP POST to localhost:3847 | Works across WSL2/native boundary |
| Real-time UI updates | WebSocket (backend -> frontend) | Sub-10ms within Tauri process |
| Notifications | WinRT toast + FlashWindowEx | Native Windows experience |
| System tray | tauri-plugin-system-tray | Built-in Tauri capability |
| Process scanning | sysinfo crate | Cross-platform Rust library |
| State machine | Custom Rust enum/match | Simple, fast, type-safe |
| Installer | Node.js (npx) | Cross-platform, Claude Code already has npm |

---

## 16. Shared Decisions (Cross-Platform Coordination)

These decisions should be agreed upon by all three native engineers:

| Decision | Proposed Value | Status |
|----------|---------------|--------|
| Framework | Tauri 2.0 | Proposed, awaiting Linux/macOS confirmation |
| Default port | 3847 | Proposed |
| Hook script language | Node.js | Proposed (strongest cross-platform option) |
| Hook command | `node "<install_path>/claude-dashboard-notify.js"` | Proposed |
| Event JSON schema | See Section 5.2 payload format | Proposed |
| Frontend framework | React | Proposed |
| Installer mechanism | `npx claude-dashboard install` | Proposed |

---

## 17. Risks and Mitigations

| Risk | Severity | Mitigation |
|------|----------|------------|
| WSL2 localhost mirroring not enabled | Medium | Installer tests connectivity; provides fix instructions for `.wslconfig` |
| WebView2 not installed | Low | Tauri bundler includes WebView2 bootstrapper; very rare on Win 10/11 |
| User has multiple WSL distros | Medium | Installer enumerates all distros and configures hooks in each |
| FlashWindowEx only flashes orange | Low | Use toast notification with green icon for DONE state; system tray icon turns green |
| Antivirus interferes with Node.js hook | Low | Hook script uses no unusual APIs; Node.js is typically whitelisted |
| Windows Terminal doesn't support custom taskbar colors | Low | FlashWindowEx works at the window level, independent of terminal app |
| `notification_type` field missing | Medium | Parse `message` field as fallback (documented in Section 9.1) |
| Plan approval prompts don't trigger hooks | Low | Accept as v1 limitation; document for users |

---

## 18. Implementation Phases

### Phase 1: MVP (Week 1-2)
- Tauri app scaffold with system tray
- HTTP server endpoint for hook events
- Hook script (Node.js) + installer for native Windows
- Session state machine (WORKING/BLOCKED/DONE/ENDED)
- Taskbar flashing (FlashWindowEx) on BLOCKED
- Toast notification on BLOCKED and DONE
- Tabbed UI with split panes (L1, L2, L3): tab bar, split pane containers, tab-level status aggregation
- Tab create/rename/close (L4)

### Phase 2: WSL2 Support + Layout Polish (Week 3)
- WSL2 environment detection and hook installation
- Dual-environment process scanning
- WSL2 path display in UI
- Multi-distro support
- Resizable split panes (L6)
- Click-to-focus/expand panes (L7)
- Layout state persistence (tab assignments, pane sizes)

### Phase 3: Polish (Week 4)
- Drag-and-drop sessions between tabs (L5)
- Sound alerts (configurable)
- Settings UI (notification preferences, port, autostart)
- Stale session detection and cleanup
- Uninstaller
- Documentation and error handling
- Performance optimization

---

## 19. Open Questions

1. **Port discovery**: Should the hook script read the port from a config file, or should we hardcode 3847? A config file adds complexity but handles port conflicts.
2. **Auto-start**: Should the dashboard auto-start with Windows by default, or require the user to enable it?
3. **Multiple dashboard instances**: Should we prevent multiple instances (single-instance lock), or allow them on different ports?
4. **Toast notification grouping**: Should rapid BLOCKED notifications from the same session be grouped/deduplicated?

---

## 20. Conclusion

The Windows architecture centers on two key insights:

1. **WSL2 localhost sharing** makes HTTP POST the ideal IPC mechanism -- it bridges the WSL2/native boundary naturally, requiring zero platform-specific bridging code.
2. **Tauri 2.0 with WebView2** provides native Windows integration (taskbar flashing, toast notifications, system tray) while sharing the Rust backend and React frontend with Linux and macOS builds.

The result is a lightweight (~10 MB), fast (< 100ms notification latency), native-feeling Windows app that handles the unique dual-environment (WSL2 + native) reality of Claude Code on Windows.
