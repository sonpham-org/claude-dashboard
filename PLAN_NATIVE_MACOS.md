# Claude Dashboard - macOS Native Architecture Plan

**Author:** macOS Native Engineer
**Date:** 2026-02-07
**Status:** Draft v4 (VS Code tabbed layout restored per confirmed Requirements v1.3)

---

## 1. Executive Summary

This plan describes the macOS-specific architecture for the Claude Dashboard native app. The recommended approach is **Tauri 2.0** with a shared React frontend, using Claude Code hooks as the primary state detection mechanism and `UNUserNotificationCenter` for native macOS notifications. The app runs as a **menu bar application** with an optional dock presence, delivering sub-50ms notification latency from hook fire to visual alert.

---

## 2. Framework Decision: Tauri 2.0

### Why Tauri over alternatives

| Option | Binary Size | Memory (idle) | macOS Native APIs | Verdict |
|--------|-------------|---------------|-------------------|---------|
| **Tauri 2.0** | ~8-12 MB | ~30-40 MB | Via Rust FFI + objc2 crate | **Recommended** |
| Electron | ~150+ MB | ~150-300 MB | Via node-ffi-napi | Too heavy for a status monitor |
| Swift/SwiftUI native | ~2 MB | ~15-20 MB | Full native access | No cross-platform code sharing |
| Qt (C++) | ~30-50 MB | ~50 MB | Limited macOS feel | Alien UI on macOS |

**Tauri 2.0 wins** because:
1. **Shared frontend**: The React UI is identical across macOS, Linux, and Windows. Only the Rust backend has platform-specific code.
2. **WebKit on macOS**: Tauri uses the system WebKit (WKWebView), so no bundled browser engine. This is the same renderer Safari uses -- it feels native on macOS.
3. **Rust backend**: Platform-specific macOS code (notifications, dock bounce, menu bar) is written in Rust using the `objc2` crate for Objective-C runtime bridging, or via Tauri's built-in plugin ecosystem.
4. **Small footprint**: An 8-12 MB app that uses 30-40 MB RAM is appropriate for a background status monitor.
5. **Tauri plugins**: `tauri-plugin-notification`, `tauri-plugin-autostart`, `tauri-plugin-shell` cover most macOS-specific needs out of the box.

### macOS Target
- Minimum: macOS 13 (Ventura) -- this matches the requirements doc.
- Tauri 2.0 supports macOS 10.15+ but we target 13+ for modern `UNUserNotificationCenter` APIs and SwiftUI interop if needed.
- Architecture: Universal Binary (arm64 + x86_64) for Apple Silicon and Intel Mac support.

---

## 3. Application Model: Menu Bar App with Dashboard Window

### 3.1 Menu Bar Presence (Always Running)

The dashboard runs primarily as a **menu bar (status bar) application**. This is the idiomatic macOS pattern for background monitoring tools (like Docker Desktop, iStat Menus, Bartender).

**Menu bar icon states:**
| State | Icon | Description |
|-------|------|-------------|
| All sessions WORKING | Gray dot / default icon | Normal operation |
| Any session BLOCKED | Orange pulsing dot | Attention needed |
| Any session DONE | Green dot (brief) | Work completed |
| No active sessions | Dimmed icon | Idle |

**Implementation**: Tauri 2.0's `tray` module (`tauri::tray::TrayIconBuilder`) supports dynamic icon updates. We swap the `NSImage` for the tray icon on each state change. The pulsing effect for BLOCKED is achieved by alternating between two icon variants on a 500ms timer in the Rust backend.

**Menu bar dropdown:**
- List of active sessions (project name + status badge)
- Click a session to open the full dashboard window
- "Open Dashboard" button
- "Settings" (configure notification preferences)
- "Quit"

### 3.2 Dashboard Window (On Demand)

The main dashboard window opens on click from the menu bar or via a global keyboard shortcut. It uses a **VS Code-style tabbed layout** (see Section 7.2):
- **Tab bar** across the top -- each tab groups related sessions with aggregated status indicators
- **Split panes** within each tab -- individual session panes shown side-by-side (resizable)
- Each pane shows: project name, status (color-coded), last activity, time in current state
- Orange-bordered panes for BLOCKED sessions, green flash for recently DONE sessions

