# Claude Dashboard

A real-time monitoring dashboard for multiple Claude Code CLI sessions. See which sessions are working, which are blocked waiting for permission, and which are done -- all from a single browser tab.

```
+---------------------------------------------------------+
| Claude Dashboard                          5 sessions    |
|---------------------------------------------------------|
| All Sessions  | frontend  | backend  |             [+] |
|---------------------------------------------------------|
|                          |                              |
|  BLOCKED                 |  WORKING                     |
|  ~/proj/api              |  ~/proj/frontend              |
|  Permission: Bash        |  Editing App.tsx              |
|  3s ago                  |  12m ago                      |
|                          |                              |
+---------------------------------------------------------+
```

## Problem

When running multiple Claude Code sessions simultaneously, permission prompts block progress until answered. But you miss them because you're focused on another terminal. Sessions sit idle. Time is wasted.

Claude Dashboard solves this by monitoring all sessions and sending instant notifications when any session needs your attention.

## Features

- **Multi-session monitoring** -- See all running Claude Code sessions in one view
- **VS Code-style tabbed layout** -- Group related sessions into tabs with resizable split panes
- **Instant notifications** -- Orange flash when a session is BLOCKED, green when DONE
- **Desktop notifications** -- Get notified even when the dashboard is not focused (via `notify-send` on Linux, `osascript` on macOS, toast on Windows)
- **Browser notifications** -- Notification API alerts with `requireInteraction` for persistent visibility
- **Tab-level status** -- Each tab shows an aggregated status dot (blocked > working > done > idle)
- **Stale detection** -- Sessions with no activity for 5 minutes are marked stale
- **Zero config** -- One install command sets up everything. No manual hook configuration needed

## How It Works

