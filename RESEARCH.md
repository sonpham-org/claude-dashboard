# Claude Dashboard - Research Findings

## 1. Existing Claude Code Multiplexer/Dashboard Tools

### 1.1 claude-code-monitor (onikan27)
- **URL**: https://github.com/onikan27/claude-code-monitor
- **Tech**: TypeScript, Node.js >= 18
- **Platform**: macOS only (AppleScript for terminal automation)
- **Architecture**: File-based state management, no central API server
- **Detection**: Claude Code hooks in `~/.claude/settings.json` detect session state changes
- **Status indicators**: running, waiting (needs input), done
- **Interfaces**: Terminal TUI + Mobile Web UI (WebSocket-based, QR code access)
- **Key feature**: Remote permission dialog response via direction pad (arrow keys/Enter)
- **Security**: Token-based local auth, Tailscale support for remote access
- **Limitation**: macOS-only due to AppleScript dependency

### 1.2 SafeClaw (ykdojo)
- **URL**: https://github.com/ykdojo/safeclaw
- **Tech**: Docker, Node.js 24, tmux, ttyd (web terminal)
- **Architecture**: One Docker container per Claude Code session, isolated execution
- **Dashboard**: Web UI at localhost:7680 with iframe views of active sessions
- **Features**: Create/start/stop/delete sessions, custom volume mounts, conversation persistence
- **Key insight**: Uses `--dangerously-skip-permissions` safely inside containers
- **Notification**: No dedicated notification system

### 1.3 Agent of Empires (njbrake)
- **URL**: https://github.com/njbrake/agent-of-empires
- **Tech**: Rust (88.6%), tmux, optional Docker sandboxing
- **Architecture**: Each agent session = one tmux session
- **Multi-agent**: Supports Claude Code, OpenCode, Mistral Vibe, Codex CLI, Gemini CLI
- **TUI**: Status indicators (running/waiting/idle), diff view, file editing
- **Notification**: Status detection only, no push notifications

### 1.4 claude-code-ui (KyleAMathews)
- **URL**: https://github.com/KyleAMathews/claude-code-ui
- **Tech**: TypeScript, React, XState, Chokidar, Durable Streams, Radix UI
- **Architecture**: Daemon watches `~/.claude/projects/` for JSONL changes, derives status via XState state machine, publishes to Durable Streams
- **Status detection**: 4 states via XState machine:
  - `idle`: 5+ minutes without activity
  - `working`: Claude actively processing
  - `waiting_for_approval`: Tool use pending user approval (via PermissionRequest hook)
  - `waiting_for_input`: Claude finished, awaiting user response
- **Approval detection**: PermissionRequest hook installed in `~/.claude/settings.json`, with fallback heuristics (5-second timeout)
- **Key insight**: BEST architecture for status detection - combines hooks + JSONL log parsing + state machine

### 1.5 dmux (formkit/justin-schroeder)
- **URL**: https://github.com/justin-schroeder/dmux
- **Tech**: TypeScript, Node.js 18+, tmux 3.0+, git worktrees
- **Architecture**: tmux sessions per project, git worktrees for isolation
- **Features**: AI-generated branch names, auto-commit, smart merging
- **Notification**: None - focused on session multiplexing only

### 1.6 Claude Pilot (HexSleeves)
- **URL**: https://github.com/HexSleeves/claude-pilot
- **Tech**: Go (97.5%), Cobra CLI, Bubble Tea TUI, tmux
- **Architecture**: Sessions backed by tmux, metadata persisted as JSON
- **Notification**: None

### 1.7 CloudCLI / claudecodeui (siteboon)
- **URL**: https://github.com/siteboon/claudecodeui
- **Tech**: React 18, Vite, Express, WebSocket, CodeMirror
- **Architecture**: Frontend <-> Express/WS backend <-> Agent process management
- **Features**: Remote access from any device, responsive/PWA, multi-agent support
- **Key insight**: Spawns and manages agent processes directly from backend

### 1.8 Cross-Platform Status of Existing Tools