The window can be:
- A standard macOS window (appears in Dock when open)
- Or configured as `LSUIElement` (no Dock icon, menu bar only) -- this is the default for a background monitor

**Recommendation**: Default to `LSUIElement = true` (no Dock icon). The menu bar is sufficient for quick access. The dashboard window opens from the menu bar.

### 3.3 Dock Bounce (Critical Notification)

When a session transitions to BLOCKED, the app calls:
```rust
// Rust (Tauri backend) using objc2
NSApplication::sharedApplication().requestUserAttention(NSRequestUserAttentionType::CriticalRequest);
```

This causes the **Dock icon to bounce** (if the app has a Dock icon) or, more importantly for a menu bar app, we trigger a native notification that brings the icon to attention.

**Note**: Since we default to `LSUIElement` (no Dock icon), the bounce is only relevant if the user opts into Dock visibility. The primary attention mechanism is the native notification + menu bar icon change.

---

## 4. State Detection Architecture

### 4.1 Hook-Based Detection (Primary)

The detection mechanism is identical across all platforms. Claude Code hooks fire shell commands with JSON on stdin. The flow:

```
Claude Code Hook Event
  |
  v
Node.js script reads JSON from stdin
  |
  v
Enriches with timestamp + platform
  |
  v
HTTP POST to http://localhost:19832/api/hook-event
  |
  v
Tauri backend (Rust HTTP server) processes event
  |
  v
Updates session state machine
  |
  v
WebSocket broadcast to React frontend
  |
  v
Frontend updates UI + Tauri triggers native macOS notification
```

### 4.2 Hook Configuration (Installed by CLI)

Added to `~/.claude/settings.json` (merged with existing settings):

```json
{
  "hooks": {
    "Notification": [
      {
        "matcher": "permission_prompt|idle_prompt|elicitation_dialog",
        "hooks": [
          {
            "type": "command",
            "command": "node ~/.claude-dashboard/notify.js",
            "async": true
          }
        ]
      }
    ],
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node ~/.claude-dashboard/notify.js",
            "async": true
          }
        ]
      }
    ],
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node ~/.claude-dashboard/notify.js",
            "async": true
          }
        ]
      }
    ],
    "SessionEnd": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "node ~/.claude-dashboard/notify.js",
            "async": true
          }
        ]
      }
    ]
  }
}
```

### 4.3 Hook Script (`~/.claude-dashboard/notify.js`)

Cross-platform Node.js script. On macOS, the same script as Linux/Windows:

```javascript
#!/usr/bin/env node
const http = require('http');

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => input += chunk);
process.stdin.on('end', () => {
  try {
    const event = JSON.parse(input);
    const enriched = {
      event_type: event.hook_event_name.toLowerCase(),
      session_id: event.session_id,
      cwd: event.cwd,
      timestamp: new Date().toISOString(),
      notification_type: event.notification_type || null,
      message: event.message || event.title || null,
      transcript_path: event.transcript_path || null,
      platform: process.platform
    };

    const data = JSON.stringify(enriched);
    const req = http.request({
      hostname: '127.0.0.1',
      port: 19832,
      path: '/api/hook-event',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
      timeout: 2000
    });
    req.on('error', () => {}); // Silently fail if dashboard not running
    req.write(data);
    req.end();
  } catch (e) {
    // Silently fail -- never block Claude
    process.exit(0);
  }
});
```

Key properties:
- **Silent failure**: If the dashboard is not running, the POST fails silently. Exit code is always 0.
- **Timeout**: 2-second HTTP timeout so the script never hangs.
- **No dependencies**: Uses only Node.js built-in `http` module.
- **Cross-platform**: `process.platform` returns `'darwin'` on macOS.

### 4.4 State Machine

The Rust backend maintains a state machine per session, inspired by `claude-code-ui`'s XState approach:

```
States: UNKNOWN -> WORKING -> BLOCKED -> DONE -> ENDED
                     ^          |
                     |          |
                     +----------+
                   (new hook event)

Transitions:
  SessionStart        -> WORKING
  Notification(blocked) -> BLOCKED (orange)
  Stop                -> DONE (green)
  SessionEnd          -> ENDED (removed/greyed)
  PreToolUse          -> WORKING (heartbeat)
  No events for 5min  -> STALE (warning)
```

