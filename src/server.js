#!/usr/bin/env node
// claude-dashboard server
//
// Node.js backend that:
// 1. Receives hook events from Claude Code via POST /hook
// 2. Maintains session state machine (working/blocked/done/ended/stale)
// 3. Broadcasts updates to connected WebSocket clients
// 4. Sends desktop notifications on BLOCKED and DONE transitions
// 5. Serves the built React frontend as static files

'use strict';

import { createServer } from 'node:http';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { join, extname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';

const __dirname = fileURLToPath(new URL('.', import.meta.url));

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const PORT = parseInt(process.env.CLAUDE_DASHBOARD_PORT || '19832', 10);
const HOST = process.env.CLAUDE_DASHBOARD_HOST || '0.0.0.0';
const STALE_TIMEOUT_MS = 5 * 60 * 1000; // 5 minutes
const STALE_CHECK_INTERVAL_MS = 30 * 1000; // check every 30s
const DIST_DIR = join(__dirname, '..', 'dist');

// ---------------------------------------------------------------------------
// Session state machine
// ---------------------------------------------------------------------------

/** @type {Map<string, object>} */
const sessions = new Map();

/**
 * Derive session status from a hook event.
 * Matches the frontend's deriveStatus logic in useSessions.ts.
 */
function deriveStatus(event) {
  const eventName = (event.event || '').toLowerCase();

  if (eventName === 'notification') {
    const notifType = (event.notification_type || '').toLowerCase();
    const message = (event.message || '').toLowerCase();
    let block_reason = 'unknown';
    if (notifType.includes('permission_prompt') || message.includes('permission')) {
      block_reason = 'permission_prompt';
    } else if (notifType.includes('idle_prompt')) {
      block_reason = 'idle_prompt';
    } else if (notifType.includes('elicitation_dialog')) {
      block_reason = 'elicitation_dialog';
    }
    return { status: 'blocked', block_reason };
  }

  if (eventName === 'stop') return { status: 'done' };
  if (eventName === 'sessionstart') return { status: 'working' };
  if (eventName === 'sessionend') return { status: 'ended' };
  if (eventName === 'pretooluse') return { status: 'working' };

  return { status: 'working' };
}

/**
 * Process a hook event: update session state and return the updated session.
 * Returns { session, previousStatus } or null if session_id is missing.
 */
function handleHookEvent(event) {
  if (!event.session_id) return null;

  const existing = sessions.get(event.session_id);
  const previousStatus = existing?.status;
  const { status, block_reason } = deriveStatus(event);

  const session = {
    session_id: event.session_id,
    cwd: event.cwd || existing?.cwd || '',
    status,
    block_reason,
    message: event.message || existing?.message || null,
    last_event_time: event.timestamp || new Date().toISOString(),
    started_at: existing?.started_at || event.timestamp || new Date().toISOString(),
    tab_id: existing?.tab_id || 'default',
  };

  sessions.set(event.session_id, session);
  return { session, previousStatus };
}

/**
 * Get all sessions as an array, sorted by status priority.
 */
function getSessionList() {
  const statusOrder = { blocked: 0, working: 1, done: 2, stale: 3, ended: 4 };
  return Array.from(sessions.values())
    .filter(s => s.status !== 'ended')
    .sort((a, b) => (statusOrder[a.status] ?? 5) - (statusOrder[b.status] ?? 5));
}

// ---------------------------------------------------------------------------
// Stale session detection
// ---------------------------------------------------------------------------

let staleInterval = null;

function startStaleDetection() {
  if (staleInterval) return;
  staleInterval = setInterval(() => {
    const now = Date.now();
    for (const [id, session] of sessions) {
      if (session.status === 'ended') continue;
      const lastEvent = new Date(session.last_event_time).getTime();
      if (now - lastEvent > STALE_TIMEOUT_MS && session.status !== 'stale') {
        session.status = 'stale';
        broadcastEvent({ ...session });
      }
    }
  }, STALE_CHECK_INTERVAL_MS);
}

function stopStaleDetection() {
  if (staleInterval) {
    clearInterval(staleInterval);
    staleInterval = null;
  }
}

// ---------------------------------------------------------------------------
// Desktop notifications
// ---------------------------------------------------------------------------

let notifier = null;

async function loadNotifier() {
  try {
    const mod = await import('node-notifier');
    notifier = mod.default || mod;
  } catch {
    console.log('[server] node-notifier not available -- desktop notifications disabled');
  }
}

function sendDesktopNotification(session, previousStatus) {
  if (!notifier) return;

  // Only notify on state transitions to blocked or done
  if (session.status === previousStatus) return;

  const project = session.cwd
    ? session.cwd.replace(/\\/g, '/').split('/').pop()
    : 'unknown';

  if (session.status === 'blocked') {
    notifier.notify({
      title: `Claude BLOCKED: ${project}`,
      message: session.message || 'Permission needed',
      icon: 'dialog-warning',
      urgency: 'critical',
      timeout: 0, // persistent
    });
  } else if (session.status === 'done' && previousStatus !== 'done') {
    notifier.notify({
      title: `Claude DONE: ${project}`,
      message: 'Session finished',
      icon: 'dialog-information',
      timeout: 5,
    });
  }
}

// ---------------------------------------------------------------------------
// WebSocket broadcasting
// ---------------------------------------------------------------------------

/** @type {Set<WebSocket>} */
const wsClients = new Set();

function broadcastEvent(hookEvent) {
  const message = JSON.stringify({ type: 'event', payload: hookEvent });
  for (const client of wsClients) {
    if (client.readyState === 1) { // WebSocket.OPEN
      client.send(message);
    }
  }
}

// ---------------------------------------------------------------------------
// MIME types for static file serving
// ---------------------------------------------------------------------------

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
};

