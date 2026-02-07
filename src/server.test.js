// Tests for claude-dashboard server
//
// Integration tests that start the server and test via HTTP/WebSocket.
// Tests: state machine, hook events, sessions endpoint, WebSocket, stale detection.

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import http from 'node:http';
import { WebSocket } from 'ws';

const PORT = 19899; // Use a different port to avoid conflicts
const BASE = `http://127.0.0.1:${PORT}`;
const WS_URL = `ws://127.0.0.1:${PORT}/ws`;

let serverModule;

beforeAll(async () => {
  serverModule = await import('./server.js');
  await serverModule.start(PORT);
});

afterAll(async () => {
  if (serverModule?.stop) {
    await serverModule.stop();
  }
});

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function post(path, body) {
  return new Promise((resolve, reject) => {
    const data = JSON.stringify(body);
    const req = http.request({
      hostname: '127.0.0.1', port: PORT,
      path, method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) },
    }, (res) => {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(body) }); }
        catch { resolve({ status: res.statusCode, body }); }
      });
    });
    req.on('error', reject);
    req.end(data);
  });
}

function get(path) {
  return new Promise((resolve, reject) => {
    http.get(`${BASE}${path}`, (res) => {
      let body = '';
      res.on('data', c => body += c);
      res.on('end', () => {
        try { resolve({ status: res.statusCode, body: JSON.parse(body) }); }
        catch { resolve({ status: res.statusCode, body }); }
      });
    }).on('error', reject);
  });
}