States are stored in a `HashMap<String, SessionState>` keyed by `session_id`. The state machine is implemented in Rust with `enum` + pattern matching.

---

## 5. Notification Delivery (macOS-Specific)

### 5.1 Native Notifications via UNUserNotificationCenter

**Primary notification method**. Tauri 2.0's `tauri-plugin-notification` wraps macOS's `UNUserNotificationCenter` (the modern notification API, replacing the deprecated `NSUserNotificationCenter`).

```rust
// In Tauri command handler
use tauri_plugin_notification::NotificationExt;

fn notify_blocked(app: &tauri::AppHandle, session: &SessionInfo) {
    app.notification()
        .builder()
        .title("Claude Code - Attention Needed")
        .body(format!("{}: {}", session.project_name, session.message))
        .sound("default")
        .action_type_id("OPEN_DASHBOARD")
        .show()
        .unwrap();
}

fn notify_done(app: &tauri::AppHandle, session: &SessionInfo) {
    app.notification()
        .builder()
        .title("Claude Code - Task Complete")
        .body(format!("{}: Work finished", session.project_name))
        .show()
        .unwrap();
}
```

**Notification behavior on macOS:**
- Appears as a banner in the top-right corner (standard macOS notification)
- Visible even when the dashboard is not focused (P0 requirement met)
- Persists in Notification Center until dismissed
- Clicking the notification opens the dashboard window and highlights the relevant session
- Sound plays on BLOCKED notifications (configurable, `"default"` uses the system alert sound)

**Notification grouping**: Use `thread_identifier` set to the `session_id` so multiple notifications from the same session are grouped in Notification Center.

### 5.2 Menu Bar Icon Flash (Always Visible)

The menu bar icon change is the fastest visual indicator. It updates before the native notification animation even starts:
- BLOCKED: Icon changes to orange variant immediately
- DONE: Icon changes to green variant for 5 seconds, then reverts

### 5.3 Sound Alerts (Optional, P2)

macOS has built-in system sounds at `/System/Library/Sounds/`:
- `Funk.aiff` -- good for "attention needed" (BLOCKED)
- `Glass.aiff` -- good for "done" (DONE)
- `Ping.aiff` -- subtle alternative

The `tauri-plugin-notification` handles sound via the `.sound("default")` method. For custom sounds, we can use the Rust `rodio` crate or shell out to `afplay`.

### 5.4 Fallback: osascript

If `tauri-plugin-notification` has issues (rare), we can fall back to:
```bash
osascript -e 'display notification "Permission needed in project-x" with title "Claude Dashboard" sound name "Funk"'
```
This is built into macOS and requires no additional dependencies.

---

## 6. Backend Architecture (Rust / Tauri)

### 6.1 HTTP Server for Hook Events

The Tauri backend runs a lightweight HTTP server on port 19832 using `axum` (Rust async web framework, already in the Tauri ecosystem):

```rust
use axum::{routing::post, Json, Router};

async fn handle_hook_event(Json(event): Json<HookEvent>) -> StatusCode {
    // Update state machine
    SESSION_MANAGER.update(event).await;
    // Broadcast to connected WebSocket clients
    WS_BROADCASTER.send(event).await;
    // Trigger native notification if state changed to BLOCKED or DONE
    if event.triggers_notification() {
        NOTIFICATION_MANAGER.notify(event).await;
    }
    StatusCode::OK
}

let app = Router::new().route("/api/hook-event", post(handle_hook_event));
axum::Server::bind(&"127.0.0.1:19832".parse().unwrap())
    .serve(app.into_make_service())
    .await;
```

### 6.2 WebSocket Server for Frontend

The same `axum` server hosts a WebSocket endpoint at `ws://localhost:19832/ws` for the React frontend:

- On connect: sends full current state (all sessions)
- On hook event: broadcasts state diff to all connected clients
- Heartbeat: ping/pong every 30 seconds

### 6.3 Session Manager

