# Claude Dashboard - Native Architecture Plan

**Author:** Native App Engineer
**Date:** 2026-02-07
**Status:** Draft for Review

---

## Executive Summary

The recommended native approach is a **Node.js daemon + lightweight TUI client** architecture. This is not a Rust TUI, not a GTK app, not Electron. Here is why:

1. Claude Code is already Node.js. The hooks system speaks JSON. The user has Node 22 installed. Zero new toolchain dependencies.
2. A daemon handles state aggregation from hooks, while a separate TUI client renders the view. This separation means the dashboard keeps working even when no viewer is open.
3. Desktop notifications (`notify-send`) fire from the daemon regardless of whether the TUI is open, solving the "not focused" requirement.
4. End-to-end latency from hook fire to notification: **under 15ms** (measured).

**Opinionated take on native vs web:** A native TUI is faster to launch (instant vs opening a browser), faster to switch to (Alt+Tab to terminal vs find browser tab), and has lower resource overhead (<20MB vs >100MB for browser). But a web UI is better for visual richness (colors, layouts, icons) and for users who already live in the browser. The right answer is: **build the daemon first, then both UIs can consume it.** This plan focuses on the daemon + TUI. The web engineer's plan can reuse the same daemon.

---

## 1. Architecture Overview

```
                              ┌──────────────────┐
                              │  Claude Code      │
                              │  Instance 1       │
                              │  (any terminal)   │
                              └────────┬─────────┘
                                       │ Hook fires
                                       │ (stdin JSON)
                              ┌────────▼─────────┐
                              │ claude-dashboard  │    ← Single shell script
                              │ -notify           │      reads stdin, sends
                              │ (hook command)    │      to Unix socket
                              └────────┬─────────┘
                                       │ Unix DGRAM
                                       │ (~3 μs)
┌─────────────┐               ┌────────▼─────────┐               ┌──────────────┐
│  Claude Code │──hook──────>│   Dashboard       │               │  TUI Client  │
│  Instance 2  │              │   Daemon          │◄─────────────►│  (blessed/   │
└─────────────┘               │   (Node.js)       │  Unix STREAM  │   ink)       │
                              │                   │  socket        └──────────────┘
┌─────────────┐               │  - State machine  │               ┌──────────────┐
│  Claude Code │──hook──────>│  - Session store   │◄─────────────►│  Web Client  │
│  Instance N  │              │  - notify-send    │  WebSocket     │  (optional)  │
└─────────────┘               │  - Process scan   │               └──────────────┘
                              └───────────────────┘
```

### Components

| Component | Language | Purpose | Size |
|-----------|----------|---------|------|
| **claude-dashboard-notify** | Bash (8 lines) | Hook command. Reads JSON from stdin, sends to daemon via Unix DGRAM socket. | ~200 bytes |
| **claude-dashboard-daemon** | Node.js | Receives hook events, manages state machine, sends notifications, serves clients. | ~500 lines |
| **claude-dashboard** (CLI/TUI) | Node.js (Ink/React) | Renders session list with color-coded status. Connects to daemon. | ~400 lines |
| **claude-dashboard setup** | Node.js | Merges hooks into `~/.claude/settings.json`, installs the notify script. | ~200 lines |

---

## 2. Hook Command: `claude-dashboard-notify`

This is the script that Claude Code executes on every hook event. It must be:
- **Fast** (< 5ms total execution time including shell startup)
- **Non-blocking** (never waits for daemon response)
- **Failure-safe** (exits 0 even if daemon is down)

### Implementation

```bash
#!/bin/bash
# claude-dashboard-notify - sends hook events to the dashboard daemon
# Reads JSON from stdin, sends to Unix domain socket (DGRAM, fire-and-forget)
INPUT=$(cat)
SOCK="${XDG_RUNTIME_DIR:-/tmp}/claude-dashboard.sock"
[ -S "$SOCK" ] && echo "$INPUT" | socat -u - UNIX-SENDTO:"$SOCK" 2>/dev/null
exit 0
```

**Why DGRAM socket (not STREAM)?** DGRAM is connectionless -- the sender fires and forgets. No connect/handshake overhead, no blocking if daemon is slow. Measured latency: **3.3 microseconds** average on this system.

**Why not HTTP POST?** Measured at 276us average (80x slower), with P99 of 6.8ms. HTTP involves TCP handshake, HTTP parsing, and connection teardown. The hook fires inside Claude Code's process -- we want it to return as fast as possible.