| Tool | Linux | macOS | Windows |
|------|-------|-------|---------|
| claude-code-monitor | No | Yes (macOS only) | No |
| SafeClaw | Yes (Docker) | Yes (Docker) | Yes (Docker) |
| Agent of Empires | Yes | Yes | No (needs tmux) |
| claude-code-ui | Yes | Yes | Probably (Node.js) |
| dmux | Yes | Yes | No (needs tmux) |
| Claude Pilot | Yes | Yes | No (needs tmux) |
| CloudCLI | Yes | Yes | Probably (Node.js) |

**Key insight**: NONE of the existing tools provide a native cross-platform notification experience. SafeClaw achieves cross-platform via Docker (not native). The Node.js-based tools (claude-code-ui, CloudCLI) could potentially work on Windows but lack native Windows notification support.

---

## 2. Claude Code Hooks System (Official)

**Source**: https://code.claude.com/docs/en/hooks

### 2.1 Relevant Hook Events for Dashboard

| Event | Use Case | Blocking? |
|-------|----------|-----------|
| `Notification` | Fires when Claude sends notifications | No |
| `Stop` | Fires when Claude finishes responding | Yes (can force continue) |
| `PermissionRequest` | Fires when permission dialog appears | Yes (can auto-allow/deny) |
| `SessionStart` | Fires when session begins/resumes | No |
| `SessionEnd` | Fires when session terminates | No |

### 2.2 Notification Event (PRIMARY for our use case)

Matchers:
- `permission_prompt`: Claude needs user permission
- `idle_prompt`: Claude is waiting for user input
- `auth_success`: Authentication completed
- `elicitation_dialog`: Dialog requiring user input

Input JSON:
```json
{
  "session_id": "abc123",
  "transcript_path": "/path/to/transcript.jsonl",
  "cwd": "/project/path",
  "permission_mode": "default",
  "hook_event_name": "Notification",
  "message": "Claude needs your permission to use Bash",
  "title": "Permission needed",
  "notification_type": "permission_prompt"
}
```

### 2.3 Stop Event

Input JSON includes `stop_hook_active` (boolean) to prevent infinite loops.

### 2.4 Hook Configuration

Hooks go in `~/.claude/settings.json` (all projects) or `.claude/settings.json` (per project):
```json
{
  "hooks": {
    "Notification": [
      {
        "matcher": "permission_prompt|idle_prompt",
        "hooks": [
          {
            "type": "command",
            "command": "/path/to/notify-dashboard.sh",
            "timeout": 5
          }
        ]
      }
    ],
    "Stop": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "/path/to/session-stopped.sh"
          }
        ]
      }
    ]
  }
}
```

### 2.5 Async Hooks
- Set `"async": true` to run hooks in background without blocking Claude
- Output delivered on next conversation turn
- Good for notifications that shouldn't slow Claude down

### 2.6 Key Insight: Hooks Are THE Answer
Claude Code hooks provide the **officially supported, lowest-latency** way to detect state changes. No polling, no log parsing needed. The hook fires immediately when the event occurs. This is the recommended approach for our dashboard.

---

## 3. Detecting When a CLI Program Waits for Input

### 3.1 Using Claude Code Hooks (RECOMMENDED)
- Hooks fire immediately on state changes
- Zero polling overhead
- Provides structured JSON with all context needed
- Works cross-platform

### 3.2 JSONL Transcript Parsing (FALLBACK)
- Claude Code writes session transcripts to `~/.claude/projects/`
- Can be watched with Chokidar (Node.js) or inotify (Linux)
- KyleAMathews' XState approach: parse JSONL entries to derive state machine transitions
- Latency: depends on file watch mechanism (inotify = near-instant on Linux)

### 3.3 Process State Inspection (LOW-LEVEL FALLBACK)
- `/proc/PID/status`: Check if process state is "S" (sleeping/waiting)
- `strace -p PID`: Monitor system calls (high overhead)
- `pstack PID`: Print stack trace to see if blocked on read()
- CPU time monitoring: constant TIME+ in top indicates waiting
- **Not recommended**: Claude Code hooks are far superior

---

## 4. Notification Delivery Systems

### 4.1 Linux Desktop Notifications (notify-send / libnotify)
- `notify-send` sends notifications via D-Bus Desktop Notifications Specification
- Urgency levels: low, normal, critical (critical bypasses timeout)
- Supports icons, categories, actions
- Example: `notify-send -u critical "Claude Code" "Permission needed in session abc123"`
- Requires a running notification daemon (GNOME, KDE, etc.)