```rust
struct SessionManager {
    sessions: RwLock<HashMap<String, Session>>,
}

struct Session {
    session_id: String,
    cwd: String,
    status: SessionStatus,
    last_event_time: Instant,
    last_message: Option<String>,
    notification_type: Option<String>,
    tab_id: Option<String>, // Which tab this session belongs to (frontend manages assignment)
}

enum SessionStatus {
    Working,
    Blocked { reason: BlockReason },
    Done,
    Ended,
    Stale,
}

enum BlockReason {
    PermissionPrompt,
    IdlePrompt,
    ElicitationDialog,
    Unknown,
}
```

**Note on tab management**: Tab grouping (L1-L5) is primarily a frontend concern. The backend stores a `tab_id` on each session for persistence, but the tab structure (names, layout, ordering) is managed by the frontend's Zustand store and persisted to `~/.claude-dashboard/layout.json`.

### 6.4 Stale Session Detection

A background task runs every 60 seconds checking for sessions with no events for 5+ minutes. These are marked `Stale` (displayed with a warning icon in the UI). This handles the edge case of Claude crashing without sending `SessionEnd`.

### 6.5 Process Scan Fallback (P1)

On macOS, we discover running Claude Code sessions via:
```bash
pgrep -fl "claude"
```

Or more precisely, by scanning for `node` processes with Claude Code in their command line:
```bash
ps aux | grep "[c]laude"
```

The Rust backend uses `sysinfo` crate for cross-platform process enumeration. This runs on dashboard startup and periodically (every 30 seconds) to discover sessions that started before hooks were installed.

---

## 7. Frontend Architecture (Shared React)

### 7.1 Technology Stack

- **React 18+** with TypeScript
- **Vite** for bundling (fast, Tauri-native integration)
- **TailwindCSS** for styling (consistent across platforms)
- **Zustand** for state management (lightweight, no boilerplate)
- **WebSocket** client for real-time updates from the Rust backend
- **react-resizable-panels** for split pane support (lightweight, well-maintained)
- **@dnd-kit/core** for drag-and-drop session reordering between tabs (P2)

### 7.2 VS Code-Style Tabbed Layout (Requirements L1-L7)

The UI follows the VS Code integrated terminal model: **tabs across the top**, each containing **split panes** of session cards.

```
+----------------------------------------------------------------------+
| [Tab: Frontend Work (!) ] [Tab: Backend API] [Tab: Data Pipeline (+)] | [+]
+----------------------------------------------------------------------+
| +---------------------------+  +---------------------------+         |
| | Session: my-app           |  | Session: api-server       |         |
| | Status: BLOCKED (orange)  |  | Status: WORKING (blue)    |         |
| | "Permission: Bash cmd"    |  | "Running tests..."        |         |
| | Blocked for 1m 23s        |  | Working for 5m 12s        |         |
| +---------------------------+  +---------------------------+         |
|                                                                      |
| +---------------------------+                                        |
| | Session: docs-site        |                                        |
| | Status: DONE (green)      |                                        |
| | Completed 30s ago         |                                        |
| +---------------------------+                                        |
+----------------------------------------------------------------------+
```

**Tab behavior:**
- Each tab is a named group of related sessions (e.g., "frontend work", "backend API")
- Tab header shows an aggregated status indicator:
  - Orange dot if ANY child session is BLOCKED
  - Green dot if ALL child sessions are DONE
  - Blue dot if any session is WORKING (and none BLOCKED)
- Users can create, rename, and close tabs (L4, P1)
- "+" button creates a new empty tab
- New sessions are auto-added to the currently active tab

**Split panes within a tab:**
- Sessions within a tab are displayed as resizable split panes (L2, L6)
- Support both vertical and horizontal splits
- Single-click on a pane to focus/expand it; double-click to maximize (L7, P1)
- Implemented with `react-resizable-panels` -- handles resize handles, min/max sizes, and nested splits

**Drag and drop (L5, P2):**
- Sessions can be dragged between tabs to reorganize groupings
- Implemented with `@dnd-kit/core` for accessible, performant drag-and-drop
- Visual feedback: drop target tab highlights when dragging over it

### 7.3 Component Structure