function serveStatic(res, filePath) {
  try {
    if (!existsSync(filePath) || !statSync(filePath).isFile()) {
      return false;
    }
    const ext = extname(filePath);
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const content = readFileSync(filePath);
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(content);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// HTTP server
// ---------------------------------------------------------------------------

const httpServer = createServer((req, res) => {
  // CORS headers for development (Vite proxy handles this in dev, but just in case)
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(204);
    res.end();
    return;
  }

  // POST /hook -- receive hook events from Claude Code
  if (req.method === 'POST' && req.url === '/hook') {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const event = JSON.parse(body);
        const result = handleHookEvent(event);

        if (result) {
          broadcastEvent(event);
          sendDesktopNotification(result.session, result.previousStatus);
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid JSON' }));
      }
    });
    return;
  }

  // POST /api/hook-event -- alias for /hook (cross-platform compat)
  if (req.method === 'POST' && req.url === '/api/hook-event') {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => {
      try {
        const event = JSON.parse(body);
        const result = handleHookEvent(event);

        if (result) {
          broadcastEvent(event);
          sendDesktopNotification(result.session, result.previousStatus);
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid JSON' }));
      }
    });
    return;
  }

  // GET /api/sessions -- return current session states
  if (req.method === 'GET' && req.url === '/api/sessions') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(getSessionList()));
    return;
  }

  // Static file serving (built React frontend)
  if (req.method === 'GET') {
    let urlPath = req.url.split('?')[0];
    if (urlPath === '/') urlPath = '/index.html';

    const filePath = join(DIST_DIR, urlPath);

    // Security: prevent directory traversal
    if (!filePath.startsWith(DIST_DIR)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    if (serveStatic(res, filePath)) return;

    // SPA fallback: serve index.html for all non-API, non-file routes
    const indexPath = join(DIST_DIR, 'index.html');
    if (serveStatic(res, indexPath)) return;

    res.writeHead(404, { 'Content-Type': 'text/plain' });
    res.end('Not found. Run "npm run build" to build the frontend.');
  }
});

// ---------------------------------------------------------------------------
// WebSocket server
// ---------------------------------------------------------------------------

const wss = new WebSocketServer({ noServer: true });

httpServer.on('upgrade', (req, socket, head) => {
  if (req.url === '/ws') {
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  } else {
    socket.destroy();
  }
});

wss.on('connection', (ws) => {
  wsClients.add(ws);

  // Send current state on connect
  const initMessage = JSON.stringify({
    type: 'init',
    sessions: getSessionList(),
  });
  ws.send(initMessage);

  ws.on('close', () => {
    wsClients.delete(ws);
  });

  ws.on('error', () => {
    wsClients.delete(ws);
  });
});

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

async function start(port = PORT) {
  await loadNotifier();
  startStaleDetection();

  return new Promise((resolve) => {
    httpServer.listen(port, HOST, () => {
      console.log(`[claude-dashboard] Server running at http://${HOST}:${port}`);
      console.log(`[claude-dashboard] WebSocket at ws://127.0.0.1:${port}/ws`);
      console.log(`[claude-dashboard] Hook endpoint: POST http://127.0.0.1:${port}/hook`);
      console.log(`[claude-dashboard] Sessions: ${sessions.size} active`);
      console.log('');
      console.log('Waiting for hook events from Claude Code...');
      console.log('(Run "claude-dashboard install" if hooks are not configured)');
      resolve();
    });
  });
}

function stop() {
  stopStaleDetection();
  return new Promise((resolve) => {
    for (const client of wsClients) {
      client.close();
    }
    wsClients.clear();
    sessions.clear();
    wss.close(() => {
      httpServer.close(() => resolve());
    });
  });
}

export { start, stop, handleHookEvent, getSessionList, sessions };

// Auto-start when run directly (not imported for testing)
const isDirectRun = process.argv[1] &&
  (process.argv[1].endsWith('/server.js') || process.argv[1].endsWith('\\server.js'));
if (isDirectRun) {
  start();
}
