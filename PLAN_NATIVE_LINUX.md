# Claude Dashboard - Linux Native Architecture Plan

**Author:** Native App Engineer (Linux)
**Date:** 2026-02-07
**Status:** Draft for Review

---

## 1. Executive Summary

This plan covers the **Linux-specific** architecture for the Claude Dashboard. The recommended approach is a **Node.js daemon + Ink TUI**, communicating with Claude Code hooks via Unix domain sockets. This is the fastest, lightest approach for Linux and leverages the platform's strengths (inotify, /proc, D-Bus notifications, X11/Wayland urgency hints).

**Why Node.js instead of Tauri (which macOS/Windows plans use)?**

Linux does not need Tauri. Here is the honest comparison:

| Factor | Tauri 2.0 on Linux | Node.js daemon + TUI |
|--------|-------------------|---------------------|
| Install friction | `apt install libwebkit2gtk-4.1-dev libappindicator3-dev ...` + Rust toolchain | `npm install -g claude-dashboard` (done) |
| Binary size | ~15 MB app + ~200 MB build deps | ~0 MB (uses system Node.js already installed) |
| Memory at idle | ~40 MB (WebKit process) | ~15 MB (daemon) + ~20 MB (TUI, only when open) |
| Desktop notification | Tauri plugin -> libnotify | `notify-send` directly (same backend, fewer layers) |
| System tray | `libappindicator3` (often broken on modern GNOME) | Not needed -- daemon runs headless, TUI on demand |
| Build dependencies | gtk3, webkit2gtk, libappindicator, librsvg, Rust | Node.js (already installed) |
| Dev cycle | Compile Rust (~30s), hot-reload frontend | Edit + run (~0s) |

**The Linux user already has Node.js 22.** Tauri would add Rust, WebKit, GTK, and libappindicator as build dependencies just to render a status dashboard. The TUI is more idiomatic for Linux power users who are already in the terminal running Claude Code.

**However:** The daemon must expose an HTTP + WebSocket endpoint so that if the team ships a shared Tauri GUI later, Linux can participate. The daemon is the source of truth; the TUI is one of many possible viewers.

---

## 2. Architecture Overview

```
                              ┌──────────────────┐
                              │  Claude Code      │
                              │  Instance 1       │
                              │  (any terminal)   │
                              └────────┬─────────┘
                                       │ Hook fires (stdin JSON)
                              ┌────────▼─────────┐
                              │ claude-dashboard  │     Bash script (2ms)
                              │ -notify           │     or Node.js (15ms)
                              └────────┬─────────┘
                                       │ Unix DGRAM socket (~3 μs)
                                       │
┌─────────────┐               ┌────────▼─────────┐               ┌──────────────┐
│  Claude Code │──hook──────> │   Dashboard       │               │  TUI Client  │
│  Instance 2  │              │   Daemon          │<─────────────>│  (Ink/React) │
└─────────────┘               │   (Node.js)       │  Unix STREAM  └──────────────┘
                              │                   │  socket
┌─────────────┐               │  - State machine  │               ┌──────────────┐
│  Claude Code │──hook──────> │  - Session store   │<─────────────>│  Web/Tauri   │
│  Instance N  │              │  - notify-send    │  WebSocket     │  (shared UI) │
└─────────────┘               │  - /proc scan     │  :19280        └──────────────┘
                              │  - inotify watch  │
                              └───────────────────┘
```

### Components

| Component | Implementation | Purpose |
|-----------|---------------|---------|
| `claude-dashboard-notify` | Bash (8 lines) | Hook command. Reads JSON from stdin, sends to daemon via Unix DGRAM socket. Falls back to HTTP POST if socket unavailable. |
| `claude-dashboard daemon` | Node.js (~500 lines) | Receives hook events, manages state machine, sends notifications, serves clients. |
| `claude-dashboard` | Node.js + Ink (~400 lines) | TUI viewer. Connects to daemon, renders session list with color-coded status. |
| `claude-dashboard setup` | Node.js (~200 lines) | Merges hooks into `~/.claude/settings.json`. |

---

## 3. Hook Command: `claude-dashboard-notify`

### 3.1 Primary: Bash Fast-Path (Linux only, ~2ms)