```
src/
  components/
    layout/
      TabBar.tsx            # Tab strip with status indicators (L1, L3)
      Tab.tsx               # Individual tab header with aggregated status
      SplitPaneContainer.tsx # Resizable split pane layout within a tab (L2, L6)
    session/
      SessionPane.tsx       # Individual session display within a split pane
      StatusBadge.tsx       # Color-coded status indicator
      SessionHeader.tsx     # Project name + status + timing
    notification/
      NotificationBanner.tsx # In-app notification overlay
    DragOverlay.tsx         # Drag preview when moving sessions between tabs (L5)
  hooks/
    useWebSocket.ts         # WebSocket connection + auto-reconnect
    useSessions.ts          # Zustand store for session state
    useTabs.ts              # Zustand store for tab/layout state (persisted)
    useLayout.ts            # Split pane layout management
  App.tsx                   # Main layout (TabBar + active tab content)
  main.tsx                  # Entry point
```

### 7.4 Session Pane Design

Each session pane shows:
- **Project name** (derived from `cwd` -- last directory component)
- **Status badge**: WORKING (blue), BLOCKED (orange, pulsing), DONE (green), STALE (grey)
- **Status message**: "Permission needed: Bash command" or "Task complete"
- **Time in state**: "Blocked for 2m 30s"
- **Session uptime**: "Running for 45m"

**Visual effects:**
- BLOCKED panes have an orange pulsing border (CSS animation)
- DONE panes flash green briefly (1.5s animation)
- Within a tab, BLOCKED sessions are visually prominent but maintain their spatial position (split panes keep their layout position for spatial memory)

### 7.5 Tab State Persistence

Tab configuration (names, session assignments, split layout) is persisted to `~/.claude-dashboard/layout.json` so the user's arrangement survives app restarts. The Zustand store uses `zustand/middleware` with a persistence adapter that writes to the Tauri filesystem via `tauri-plugin-fs`.

### 7.6 Color Scheme

Designed for quick visual scanning:
- BLOCKED: `#F97316` (Tailwind orange-500) -- pulsing border + background tint
- DONE: `#22C55E` (Tailwind green-500) -- brief flash
- WORKING: `#3B82F6` (Tailwind blue-500) -- subtle indicator
- STALE: `#6B7280` (Tailwind gray-500) -- muted

---

## 8. Installation & Setup

### 8.1 Distribution

The macOS app is distributed as:
1. **DMG** (primary): Standard macOS disk image. User drags `Claude Dashboard.app` to `/Applications`.
2. **Homebrew cask** (future): `brew install --cask claude-dashboard`

The DMG includes a post-install step (first-launch setup) that:
1. Installs the hook script to `~/.claude-dashboard/notify.js`
2. Merges hook configuration into `~/.claude/settings.json`
3. Requests notification permission from macOS
4. Optionally adds to Login Items (auto-start)

### 8.2 Settings Merge

The installer reads `~/.claude/settings.json`, deep-merges the hooks configuration, and writes back. Existing settings (like `env`, `statusLine`) are preserved:

```javascript
// Pseudo-code for merge
const existing = JSON.parse(fs.readFileSync(settingsPath));
existing.hooks = existing.hooks || {};
for (const [event, config] of Object.entries(dashboardHooks)) {
  existing.hooks[event] = existing.hooks[event] || [];
  // Check if our hook is already installed
  const alreadyInstalled = existing.hooks[event].some(h =>
    h.hooks?.some(hh => hh.command?.includes('claude-dashboard'))
  );
  if (!alreadyInstalled) {
    existing.hooks[event].push(config);
  }
}
fs.writeFileSync(settingsPath, JSON.stringify(existing, null, 2));
```

### 8.3 Uninstall

The app provides "Uninstall Hooks" in the menu bar dropdown. This:
1. Removes dashboard hook entries from `~/.claude/settings.json`
2. Deletes `~/.claude-dashboard/` directory
3. Does NOT remove the app itself (user handles that by dragging to Trash)

### 8.4 Permissions Required