### 4.2 Terminal Bell / Urgency Hints
- `\a` (BEL character) triggers terminal bell
- tmux can map visual bell to X11 urgency bit
- Window managers can flash taskbar entry on urgency hint
- Fastest possible notification for terminal users

### 4.3 Sound Alerts
- `paplay /path/to/sound.ogg` (PulseAudio)
- `aplay /path/to/sound.wav` (ALSA)
- Can combine with desktop notifications

### 4.4 Browser Notifications (Web Push API)
- Works when browser tab is open
- Requires HTTPS or localhost
- Can work even when tab is not focused
- Good for web dashboard approach

### 4.5 WebSocket Real-time Updates
- Sub-10ms latency for connected clients
- Full-duplex communication
- Used by claude-code-monitor for mobile web UI
- Best for interactive dashboard

### 4.6 Server-Sent Events (SSE)
- Simpler than WebSocket (one-way, server to client)
- Automatic reconnection built-in
- Works over HTTP/2 with multiplexing
- ~3ms more latency than WebSocket (negligible)
- Better for notification-only use cases

---

## 5. Terminal Multiplexer Notification Approaches

### 5.1 tmux + Claude Code Hooks (Quemy's Architecture)
**Source**: https://quemy.info/2025-08-04-notification-system-tmux-claude.html

Architecture (6 components):
1. Claude Code hooks fire on Stop/Notification events
2. Hook script enriches payload with tmux location (`session:window.pane`)
3. n8n orchestrates webhook routing
4. Gotify provides centralized notification
5. Local webhook triggers terminal-notifier (macOS)
6. Clicking notification navigates to correct tmux pane

Key tmux environment variables:
```bash
export WS_TMUX_LOCATION=$(tmux display-message -p "#{session_name}:#{window_index}.#{pane_index}")
```

Hook enrichment with jq:
```bash
jq --arg tmux_location "$WS_TMUX_LOCATION" \
   '. + {tmux_location: $tmux_location}' | \
curl -X POST -H "Content-Type: application/json" -d @- http://localhost:5678/webhook/claude-notification
```

### 5.2 tmux-notify Plugin
- **URL**: https://github.com/rickstaa/tmux-notify
- Sends desktop notifications when processes in tmux panes finish
- Uses monitor-activity and visual bell

### 5.3 Zellij
- Plugin system with WebAssembly
- Could build custom notification plugin
- More modern than tmux but smaller ecosystem

---

## 6. Web Terminal Emulators

### 6.1 xterm.js
- **URL**: https://xtermjs.org/
- TypeScript terminal emulator for the browser
- Powers VS Code's integrated terminal
- WebSocket for real-time communication
- Supports Unicode, ANSI escape codes, custom keybindings
- Best choice for embedding terminal in web dashboard

### 6.2 ttyd
- **URL**: https://github.com/tsl0922/ttyd
- C-based, built on libwebsockets (very fast)
- Default port 7681
- Supports authentication, TLS
- Used by SafeClaw for containerized terminal access

### 6.3 GoTTY
- **URL**: https://github.com/yudai/gotty
- Go-based, WebSocket communication
- Default port 8080
- Simpler but less maintained than ttyd

---

## 7. Desktop App Frameworks (Native Approach)

### 7.1 Tauri 2.0
- Rust backend, web frontend (any framework)
- App size: often < 10 MB
- Memory: ~30-40 MB idle
- Built-in: notifications, system tray, auto-start, file system access
- Plugins for all common desktop features
- Best choice for lightweight native app

### 7.2 Electron
- Node.js backend, Chromium frontend
- App size: > 100 MB
- Memory: hundreds of MB
- Mature ecosystem, well-documented
- xterm.js integration is trivial (both JS)

---

## 8. Real-time Communication Comparison

| Technology | Latency | Direction | Reconnect | Best For |
|-----------|---------|-----------|-----------|----------|
| WebSocket | ~5ms | Bidirectional | Manual | Interactive terminal + notifications |
| SSE | ~8ms | Server->Client | Automatic | Notification-only feeds |
| Long Polling | ~100ms+ | Client->Server | Manual | Legacy fallback |
| Web Push | ~seconds | Server->Client | N/A | Background notifications |