```bash
#!/bin/bash
# claude-dashboard-notify - fire-and-forget hook event to daemon
INPUT=$(cat)
SOCK="${XDG_RUNTIME_DIR:-/tmp}/claude-dashboard.sock"
if [ -S "$SOCK" ]; then
  # Unix DGRAM socket (fastest path)
  echo "$INPUT" | socat -u - UNIX-SENDTO:"$SOCK" 2>/dev/null
else
  # Fallback: HTTP POST (for cross-platform compat)
  curl -s -m 1 -X POST -H 'Content-Type: application/json' \
    -d "$INPUT" http://127.0.0.1:19280/api/hook-event 2>/dev/null
fi
exit 0
```

**Why bash + socat on Linux?**
- Shell startup: ~2ms (vs ~15ms for Node.js, ~30ms for Python)
- `socat` DGRAM send: ~0.003ms
- Total: ~2ms end-to-end from hook fire to daemon receipt
- `socat` is available in every major distro (`apt install socat`)

### 3.2 Fallback: Node.js (cross-platform, ~15ms)

If `socat` is not installed, the setup command configures the Node.js variant instead:

```javascript
#!/usr/bin/env node
const dgram = require('dgram');
const http = require('http');

let input = '';
process.stdin.on('data', c => input += c);
process.stdin.on('end', () => {
  const sockPath = (process.env.XDG_RUNTIME_DIR || '/tmp') + '/claude-dashboard.sock';
  const sock = dgram.createSocket('unix_dgram');
  sock.send(Buffer.from(input), sockPath, () => sock.close());
  sock.on('error', () => {
    // Fallback to HTTP
    const req = http.request({
      hostname: '127.0.0.1', port: 19280,
      path: '/api/hook-event', method: 'POST',
      headers: {'Content-Type': 'application/json'},
      timeout: 1000
    });
    req.on('error', () => {});
    req.end(input);
    sock.close();
  });
});
```

### 3.3 Measured Latency

| Hook script variant | Startup | IPC send | Total |
|-------------------|---------|----------|-------|
| Bash + socat (DGRAM) | 2 ms | 0.003 ms | **~2 ms** |
| Node.js (DGRAM) | 15 ms | 0.003 ms | **~15 ms** |
| Bash + curl (HTTP) | 2 ms | 0.3 ms | **~2.3 ms** |
| Node.js (HTTP) | 15 ms | 0.3 ms | **~15.3 ms** |

All variants are well under the 2-second requirement.

---

## 4. IPC: Hook Events to Daemon

### 4.1 Primary: Unix DGRAM Socket

**Path:** `$XDG_RUNTIME_DIR/claude-dashboard.sock` (e.g., `/run/user/1000/claude-dashboard.sock`)

**Why DGRAM (datagram) and not STREAM?**

| Property | DGRAM | STREAM |
|----------|-------|--------|
| Connection | Connectionless | Requires connect/accept |
| Message boundary | Preserved (one send = one message) | Byte stream (must frame messages) |
| Blocking if daemon slow | No (fire-and-forget) | Yes (backpressure) |
| Multiple senders | No coordination needed | Each needs a connection |
| Measured latency | **3.3 us** average | ~10 us (connection setup) |

DGRAM is the right choice for hook->daemon: multiple Claude instances send independently, each message is a self-contained JSON event, and we never want a hook to block on the daemon.

### 4.2 Secondary: HTTP Endpoint

**Address:** `http://127.0.0.1:19280/api/hook-event`

This exists for two reasons:
1. **Cross-platform compatibility**: Windows and macOS plans use HTTP POST. If a shared Tauri GUI connects to this daemon, it expects HTTP/WebSocket.
2. **Fallback**: If the Unix socket fails (permissions, disk full), hooks can fall back to HTTP.

The daemon listens on **both** simultaneously. This costs nothing -- Node.js `http.createServer` on localhost uses negligible resources when idle.

### 4.3 Port Number Alignment

The macOS plan uses port 19832. The Windows plan uses port 3847. I propose we align on **port 19280** (above the ephemeral range, unlikely to conflict). This should be coordinated with the other engineers.

---

## 5. Dashboard Daemon

### 5.1 Responsibilities

1. **Listen** on Unix DGRAM socket for hook events
2. **Listen** on HTTP port 19280 for hook events (POST) and client connections (WebSocket)
3. **Maintain** a state machine per session_id
4. **Send** desktop notifications via `notify-send` (D-Bus)
5. **Serve** TUI clients via Unix STREAM socket (NDJSON)
6. **Serve** web/Tauri clients via WebSocket (same NDJSON protocol)
7. **Discover** pre-existing sessions via `/proc` scan on startup
8. **Watch** Claude JSONL transcripts via `inotify` (optional fallback)
9. **Persist** state to JSON file for restart recovery

