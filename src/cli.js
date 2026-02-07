#!/usr/bin/env node
// claude-dashboard CLI entry point
//
// Commands:
//   start     - Start the dashboard server
//   install   - Install Claude Code hooks
//   uninstall - Remove Claude Code hooks
//   status    - Show current session states

import http from 'node:http';

const command = process.argv[2];

switch (command) {
  case 'start':
  case 'serve': {
    import('./server.js');
    break;
  }

  case 'install':
  case 'setup': {
    const { install } = await import('./installer.js');
    install();
    break;
  }

  case 'uninstall':
  case 'remove': {
    const { uninstall } = await import('./installer.js');
    uninstall();
    break;
  }

  case 'status': {
    const port = process.env.CLAUDE_DASHBOARD_PORT || 19832;
    const req = http.get(`http://127.0.0.1:${port}/api/sessions`, (res) => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => {
        try {
          const sessions = JSON.parse(data);
          if (sessions.length === 0) {
            console.log('No active sessions.');
            return;
          }
          console.log(`${sessions.length} active session(s):\n`);
          const statusColors = {
            blocked: '\x1b[43m\x1b[30m BLOCKED \x1b[0m',
            working: '\x1b[44m\x1b[37m WORKING \x1b[0m',
            done:    '\x1b[42m\x1b[30m  DONE   \x1b[0m',
            stale:   '\x1b[100m\x1b[37m  STALE  \x1b[0m',
            ended:   '\x1b[90m  ENDED  \x1b[0m',
          };
          for (const s of sessions) {
            const project = s.cwd ? s.cwd.split('/').pop() : 'unknown';
            const badge = statusColors[s.status] || s.status;
            const msg = s.message ? ` - ${s.message}` : '';
            console.log(`  ${badge}  ${project}${msg}`);
          }
        } catch {
          console.log('Failed to parse response.');
        }
      });
    });
    req.on('error', () => {
      console.log('Dashboard is not running. Start it with: claude-dashboard start');
    });
    req.setTimeout(2000, () => {
      console.log('Dashboard is not responding.');
      req.destroy();
    });
    break;
  }

  default: {
    console.log('claude-dashboard - Multi-instance Claude Code session monitor\n');
    console.log('Usage: claude-dashboard <command>\n');
    console.log('Commands:');
    console.log('  start      Start the dashboard server');
    console.log('  install    Install Claude Code hooks');
    console.log('  uninstall  Remove Claude Code hooks');
    console.log('  status     Show current session states');
    console.log('');
    console.log('Environment:');
    console.log('  CLAUDE_DASHBOARD_PORT  Server port (default: 19832)');
    if (!command) process.exit(0);
    process.exit(1);
  }
}