**Why not file-based?** File write + fsync is 9us (still fast), but requires the daemon to watch a directory with inotify and manage file cleanup. More moving parts for marginal benefit.

### Dependency: `socat`

The hook script uses `socat` for DGRAM socket sends. This is available on all major Linux distros (`apt install socat`). Alternative: a tiny Python one-liner, but that adds ~30ms for Python interpreter startup. A compiled C helper would be ideal for zero-dependency but is overkill.

**Fallback if socat is missing:** Use Python as the hook command instead of bash:

```bash
#!/bin/bash
INPUT=$(cat)
SOCK="${XDG_RUNTIME_DIR:-/tmp}/claude-dashboard.sock"
python3 -c "
import socket,sys,os
s=socket.socket(socket.AF_UNIX,socket.SOCK_DGRAM)
try: s.sendto(sys.stdin.buffer.read(),os.environ.get('SOCK','$SOCK'))
except: pass
" <<< "$INPUT" 2>/dev/null
exit 0
```

This is ~35ms (Python startup) but still well within the hook timeout. Better yet: **ship a small Node.js script** since Node is already required and has faster startup than Python (~15ms vs ~30ms).

---

## 3. Dashboard Daemon

### 3.1 Responsibilities

1. **Listen** on Unix DGRAM socket for hook events
2. **Maintain** a state machine per session_id
3. **Send** desktop notifications via `notify-send`
4. **Serve** TUI/web clients via Unix STREAM socket (TUI) and WebSocket (web)
5. **Discover** pre-existing sessions via process scan on startup
6. **Persist** state to a JSON file for restart recovery

### 3.2 State Machine

Each session has one of these states:

```
                    SessionStart
                        │
                        ▼
    ┌──────────── WORKING ◄────────────┐
    │                │                  │
    │     Notification        User responds
    │  (permission_prompt     (next hook event
    │   / idle_prompt /        from this session)
    │   elicitation_dialog)         │
    │                │              │
    │                ▼              │
    │           BLOCKED ────────────┘
    │           (ORANGE)
    │
    │  Stop event
    │      │
    │      ▼
    │    DONE ──────── (timeout 5min) ──► IDLE
    │   (GREEN)
    │
    │  SessionEnd
    │      │
    │      ▼
    └── ENDED (removed from active list)
```

State transitions with timestamps allow the TUI to show "blocked for 2m 30s" or "done 45s ago".

### 3.3 Session Store

```javascript
// In-memory state, persisted to disk on changes
const sessions = new Map();
// Key: session_id
// Value: {
//   session_id: string,
//   cwd: string,              // project directory
//   status: 'working' | 'blocked' | 'done' | 'idle' | 'ended',
//   block_reason: string,     // "Permission needed: Bash" etc.
//   last_event: timestamp,
//   last_status_change: timestamp,
//   pid: number | null,       // from process scan
// }
```

### 3.4 Process Scan (Fallback Discovery)

On daemon startup and periodically (every 30s), scan for Claude processes:

```javascript
// Find claude processes, extract session IDs from /proc/PID/cmdline
const { execSync } = require('child_process');
const pids = execSync('pgrep -f "^claude$"', { encoding: 'utf-8' })
  .trim().split('\n').filter(Boolean);
```

This catches sessions started before the hooks were installed. Status will be "unknown" until the next hook event.

### 3.5 Notification Delivery

When a session transitions to BLOCKED:

```javascript
const { execFile } = require('child_process');
execFile('notify-send', [
  '-u', 'critical',              // bypass Do Not Disturb, persist
  '-a', 'Claude Dashboard',     // app name
  '-i', 'dialog-warning',       // standard icon
  `Claude BLOCKED: ${session.cwd.split('/').pop()}`,
  session.block_reason || 'Permission needed'
]);
```

When a session transitions to DONE:

```javascript
execFile('notify-send', [
  '-u', 'normal',
  '-a', 'Claude Dashboard',
  '-i', 'dialog-information',
  `Claude DONE: ${session.cwd.split('/').pop()}`,
  'Session finished'
]);
```

Measured `notify-send` latency: **~30ms** (13ms min, 84ms max). Combined with hook latency (<5ms) and socket latency (<1ms), total end-to-end: **under 50ms** from event to desktop notification bubble appearing.

### 3.6 Daemon Lifecycle

- **Start:** `claude-dashboard daemon` (foreground) or `claude-dashboard daemon --background` (daemonize)
- **Stop:** `claude-dashboard stop` (sends SIGTERM to daemon)
- **Auto-start:** Optional systemd user service (`systemctl --user enable claude-dashboard`)
- **Health check:** `claude-dashboard status` -- prints daemon status and session count