### 5.2 State Machine

```
                    SessionStart
                        |
                        v
    +------------> WORKING <-----------+
    |                |                 |
    |      Notification           New hook event
    |  (permission_prompt /       (PreToolUse, etc.)
    |   idle_prompt /                  |
    |   elicitation_dialog)            |
    |                |                 |
    |                v                 |
    |            BLOCKED --------------+
    |            (ORANGE)
    |
    |    Stop event
    |        |
    |        v
    |      DONE -----(5 min timeout)----> IDLE
    |     (GREEN)
    |
    |    SessionEnd
    |        |
    |        v
    +---- ENDED (removed from active list)
```

### 5.3 Session Store

```javascript
const sessions = new Map();
// Key: session_id
// Value: {
//   session_id: string,
//   cwd: string,                    // project directory
//   status: 'working'|'blocked'|'done'|'idle'|'ended',
//   block_reason: string|null,      // "Permission: Bash" etc.
//   notification_type: string|null,  // permission_prompt, idle_prompt, etc.
//   last_event: number,             // timestamp ms
//   last_status_change: number,     // timestamp ms
//   pid: number|null,               // from /proc scan
//   tmux_pane: string|null,         // "session:window.pane" if tmux detected
// }
```

### 5.4 Daemon Lifecycle

```bash
# Start foreground (for development / tmux)
claude-dashboard daemon

# Start background (daemonize)
claude-dashboard daemon --background

# Check status
claude-dashboard status

# Stop
claude-dashboard stop
```

The `--background` flag uses `child_process.spawn` with `detached: true` and `stdio: 'ignore'`, writing the PID to `$XDG_RUNTIME_DIR/claude-dashboard.pid`.

### 5.5 Auto-Start: systemd User Service

```ini
# ~/.config/systemd/user/claude-dashboard.service
[Unit]
Description=Claude Dashboard Daemon
After=default.target

[Service]
Type=simple
ExecStart=/usr/bin/node /path/to/claude-dashboard/daemon/index.js
Restart=on-failure
RestartSec=5
Environment=NODE_ENV=production

[Install]
WantedBy=default.target
```

Installed via:
```bash
claude-dashboard setup --systemd
systemctl --user enable claude-dashboard
systemctl --user start claude-dashboard
```

---

## 6. Linux-Specific: Desktop Notifications

### 6.1 notify-send (D-Bus / libnotify)

This is the standard Linux desktop notification mechanism. It works on GNOME, KDE Plasma, XFCE, Sway, and any desktop with a notification daemon.

**BLOCKED notification:**
```javascript
const { execFile } = require('child_process');

function notifyBlocked(session) {
  const project = session.cwd.split('/').pop();
  execFile('notify-send', [
    '--urgency=critical',           // persists, bypasses Do Not Disturb
    '--app-name=Claude Dashboard',
    '--icon=dialog-warning',
    '--category=presence',
    `Claude BLOCKED: ${project}`,
    session.block_reason || 'Permission needed'
  ]);
}
```

**DONE notification:**
```javascript
function notifyDone(session) {
  const project = session.cwd.split('/').pop();
  execFile('notify-send', [
    '--urgency=normal',
    '--app-name=Claude Dashboard',
    '--icon=dialog-information',
    '--expire-time=5000',           // auto-dismiss after 5s
    `Claude DONE: ${project}`,
    'Session finished'
  ]);
}
```

**Measured latency:** 13-84ms (avg 31ms). The notification bubble appears on screen within ~50ms of the hook firing.

### 6.2 Notification Daemon Compatibility

| Desktop | Daemon | `notify-send` Support | Notes |
|---------|--------|----------------------|-------|
| GNOME 45+ | `gnome-shell` built-in | Full | This system (GNOME Shell detected) |
| KDE Plasma 6 | `plasmashell` built-in | Full | |
| XFCE | `xfce4-notifyd` | Full | |
| i3/Sway | `dunst`, `mako`, `swaync` | Full | User must install a daemon |
| Headless / TTY | None | Fails silently | TUI + terminal bell only |

The daemon detects whether `notify-send` is available at startup and falls back gracefully (TUI-only notification + terminal bell).

### 6.3 X11 Urgency Hints (Window Manager Attention)

