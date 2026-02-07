# Claude Dashboard - Requirements Document

**Version:** 1.3
**Date:** 2026-02-07
**Author:** Project Manager

## 1. Problem Statement

When running multiple Claude Code CLI sessions simultaneously, the user cannot efficiently monitor all instances. Permission prompts block progress until answered, but the user often misses them because they're focused on another terminal. This leads to idle sessions and wasted time. The user needs a unified dashboard with clear visual notifications.

**Key constraint:** The user usually approves permission prompts but NOT always, so auto-approve (`--dangerously-skip-permissions`) is NOT acceptable.

## 2. Target Platforms

All three major desktop platforms must be supported:

| Platform | Priority | Notes |
|----------|----------|-------|
| **Linux** | P0 | Ubuntu 24.04+, kernel 6.x. Primary dev/test platform. |
| **macOS** | P0 | macOS 13+ (Ventura). Large portion of developer user base. |
| **Windows** | P0 | Windows 10/11. Claude Code runs via WSL2 and native installs. |

Two architecture approaches to evaluate: **Web UI** (browser-based, inherently cross-platform) and **Native app** (Tauri/Electron/Qt, requires per-platform build).

### 2.1 Cross-Platform Implications

The hooks system and `~/.claude/settings.json` work identically on all platforms -- this is the core advantage. Platform-specific concerns are limited to:

1. **Notification delivery** (see Section 3.4)
2. **IPC mechanism** (Unix sockets not available on Windows without WSL)
3. **File watching** (inotify on Linux, FSEvents on macOS, ReadDirectoryChangesW on Windows)
4. **Process discovery** (`/proc` on Linux, `ps` on macOS, `tasklist`/`wmic` on Windows)
5. **Settings path** (`~/.claude/` on Linux/macOS, `%USERPROFILE%\.claude\` on Windows)
6. **Hook command syntax** (bash scripts on Linux/macOS, need cross-platform hook command or .cmd wrapper on Windows)

## 3. Core Requirements

### 3.1 Multi-Instance Monitoring

| ID | Requirement | Priority |
|-----|------------|----------|
| M1 | Display all running Claude Code sessions in a single view | P0 |
| M2 | Show each session's current status: WORKING, BLOCKED, DONE, ERROR | P0 |
| M3 | Show which project/directory each session is working in | P0 |
| M4 | Show a brief description of what each session is currently doing (last tool call or status message) | P1 |
| M5 | Support at least 10 concurrent sessions without performance degradation | P1 |
| M6 | Auto-discover running Claude Code sessions (no manual registration) | P1 |
| M7 | Show session uptime / time since last activity | P2 |

### 3.1.1 Layout: VS Code-Style Tabbed Terminal Groups

The UI layout should follow the VS Code integrated terminal model:

- **Tabs**: Each tab represents a logical group of related sessions (e.g., "frontend work", "backend API", "data pipeline"). Users can create, rename, and close tabs.
- **Split panes within a tab**: Inside each tab, individual Claude sessions are shown as split terminal panes (vertical or horizontal splits, like VS Code's split terminal). Each pane shows one session with its status indicator.
- **Tab-level status**: Each tab should aggregate the status of its child sessions. If ANY session in a tab is BLOCKED, the tab itself shows an ORANGE indicator. If all sessions are DONE, the tab shows GREEN.
- **Drag and drop**: Users can drag sessions between tabs to reorganize groupings.
- **Default behavior**: New sessions are added to the currently active tab. A "+" button creates a new tab.

| ID | Requirement | Priority |
|-----|------------|----------|
| L1 | Tabbed interface where each tab groups related Claude sessions | P0 |
| L2 | Split-pane view within each tab showing individual sessions side by side | P0 |
| L3 | Tab-level aggregated status indicator (BLOCKED if any child is blocked, DONE if all done) | P0 |
| L4 | Ability to create, rename, and close tabs | P1 |
| L5 | Drag-and-drop sessions between tabs | P2 |
| L6 | Resizable split panes (vertical and horizontal) | P1 |
| L7 | Single-click on a pane to focus/expand it, double-click to maximize | P1 |

### 3.2 Notification System

| ID | Requirement | Priority |
|-----|------------|----------|
| N1 | ORANGE flash/highlight when any session is BLOCKED (waiting for permission or user input) | P0 |
| N2 | GREEN flash/highlight when any session has completed its work (DONE) | P0 |
| N3 | Notifications must be visible even when the dashboard is not in focus (system-level notification or persistent visual indicator) | P0 |
| N4 | Audio alert option for BLOCKED state (configurable, off by default) | P2 |
| N5 | Notification should indicate WHICH session needs attention | P0 |
| N6 | Distinguish between permission prompts and other input requests (AskUserQuestion / elicitation_dialog) | P1 |

### 3.3 State Detection via Hooks

The PRIMARY mechanism for detecting state changes is **Claude Code's hooks system**. The dashboard MUST use hooks configured in `~/.claude/settings.json` (user-level, applies to all projects).

#### Required Hook Events

| Hook Event | Matcher | Purpose | State Transition |
|-----------|---------|---------|-----------------|
| `Notification` | `permission_prompt` | Permission dialog appeared | -> BLOCKED (orange) |
| `Notification` | `idle_prompt` | Claude is idle, waiting for input | -> BLOCKED (orange) |
| `Notification` | `elicitation_dialog` | Claude asks a question (AskUserQuestion) | -> BLOCKED (orange) |
| `Stop` | (none) | Claude finished responding | -> DONE (green) |
| `SessionStart` | (none) | New session started or resumed | -> WORKING |
| `SessionEnd` | (none) | Session terminated | -> ENDED (remove from view or grey out) |
| `PreToolUse` | (none, async) | Claude is actively working | -> WORKING (heartbeat) |

#### Hook Input Fields Available

Each hook receives JSON on stdin with these common fields:
- `session_id` - unique session identifier (KEY for correlating events)
- `transcript_path` - path to conversation JSON
- `cwd` - current working directory (shows which project)
- `hook_event_name` - which event fired
- `message` / `title` - (Notification only) human-readable description

The `Notification` event also provides `notification_type` for matcher filtering.

#### Hook Configuration Template

Hooks will be command-type hooks that send events to the dashboard backend. Example structure for `~/.claude/settings.json`:

```json
{
  "hooks": {
    "Notification": [
      {
        "matcher": "permission_prompt|idle_prompt|elicitation_dialog",
        "hooks": [
          {
            "type": "command",
            "command": "claude-dashboard-notify",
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
            "command": "claude-dashboard-notify",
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
            "command": "claude-dashboard-notify",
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
            "command": "claude-dashboard-notify",
            "async": true
          }
        ]
      }
    ]
  }
}
```

**Important:** All hooks should be `async: true` so they don't block Claude's work. The hook command reads JSON from stdin and forwards it to the dashboard backend (via HTTP POST, Unix socket, or file-based IPC).

**Cross-platform hook command:** The `command` field runs a shell command. On Linux/macOS this runs in bash; on Windows it runs in cmd/PowerShell. Options:
1. **Node.js script** (recommended): `node /path/to/claude-dashboard-notify.js` works on all platforms. Node.js is already installed (Claude Code requires it).
2. **Platform-specific scripts**: Installer detects OS and writes the appropriate command (bash script vs .cmd/.ps1 script).
3. **Compiled binary**: A single Go/Rust binary per platform. Fastest but requires pre-built binaries.

#### Fallback: JSONL Transcript Parsing (P2)

Claude Code writes session transcripts to `~/.claude/projects/`. These JSONL files can be watched with platform-native file watchers (`inotify` on Linux, `FSEvents` on macOS, `ReadDirectoryChangesW` on Windows -- all near-instant). Cross-platform libraries like `chokidar` (Node.js) or `notify` (Rust) abstract these differences. The `claude-code-ui` project demonstrates an XState state machine approach that combines hooks + JSONL parsing for robust state detection. This is NOT required for v1 MVP but should be considered for robustness.

### 3.4 Notification Delivery

The dashboard must deliver notifications through at least one of these channels:

| Channel | Approach | Requirement |
|---------|----------|-------------|
| Desktop notification | Platform-specific (see table below) | P0 - must work even when dashboard is not focused |
| Dashboard UI | Color flash (orange/green) on the session card | P0 |
| Browser notification | Web Notifications API (Web UI approach only) | P1 |
| Terminal bell | `\a` (BEL character) for tmux/terminal users | P2 |
| Sound | Platform-specific (see table below) | P2 |

#### Platform-Specific Desktop Notification Methods

| Platform | Desktop Notification | Sound Alert |
|----------|---------------------|-------------|
| **Linux** | `notify-send` via D-Bus (libnotify). Requires a running notification daemon (GNOME, KDE, etc.) | `paplay` (PulseAudio/PipeWire) or `aplay` (ALSA) |
| **macOS** | `terminal-notifier` (brew install) or `osascript -e 'display notification ...'` (built-in). Also supports `NSUserNotificationCenter` via native bindings. | `afplay /System/Library/Sounds/*.aiff` (built-in) |
| **Windows** | PowerShell toast notifications via `New-BurntToastNotification` (BurntToast module) or `[Windows.UI.Notifications]` WinRT API. For native apps, Win32 `Shell_NotifyIcon` API. | `[System.Media.SystemSounds]::Exclamation.Play()` or `powershell (New-Object Media.SoundPlayer ...).PlaySync()` |

**Recommendation for engineers:** Use a cross-platform notification library (e.g., `node-notifier` for Node.js, `notify-rust` for Rust/Tauri) rather than calling platform commands directly. This abstracts the platform differences behind a single API.

### 3.5 Installation & Setup

| ID | Requirement | Priority |
|-----|------------|----------|
| S1 | One-command install that sets up both the dashboard app and the hook configuration | P0 |
| S2 | Must not overwrite existing user hooks in settings.json (merge, not replace) | P0 |
| S3 | Uninstall command that cleanly removes hooks | P1 |
| S4 | No root/sudo required for installation | P0 |
| S5 | Minimal dependencies (the fewer the better) | P1 |

## 4. Architecture Constraints

### 4.1 Communication: Hooks -> Dashboard

The hook commands need to communicate events to the dashboard. Options (engineers should evaluate):

1. **HTTP POST to localhost** - hook script sends JSON to a local web server. **Recommended: works identically on all platforms.**
2. **Unix domain socket** - lower overhead, no port conflicts. Linux/macOS only; Windows requires named pipes (`\\.\pipe\...`) which have different semantics.
3. **File-based** - hook writes to a watched directory (simplest, most robust). Cross-platform but higher latency.
4. **Named pipe (FIFO)** - lightweight IPC. Linux/macOS `mkfifo`; Windows named pipes are different. Not recommended for cross-platform.

**Cross-platform recommendation:** HTTP POST to localhost is the strongest cross-platform option. It works identically on all three platforms, requires no platform-specific code, and `curl` (Linux/macOS) / `Invoke-WebRequest` (Windows) are universally available.

Requirements for the IPC mechanism:
- Must be fast (< 50ms latency from hook firing to dashboard update)
- Must handle the dashboard being temporarily unavailable (hooks should not fail/hang)
- Must handle concurrent writes from multiple sessions
- Must work on Linux, macOS, AND Windows without platform-specific hook scripts (or provide per-platform hook scripts)

### 4.2 Session Discovery

Two complementary approaches:
1. **Hook-based** (primary): Sessions announce themselves via `SessionStart` hook. Cross-platform -- works identically everywhere.
2. **Process scan** (fallback): Scan for running `claude` processes. Platform-specific:
   - Linux: `/proc` filesystem or `pgrep`/`ps aux`
   - macOS: `ps aux` / `pgrep`
   - Windows: `tasklist`, `wmic process`, or `Get-Process` (PowerShell)

### 4.3 Existing Settings Preservation

The settings file location varies by platform:
- Linux/macOS: `~/.claude/settings.json`
- Windows: `%USERPROFILE%\.claude\settings.json`

The user's current `~/.claude/settings.json` contains:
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

The installer MUST preserve these existing settings and merge hook configuration alongside them.

## 5. Edge Cases & Error Handling

| Scenario | Expected Behavior |
|----------|-------------------|
| Dashboard not running when hook fires | Hook should fail silently (exit 0), not block Claude |
| Session crashes without SessionEnd | Dashboard should detect stale sessions (no heartbeat for N minutes) and mark them as UNKNOWN/CRASHED |
| Multiple permission prompts in rapid succession | Each should generate its own notification; dashboard shows count of pending prompts |
| Session started before dashboard installed | Process scan fallback discovers it; status shown as UNKNOWN until next hook event |
| Dashboard restarts | Should recover state from any persistent storage or re-discover via process scan |
| Hook command not found (not on PATH) | Claude Code shows warning; installer should add to PATH or use absolute paths |
| Very long session (hours/days) | Dashboard should not leak memory; old completed sessions can be archived |
| Agent teams (multiple subagents per session) | SubagentStart/SubagentStop hooks are available but NOT required for v1. The session_id groups all activity. |
| `notification_type` field missing in hook event | Known bug (reported Nov 2025). Hook script MUST fall back to parsing the `message` field content if `notification_type` is absent |
| Hooks are snapshots at startup | Claude Code captures hooks at session start. Sessions started BEFORE hook installation won't have hooks. User must restart those sessions or rely on process-scan fallback |
| Plan approval prompts not triggering hooks | Known gap (issue #19283). Dashboard should note this as a known limitation in v1 |

## 6. Known Risks (from Research)

| Risk | Impact | Mitigation |
|------|--------|------------|
| `notification_type` field sometimes missing in Notification hook events | Hook matcher may not fire; dashboard misses BLOCKED state | Use broad matcher + parse `message` field as fallback in the hook script |
| No dedicated hook for AskUserQuestion (issue #13830) | Dashboard may miss some user-input-needed states. The `idle_prompt` notification only fires after ~60 seconds of inactivity, so worst case there is a **60-second delay** before the dashboard shows BLOCKED for these edge cases. | `elicitation_dialog` Notification matcher covers some cases; `idle_prompt` covers others but with up to 60s delay. Accept as v1 known limitation. JSONL transcript parsing as secondary fallback (P2) could reduce this gap. |
| Plan approval prompts don't always trigger hooks (issue #19283) | Dashboard may miss plan-mode approval requests | Accept as v1 limitation; document for users |
| Hooks are snapshots captured at session startup | Sessions started before installation have no hooks | Process scan fallback + prompt user to restart existing sessions |
| Existing tools in this space (7 found) but none fully solve the problem | Potential for code reuse, but no drop-in solution | Consider forking/learning from `claude-code-ui` (best architecture: XState state machine + hooks + JSONL) and `claude-code-monitor` (best UX) |
| Cross-platform complexity (Linux + macOS + Windows) | Notification delivery, IPC, process discovery, and hook commands all vary by platform | Use cross-platform abstractions: HTTP POST for IPC, Node.js for hook scripts, `node-notifier`/`notify-rust` for notifications. Web UI approach is inherently cross-platform for the frontend. |
| Windows hook command syntax differs from Linux/macOS | Bash scripts won't run natively on Windows; cmd/PowerShell have different syntax | Use Node.js script as hook command (Node.js is a Claude Code prerequisite on all platforms) |

## 7. Non-Requirements (Explicitly Out of Scope for v1)

- Remote monitoring (dashboard only needs to work on localhost)
- Mobile notifications
- Responding to permission prompts FROM the dashboard (user responds in the original terminal)
- Session management (starting/stopping Claude sessions from the dashboard)
- Conversation content display (only status, not what Claude is saying)
- Multi-user support

## 8. Future Considerations (v2+)

- Respond to permission prompts directly from the dashboard UI
- View conversation transcript in the dashboard
- Start/stop/restart sessions from the dashboard
- Push notifications to phone via Pushover/Ntfy
- Session grouping by project
- Historical analytics (time spent blocked vs working)

## 9. Acceptance Criteria

The MVP is complete when:

1. A user can install the dashboard with a single command
2. Starting a Claude Code session in any terminal automatically registers it in the dashboard
3. The dashboard shows all active sessions with their current status
4. When any session hits a permission prompt, an ORANGE notification appears within 2 seconds
5. When any session finishes, a GREEN notification appears within 2 seconds
6. The notification is visible even when the dashboard window/tab is not focused
7. The user can identify WHICH session needs attention from the notification
8. The dashboard works on **all three platforms**: Linux (Ubuntu 24.04+), macOS (13+), and Windows (10/11)
9. Desktop notifications work natively on each platform (`notify-send` / `terminal-notifier`/`osascript` / PowerShell toast)
10. Existing Claude Code settings are preserved during installation
11. Hooks don't measurably slow down Claude Code's operation (async hooks)
12. Hook command works on all platforms without requiring platform-specific user configuration (installer handles it)