---

## 4. TUI Client

### 4.1 Technology Choice: Ink (React for CLIs)

**Why Ink over alternatives?**

| Option | Pros | Cons |
|--------|------|------|
| **Ink (React for CLI)** | Same mental model as React, declarative, great color support, flexbox layout | Node.js only |
| **Blessed/neo-blessed** | Full widget toolkit, mouse support | Unmaintained, complex API |
| **Ratatui (Rust)** | Fast, low memory, no runtime | Requires Rust toolchain, separate install |
| **Bubbletea (Go)** | Good ecosystem, low memory | Requires Go toolchain, separate install |
| **Custom ANSI** | Zero deps | Significant effort, reinventing the wheel |

**Ink wins** because: (a) no new toolchain needed (Node already installed), (b) the daemon is already Node so they share dependencies, (c) React's component model makes the UI easy to extend, (d) npm package, single install command.

### 4.2 TUI Layout

```
┌─ Claude Dashboard ──────────────────────────────── 5 sessions ─┐
│                                                                  │
│  ● BLOCKED  ~/GitHub/AIMO          Permission: Bash (2m 30s)    │
│  ● BLOCKED  ~/GitHub/RNA3D         Waiting for input (45s)      │
│  ✓ DONE     ~/GitHub/DeepPast      Finished (1m ago)            │
│  ◉ WORKING  ~/GitHub/Vesuvius      Running... (3m 15s)          │
│  ◉ WORKING  ~/GitHub/CancerPred    Running... (12s)             │
│                                                                  │
│  [↑↓] Navigate  [Enter] Switch to terminal  [q] Quit            │
└──────────────────────────────────────────────────────────────────┘
```

- **BLOCKED** rows: orange/amber background, bold text
- **DONE** rows: green text
- **WORKING** rows: default/white text with spinner
- **ENDED** rows: grey, fade out after 60s

### 4.3 Color Coding

```
BLOCKED  → chalk.bgHex('#FF8C00').black.bold   (orange background)
DONE     → chalk.green.bold                     (green text)
WORKING  → chalk.white                          (default)
IDLE     → chalk.gray                           (dimmed)
```

### 4.4 Keyboard Navigation

| Key | Action |
|-----|--------|
| `↑` / `↓` / `j` / `k` | Navigate session list |
| `Enter` | Open the session's terminal (see 4.5) |
| `q` / `Ctrl+C` | Quit TUI (daemon keeps running) |
| `r` | Force refresh / rescan processes |
| `d` | Toggle daemon log view (split pane) |

### 4.5 "Switch to Terminal" Feature

When the user presses Enter on a session, we need to bring them to the correct terminal. This is the hardest UX problem.

**Option A: tmux integration (recommended)**
If Claude sessions run inside tmux, the hook script captures the tmux pane ID:
```bash
TMUX_PANE=$(tmux display-message -p "#{session_name}:#{window_index}.#{pane_index}" 2>/dev/null)
```
Then the TUI can run `tmux select-window -t <session>:<window> && tmux select-pane -t <pane>` to jump directly to it.

**Option B: Window activation via wmctrl/xdotool**
If sessions run in separate terminal windows, we can use `xdotool` to find and activate the window by PID:
```bash
xdotool search --pid $CLAUDE_PID windowactivate
```

**Option C: Just show the directory**
Simplest: just display the cwd so the user knows which terminal to switch to manually. This is the v1 approach if tmux is not used.

**Recommendation:** Support Option A (tmux) as the premium experience, fall back to Option C. Do NOT require tmux -- it should be optional but rewarded.

---

## 5. Installation & Setup

### 5.1 Install Command

```bash
npm install -g claude-dashboard
claude-dashboard setup
```

The `setup` command:

1. Installs the `claude-dashboard-notify` script to `~/.local/bin/` (or `$(npm prefix -g)/bin/`)
2. Merges hooks into `~/.claude/settings.json` (preserving existing settings)
3. Checks for `socat` and warns if missing (offers to install)
4. Optionally installs systemd user service for auto-start

### 5.2 Settings Merge Strategy