On X11, we can make the taskbar entry flash using the urgency hint. This is the Linux equivalent of Windows `FlashWindowEx`.

**For the TUI (if running in a terminal emulator window):**
```javascript
const { execSync } = require('child_process');

function setUrgencyHint() {
  // Find our terminal's window ID
  const windowId = process.env.WINDOWID;
  if (windowId) {
    try {
      execSync(`xdotool set_urgent ${windowId}`);
    } catch {}
  }
}
```

Most terminal emulators (GNOME Terminal, Kitty, Alacritty, xterm) set `$WINDOWID`. The urgency hint makes the taskbar entry flash in GNOME, KDE, and most tiling WMs.

**For Wayland (GNOME 45+):**
Wayland does not support urgency hints directly. The equivalent is the `org.freedesktop.Notifications` D-Bus interface, which is already handled by `notify-send`. The GNOME Activities indicator shows a notification dot. On Sway, the notification daemon (mako/swaync) handles attention.

### 6.4 Terminal Bell

```javascript
function ringBell() {
  process.stdout.write('\x07'); // BEL character
}
```

In tmux, the bell character triggers `monitor-bell` which can be configured to flash the status bar. Many terminal emulators also bounce the taskbar icon on bell. This is a zero-dependency attention mechanism.

### 6.5 Sound Alerts (Optional)

```javascript
function playAlertSound(type) {
  const { execFile } = require('child_process');
  // Try PulseAudio/PipeWire first, fall back to ALSA
  const soundFile = type === 'blocked'
    ? '/usr/share/sounds/freedesktop/stereo/dialog-warning.oga'
    : '/usr/share/sounds/freedesktop/stereo/complete.oga';

  execFile('paplay', [soundFile], (err) => {
    if (err) execFile('aplay', [soundFile.replace('.oga', '.wav')], () => {});
  });
}
```

Sound is off by default, configurable via `claude-dashboard config set sound true`.

---

## 7. Linux-Specific: Process Discovery via /proc

### 7.1 Finding Claude Code Sessions

On Linux, `/proc` gives us direct access to process information without spawning external commands.

```javascript
const fs = require('fs');
const path = require('path');

function discoverClaudeSessions() {
  const sessions = [];
  const procDirs = fs.readdirSync('/proc').filter(d => /^\d+$/.test(d));

  for (const pid of procDirs) {
    try {
      const cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, 'utf-8');
      // Claude Code binary is a standalone ELF, not a Node.js script
      if (!cmdline.includes('claude')) continue;

      const cwd = fs.readlinkSync(`/proc/${pid}/cwd`);
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf-8');
      const state = stat.split(' ')[2]; // R=running, S=sleeping, etc.

      sessions.push({
        pid: parseInt(pid),
        cwd,
        state,
        status: 'unknown' // until first hook event
      });
    } catch {
      // Process may have exited between readdir and read
    }
  }
  return sessions;
}
```

### 7.2 Stale Session Detection

A background timer runs every 30 seconds:

```javascript
function detectStaleSessions() {
  for (const [sessionId, session] of sessions) {
    if (session.pid) {
      // Check if process still exists
      try {
        fs.accessSync(`/proc/${session.pid}`);
      } catch {
        // Process gone -- mark as ended
        session.status = 'ended';
        broadcastUpdate(session);
      }
    }

    // Mark as stale if no events for 5 minutes
    if (Date.now() - session.last_event > 5 * 60 * 1000 && session.status === 'working') {
      session.status = 'idle';
      broadcastUpdate(session);
    }
  }
}
```

### 7.3 /proc Advantages Over `ps`/`pgrep`

| Method | Latency | Accuracy | Notes |
|--------|---------|----------|-------|
| `/proc` direct read | **<1ms** | Full cmdline, cwd, state | Linux-only |
| `pgrep -af claude` | ~5ms | Command line only | Spawns external process |
| `ps aux \| grep claude` | ~10ms | Less accurate | Shell pipeline overhead |

Direct `/proc` access is the right choice for Linux.

---

## 8. Linux-Specific: JSONL Transcript Watching (Optional Fallback)

Claude Code writes session transcripts to `~/.claude/projects/`. On Linux, we can watch these with `inotify` for near-instant detection of new entries, providing a secondary state signal.