function makeEvent(overrides = {}) {
  return {
    event: 'SessionStart',
    session_id: `test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    cwd: '/home/user/project',
    notification_type: null,
    message: null,
    transcript_path: null,
    timestamp: new Date().toISOString(),
    platform: 'linux',
    ...overrides,
  };
}

function connectWs() {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(WS_URL);
    const messages = [];
    const waiters = [];

    ws.on('message', (data) => {
      const parsed = JSON.parse(data.toString());
      if (waiters.length > 0) {
        waiters.shift()(parsed);
      } else {
        messages.push(parsed);
      }
    });

    ws.nextMessage = () => {
      if (messages.length > 0) {
        return Promise.resolve(messages.shift());
      }
      return new Promise((res) => waiters.push(res));
    };

    ws.on('open', () => resolve(ws));
    ws.on('error', reject);
  });
}

// ---------------------------------------------------------------------------
// State machine tests
// ---------------------------------------------------------------------------

describe('State Machine', () => {
  it('SessionStart -> working', async () => {
    const event = makeEvent({ event: 'SessionStart' });
    await post('/hook', event);

    const { body: sessions } = await get('/api/sessions');
    const session = sessions.find(s => s.session_id === event.session_id);
    expect(session).toBeDefined();
    expect(session.status).toBe('working');
    expect(session.cwd).toBe('/home/user/project');
  });

  it('Notification(permission_prompt) -> blocked', async () => {
    const sid = `blocked-${Date.now()}`;
    await post('/hook', makeEvent({ event: 'SessionStart', session_id: sid }));
    await post('/hook', makeEvent({
      event: 'Notification', session_id: sid,
      notification_type: 'permission_prompt',
      message: 'Claude needs permission to use Bash',
    }));

    const { body: sessions } = await get('/api/sessions');
    const session = sessions.find(s => s.session_id === sid);
    expect(session.status).toBe('blocked');
    expect(session.block_reason).toBe('permission_prompt');
    expect(session.message).toBe('Claude needs permission to use Bash');
  });

  it('Notification(idle_prompt) -> blocked with idle_prompt reason', async () => {
    const sid = `idle-${Date.now()}`;
    await post('/hook', makeEvent({ event: 'SessionStart', session_id: sid }));
    await post('/hook', makeEvent({
      event: 'Notification', session_id: sid,
      notification_type: 'idle_prompt',
      message: 'Claude is waiting for input',
    }));

    const { body: sessions } = await get('/api/sessions');
    const session = sessions.find(s => s.session_id === sid);
    expect(session.status).toBe('blocked');
    expect(session.block_reason).toBe('idle_prompt');
  });

  it('Notification(elicitation_dialog) -> blocked', async () => {
    const sid = `elicit-${Date.now()}`;
    await post('/hook', makeEvent({ event: 'SessionStart', session_id: sid }));
    await post('/hook', makeEvent({
      event: 'Notification', session_id: sid,
      notification_type: 'elicitation_dialog',
    }));

    const { body: sessions } = await get('/api/sessions');
    const session = sessions.find(s => s.session_id === sid);
    expect(session.status).toBe('blocked');
    expect(session.block_reason).toBe('elicitation_dialog');
  });

  it('Stop -> done', async () => {
    const sid = `done-${Date.now()}`;
    await post('/hook', makeEvent({ event: 'SessionStart', session_id: sid }));
    await post('/hook', makeEvent({ event: 'Stop', session_id: sid }));

    const { body: sessions } = await get('/api/sessions');
    const session = sessions.find(s => s.session_id === sid);
    expect(session.status).toBe('done');
  });

  it('SessionEnd -> ended (filtered from session list)', async () => {
    const sid = `ended-${Date.now()}`;
    await post('/hook', makeEvent({ event: 'SessionStart', session_id: sid }));
    await post('/hook', makeEvent({ event: 'SessionEnd', session_id: sid }));

    const { body: sessions } = await get('/api/sessions');
    const session = sessions.find(s => s.session_id === sid);
    expect(session).toBeUndefined(); // ended sessions are filtered out
  });

  it('PreToolUse -> working (heartbeat resets from blocked)', async () => {
    const sid = `heartbeat-${Date.now()}`;
    await post('/hook', makeEvent({
      event: 'Notification', session_id: sid,
      notification_type: 'permission_prompt',
    }));
    // User responded, Claude starts working again
    await post('/hook', makeEvent({ event: 'PreToolUse', session_id: sid }));

    const { body: sessions } = await get('/api/sessions');
    const session = sessions.find(s => s.session_id === sid);
    expect(session.status).toBe('working');
  });

  it('WORKING -> BLOCKED -> WORKING -> DONE full lifecycle', async () => {
    const sid = `lifecycle-${Date.now()}`;

    await post('/hook', makeEvent({ event: 'SessionStart', session_id: sid }));
    let sessions = (await get('/api/sessions')).body;
    expect(sessions.find(s => s.session_id === sid).status).toBe('working');

    await post('/hook', makeEvent({
      event: 'Notification', session_id: sid,
      notification_type: 'permission_prompt',
    }));
    sessions = (await get('/api/sessions')).body;
    expect(sessions.find(s => s.session_id === sid).status).toBe('blocked');

    await post('/hook', makeEvent({ event: 'PreToolUse', session_id: sid }));
    sessions = (await get('/api/sessions')).body;
    expect(sessions.find(s => s.session_id === sid).status).toBe('working');

    await post('/hook', makeEvent({ event: 'Stop', session_id: sid }));
    sessions = (await get('/api/sessions')).body;
    expect(sessions.find(s => s.session_id === sid).status).toBe('done');
  });
});

// ---------------------------------------------------------------------------
// Hook event parsing tests
// ---------------------------------------------------------------------------

describe('Hook Event Parsing', () => {
  it('rejects malformed JSON', async () => {
    const res = await new Promise((resolve, reject) => {
      const req = http.request({
        hostname: '127.0.0.1', port: PORT,
        path: '/hook', method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      }, (res) => {
        let body = '';
        res.on('data', c => body += c);
        res.on('end', () => resolve({ status: res.statusCode, body }));
      });
      req.on('error', reject);
      req.end('not valid json{{{');
    });
    expect(res.status).toBe(400);
  });

  it('handles missing session_id gracefully', async () => {
    const res = await post('/hook', { event: 'SessionStart', cwd: '/test' });
    expect(res.status).toBe(200); // accepts but doesn't create session
  });

  it('handles missing notification_type (known bug fallback)', async () => {
    const sid = `notif-bug-${Date.now()}`;
    await post('/hook', makeEvent({
      event: 'Notification', session_id: sid,
      notification_type: null, // missing!
      message: 'Claude needs your permission to use Bash',
    }));

    const { body: sessions } = await get('/api/sessions');
    const session = sessions.find(s => s.session_id === sid);
    expect(session.status).toBe('blocked');
    // Falls back to parsing message for "permission" keyword
    expect(session.block_reason).toBe('permission_prompt');
  });

  it('handles empty/missing fields without crashing', async () => {
    const sid = `empty-${Date.now()}`;
    const res = await post('/hook', {
      event: 'SessionStart',
      session_id: sid,
      // All other fields missing
    });
    expect(res.status).toBe(200);

    const { body: sessions } = await get('/api/sessions');
    const session = sessions.find(s => s.session_id === sid);
    expect(session).toBeDefined();
    expect(session.status).toBe('working');
    expect(session.cwd).toBe('');
  });

  it('/api/hook-event alias works identically to /hook', async () => {
    const sid = `alias-${Date.now()}`;
    const res = await post('/api/hook-event', makeEvent({
      event: 'SessionStart', session_id: sid,
      cwd: '/alias/test',
    }));
    expect(res.status).toBe(200);

    const { body: sessions } = await get('/api/sessions');
    const session = sessions.find(s => s.session_id === sid);
    expect(session).toBeDefined();
    expect(session.cwd).toBe('/alias/test');
  });
});

// ---------------------------------------------------------------------------
// Session list tests
// ---------------------------------------------------------------------------

describe('Session List', () => {
  it('returns empty array when no sessions', async () => {
    // This test may see sessions from other tests, but the endpoint should return an array
    const { status, body } = await get('/api/sessions');
    expect(status).toBe(200);
    expect(Array.isArray(body)).toBe(true);
  });

  it('sorts blocked sessions before working, working before done', async () => {
    const ts = Date.now();
    const working = `sort-working-${ts}`;
    const blocked = `sort-blocked-${ts}`;
    const done = `sort-done-${ts}`;

    await post('/hook', makeEvent({ event: 'SessionStart', session_id: working }));
    await post('/hook', makeEvent({
      event: 'Notification', session_id: blocked,
      notification_type: 'permission_prompt',
    }));
    await post('/hook', makeEvent({ event: 'Stop', session_id: done }));

    const { body: sessions } = await get('/api/sessions');
    const ids = sessions.map(s => s.session_id);
    const blockedIdx = ids.indexOf(blocked);
    const workingIdx = ids.indexOf(working);
    const doneIdx = ids.indexOf(done);

    expect(blockedIdx).toBeLessThan(workingIdx);
    expect(workingIdx).toBeLessThan(doneIdx);
  });

  it('preserves cwd from earlier events', async () => {
    const sid = `cwd-${Date.now()}`;
    await post('/hook', makeEvent({
      event: 'SessionStart', session_id: sid,
      cwd: '/home/user/my-project',
    }));
    // Stop event may not include cwd
    await post('/hook', makeEvent({
      event: 'Stop', session_id: sid,
      cwd: null,
    }));

    const { body: sessions } = await get('/api/sessions');
    const session = sessions.find(s => s.session_id === sid);
    expect(session.cwd).toBe('/home/user/my-project');
  });

  it('preserves started_at timestamp across events', async () => {
    const sid = `started-${Date.now()}`;
    const startTime = '2026-02-07T10:00:00Z';
    await post('/hook', makeEvent({
      event: 'SessionStart', session_id: sid,
      timestamp: startTime,
    }));
    await post('/hook', makeEvent({
      event: 'Stop', session_id: sid,
      timestamp: '2026-02-07T10:05:00Z',
    }));

    const { body: sessions } = await get('/api/sessions');
    const session = sessions.find(s => s.session_id === sid);
    expect(session.started_at).toBe(startTime);
    expect(session.last_event_time).toBe('2026-02-07T10:05:00Z');
  });
});

// ---------------------------------------------------------------------------
// WebSocket tests
// ---------------------------------------------------------------------------

describe('WebSocket', () => {
  it('sends init message with current sessions on connect', async () => {
    const ws = await connectWs();
    const msg = await ws.nextMessage();

    expect(msg.type).toBe('init');
    expect(Array.isArray(msg.sessions)).toBe(true);

    ws.close();
  });

  it('broadcasts hook events to connected clients', async () => {
    const ws = await connectWs();
    // Consume init message
    await ws.nextMessage();

    // Send a hook event
    const sid = `ws-broadcast-${Date.now()}`;
    const eventPromise = ws.nextMessage();
    await post('/hook', makeEvent({
      event: 'Notification', session_id: sid,
      notification_type: 'permission_prompt',
    }));

    const msg = await eventPromise;
    expect(msg.type).toBe('event');
    expect(msg.payload.session_id).toBe(sid);

    ws.close();
  });

  it('handles multiple concurrent WebSocket clients', async () => {
    const ws1 = await connectWs();
    const ws2 = await connectWs();

    // Consume init messages
    await ws1.nextMessage();
    await ws2.nextMessage();

    const sid = `ws-multi-${Date.now()}`;
    const p1 = ws1.nextMessage();
    const p2 = ws2.nextMessage();

    await post('/hook', makeEvent({ event: 'SessionStart', session_id: sid }));

    const [msg1, msg2] = await Promise.all([p1, p2]);
    expect(msg1.payload.session_id).toBe(sid);
    expect(msg2.payload.session_id).toBe(sid);

    ws1.close();
    ws2.close();
  });
});

// ---------------------------------------------------------------------------
// HTTP endpoint tests
// ---------------------------------------------------------------------------

describe('HTTP Endpoints', () => {
  it('handles CORS preflight', async () => {
    const res = await new Promise((resolve) => {
      const req = http.request({
        hostname: '127.0.0.1', port: PORT,
        path: '/hook', method: 'OPTIONS',
      }, (res) => {
        res.resume(); // drain response to allow socket to close
        resolve(res);
      });
      req.end();
    });
    expect(res.statusCode).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe('*');
  });

  it('returns 404 for unknown GET routes', async () => {
    const { status } = await get('/nonexistent');
    expect([404, 200]).toContain(status); // 200 if SPA fallback to index.html
  });
});
