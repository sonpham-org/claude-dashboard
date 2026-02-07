#!/usr/bin/env node
// claude-dashboard notify script
//
// Hook script for Claude Code. Reads hook event JSON from stdin and POSTs
// it to the claude-dashboard server. Uses only Node.js built-in modules.
//
// Installed by `claude-dashboard install` into ~/.claude-dashboard/notify.mjs
// Referenced from ~/.claude/settings.json hook commands.
//
// MUST: fail silently if dashboard is not running (exit 0).
// MUST: have no external dependencies.

import http from 'node:http';
import path from 'node:path';
import { readFileSync } from 'node:fs';

const DEFAULT_PORT = 19832;

function getPort() {
  // Check environment variable first
  if (process.env.CLAUDE_DASHBOARD_PORT) {
    const port = parseInt(process.env.CLAUDE_DASHBOARD_PORT, 10);
    if (port > 0 && port < 65536) return port;
  }
  // Check config file for port override
  try {
    const home = process.env.HOME || process.env.USERPROFILE || '';
    const configPath = path.join(home, '.claude-dashboard', 'config.json');
    const config = JSON.parse(readFileSync(configPath, 'utf8'));
    if (config.port > 0 && config.port < 65536) return config.port;
  } catch {
    // Config file doesn't exist or is invalid -- use default
  }
  return DEFAULT_PORT;
}

let input = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', (chunk) => { input += chunk; });
process.stdin.on('end', () => {
  try {
    const event = JSON.parse(input);

    const payload = JSON.stringify({
      event: event.hook_event_name || 'unknown',
      session_id: event.session_id || null,
      cwd: event.cwd || null,
      notification_type: event.notification_type || null,
      message: event.message || event.title || null,
      transcript_path: event.transcript_path || null,
      timestamp: new Date().toISOString(),
      platform: process.platform
    });

    const port = getPort();

    const req = http.request({
      hostname: '127.0.0.1',
      port,
      path: '/hook',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload)
      },
      timeout: 2000
    }, (res) => {
      // Drain response so the socket can close
      res.resume();
    });

    req.on('error', () => {
      // Dashboard not running -- fail silently
    });
    req.on('timeout', () => {
      req.destroy();
    });

    req.write(payload);
    req.end();
  } catch {
    // Malformed JSON or other error -- fail silently, never block Claude
    process.exit(0);
  }
});

// If stdin is empty (no pipe), exit after a short timeout
setTimeout(() => process.exit(0), 3000);