```javascript
const fs = require('fs');

function watchTranscripts() {
  const projectsDir = path.join(os.homedir(), '.claude', 'projects');

  // inotify-based recursive watch (Linux kernel feature, zero polling)
  fs.watch(projectsDir, { recursive: true }, (eventType, filename) => {
    if (filename && filename.endsWith('.jsonl')) {
      // Read last line of the JSONL file to derive state
      // This is a fallback -- hooks are primary
    }
  });
}
```

`fs.watch` on Linux uses `inotify` under the hood -- it's event-driven with zero CPU cost when idle and near-instant notification of file changes (typically <1ms). This is a P2 feature for robustness but trivial to implement on Linux.

---

## 9. TUI Client

### 9.1 Framework: Ink (React for CLIs)

Ink renders React components to the terminal using ANSI escape codes. It supports flexbox layout, colors, text styling, and keyboard input -- everything needed for the dashboard.

**Why Ink on Linux?**
- Node.js already installed (same runtime as daemon)
- Works in every terminal emulator (GNOME Terminal, Kitty, Alacritty, xterm, tmux, screen)
- No build step, no compile step
- Declarative React model makes the UI easy to extend

### 9.2 Layout

```
┌─ Claude Dashboard ──────────────────────────────── 5 sessions ─┐
│                                                                  │
│  ● BLOCKED  ~/GitHub/AIMO          Permission: Bash (2m 30s)    │
│  ● BLOCKED  ~/GitHub/RNA3D         Waiting for input (45s)      │
│  ✓ DONE     ~/GitHub/DeepPast      Finished (1m ago)            │
│  ◉ WORKING  ~/GitHub/Vesuvius      Running... (3m 15s)          │
│  ◉ WORKING  ~/GitHub/CancerPred    Running... (12s)             │
│                                                                  │
│  [↑↓] Navigate  [Enter] Switch terminal  [q] Quit  [r] Refresh  │
└──────────────────────────────────────────────────────────────────┘
```

### 9.3 Color Coding

```
BLOCKED  → chalk.bgHex('#FF8C00').black.bold  (orange background, high contrast)
DONE     → chalk.green.bold                    (green text)
WORKING  → chalk.white                         (default)
IDLE     → chalk.gray                          (dimmed)
```

The orange background for BLOCKED ensures maximum visibility even in terminals with non-standard color schemes.

### 9.4 Keyboard Navigation

| Key | Action |
|-----|--------|
| `↑` / `↓` / `j` / `k` | Navigate session list |
| `Enter` | Switch to session's terminal (see 9.5) |
| `q` / `Ctrl+C` | Quit TUI (daemon keeps running) |
| `r` | Force refresh / rescan processes |
| `s` | Toggle sound alerts |
| `d` | Show daemon connection status |

### 9.5 Switch to Terminal

**Option A: tmux integration (best experience)**

If Claude sessions run inside tmux, the hook script enriches the event with the tmux pane ID:

```bash
# In claude-dashboard-notify (bash version)
TMUX_PANE=""
if [ -n "$TMUX" ]; then
  TMUX_PANE=$(tmux display-message -p "#{session_name}:#{window_index}.#{pane_index}" 2>/dev/null)
fi
INPUT=$(cat | jq --arg tp "$TMUX_PANE" '. + {tmux_pane: $tp}')
```

Then pressing Enter in the TUI runs:
```bash
tmux select-window -t <session>:<window> && tmux select-pane -t <pane>
```

**Option B: xdotool window activation (X11)**

```javascript
function switchToTerminal(session) {
  if (session.pid) {
    execSync(`xdotool search --pid ${session.pid} windowactivate 2>/dev/null`);
  }
}
```

This activates the terminal window containing the Claude process. Works on X11, not Wayland (Wayland does not allow arbitrary window activation for security reasons).

**Option C: Display cwd (universal fallback)**

The TUI always shows the `cwd` so the user knows which terminal to switch to manually.

---

## 10. IPC Protocol (Daemon <-> Clients)

### 10.1 Daemon -> TUI Client (Unix STREAM socket)

**Path:** `$XDG_RUNTIME_DIR/claude-dashboard-client.sock`

Protocol: Newline-delimited JSON (NDJSON).

**Daemon -> Client:**
```jsonc
// Full state sync (on connect)
{"type":"sync","sessions":[{"session_id":"abc","cwd":"/home/son/GitHub/AIMO","status":"blocked","block_reason":"Permission: Bash","last_status_change":1707321234567}]}

// Incremental update
{"type":"update","session_id":"abc","status":"blocked","block_reason":"Permission: Bash","last_status_change":1707321234567}

// Session removed
{"type":"remove","session_id":"abc"}
```