Claude Dashboard uses [Claude Code's hooks system](https://docs.anthropic.com/en/docs/claude-code/hooks) to receive real-time events from all running sessions:

1. **Install** -- The installer merges hook entries into `~/.claude/settings.json` (preserving your existing settings)
2. **Hooks fire** -- When Claude Code hits a permission prompt, finishes a task, or starts/ends a session, an async hook sends a JSON event to the dashboard server via HTTP POST
3. **Server updates** -- The Node.js server maintains a state machine per session and broadcasts updates over WebSocket
4. **Dashboard renders** -- The React frontend shows session status with color-coded panes and CSS animations
5. **Notifications fire** -- Desktop and browser notifications alert you even when the dashboard tab is not focused

## Requirements

- **Node.js 18+** (Claude Code requires Node.js, so you likely already have it)
- **Claude Code** installed and working
- A modern browser (Chrome, Firefox, Safari, Edge)

### Platform Support

| Platform | Status | Notes |
|----------|--------|-------|
| Linux (Ubuntu 24.04+) | Supported | Primary dev platform. Desktop notifications via `notify-send` |
| macOS (13+ Ventura) | Supported | Notifications via `terminal-notifier` or `osascript` |
| Windows (10/11) | Supported | Notifications via toast. Claude Code runs via WSL2 or native |

## Quick Start

```bash
# Install the package
npm install -g claude-dashboard

# Set up hooks in ~/.claude/settings.json
claude-dashboard install

# Start the dashboard server
claude-dashboard start
```

Then open http://localhost:19832 in your browser.

Any Claude Code sessions started **after** hook installation will appear automatically. Restart existing sessions for hooks to take effect.

## Installation

### Option 1: Global npm install (recommended)

```bash
npm install -g claude-dashboard
claude-dashboard install
```

### Option 2: npx (no install)

```bash
npx claude-dashboard install
npx claude-dashboard start
```

### Option 3: Clone and run locally

```bash
git clone https://github.com/anthropics/claude-dashboard.git
cd claude-dashboard
npm install
npm run install-hooks
npm start
```

### What the installer does

1. Copies the hook notification script to `~/.claude-dashboard/notify.mjs`
2. Reads your existing `~/.claude/settings.json`
3. Merges dashboard hook entries for `Notification`, `Stop`, `SessionStart`, and `SessionEnd` events
4. Writes the updated settings back (all existing settings are preserved)

All hooks are `async: true` so they never block Claude Code's operation.

## Usage

### CLI Commands

```
claude-dashboard [command]

Commands:
  start       Start the dashboard server (default)
  install     Install Claude Code hooks into ~/.claude/settings.json
  uninstall   Remove Claude Code hooks from ~/.claude/settings.json
  status      Show current session states in the terminal
  help        Show help message

Environment:
  CLAUDE_DASHBOARD_PORT  Server port (default: 19832)
```

### Dashboard UI

The dashboard provides a VS Code-style tabbed layout:

- **Tab bar** -- Group sessions into named tabs. Click [+] to add a tab. Click the [x] to close one. The "All Sessions" tab always shows every session.
- **Split panes** -- Sessions within a tab are shown side-by-side in resizable split panes. Drag the gutter between panes to resize.
- **Status indicators** -- Each session pane shows a color-coded status badge:
  - **WORKING** (blue) -- Claude is actively processing
  - **BLOCKED** (orange, pulsing) -- Waiting for permission or user input
  - **DONE** (green) -- Task complete
  - **STALE** (grey) -- No activity for 5+ minutes
  - **ENDED** (dim) -- Session terminated
- **Tab dots** -- Each tab shows an aggregated status: orange if any child is blocked, blue if any is working, green if all are done

### Session States

| State | Trigger | Color | Notification |
|-------|---------|-------|--------------|
| WORKING | `SessionStart`, `PreToolUse` hooks | Blue | None |
| BLOCKED | `Notification` hook (permission_prompt, idle_prompt, elicitation_dialog) | Orange (pulsing) | Desktop + Browser notification |
| DONE | `Stop` hook | Green (glow) | Desktop + Browser notification |
| STALE | No events for 5 minutes | Grey | None |
| ENDED | `SessionEnd` hook | Dim | None |

## Configuration

### Port

The default port is **19832**. Change it with:

```bash
CLAUDE_DASHBOARD_PORT=8080 claude-dashboard start
```

The hook script also respects this variable, or you can set a persistent override in `~/.claude-dashboard/config.json`:

```json
{
  "port": 8080
}
```

### Hook Events

The dashboard listens for these Claude Code hook events:

| Hook Event | Matcher | Purpose |
|-----------|---------|---------|
| `Notification` | `permission_prompt\|idle_prompt\|elicitation_dialog` | Detect BLOCKED state |
| `Stop` | (none) | Detect DONE state |
| `SessionStart` | (none) | Detect new sessions |
| `SessionEnd` | (none) | Detect ended sessions |

## Architecture

```
+-------------------+    +---------------------+    +-----------------+
| Claude Session 1  |    |                     |    |   Browser Tab   |
| Claude Session 2  |--->|  Dashboard Server   |--->|  React Frontend |
| Claude Session N  |    |  (Node.js :19832)   |    |  (WebSocket)    |
+-------------------+    |                     |    +-----------------+
     |                   |  POST /hook         |
  hook fires             |  WS broadcast       |    +-----------------+
  node notify.mjs        |  State machine      |--->| node-notifier   |
  HTTP POST              |  Static file server |    | (desktop notif) |
                         +---------------------+    +-----------------+
```

### Tech Stack

| Layer | Technology | Why |
|-------|-----------|-----|
| Backend | Node.js (`node:http` + `ws`) | Zero framework overhead. 3 dependencies total. |
| Frontend | React + TypeScript + Vite | Required for VS Code-style tabbed layout with react-resizable-panels |
| State | Zustand (frontend) + in-memory Map (server) | Lightweight, minimal boilerplate |
| Split panes | react-resizable-panels | Mature library for VS Code-style resizable splits |
| Notifications | node-notifier (server) + Notification API (browser) | Cross-platform desktop notifications |
| IPC (hook -> server) | HTTP POST to localhost | Works identically on Linux, macOS, and Windows |

### Latency

End-to-end from hook fire to browser UI update: **< 50ms** (cross-platform).

| Stage | Time |
|-------|------|
| Hook fires (async, non-blocking) | 0ms |
| Node.js script starts + HTTP POST | ~30ms |
| Server updates state + WS broadcast | < 1ms |
| Browser receives + DOM update + CSS animation | < 2ms |

The acceptance target is < 2 seconds. We deliver **40-100x** better.

## Development

### Prerequisites

- Node.js 18+
- npm

### Setup

```bash
git clone https://github.com/anthropics/claude-dashboard.git
cd claude-dashboard
npm install
```

### Development mode

Run the Vite dev server (hot reload) and the backend server simultaneously:

```bash
# Terminal 1: Start the backend server
node src/server.js

# Terminal 2: Start the Vite dev server with proxy
npm run dev
```

The Vite dev server (default port 5173) proxies `/hook`, `/api/*`, and `/ws` to the backend on port 19832.

### Build

```bash
npm run build
```

This compiles the React frontend to `dist/` via Vite. The production server serves these static files directly.

### Test

```bash
npm test
```

### Simulate a hook event (manual testing)

```bash
curl -X POST http://localhost:19832/hook \
  -H 'Content-Type: application/json' \
  -d '{
    "event": "notification",
    "session_id": "test-123",
    "cwd": "/home/user/my-project",
    "notification_type": "permission_prompt",
    "message": "Permission needed: Bash",
    "timestamp": "'$(date -u +%Y-%m-%dT%H:%M:%SZ)'"
  }'
```

### Project Structure

```
claude-dashboard/
  bin/
    cli.mjs                    # CLI entry point
  src/
    server.js                  # HTTP + WebSocket server
    installer.js               # Hook installer/uninstaller
    notify.mjs                 # Hook notification script (copied to ~/.claude-dashboard/)
    cli.js                     # CLI command dispatcher
    frontend/
      index.html               # HTML entry point
      main.tsx                 # React entry point
      App.tsx                  # Root component
      types.ts                 # TypeScript types
      styles.css               # All styles + animations
      hooks/
        useWebSocket.ts        # WebSocket connection with auto-reconnect
        useSessions.ts         # Session state store (Zustand)
        useTabs.ts             # Tab state store (Zustand)
        useNotifications.ts    # Browser notification logic
      components/
        layout/
          TabBar.tsx           # Tab bar with status dots
          SplitPaneContainer.tsx  # Resizable split pane layout
        session/
          SessionPane.tsx      # Individual session display
          StatusBadge.tsx      # Status badge component
  package.json
  tsconfig.json
  vite.config.ts
```

## Troubleshooting

### Hooks not firing

- **Sessions started before installation** don't have hooks. Restart them.
- Verify hooks are in your settings: `cat ~/.claude/settings.json | grep claude-dashboard`
- Check that the notify script exists: `ls ~/.claude-dashboard/notify.mjs`
- Test the hook script manually: `echo '{"hook_event_name":"sessionstart","session_id":"test"}' | node ~/.claude-dashboard/notify.mjs`

### Dashboard not receiving events

- Verify the server is running: `curl http://localhost:19832/api/sessions`
- Check the port: `CLAUDE_DASHBOARD_PORT=19832 claude-dashboard start`
- Ensure nothing else is using port 19832: `lsof -i :19832` (Linux/macOS) or `netstat -ano | findstr 19832` (Windows)

### Desktop notifications not appearing

- **Linux**: Ensure `notify-send` is installed (`sudo apt install libnotify-bin`) and a notification daemon is running (GNOME, KDE, etc.)
- **macOS**: Notifications may need to be allowed in System Preferences > Notifications
- **Windows**: Toast notifications require the app to be registered. The installer handles this, but if issues persist, check Windows notification settings.

### Browser notifications not appearing

- Allow notifications when prompted on first dashboard load
- Check browser notification permissions for `localhost:19832`
- Some browsers block notifications from non-HTTPS origins in certain configurations

### Port conflicts

Change the port via environment variable:

```bash
CLAUDE_DASHBOARD_PORT=8080 claude-dashboard start
```

Or set it persistently in `~/.claude-dashboard/config.json`:

```json
{
  "port": 8080
}
```

### High memory usage

The dashboard keeps sessions in memory. Very long-running sessions (hours/days) accumulate events. Restart the dashboard server to clear state. Ended sessions are automatically filtered from the view.

## Known Limitations

- **No response from dashboard**: v1 is monitoring-only. You must respond to permission prompts in the original terminal. (v2 planned)
- **60-second delay for AskUserQuestion**: The `idle_prompt` notification fires after ~60s of inactivity, causing a delay for some user-input-needed states
- **Plan approval prompts**: May not always trigger hooks ([issue #19283](https://github.com/anthropics/claude-code/issues/19283))
- **`notification_type` field**: Sometimes missing in hook events. The hook script falls back to parsing the `message` field.
- **No terminal embedding**: v1 shows status only, not conversation content. Terminal embedding planned for v2.

## Uninstalling

```bash
claude-dashboard uninstall
npm uninstall -g claude-dashboard
```

The uninstaller removes dashboard hooks from `~/.claude/settings.json` (preserving all other settings) and cleans up `~/.claude-dashboard/`.

## License

MIT
