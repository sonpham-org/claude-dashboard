# Contributing to Claude Dashboard

Thank you for your interest in contributing. This document covers the development setup, code conventions, and PR process.

## Development Setup

### Prerequisites

- Node.js 18+ (22+ recommended)
- npm
- A working Claude Code installation (for end-to-end testing)

### Getting Started

```bash
git clone https://github.com/anthropics/claude-dashboard.git
cd claude-dashboard
npm install
```

### Running in Development

You need two terminals:

```bash
# Terminal 1: Backend server
node src/server.js

# Terminal 2: Frontend dev server (hot reload)
npm run dev
```

The Vite dev server runs on port 5173 and proxies API/WebSocket requests to the backend on port 19832 (configured in `vite.config.ts`).

### Building

```bash
npm run build     # Compile React frontend to dist/
npm run preview   # Preview the production build
```

### Testing

```bash
npm test          # Run all tests via Vitest
```

### Manual Testing

Simulate hook events without running Claude Code:

```bash
# Simulate a new session
curl -X POST http://localhost:19832/hook \
  -H 'Content-Type: application/json' \
  -d '{"event":"sessionstart","session_id":"test-1","cwd":"/tmp/myproject","timestamp":"2026-01-01T00:00:00Z"}'

# Simulate a permission prompt (BLOCKED state)
curl -X POST http://localhost:19832/hook \
  -H 'Content-Type: application/json' \
  -d '{"event":"notification","session_id":"test-1","cwd":"/tmp/myproject","notification_type":"permission_prompt","message":"Permission needed: Bash","timestamp":"2026-01-01T00:00:05Z"}'

# Simulate task complete (DONE state)
curl -X POST http://localhost:19832/hook \
  -H 'Content-Type: application/json' \
  -d '{"event":"stop","session_id":"test-1","cwd":"/tmp/myproject","timestamp":"2026-01-01T00:00:10Z"}'

# Simulate session end
curl -X POST http://localhost:19832/hook \
  -H 'Content-Type: application/json' \
  -d '{"event":"sessionend","session_id":"test-1","cwd":"/tmp/myproject","timestamp":"2026-01-01T00:00:15Z"}'
```

## Code Structure

```
src/
  server.js          # Backend: HTTP server, WebSocket, state machine, notifications
  installer.js       # Hook installer/uninstaller (settings.json merge logic)
  notify.mjs         # Hook script (copied to ~/.claude-dashboard/ at install time)
  cli.js             # CLI command router
  frontend/
    App.tsx          # Root React component
    types.ts         # Shared TypeScript types
    styles.css       # All styles and animations
    hooks/           # React hooks (Zustand stores + WebSocket + notifications)
    components/      # React components (TabBar, SplitPaneContainer, SessionPane, StatusBadge)
```

### Key Design Decisions

- **Backend has zero framework dependencies** -- just `node:http` + `ws`. Keep it that way.
- **Frontend uses React + Zustand** -- needed for the VS Code-style tabbed layout with react-resizable-panels.
- **Hook script (`notify.mjs`) has zero npm dependencies** -- it uses only Node.js built-in modules. This is intentional so it can be copied standalone to `~/.claude-dashboard/`.
- **All hooks are `async: true`** -- they must never block Claude Code.
- **The installer is idempotent** -- running `install` multiple times is safe. It removes old dashboard hooks before adding new ones.

## Pull Request Process

1. Fork the repository and create a feature branch from `main`
2. Make your changes
3. Ensure tests pass: `npm test`
4. Ensure the build succeeds: `npm run build`
5. Test on at least one platform (Linux, macOS, or Windows)
6. Open a PR with a clear description of what changed and why

### PR Guidelines

- Keep PRs focused. One feature or fix per PR.
- Include a test if you're fixing a bug.
- Don't change unrelated code. Avoid reformatting files you didn't modify.
- Update documentation if your change affects user-facing behavior.

## Areas for Contribution

### Good first issues

- Improve error messages in the CLI
- Add keyboard shortcuts to the dashboard UI
- Add a dark/light theme toggle
- Improve the empty state UI

### Larger contributions

- JSONL transcript parsing as a fallback detection mechanism (see REQUIREMENTS.md section 3.3)
- Tab rename (double-click to edit)
- Drag-and-drop sessions between tabs
- Sound alert option for BLOCKED state
- Tauri native wrapper for system tray and taskbar flashing

## Code Style

- TypeScript strict mode is enabled for frontend code
- Backend code is plain JavaScript (ES modules)
- No linter is configured yet -- follow the existing code style
- Prefer clear, readable code over clever abstractions

## Reporting Issues

Open an issue on GitHub with:
- Your platform (Linux/macOS/Windows) and Node.js version
- Steps to reproduce
- Expected vs actual behavior
- Any relevant logs from the dashboard server output