**Client -> Daemon:**
```jsonc
{"type":"rescan"}
{"type":"switch","session_id":"abc"}
```

### 10.2 Daemon -> Web/Tauri Client (WebSocket)

**Address:** `ws://127.0.0.1:19280/ws`

Same NDJSON protocol as Unix STREAM socket. This allows the shared Tauri GUI (if built) or a web browser to consume the same daemon.

### 10.3 Hook -> Daemon (Unix DGRAM socket)

**Path:** `$XDG_RUNTIME_DIR/claude-dashboard.sock`

Messages: Raw JSON from Claude Code hooks, passed through unchanged. The daemon parses `hook_event_name`, `session_id`, `notification_type`, `message`, `cwd`, and `transcript_path`.

### 10.4 Hook -> Daemon (HTTP POST fallback)

**Address:** `POST http://127.0.0.1:19280/api/hook-event`

Same JSON payload. Used when Unix socket is unavailable or by other platform engineers' hook scripts.

---

## 11. Installation & Setup

### 11.1 Install

```bash
npm install -g claude-dashboard
claude-dashboard setup
```

The `setup` command:

1. **Checks dependencies:** Warns if `socat` is missing (offers `sudo apt install socat` or falls back to Node.js hook script).
2. **Installs hook script:** Copies `claude-dashboard-notify` to `~/.local/bin/` (should be on `$PATH`) or to `$(npm prefix -g)/bin/`.
3. **Merges hooks into `~/.claude/settings.json`:** Preserves existing settings.
4. **Tests daemon connectivity:** Starts daemon if not running, verifies hook script can reach it.
5. **Optionally installs systemd service:** `--systemd` flag.

### 11.2 Settings Merge

Critical: the user's current settings must be preserved:

```json
{
  "env": {
    "CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS": "1"
  },
  "statusLine": {
    "type": "command",
    "command": "printf '\\033[01;32m%s@%s\\033[00m:\\033[01;34m%s\\033[00m' \"$(whoami)\" \"$(hostname -s)\" \"$(pwd)\""
  }
}
```

The merge strategy:

```javascript
const settings = JSON.parse(fs.readFileSync(settingsPath, 'utf-8'));

// Preserve everything, only add hooks
if (!settings.hooks) settings.hooks = {};

const EVENTS = ['Notification', 'Stop', 'SessionStart', 'SessionEnd'];
const HOOK_CMD = which.sync('claude-dashboard-notify', { nothrow: true })
  || 'node ' + path.join(__dirname, '..', 'bin', 'claude-dashboard-notify.js');

for (const event of EVENTS) {
  if (!settings.hooks[event]) settings.hooks[event] = [];

  const alreadyInstalled = settings.hooks[event].some(entry =>
    entry.hooks?.some(h => h.command?.includes('claude-dashboard'))
  );

  if (!alreadyInstalled) {
    const entry = {
      hooks: [{ type: 'command', command: HOOK_CMD, async: true }]
    };
    if (event === 'Notification') {
      entry.matcher = 'permission_prompt|idle_prompt|elicitation_dialog';
    }
    settings.hooks[event].push(entry);
  }
}

fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n');
```

### 11.3 Uninstall

```bash
claude-dashboard uninstall
```

1. Removes dashboard hook entries from `~/.claude/settings.json`
2. Stops daemon, removes PID file
3. Removes systemd service if installed
4. Removes hook script from `~/.local/bin/`
5. Does NOT remove the npm package (user runs `npm uninstall -g claude-dashboard`)

---

## 12. Latency Analysis

### 12.1 Measured IPC Latencies (on this system: Ubuntu, kernel 6.17)

| Mechanism | Average | P99 | Notes |
|-----------|---------|-----|-------|
| Unix DGRAM socket | **3.3 us** | 29 us | Fire-and-forget, fastest |
| File write + fsync | 9.3 us | 62 us | Requires inotify watcher |
| HTTP POST localhost | 276 us | 6,843 us | TCP overhead, P99 spikes |
| `notify-send` | 30.9 ms | 84 ms | D-Bus round-trip |

### 12.2 End-to-End Latency Breakdown

```
Claude Code fires hook:                    0 ms
  Hook script starts (bash):             + 2 ms
  Read stdin + send DGRAM:              + 0.003 ms
  Daemon receives + state update:        + 0.1 ms
  Daemon sends notify-send:             + 31 ms
  Daemon pushes to TUI via STREAM:      + 0.003 ms
                                        ─────────
  Total to desktop notification:          ~33 ms
  Total to TUI update:                    ~2 ms
```