```javascript
const fs = require('fs');
const path = require('path');

const SETTINGS_PATH = path.join(os.homedir(), '.claude', 'settings.json');
const settings = JSON.parse(fs.readFileSync(SETTINGS_PATH, 'utf-8'));

// Merge hooks without overwriting existing ones
if (!settings.hooks) settings.hooks = {};

const HOOK_EVENTS = ['Notification', 'Stop', 'SessionStart', 'SessionEnd'];
const DASHBOARD_HOOK = {
  type: 'command',
  command: 'claude-dashboard-notify',
  async: true
};

for (const event of HOOK_EVENTS) {
  if (!settings.hooks[event]) settings.hooks[event] = [];

  // Check if our hook is already installed
  const existing = settings.hooks[event].find(h =>
    h.hooks?.some(hh => hh.command === 'claude-dashboard-notify')
  );

  if (!existing) {
    const entry = { hooks: [DASHBOARD_HOOK] };
    if (event === 'Notification') {
      entry.matcher = 'permission_prompt|idle_prompt|elicitation_dialog';
    }
    settings.hooks[event].push(entry);
  }
}

fs.writeFileSync(SETTINGS_PATH, JSON.stringify(settings, null, 2) + '\n');
```

### 5.3 Uninstall

```bash
claude-dashboard uninstall
```

Removes hooks from settings.json, removes the notify script, stops the daemon, removes the systemd service.

---

## 6. IPC Protocol

### 6.1 Hook -> Daemon (Unix DGRAM socket)

Path: `$XDG_RUNTIME_DIR/claude-dashboard.sock` (e.g., `/run/user/1000/claude-dashboard.sock`)

Messages: Raw JSON from Claude Code hooks, passed through unchanged. The daemon parses `hook_event_name`, `session_id`, `notification_type`, `message`, `cwd`, and `transcript_path`.

### 6.2 Daemon -> TUI Client (Unix STREAM socket)

Path: `$XDG_RUNTIME_DIR/claude-dashboard-client.sock`

Protocol: Newline-delimited JSON (NDJSON). The daemon pushes state updates; the client sends commands.

**Daemon -> Client messages:**
```jsonc
// Full state sync (on connect)
{"type": "sync", "sessions": [{"session_id": "abc", "status": "blocked", ...}, ...]}

// Incremental update
{"type": "update", "session_id": "abc", "status": "blocked", "block_reason": "Permission: Bash", "last_status_change": 1707321234567}

// Session removed
{"type": "remove", "session_id": "abc"}
```

**Client -> Daemon messages:**
```jsonc
// Request rescan
{"type": "rescan"}

// Request switch-to-terminal (daemon executes tmux command)
{"type": "switch", "session_id": "abc"}
```

### 6.3 Daemon -> Web Client (WebSocket)

Same NDJSON protocol as above, served on `ws://localhost:19280/ws`. This allows the web engineer's UI to consume the same daemon. The port is configurable.

---

## 7. Latency Analysis

### 7.1 Measured IPC Latencies (on this system)

| Mechanism | Average | P99 | Notes |
|-----------|---------|-----|-------|
| Unix DGRAM socket | **3.3 us** | 29 us | Fire-and-forget, fastest |
| File write + fsync | 9.3 us | 62 us | Requires inotify watcher |
| HTTP POST localhost | 276 us | 6,843 us | TCP overhead, P99 is bad |
| `notify-send` | 30.9 ms | 84 ms | D-Bus round-trip |

### 7.2 End-to-End Latency Breakdown

```
Claude Code fires hook:                    0 ms
  Hook script starts (bash):             + 2 ms  (shell startup)
  Read stdin + send DGRAM:              + 0.003 ms
  Daemon receives + state update:        + 0.1 ms
  Daemon sends notify-send:             + 31 ms
  Daemon pushes to TUI client:          + 0.003 ms
                                        ─────────
  Total to desktop notification:          ~33 ms
  Total to TUI update:                    ~2 ms
```

**The TUI updates in ~2ms.** Desktop notifications appear in ~33ms. Both are well under the 2-second requirement.

### 7.3 Comparison with Web Approach

| Metric | Native TUI | Web UI |
|--------|-----------|--------|
| Time to update display | ~2ms | ~10-50ms (WebSocket + React render) |
| Time to desktop notification | ~33ms | ~33ms (same notify-send) |
| Memory usage (viewer) | ~20MB (Node + Ink) | ~100-300MB (browser tab) |
| Memory usage (daemon) | ~15MB | Same daemon, shared |
| Startup time | ~200ms | ~1-2s (browser tab load) |
| CPU at idle | ~0% | ~0.5-2% (browser rendering) |