- **Notifications**: macOS will prompt "Claude Dashboard wants to send notifications" on first run. Required for P0 functionality.
- **No Accessibility permissions needed** (we don't use AppleScript for terminal automation in v1).
- **No sudo/root required**.

---

## 9. macOS-Specific Features

### 9.1 Global Keyboard Shortcut

Register a global hotkey (e.g., `Cmd+Shift+D`) to toggle the dashboard window. Uses Tauri's `global_shortcut` plugin. Configurable in settings.

### 9.2 Focus Follows Notification

When the user clicks a native notification, the dashboard window opens and scrolls to the relevant session card (highlighted). The `UNUserNotificationCenter` delegate handles the click action:

```rust
// When notification action is received
fn handle_notification_action(session_id: &str) {
    // Open dashboard window
    window.show();
    window.set_focus();
    // Send command to frontend to highlight session
    window.emit("highlight-session", session_id);
}
```

### 9.3 Do Not Disturb Awareness

On macOS, notifications respect the system's Focus/Do Not Disturb settings. The menu bar icon still updates (it's not a notification), so the user always has a visual indicator even in DND mode.

### 9.4 Dark Mode Support

The React frontend detects `prefers-color-scheme: dark` and switches themes. Tauri's WebKit view inherits the macOS appearance setting automatically.

### 9.5 Handoff / Deep Link (v2)

In a future version, clicking a notification or session card could use AppleScript to switch to the correct Terminal.app/iTerm2 window and tab where that Claude session is running. This requires:
- Storing the terminal app + window/tab ID in the session metadata
- AppleScript for Terminal.app: `tell application "Terminal" to set frontmost of window id X to true`
- iTerm2 has a dedicated AppleScript dictionary

This is explicitly out of scope for v1 but the architecture supports it.

---

## 10. Cross-Platform Shared Components

These components are identical across macOS, Linux, and Windows:

| Component | Technology | Shared? |
|-----------|-----------|---------|
| Hook script (`notify.js`) | Node.js | 100% shared |
| Event schema (JSON) | N/A | 100% shared |
| HTTP API (`/api/hook-event`) | Rust (axum) | 100% shared |
| WebSocket protocol | Rust (axum) | 100% shared |
| React frontend | React + TS | 100% shared |
| Session state machine | Rust | 100% shared |
| Settings merge logic | Node.js | 95% shared (path differs) |
| Native notifications | Tauri plugin | Plugin abstracts platform |
| Process discovery | Rust (sysinfo) | Library abstracts platform |

**Platform-specific code** (macOS only):
- Menu bar icon with `NSImage` swapping (Tauri tray API abstracts this)
- `NSApplication.requestUserAttention` for dock bounce
- `UNUserNotificationCenter` configuration (handled by Tauri notification plugin)
- Universal Binary build configuration
- DMG packaging

Estimated platform-specific code: **< 5%** of total codebase.

---

## 11. Build & Release

### 11.1 Build Configuration

```toml
# src-tauri/tauri.conf.json (macOS-specific sections)
{
  "bundle": {
    "identifier": "com.claude-dashboard.app",
    "targets": ["dmg", "app"],
    "macOS": {
      "minimumSystemVersion": "13.0",
      "frameworks": [],
      "signingIdentity": null,
      "entitlements": null
    }
  },
  "app": {
    "trayIcon": {
      "iconPath": "icons/tray-default.png",
      "iconAsTemplate": true
    }
  }
}
```

### 11.2 Universal Binary

Build for both architectures:
```bash
# Build for Apple Silicon
cargo build --release --target aarch64-apple-darwin

# Build for Intel
cargo build --release --target x86_64-apple-darwin

# Combine into Universal Binary
lipo -create target/aarch64-apple-darwin/release/claude-dashboard \
     target/x86_64-apple-darwin/release/claude-dashboard \
     -output target/universal/claude-dashboard
```

Tauri CLI handles this via `tauri build --target universal-apple-darwin`.

### 11.3 Code Signing (Future)

For distribution outside the App Store, the app should be:
1. Signed with a Developer ID certificate
2. Notarized with Apple's notary service

Without signing, users see "app from unidentified developer" and must right-click -> Open. For v1 MVP, unsigned is acceptable with documentation. For broader distribution, signing is required.

---

## 12. Performance Budget

| Metric | Target | Notes |
|--------|--------|-------|
| Hook fire to UI update | < 50ms | HTTP POST + WebSocket broadcast |
| Hook fire to native notification | < 200ms | macOS notification delivery has inherent delay |
| App memory (idle, 0 sessions) | < 40 MB | Tauri + WebKit baseline |
| App memory (10 sessions) | < 60 MB | Minimal per-session overhead |
| App CPU (idle) | < 0.1% | No polling; event-driven |
| App binary size | < 15 MB | Tauri + bundled frontend |
| Startup time | < 1 second | Menu bar icon visible quickly |