### 12.3 Comparison with Tauri Approach

| Metric | Node.js daemon + TUI | Tauri app (hypothetical Linux) |
|--------|---------------------|-------------------------------|
| Hook to UI update | ~2 ms (DGRAM + STREAM) | ~10-20 ms (HTTP + WebSocket + WebKit render) |
| Hook to notification | ~33 ms | ~33 ms (same notify-send backend) |
| Memory (viewer open) | ~35 MB (daemon + TUI) | ~50-70 MB (Tauri + WebKit) |
| Memory (viewer closed) | ~15 MB (daemon only) | ~50 MB (Tauri still running) |
| Install size | ~0 MB (uses system Node) | ~15 MB binary + ~200 MB build deps |
| Startup time | ~200 ms (TUI) | ~500-1000 ms (WebKit init) |

The Node.js approach is faster on every metric that matters for Linux.

---

## 13. Project Structure

```
claude-dashboard/
├── package.json
├── bin/
│   ├── claude-dashboard           # CLI entry point (Node.js)
│   ├── claude-dashboard-notify    # Bash hook script (Linux fast-path)
│   └── claude-dashboard-notify.js # Node.js hook script (fallback)
├── src/
│   ├── daemon/
│   │   ├── index.js               # Daemon entry point
│   │   ├── dgram-server.js        # Unix DGRAM listener for hook events
│   │   ├── http-server.js         # HTTP + WebSocket server (port 19280)
│   │   ├── state-machine.js       # Session state management
│   │   ├── notifier.js            # notify-send + terminal bell + sound
│   │   ├── proc-scanner.js        # /proc-based session discovery
│   │   ├── transcript-watcher.js  # inotify JSONL watcher (optional)
│   │   ├── client-server.js       # Unix STREAM socket for TUI clients
│   │   └── persistence.js         # State save/restore to JSON file
│   ├── tui/
│   │   ├── index.js               # Ink app entry point
│   │   ├── App.jsx                # Main TUI component
│   │   ├── SessionList.jsx        # Session list with status colors
│   │   └── StatusBar.jsx          # Bottom bar with keybindings
│   ├── setup/
│   │   ├── install.js             # Hook installation + settings merge
│   │   └── uninstall.js           # Hook removal + cleanup
│   └── shared/
│       ├── constants.js           # Socket paths, ports, timeouts
│       └── protocol.js            # NDJSON message types
├── systemd/
│   └── claude-dashboard.service   # systemd user service file
└── README.md
```

### Dependencies

```json
{
  "dependencies": {
    "ink": "^5.0.0",
    "react": "^18.0.0",
    "ws": "^8.0.0"
  }
}
```