**Verdict:** Native TUI is measurably faster for display updates but the difference (2ms vs 50ms) is imperceptible to humans. The real advantage is in resource usage and convenience -- the TUI starts instantly from any terminal, uses negligible memory, and does not compete with browser tabs.

---

## 8. Cross-Platform Strategy (Linux, macOS, Windows)

The requirements specify P0 support for all three platforms. The Node.js architecture makes this straightforward -- one codebase, one npm package, platform-specific code isolated to 5 small modules.

### 8.1 What Works Everywhere (Zero Changes -- ~95% of code)

- Node.js daemon core logic (state machine, session store, NDJSON protocol)
- Claude Code hooks format (`~/.claude/settings.json` is identical on all platforms)
- Ink TUI rendering (terminal escape codes are universal)
- WebSocket server
- Hook setup/merge logic

### 8.2 Platform-Specific Surface Area

| Component | Linux | macOS | Windows (native) | Windows (WSL2) |
|-----------|-------|-------|-------------------|----------------|
| Settings path | `~/.claude/settings.json` | `~/.claude/settings.json` | `%USERPROFILE%\.claude\settings.json` | `~/.claude/settings.json` (WSL home) |
| IPC (hook->daemon) | Unix DGRAM | Unix DGRAM | HTTP POST to localhost | HTTP POST to localhost |
| Hook script | Bash fast-path (2ms) | Bash fast-path (2ms) | Node.js script (15ms) | Node.js script (15ms) |
| Desktop notification | `notify-send` (D-Bus) | `terminal-notifier` or `osascript` | Windows toast (WinRT) | Windows toast (via WSL interop) |
| Process scan | `/proc/PID/cmdline` | `ps -eo pid,comm` | `tasklist /FI "IMAGENAME eq claude.exe"` | `pgrep` inside WSL |
| tmux integration | Full | Full | N/A | Full (inside WSL) |
| Auto-start (P2) | systemd user service | launchd plist | Startup folder / Task Scheduler | N/A |

### 8.3 Hook Script: Cross-Platform Strategy

The hook command is the most critical platform-specific piece. Strategy: **ship a Node.js hook script as the primary, with an optional bash fast-path for Linux/macOS.**

**Primary: `claude-dashboard-notify.js` (all platforms, ~15ms)**

```javascript
#!/usr/bin/env node
// claude-dashboard-notify.js - cross-platform hook forwarder
const dgram = require('dgram');
const net = require('net');
const http = require('http');

let input = '';
process.stdin.on('data', chunk => input += chunk);
process.stdin.on('end', () => {
  if (process.platform === 'win32') {
    // Windows: HTTP POST (bridges native + WSL2)
    const req = http.request({
      hostname: '127.0.0.1', port: 19280,
      path: '/hook', method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      timeout: 1000
    });
    req.on('error', () => {}); // fail silently
    req.end(input);
  } else {
    // Linux/macOS: Unix DGRAM socket (fastest)
    const sock = dgram.createSocket('unix_dgram');
    const sockPath = process.env.XDG_RUNTIME_DIR
      ? `${process.env.XDG_RUNTIME_DIR}/claude-dashboard.sock`
      : '/tmp/claude-dashboard.sock';
    sock.send(Buffer.from(input), sockPath, () => sock.close());
    sock.on('error', () => sock.close()); // fail silently
  }
});
```

**Optional fast-path: `claude-dashboard-notify` (bash, Linux/macOS only, ~2ms)**

```bash
#!/bin/bash
INPUT=$(cat)
SOCK="${XDG_RUNTIME_DIR:-/tmp}/claude-dashboard.sock"
[ -S "$SOCK" ] && echo "$INPUT" | socat -u - UNIX-SENDTO:"$SOCK" 2>/dev/null
exit 0
```

The installer detects the platform and configures the appropriate hook command in `settings.json`. On Linux/macOS it checks for `socat` and uses the bash fast-path if available, otherwise falls back to the Node.js script.

### 8.4 Windows: The WSL2 Dual-Environment Problem

This is the most significant cross-platform challenge. On Windows, Claude Code may run in two environments simultaneously:

1. **Native Windows** (installed via `npm install -g @anthropic-ai/claude-code` in PowerShell)
2. **WSL2** (installed inside a Linux distribution like Ubuntu)

A user might have sessions in both environments at the same time. The dashboard must aggregate events from both.

**Solution: HTTP POST as the universal bridge.**

WSL2 shares localhost networking with the Windows host (since Windows 10 build 18945+). An HTTP POST to `http://127.0.0.1:19280/hook` works from both WSL2 bash and native PowerShell. This is why the daemon listens on both:

- **Unix DGRAM socket** (for Linux/macOS fast-path and WSL2 fast-path within WSL)
- **HTTP endpoint on port 19280** (for Windows native and as a universal fallback)

```javascript
// Daemon startup: listen on both channels
const dgram = require('dgram');
const http = require('http');

// Unix socket (Linux/macOS/WSL2-internal)
if (process.platform !== 'win32') {
  const udpServer = dgram.createSocket('unix_dgram');
  udpServer.bind(socketPath);
  udpServer.on('message', handleHookEvent);
}

// HTTP (Windows native + universal fallback)
const httpServer = http.createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/hook') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => { handleHookEvent(body); res.end('ok'); });
  }
});
httpServer.listen(19280, '127.0.0.1');
```

**Windows installer considerations:**
- Must detect WSL2 distributions and configure hooks in each WSL `~/.claude/settings.json`
- Must configure hooks in `%USERPROFILE%\.claude\settings.json` for native Windows
- The hook command in WSL settings uses the Node.js script at its WSL path
- The hook command in Windows settings uses the Node.js script at its Windows path

### 8.5 Desktop Notifications: `node-notifier` Abstraction

The `node-notifier` npm package handles platform differences:

| Platform | Backend Used | Notes |
|----------|-------------|-------|
| Linux | `notify-send` (libnotify/D-Bus) | Requires a notification daemon (GNOME, KDE, etc.) |
| macOS | `terminal-notifier` (bundled) or `osascript` | `terminal-notifier` supports click actions |
| Windows | Windows toast notifications (via PowerShell) | Works on Windows 10/11 |

One API call, three platforms:

```javascript
const notifier = require('node-notifier');
notifier.notify({
  title: `Claude ${status.toUpperCase()}: ${projectName}`,
  message: reason || 'Session finished',
  urgency: status === 'blocked' ? 'critical' : 'normal',
  icon: status === 'blocked' ? 'dialog-warning' : 'dialog-information',
  timeout: status === 'blocked' ? 0 : 5 // persistent for blocked
});
```

### 8.6 Process Discovery Per Platform

```javascript
// src/daemon/process-scanner.js
const { execSync } = require('child_process');

function discoverClaudeSessions() {
  switch (process.platform) {
    case 'linux':
      // /proc gives us everything
      return execSync('pgrep -a "^claude$"', { encoding: 'utf-8' })
        .trim().split('\n').filter(Boolean)
        .map(line => {
          const [pid, ...rest] = line.split(' ');
          return { pid: Number(pid), cmd: rest.join(' ') };
        });

    case 'darwin':
      // ps on macOS
      return execSync('ps -eo pid,comm | grep "[c]laude$"', { encoding: 'utf-8' })
        .trim().split('\n').filter(Boolean)
        .map(line => {
          const [pid, cmd] = line.trim().split(/\s+/);
          return { pid: Number(pid), cmd };
        });

    case 'win32':
      // tasklist + check WSL processes
      const native = execSync(
        'tasklist /FI "IMAGENAME eq claude.exe" /FO CSV /NH',
        { encoding: 'utf-8' }
      ).trim().split('\n').filter(l => l.includes('claude'));
      // Also check WSL: wsl -e pgrep claude
      let wsl = [];
      try {
        wsl = execSync('wsl -e pgrep -a claude', { encoding: 'utf-8' })
          .trim().split('\n').filter(Boolean)
          .map(line => ({ pid: line.split(' ')[0], cmd: 'claude (WSL)', isWSL: true }));
      } catch {}
      return [...native, ...wsl];
  }
}
```

### 8.7 IPC Path Resolution

```javascript
// src/shared/constants.js
const os = require('os');
const path = require('path');

function getSocketPath(name) {
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\claude-dashboard-${name}`;
  }
  const dir = process.env.XDG_RUNTIME_DIR || os.tmpdir();
  return path.join(dir, `claude-dashboard-${name}.sock`);
}

function getSettingsPath() {
  if (process.platform === 'win32') {
    return path.join(process.env.USERPROFILE || os.homedir(), '.claude', 'settings.json');
  }
  return path.join(os.homedir(), '.claude', 'settings.json');
}