---

## 9. Recommended Architecture Decisions

### 9.1 State Detection: Claude Code Hooks (Primary)
- Use `Notification` hook with matchers for `permission_prompt` and `idle_prompt`
- Use `Stop` hook to detect when Claude finishes
- Use `SessionStart`/`SessionEnd` for session lifecycle tracking
- **Async hooks** (`"async": true`) to avoid blocking Claude

### 9.2 Communication: HTTP POST (Hook->Server) + WebSocket (Server->Client)
- **Hook -> Server**: HTTP POST to localhost (cross-platform, works on Linux/macOS/Windows)
- **Server -> Browser**: WebSocket for real-time dashboard updates
- **Desktop notifications**: `node-notifier` (cross-platform abstraction) or platform-specific commands
- Terminal bell (`\a`) for tmux/terminal users (Linux/macOS only)

### 9.3 State Management: XState-inspired State Machine
- Track session states: idle, working, waiting_for_approval, waiting_for_input, stopped
- Derive from hook events (primary) + JSONL parsing (fallback)

### 9.4 Web UI: xterm.js + React
- xterm.js for embedded terminal views
- React for dashboard UI
- WebSocket for real-time state sync

### 9.5 Native: Tauri 2.0
- Lightweight (< 10 MB vs Electron's 100+ MB)
- System tray for persistent presence
- Native notifications via Tauri plugin
- Web frontend reuse from Web UI approach

### 9.6 Hook Script Architecture
```
Claude Code Hook Event
  -> Hook script reads JSON from stdin
  -> Enriches with context (tmux location, timestamp)
  -> POSTs to local dashboard server (WebSocket/HTTP)
  -> Dashboard broadcasts to connected clients
  -> Clients show notification (browser/desktop/sound)
```

Estimated end-to-end latency: **< 50ms** from hook fire to notification display.

---

## 10. Key Risks and Considerations

1. **Hook `notification_type` field bug**: Reported issue (Nov 2025) where Notification events for permission prompts may not include `notification_type`. Use `message` content as fallback.
2. **Hooks are snapshots**: Claude Code captures hooks at startup. Changes require session restart.
3. **No AskUserQuestion hook**: Feature request exists (issue #13830) - no hook fires when Claude asks user a question via AskUserQuestion tool.
4. **Plan approval gaps**: Plan approval prompts don't always trigger hooks (issue #19283).
5. **Cross-platform**: macOS has AppleScript for terminal automation; Linux uses D-Bus/notify-send. Need different notification backends per OS.

---

## 11. Prior Art Summary Table

| Tool | Approach | Notification | Platform | Status Detection |
|------|----------|-------------|----------|-----------------|
| claude-code-monitor | Hooks + File state | Mobile Web + TUI | macOS | Hook-based |
| SafeClaw | Docker + ttyd | None | Cross-platform | None |
| Agent of Empires | tmux + TUI | Status only | Linux/macOS | TUI status |
| claude-code-ui | JSONL + XState + Hooks | Kanban board | Cross-platform | State machine |
| dmux | tmux + worktrees | None | Cross-platform | None |
| Claude Pilot | tmux + TUI | None | Cross-platform | None |
| CloudCLI | Express + WebSocket | None | Cross-platform | Process mgmt |
| Quemy's system | Hooks + n8n + Gotify | Native macOS | macOS | Hook-based |

---

## 12. Cross-Platform Research (Added for v1.2 Requirements)

### 12.1 Claude Code on Windows

Claude Code released a **native Windows version** in 2025 (v2.x series). Two installation paths:
- **Native Windows**: Runs directly in PowerShell. Settings at `%USERPROFILE%\.claude\settings.json`.
- **WSL2**: Runs in Linux subsystem. Settings at `~/.claude/settings.json` within WSL.

Hooks work identically on both, but the hook `command` field runs in the host shell:
- Native Windows: Commands run in `cmd.exe` or PowerShell
- WSL2: Commands run in bash
- **Key implication**: Hook scripts must be cross-platform. Using `node /path/to/script.js` works everywhere since Node.js is a Claude Code prerequisite.

### 12.2 Cross-Platform Notification Libraries

#### node-notifier (Node.js) - RECOMMENDED for Node.js-based approaches
- **URL**: https://github.com/mikaelbr/node-notifier
- **npm**: `node-notifier` (9M+ weekly downloads)
- **Platform backends**:
  - macOS: Notification Center (macOS 10.8+)
  - Windows: SnoreToast (Windows 8+), Taskbar Balloons (Windows <8)
  - Linux: notify-osd / libnotify-bin (`notify-send`)
  - Fallback: Growl
- **Key features**:
  - Unified API across platforms: `notifier.notify({ title, message, icon, sound, wait })`
  - Click/timeout event callbacks
  - Sound support (configurable per platform)
  - Action buttons (macOS 10.9+ only)
  - Urgency levels on Linux (`low`, `normal`, `critical`)
  - Notification IDs for Windows (can close by ID)
- **Limitations**:
  - Linux `notify-send` doesn't support `wait` flag (click detection)
  - Windows requires PNG icons < 200KB
  - No action buttons on Linux or Windows

#### notify-rust (Rust) - For Tauri-based approaches
- **URL**: https://crates.io/crates/notify-rust
- **Platform support**: Linux (XDG/D-Bus), macOS, Windows
- Used by `tauri-plugin-notification` as default backend
- **Limitations**: Advanced features are Linux-only; macOS/Windows may need `#[cfg(target_os)]` conditionals
- Better to use `tauri-plugin-notification` which wraps this with Tauri-specific abstractions

#### Tauri Notification Plugin
- **URL**: https://github.com/tauri-apps/tauri-plugin-notification
- Built on `notify-rust` by default
- Cross-platform: Linux, macOS, Windows (also Android/iOS)
- System tray support via separate `tray-icon` feature (renamed from `system-tray` in Tauri 2.0)
- Full native notification experience on each platform

#### Windows-Specific: BurntToast (PowerShell)
- **URL**: https://github.com/Windos/BurntToast
- PowerShell module for Windows 10+ toast notifications
- Rich features: action buttons, images, progress bars, custom sounds
- Can be invoked from Node.js via `child_process.exec('powershell ...')`
- Alternative: `node-powertoast` npm package wraps WinRT API directly

### 12.3 Cross-Platform IPC Comparison

| IPC Method | Linux | macOS | Windows | Latency | Robustness |
|-----------|-------|-------|---------|---------|------------|
| HTTP POST to localhost | Yes | Yes | Yes | ~5-10ms | High (stateless, fail-safe) |
| Unix domain socket | Yes | Yes | No (need named pipes) | ~1-2ms | Medium (connection-oriented) |
| Named pipes | Yes (FIFO) | Yes (FIFO) | Yes (\\.\pipe\) | ~1-2ms | Low (different semantics per OS) |
| File-based (watched dir) | Yes | Yes | Yes | ~10-100ms | Highest (survives restarts) |
| Shared memory | Yes | Yes | Yes | ~0.1ms | Low (complex, overkill) |

**Recommendation: HTTP POST to localhost** is the clear winner for cross-platform:
- Identical behavior on all platforms
- No platform-specific code needed
- Node.js `http.request()` or `fetch()` works everywhere
- Natural timeout handling (connection refused = dashboard not running = silent fail)
- Concurrent-write safe (each request is independent)
- The ~5-10ms overhead is negligible vs the < 50ms budget

### 12.4 Cross-Platform Hook Script Design

The hook command must work on all platforms. Recommended approach:

```json
{
  "type": "command",
  "command": "node \"/path/to/claude-dashboard/hooks/notify.js\"",
  "async": true
}
```

The Node.js script reads JSON from stdin, adds a timestamp, and POSTs to localhost:

```javascript
// notify.js (cross-platform)
const http = require('http');
let input = '';
process.stdin.on('data', d => input += d);
process.stdin.on('end', () => {
  const data = JSON.parse(input);
  const body = JSON.stringify({ ...data, timestamp: Date.now() });
  const req = http.request({
    hostname: '127.0.0.1',
    port: 7890,  // dashboard port
    path: '/api/hook-event',
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    timeout: 2000
  }, () => {});
  req.on('error', () => {}); // silent fail if dashboard not running
  req.write(body);
  req.end();
});
```

This works identically on Linux, macOS, and Windows because:
- Node.js is a Claude Code prerequisite on all platforms
- `http` module is built-in (no npm install needed)
- stdin reading is cross-platform
- HTTP POST to localhost works everywhere
- Error handling silently ignores "connection refused" (dashboard not running)

### 12.5 Cross-Platform Process Discovery

| Method | Linux | macOS | Windows |
|--------|-------|-------|---------|
| `/proc` filesystem | Yes | No | No |
| `ps aux \| grep claude` | Yes | Yes | No |
| `pgrep claude` | Yes | Yes | No |
| `tasklist /FI "IMAGENAME eq claude*"` | No | No | Yes |
| `Get-Process claude*` (PowerShell) | No | No | Yes |
| Node.js `child_process` + platform detection | Yes | Yes | Yes |
| `find-process` npm package | Yes | Yes | Yes |

**Recommendation**: Use the `find-process` npm package (or similar) for cross-platform process discovery. Falls back to platform-specific commands internally.

### 12.6 Cross-Platform File Watching

| Library | Language | Linux | macOS | Windows | Mechanism |
|---------|----------|-------|-------|---------|-----------|
| Chokidar | Node.js | Yes (inotify) | Yes (FSEvents) | Yes (ReadDirectoryChangesW) | Abstracted |
| `notify` crate | Rust | Yes (inotify) | Yes (FSEvents/kqueue) | Yes (ReadDirectoryChangesW) | Abstracted |
| `fs.watch` (Node.js built-in) | Node.js | Yes | Yes | Yes | Platform-native but less reliable |

**Recommendation**: Chokidar for Node.js, `notify` crate for Rust/Tauri.

### 12.7 Tauri 2.0 Cross-Platform Details

- **Builds for**: Linux, macOS, Windows (also Android, iOS)
- **Single codebase**: Rust backend + web frontend (any JS framework)
- **System tray**: `tray-icon` feature flag, cross-platform
- **Notifications**: `tauri-plugin-notification` (backed by `notify-rust`)
- **Auto-start**: `tauri-plugin-autostart`
- **File system**: `tauri-plugin-fs`
- **Build system**: `tauri build` produces platform-native installers:
  - Linux: `.deb`, `.AppImage`, `.rpm`
  - macOS: `.dmg`, `.app`
  - Windows: `.msi`, `.exe` (NSIS)
- **CI/CD**: GitHub Actions can build for all 3 platforms
- **App size**: Typically < 10 MB (vs Electron > 100 MB)
- **Memory**: ~30-40 MB idle

---

## 13. Updated Recommendations (Cross-Platform)

### 13.1 Hook Command: Node.js Script
Use `node /path/to/notify.js` as the hook command. Node.js is already required by Claude Code on all platforms, so this adds no new dependencies.

### 13.2 IPC: HTTP POST to localhost
HTTP POST is the only IPC method that works identically on all three platforms with zero platform-specific code.

### 13.3 Web UI Approach: Strong Cross-Platform Advantage
The Web UI approach is inherently cross-platform for the frontend (browser). Only the backend server and hook scripts need cross-platform support, which is straightforward with Node.js.

### 13.4 Native Approach: Tauri 2.0 Over Electron
Tauri 2.0 builds for all platforms from a single codebase with dramatically lower resource usage. The `tauri-plugin-notification` and `tray-icon` features cover the notification requirements. The web frontend can be shared with the Web UI approach.

### 13.5 Notifications: node-notifier (Node.js) or tauri-plugin-notification (Tauri)
Both provide cross-platform notification abstractions. `node-notifier` is the safer choice for Node.js-only setups. `tauri-plugin-notification` is tightly integrated with Tauri.

---

## 14. VS Code-Style Tabbed/Split-Pane Layout Research (Added for v1.3 Requirements)

### 14.1 Layout Libraries for React (Web UI Approach)

#### Dockview - RECOMMENDED for full IDE-style layout
- **URL**: https://dockview.dev/ | https://github.com/mathuo/dockview
- **Zero dependencies**, supports React and vanilla TypeScript
- **Directly inspired by VS Code** - core resizable panelling based on VS Code's splitview and gridview code
- **Features**:
  - Tabs with drag-and-drop reordering
  - Split views (horizontal/vertical)
  - Grid views
  - Collapsible panes
  - Floating/popout groups (detachable windows)
  - Serializable layouts (persist/restore user arrangements)
  - Custom tab rendering (can add status indicators, colored badges)
  - Extensive programmatic API
- **Why best for our use case**: Combines tabs + split panes + drag-and-drop in a single library. Custom tab headers allow embedding status aggregation (orange/green badges). Serialization means user layout persists across sessions.

#### Allotment - Best for simple split views only
- **URL**: https://github.com/johnwalley/allotment
- **Derived directly from VS Code's split view codebase**
- 1.2k stars, actively maintained (798 commits)
- **Features**:
  - Resizable horizontal/vertical split views
  - Min/max pane sizes, snap-to-zero collapse
  - Nested Allotment for complex layouts
  - Proportional resizing
  - Touch device support (20px feedback area)
  - Programmatic control via refs
- **Limitation**: No built-in tab system. Would need a separate tab library (e.g., Radix Tabs, headlessui). This adds integration complexity.

#### react-resizable-panels (by bvaughn)
- **URL**: https://github.com/bvaughn/react-resizable-panels
- Well-maintained, used by shadcn/ui "Resizable" component
- Good split pane support, keyboard navigation
- **Limitation**: No tabs or docking. Split panes only.

### 14.2 Comparison for Dashboard Use Case

| Feature | Dockview | Allotment | react-resizable-panels |
|---------|----------|-----------|----------------------|
| Split panes | Yes | Yes | Yes |
| Tabs | Yes (built-in) | No | No |
| Drag-and-drop tabs | Yes | No | No |
| Tab groups (VS Code style) | Yes | No | No |
| Custom tab rendering | Yes | N/A | N/A |
| Floating panels | Yes | No | No |
| Layout serialization | Yes | No | No |
| Nested layouts | Yes | Yes | Yes |
| Zero dependencies | Yes | No (react peer) | No (react peer) |
| VS Code inspired | Yes | Yes | No |

**Recommendation**: **Dockview** is the clear winner for the VS Code-style tabbed terminal layout requirement. It provides tabs, split panes, drag-and-drop, custom tab rendering, and layout serialization in a single zero-dependency package. The other libraries only provide split panes and would need additional tab/docking libraries bolted on.

### 14.3 xterm.js Multi-Terminal Considerations

When embedding multiple xterm.js terminals in split panes:
- **WebGL context limit**: Browsers limit active WebGL contexts per page (typically 8-16). With 10+ terminals, this becomes a problem.
- **Mitigation**: xterm.js has a canvas renderer and DOM renderer as alternatives to WebGL. For dashboards with many terminals, use canvas renderer or only render WebGL for the focused terminal.
- **React wrappers**: `react-xtermjs` (by Qovery) and `@pablo-lion/xterm-react` provide hooks-based React components for xterm.js.
- **Performance**: Each xterm.js instance has its own rendering loop. With 10+ instances, consider virtualizing off-screen terminals (don't render terminals in inactive tabs).

### 14.4 Layout for Tauri/Native Approach

Since Tauri uses a web frontend, all the same React layout libraries work:
- **Dockview** works in Tauri's webview
- Tauri 2.0 has experimental multi-webview support (multiple webviews in one window), but for this use case, a single webview with Dockview is simpler and more reliable
- The same React + Dockview frontend can be shared between the Web UI and Tauri approaches

### 14.5 Tab Status Aggregation Implementation

Requirement L3 (tab shows ORANGE if ANY child session is BLOCKED, GREEN if all DONE) maps naturally to Dockview's custom tab rendering:
- Dockview allows custom React components for tab headers
- Each tab header component can subscribe to its child sessions' states
- Derive aggregated status: `BLOCKED` if any child is BLOCKED, `DONE` if all children are DONE, `WORKING` otherwise
- Render a colored dot/badge in the custom tab header
- This requires no layout library modification, just custom components

### 14.6 Layout Persistence

Dockview's serialization API (`toJSON()` / `fromJSON()`) allows:
- Save user's tab arrangement to localStorage or a config file
- Restore on dashboard restart
- This satisfies the implicit UX requirement that users don't lose their layout between sessions