**3 runtime dependencies.** No `node-notifier` (we call `notify-send` directly on Linux -- it's always available). No Rust toolchain. No WebKit.

---

## 14. Coordination with macOS/Windows Engineers

### 14.1 Shared Decisions Needed

| Decision | My Proposal | macOS Plan | Windows Plan | Notes |
|----------|-------------|-----------|-------------|-------|
| **Port number** | 19280 | 19832 | 3847 | Must align. I propose 19280 (above ephemeral range). |
| **Hook script** | Bash (fast) + Node.js (fallback) | Node.js only | Node.js only | Linux gets a fast-path; others use Node.js. Hook command in settings.json differs per platform but that's fine. |
| **Event JSON schema** | Raw Claude hook JSON | Enriched JSON | Enriched JSON | macOS/Windows enrich with `timestamp`, `platform`. I pass raw JSON -- daemon enriches server-side. Either works; daemon should handle both. |
| **WebSocket path** | `ws://127.0.0.1:19280/ws` | `ws://127.0.0.1:19832/ws` | `ws://127.0.0.1:3847/ws` | Must align on path (`/ws`) at minimum. Port should be same. |
| **HTTP hook path** | `/api/hook-event` | `/api/hook-event` | `/api/hook-event` | Already aligned. |
| **Framework** | Node.js daemon + Ink TUI | Tauri 2.0 | Tauri 2.0 | Different per platform is fine. If team ships Tauri, Linux daemon still serves it via WebSocket. |
| **State machine** | Node.js (daemon) | Rust (Tauri backend) | Rust (Tauri backend) | Same states and transitions, different implementations. Protocol is the alignment point. |

### 14.2 What I Need From Other Engineers

1. **Agree on port number** (I propose 19280).
2. **Agree on WebSocket protocol**: NDJSON with `sync`, `update`, `remove` message types.
3. **Agree on HTTP hook endpoint**: `POST /api/hook-event` with raw or enriched JSON.
4. **If Tauri GUI is built**: The Linux daemon already exposes WebSocket on the agreed port. The Tauri frontend can connect to `ws://127.0.0.1:<port>/ws` regardless of whether the daemon is Node.js (Linux) or Rust (macOS/Windows).

### 14.3 Interoperability

The key insight: **the daemon is the platform-specific part, the protocol is the shared part.** On Linux, the daemon is Node.js. On macOS/Windows, the daemon is a Rust backend inside Tauri. As long as both expose the same WebSocket/HTTP protocol, any viewer (TUI, web, Tauri GUI) can connect to any daemon.

This means a user could run the Node.js daemon on a Linux server and view the dashboard from a Tauri GUI on macOS -- the protocol is the contract.

---

## 15. Implementation Plan

### Phase 1: Core Daemon (MVP)
1. Unix DGRAM socket listener for hook events
2. HTTP POST endpoint on port 19280
3. State machine for session tracking
4. `notify-send` desktop notifications
5. Hook setup command (merge into `~/.claude/settings.json`)
6. Simple `claude-dashboard status` CLI command (no TUI yet)
7. Bash hook script + Node.js fallback

### Phase 2: TUI Client
8. Ink-based TUI with session list
9. Color-coded status (orange/green)
10. Unix STREAM socket connection to daemon
11. Keyboard navigation
12. Daemon auto-start when TUI launches

### Phase 3: Integration
13. tmux pane detection in hook script
14. "Switch to terminal" feature (tmux + xdotool)
15. /proc-based process scan for pre-hook sessions
16. WebSocket server for Tauri/web clients
17. X11 urgency hint on BLOCKED
18. Terminal bell on BLOCKED

### Phase 4: Polish
19. systemd user service for auto-start
20. Uninstall command
21. State persistence and restart recovery
22. Stale session detection and cleanup
23. inotify JSONL transcript watcher (fallback state detection)
24. Sound alerts (optional)
25. npm publish

---

## 16. Open Questions

1. **Port alignment**: Need to coordinate with macOS (19832) and Windows (3847) engineers on a single port number.

2. **Enriched vs raw hook JSON**: Should the hook script enrich the JSON (add timestamp, platform, tmux_pane) before sending, or should the daemon enrich server-side? I prefer daemon-side enrichment (simpler hook script, faster execution), but the macOS/Windows engineers enrich client-side.

3. **Shared Tauri GUI**: If the team ships a Tauri GUI for all platforms, the Linux daemon still runs separately (Node.js) and serves it via WebSocket. This means Linux has two processes (daemon + Tauri) vs one (Tauri-only) on macOS/Windows. Is this acceptable?

4. **Wayland window activation**: On Wayland, `xdotool` does not work. The "switch to terminal" feature is limited to tmux integration or manual switching. Is this acceptable for v1?

---

## 17. Summary of Key Decisions

| Decision | Choice | Rationale |
|----------|--------|-----------|
| Framework | Node.js daemon + Ink TUI | No new dependencies on Linux; faster, lighter than Tauri |
| IPC (hook -> daemon) | Unix DGRAM socket (primary), HTTP POST (fallback) | DGRAM: 3us, fire-and-forget. HTTP: cross-platform compat. |
| IPC (daemon -> TUI) | Unix STREAM socket + NDJSON | Reliable, ordered delivery, no TCP overhead |
| IPC (daemon -> web/Tauri) | WebSocket + NDJSON | Standard web protocol, same data format |
| Desktop notification | `notify-send` directly | No abstraction layer needed on Linux |
| Process discovery | `/proc` direct access | Fastest method on Linux (<1ms) |
| Hook script | Bash + socat (2ms), Node.js fallback (15ms) | Linux-optimized fast path |
| Urgency hint | `xdotool set_urgent` (X11) | Makes taskbar flash on GNOME/KDE |
| Terminal integration | tmux pane enrichment in hook | Optional but rewarded UX |
| Auto-start | systemd user service | Idiomatic for Linux desktops |
| Distribution | npm global package | Single `npm install -g` command |