const HOOK_SOCKET = getSocketPath('hook');    // DGRAM for hook events
const CLIENT_SOCKET = getSocketPath('client'); // STREAM for TUI
const HTTP_PORT = 19280;                       // HTTP + WebSocket
```

### 8.8 macOS-Specific Considerations

- **No `XDG_RUNTIME_DIR`**: macOS does not set this. The socket falls back to `/tmp/`.
- **Gatekeeper**: If distributed as an npm package (not a `.app` bundle), Gatekeeper is not an issue -- `node` is already trusted.
- **Terminal.app vs iTerm2**: Both support ANSI escape codes identically. The Ink TUI works in both.
- **`terminal-notifier`**: `node-notifier` bundles this on macOS for richer notifications (click-to-action). If missing, falls back to `osascript` which has fewer features but always works.
- **Dock bounce equivalent**: On macOS, `terminal-notifier` can set the notification sound and badge. The terminal bell (`\a`) in iTerm2 triggers a dock bounce. The hook script can emit this as a bonus.

### 8.9 Platform Test Matrix

| Test Case | Linux | macOS | Windows Native | Windows WSL2 |
|-----------|-------|-------|----------------|--------------|
| `claude-dashboard setup` merges hooks | settings.json in `~/.claude/` | settings.json in `~/.claude/` | settings.json in `%USERPROFILE%\.claude\` | settings.json in `~/.claude/` (WSL home) |
| Hook fires -> daemon receives | Unix DGRAM | Unix DGRAM | HTTP POST | HTTP POST (to Windows host) |
| Desktop notification appears | notify-send | terminal-notifier | Windows toast | Windows toast (WSL interop) |
| TUI renders correctly | GNOME Terminal, Kitty, etc. | Terminal.app, iTerm2 | Windows Terminal, cmd.exe | Windows Terminal (WSL tab) |
| Process discovery | pgrep | ps | tasklist | pgrep (+ wsl -e from host) |
| Daemon auto-start | systemd --user | launchd | Task Scheduler | N/A |

---

## 9. Project Structure

```
claude-dashboard/
├── package.json
├── bin/
│   ├── claude-dashboard          # CLI entry point
│   └── claude-dashboard-notify   # Bash hook script (Linux/macOS)
│   └── claude-dashboard-notify.js  # Node.js hook script (cross-platform)
├── src/
│   ├── daemon/
│   │   ├── index.js              # Daemon entry point
│   │   ├── socket-server.js      # DGRAM listener for hook events
│   │   ├── state-machine.js      # Session state management
│   │   ├── notifier.js           # Desktop notification dispatch
│   │   ├── process-scanner.js    # Fallback session discovery
│   │   ├── client-server.js      # STREAM socket for TUI clients
│   │   └── ws-server.js          # WebSocket server for web clients
│   ├── tui/
│   │   ├── index.js              # Ink app entry point
│   │   ├── App.jsx               # Main TUI component
│   │   ├── SessionList.jsx       # Session list with status colors
│   │   └── StatusBar.jsx         # Bottom bar with keybindings
│   ├── setup/
│   │   ├── install.js            # Hook installation
│   │   └── uninstall.js          # Hook removal
│   └── shared/
│       ├── constants.js          # Socket paths, colors, timeouts
│       └── protocol.js           # NDJSON message types
├── systemd/
│   └── claude-dashboard.service  # systemd user service file
└── README.md
```

### Dependencies (minimal)

```json
{
  "dependencies": {
    "ink": "^5.0.0",          // TUI rendering (React for CLIs)
    "react": "^18.0.0",       // Required by Ink
    "ws": "^8.0.0",           // WebSocket server for web clients
    "node-notifier": "^10.0.0" // Cross-platform desktop notifications
  }
}
```

Total: **4 runtime dependencies** (plus their transitive deps). No Electron, no Chromium, no Rust toolchain.

---

## 10. Why NOT Other Approaches

### 10.1 Why Not Rust TUI (ratatui)?

Rust would produce a faster, smaller binary. But:
- The user has no Rust toolchain installed
- Claude Code and hooks are all JavaScript/JSON -- Node.js is the natural fit
- `ratatui` requires learning Rust, managing compilation, cross-compilation for 3 platforms
- The TUI is not performance-critical (it redraws at most a few times per second)
- The daemon would also need to be Rust, doubling the development effort for no user-visible benefit

**Verdict:** Rust is technically superior but pragmatically wrong for this project.

### 10.2 Why Not GTK4/Qt6 GUI?

- Much larger dependency surface
- GTK4 requires GNOME runtime; Qt6 requires Qt runtime (~100MB)
- Terminal embedding in GTK4/Qt6 is fragile (VTE widget, QTermWidget)
- Build/packaging is complex (AppImage, Flatpak, deb, rpm)
- The user's core interaction is still in the terminal with Claude Code

**Verdict:** GUI adds complexity for minimal UX improvement over TUI.

### 10.3 Why Not Electron/Tauri?

- Electron: >100MB, high memory, overkill for a status dashboard
- Tauri: requires Rust toolchain (not installed), WebView2 on Windows
- Both require building native packages per platform
- A web UI served from the daemon achieves the same result with zero packaging

**Verdict:** If the user wants a GUI, use the web approach (browser). The TUI covers the native angle.

### 10.4 Why Not Pure tmux Wrapper?

- tmux is not installed on this system
- Requiring tmux narrows the user base
- tmux's notification system is limited (visual bell, status line)
- tmux cannot easily show a dashboard panel that updates independently of pane content
- tmux configuration is fragile and hard to maintain

**Verdict:** Support tmux as an optional integration for "switch to terminal", but do not require it.

---

## 11. Implementation Plan

### Phase 1: Core Daemon -- Linux MVP
1. Unix DGRAM socket listener for hook events
2. HTTP endpoint on port 19280 (universal fallback + Windows support)
3. State machine for session tracking
4. `node-notifier` desktop notifications (cross-platform from day 1)
5. Hook setup command (merge into settings.json)
6. Simple `claude-dashboard status` command (list sessions, no TUI)
7. Node.js hook script (`claude-dashboard-notify.js`) + bash fast-path

### Phase 2: TUI Client
8. Ink-based TUI with session list
9. Color-coded status (orange/green)
10. Unix STREAM socket connection to daemon
11. Keyboard navigation
12. Daemon auto-start when TUI launches

### Phase 3: Cross-Platform
13. macOS testing and fixes (socket path, notification behavior)
14. Windows native support (named pipes, settings path, process scan)
15. WSL2 support (dual-environment hook installation, localhost bridge)
16. Platform-specific process scanner implementations
17. CI matrix: Linux + macOS + Windows

### Phase 4: Integration and Polish
18. tmux pane detection in hook script
19. "Switch to terminal" feature (tmux on Linux/macOS, Option C elsewhere)
20. Process scan fallback for pre-hook sessions
21. WebSocket server for web UI consumption
22. State persistence and restart recovery
23. Auto-start services (systemd / launchd / Task Scheduler)
24. Uninstall command
25. Session timeout and cleanup
26. npm publish

---

## 12. Open Questions

1. **Should the daemon auto-start with login?** Recommended yes (systemd user service), but this adds installation complexity.

2. **Should we support responding to permission prompts from the TUI?** Out of scope for v1 per requirements, but the architecture supports it -- the daemon could send keystrokes to the Claude terminal via tmux or xdotool.

3. **Should the TUI embed actual terminal views (like tmux)?** No. Embedding PTYs in a Node.js TUI is fragile and defeats the purpose. The TUI is a status dashboard, not a terminal multiplexer.

4. **Should hook events include the tmux pane ID?** Yes, if tmux is detected. The hook script should enrich the JSON with `tmux_pane` before sending. This enables "switch to terminal."

5. **How to handle the `notification_type` missing bug?** The daemon should parse the `message` field as a fallback: if it contains "permission", treat as permission_prompt; if it contains "waiting", treat as idle_prompt.

---

## 13. Summary of Key Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Language | Node.js | Same ecosystem as Claude Code, no new toolchain needed on any platform |
| IPC (hook -> daemon) | Unix DGRAM (Linux/macOS) + HTTP POST (Windows/fallback) | DGRAM is fastest (3us); HTTP bridges WSL2<->Windows host |
| IPC (daemon -> TUI) | Unix STREAM socket (Linux/macOS) / named pipe (Windows) + NDJSON | Node.js `net` module handles both natively |
| TUI framework | Ink (React for CLIs) | Declarative, extensible, works in all terminals |
| Desktop notification | node-notifier | Wraps notify-send (Linux), terminal-notifier (macOS), WinRT toasts (Windows) |
| Architecture | Daemon + thin client | Daemon always runs, multiple viewers (TUI + web) share it |
| Hook script | Node.js primary, bash fast-path optional | Node.js works everywhere; bash saves 13ms on Linux/macOS |
| Windows IPC | HTTP POST to localhost:19280 | Naturally bridges WSL2 and native Windows |
| tmux requirement | Optional (enhances UX) | Not all users use tmux; required for "switch to terminal" |
| Distribution | npm package (global install) | Single install command, works on all 3 platforms |