---

## 13. Risk Assessment

| Risk | Probability | Impact | Mitigation |
|------|------------|--------|------------|
| macOS notification permission denied by user | Medium | High -- no native notifications | Menu bar icon still works; show in-app guidance to enable notifications |
| Tauri's macOS WebKit has rendering differences vs Chrome | Low | Medium -- UI inconsistencies | Test with Safari; use standard CSS; avoid Chrome-specific features |
| Port 19832 conflict with another app | Low | High -- dashboard unreceivable | Auto-detect available port; write port to `~/.claude-dashboard/port` file; hook script reads port from this file |
| `notification_type` field missing in hook events | Medium | Medium -- broad matcher mitigates | Hook script falls back to parsing `message` field; state machine uses heuristics |
| Sessions started before hook installation | High (first install) | Medium -- missed sessions | Process scan fallback on startup; prompt user to restart existing sessions |
| Universal Binary build complexity | Low | Low -- Tauri handles it | Use `tauri build --target universal-apple-darwin` |
| `idle_prompt` fires ~60s after Claude becomes idle (not instant) | Medium | Medium -- BLOCKED notification delayed up to 60s for AskUserQuestion cases | Accept as v1 known limitation (per requirements v1.3). JSONL transcript parsing in Phase 3 could reduce this gap. Menu bar icon updates immediately on other BLOCKED triggers (permission_prompt, elicitation_dialog). |

---

## 14. Implementation Phases

### Phase 1: MVP (P0 requirements)
1. Tauri app scaffold with menu bar icon
2. Rust HTTP server (axum) for hook events
3. Session state machine in Rust
4. WebSocket server for frontend
5. React frontend with **tabbed layout** (L1, L2, L3) and session panes
6. Split pane support within tabs using `react-resizable-panels`
7. Tab-level aggregated status indicators (orange/green/blue)
8. Hook script (`notify.js`) + installer (settings merge)
9. Native macOS notifications via Tauri plugin
10. Menu bar icon state changes (orange/green)

### Phase 2: Polish (P1 requirements)
1. Process scan fallback for session discovery
2. Create, rename, close tabs (L4)
3. Resizable split panes with vertical/horizontal orientation (L6)
4. Single-click focus / double-click maximize on panes (L7)
5. Tab state persistence (`layout.json`)
6. Notification grouping by session
7. Stale session detection
8. Global keyboard shortcut
9. Dark mode
10. Settings UI (notification preferences, sounds)

### Phase 3: Advanced (P2 requirements)
1. Drag-and-drop sessions between tabs (L5)
2. Sound alerts (configurable)
3. Terminal bell support
4. Deep link to terminal window (AppleScript)
5. Session history / analytics

---

## 15. Open Questions

1. **Port allocation**: Should we use a fixed port (19832) or dynamic port with a port file? Fixed is simpler but risks conflicts. Dynamic requires the hook script to read the port file on each invocation (adds ~1ms latency, negligible).

2. **Multiple dashboard instances**: Should we prevent multiple instances? On macOS, `LSMultipleInstancesProhibited = true` in Info.plist prevents this. Recommended.

3. **Auto-update**: Should the app auto-update? Tauri has `tauri-plugin-updater`. Worth adding in Phase 2 but not MVP.

4. **Homebrew distribution**: Worth setting up a Homebrew tap for easier installation? Yes, but after MVP.

---

## 16. Agreed Cross-Platform Decisions

(Pending confirmation from Linux and Windows engineers)

- **Framework**: Tauri 2.0
- **IPC**: HTTP POST to `http://localhost:19832/api/hook-event`
- **Hook script**: Node.js (`~/.claude-dashboard/notify.js`)
- **Event schema**: Standardized JSON (see Section 4.3)
- **Frontend**: React + TypeScript + Vite + TailwindCSS + Zustand
- **WebSocket**: `ws://localhost:19832/ws` for frontend real-time updates
- **State machine**: Rust enum-based, shared across platforms
