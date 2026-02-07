# Claude Dashboard - Hosted (Railway) Deployment Plan

**Author:** Railway/Cloud Deployment Engineer
**Date:** 2026-02-07
**Version:** 1.0
**Status:** Proposed

---

## 0. Executive Summary

Deploy claude-dashboard as a **hosted web service** so users can monitor their Claude Code sessions from any device (phone, tablet, another computer). The local machine runs a lightweight **relay agent** that pushes hook events to the hosted server via a persistent outbound WebSocket. The hosted server stores state and serves the React dashboard over HTTPS. No inbound connections, no SSH, no port forwarding required.

**Recommended architecture:** Option C (WebSocket Relay) on Railway Hobby plan ($5/month), with the same React frontend served remotely. Event latency: **< 200ms** end-to-end over the public internet.

---

## 1. Problem Statement

The local dashboard (`localhost:19832`) only works on the same machine. Users want to:

1. Check session status from their **phone** while away from their desk
2. Monitor sessions from a **different computer** (e.g., laptop monitoring a desktop)
3. Get notifications when traveling or in meetings
4. Share a dashboard URL with a team member (future)

The challenge: Claude Code hooks fire on the **local machine**, but the dashboard UI must be accessible from **anywhere**.

---

## 2. Architectural Options Evaluated

### Option A: Reverse SSH Tunnel (User -> Railway)

```
Local Machine                     Railway
┌──────────┐  ssh -R 19832:localhost:19832  ┌──────────┐
│ Dashboard ├──────────────────────────────> │ SSH proxy │
│  Server   │                               │ + Web UI  │
└──────────┘                                └──────────┘
```

The user runs the local dashboard server as normal, then creates a reverse SSH tunnel to Railway, exposing `localhost:19832` to the Railway container's port.

| Pros | Cons |
|------|------|
| Simple concept | Railway SSH is NOT standard SSH -- uses WebSocket protocol, no `-R` support |
| Reuses existing server | User must keep a terminal open with the tunnel |
| No code changes | Railway explicitly blocks port forwarding and reverse tunnels |
| | SSH tunnels are fragile -- drop on network changes |
| | Requires Railway container to run an SSH server (against Railway's design) |

**Verdict: NOT FEASIBLE.** Railway's SSH implementation does not support reverse tunnels. Even if it did, the approach is fragile and requires the user to maintain an open terminal session.

### Option B: Full Server on Railway (Events Pushed via HTTPS)

```
Local Machine                     Railway
┌──────────┐  HTTPS POST /api/event  ┌──────────────┐
│ Hook      ├───────────────────────>│  Dashboard    │
│ script    │                        │  Server       │──> Browser
│ (notify)  │                        │  (full)       │    (anywhere)
└──────────┘                         └──────────────┘
```

The hook script (`notify.mjs`) sends events directly to Railway instead of `localhost:19832`. Railway hosts the full server + React UI.

| Pros | Cons |
|------|------|
| Simplest architecture | Hook script must be modified to POST to external URL |
| No local server needed | Each hook event is a cold HTTPS request (~100-300ms) |
| Full React frontend reused | Requires authentication (anyone could POST fake events) |
| | User must configure the Railway URL in hook script |
| | Event delivery depends on each HTTP POST succeeding |
| | No batching -- high-frequency events (PreToolUse) generate many requests |
| | Railway egress costs on many small requests |

**Verdict: VIABLE but suboptimal.** Per-event HTTPS POSTs add latency and require robust retry/auth. Good as a fallback but not the primary approach.

### Option C: WebSocket Relay (Local Agent -> Railway) [RECOMMENDED]

```
Local Machine                         Railway (or Fly.io/Render)
┌───────────────┐                     ┌──────────────────────┐
│ Claude Code    │                     │  Hosted Dashboard    │
│ hooks fire     │                     │  Server              │
│      │         │                     │                      │
│      v         │  Persistent         │  ┌─────────────┐    │
│ ┌─────────┐   │  WebSocket (WSS)    │  │ State        │    │
│ │ Relay   ├───┼─────────────────────┼──> Machine      │    │
│ │ Agent   │   │  (outbound only)    │  │ + WS Hub     │    │──> Browser (phone)
│ └─────────┘   │                     │  └─────────────┘    │──> Browser (laptop)
│      ^         │                     │  ┌─────────────┐    │──> Browser (tablet)
│      │         │                     │  │ React UI    │    │
│ Hook events   │                     │  │ (same)      │    │
│ via HTTP POST │                     │  └─────────────┘    │
│ to localhost  │                     │                      │
└───────────────┘                     └──────────────────────┘
```

A lightweight **relay agent** runs locally alongside the existing local dashboard. It:
1. Receives hook events the same way the local server does (HTTP POST on localhost)
2. Maintains a persistent outbound WebSocket to the Railway server
3. Forwards events in real-time over the WebSocket
4. Handles reconnection and buffering automatically

The Railway server:
1. Receives events from the relay agent via WebSocket
2. Maintains the same session state machine as the local server
3. Serves the React frontend over HTTPS
4. Broadcasts to all connected browser clients via WebSocket

| Pros | Cons |
|------|------|
| **Outbound-only** -- no tunnels, no port forwarding, no firewall issues | Requires a local relay agent process |
| Persistent connection -- sub-100ms event delivery | Slightly more code than Option B |
| Events are batched/multiplexed over one WebSocket | Two WebSocket connections to manage (agent->server, server->browsers) |
| Works behind NAT, corporate firewalls, VPNs | |
| Same React frontend -- zero UI changes | |
| Authentication via shared secret (token in WS handshake) | |
| Relay agent is tiny (~80 lines) | |
| Local dashboard still works independently | |
| Graceful degradation: if Railway is down, local dashboard still works | |

**Verdict: RECOMMENDED.** This is the most robust and user-friendly approach. Outbound WebSocket from local machine is universally supported -- no firewall, NAT, or VPN issues. The relay agent is small and reliable.

### Option D: Cloudflare Tunnel / Tailscale Funnel

```
Local Machine                   Cloudflare/Tailscale          Browser
┌──────────┐  cloudflared/tailscale  ┌──────────┐           ┌──────────┐
│ Dashboard ├───────────────────────>│  Tunnel   ├──────────>│ Phone    │
│  Server   │  (outbound tunnel)    │  Proxy    │  HTTPS    │          │
└──────────┘                        └──────────┘           └──────────┘
```

Use a third-party tunnel service to expose the local dashboard directly.

| Pros | Cons |
|------|------|
| Zero server to deploy | Requires Cloudflare account or Tailscale install |
| Free (both services) | Cloudflare: random subdomain on free tier (trycloudflare.com) |
| Exposes existing server as-is | Tailscale: requires Tailscale client on viewing device (unless using Funnel) |
| Low latency | User manages tunnel lifecycle separately |
| | Not a "product" -- requires manual setup per user |
| | Tunnel URL changes on restart (Cloudflare quick tunnels) |
| | Cannot customize domain without Cloudflare DNS |

**Verdict: VIABLE alternative** for power users. Document as a self-service option. Not suitable as the primary hosted product because it requires per-user third-party setup.

---

## 3. Recommended Architecture: WebSocket Relay (Option C)

### 3.1 Component Diagram

```
LOCAL MACHINE                             RAILWAY INSTANCE
=============                             ================

┌─────────────────────┐
│ Claude Code Session  │
│ (hooks fire)         │
└──────────┬──────────┘
           │ stdin JSON
           v
┌─────────────────────┐
│ notify.mjs           │  HTTP POST to localhost:19832
│ (existing hook)      ├──────────────────────────────┐
└─────────────────────┘                               │
                                                      v
                                          ┌───────────────────┐
┌─────────────────────┐                  │ Local Dashboard    │
│ Relay Agent          │<─── also ───────│ Server (existing)  │
│ (claude-dashboard    │   receives       │ localhost:19832    │
│  relay)              │   hook events    └───────────────────┘
│                      │
│ Connects outbound    │         WSS (outbound, port 443)
│ to Railway via WSS   ├─────────────────────────────────────┐
│                      │         Authenticated with token     │
└─────────────────────┘                                      │
                                                              v
                                              ┌──────────────────────┐
                                              │ Railway Server        │
                                              │                       │
                                              │ ┌─────────────────┐  │
                                              │ │ WS Relay Handler │  │
                                              │ │ (receives events │  │
                                              │ │  from agent)     │  │
                                              │ └────────┬────────┘  │
                                              │          │            │
                                              │          v            │
                                              │ ┌─────────────────┐  │
                                              │ │ State Machine    │  │
                                              │ │ (same logic as   │  │
                                              │ │  local server)   │  │
                                              │ └────────┬────────┘  │
                                              │          │            │
                                              │     ┌────┴─────┐     │
                                              │     v          v     │
                                              │ ┌───────┐ ┌───────┐ │
                                              │ │ WS    │ │ HTTP  │ │
                                              │ │ Hub   │ │ Static│ │
                                              │ │ (to   │ │ (React│ │
                                              │ │ brows)│ │  UI)  │ │
                                              │ └───────┘ └───────┘ │
                                              │                       │
                                              │    https://my.railway │
                                              │    .app               │
                                              └──────────────────────┘
                                                     │          │
                                                     v          v
                                              ┌──────────┐ ┌──────────┐
                                              │ Phone    │ │ Laptop   │
                                              │ Browser  │ │ Browser  │
                                              └──────────┘ └──────────┘
```

### 3.2 How It Works (Step by Step)

1. User deploys the Railway instance (one click from template, or `railway up`)
2. Railway assigns a public HTTPS URL (e.g., `claude-dash-abc.up.railway.app`)
3. Railway instance generates a secret **relay token** on first boot, displayed in logs
4. User runs locally: `claude-dashboard relay --token <TOKEN> --url wss://claude-dash-abc.up.railway.app/relay`
5. The relay agent opens a persistent outbound WebSocket to Railway
6. Hook events flow: Claude hook -> `notify.mjs` -> local server (localhost:19832) -> relay agent -> Railway -> browser clients
7. User opens `https://claude-dash-abc.up.railway.app` on their phone -- sees the dashboard

### 3.3 Data Flow & Latency

```
Hook fires on local machine                         [t = 0ms]
notify.mjs POSTs to localhost:19832                  [t = 30ms]
Local server processes event                         [t = 30.5ms]
  ├── Local WS clients receive update                [t = 31ms]  (same as today)
  └── Relay agent receives event                     [t = 31ms]
      Relay agent sends over WSS to Railway          [t = 31.5ms]
      Network transit (local -> Railway datacenter)  [t = ~80-150ms]
      Railway server processes event                 [t = ~130ms]
      Railway WS broadcasts to phone browsers        [t = ~131ms]
      Phone browser renders update                   [t = ~135ms]
      CSS animation triggers                         [t = ~136ms]

Total: ~130-200ms for remote clients (vs ~32ms for local)
```

The 2-second acceptance criterion is met with 10-15x margin even for remote viewing.

### 3.4 Relay Agent Design

The relay agent is intentionally minimal -- approximately 80 lines of code. It:

- Listens on a separate local port (19833) for hook events
- OR taps into the same event stream as the local dashboard via internal events
- Maintains a persistent WSS connection to the Railway server
- Authenticates with a bearer token in the WebSocket handshake
- Buffers events during disconnections (up to 1000 events)
- Reconnects with exponential backoff (1s, 2s, 4s, 8s, max 30s)
- Sends a heartbeat every 30 seconds to keep the connection alive

**Two deployment models for the relay:**

**Model A: Standalone relay (recommended)**
```bash
claude-dashboard relay --token abc123 --url wss://my-dash.up.railway.app/relay
```
Runs as a separate process. Receives hook events on localhost:19833. The hook script sends to BOTH localhost:19832 (local) and localhost:19833 (relay).

**Model B: Integrated relay**
The existing local server (`server.js`) gains a `--relay` flag that opens an outbound WebSocket to Railway in addition to its normal operation.
```bash
claude-dashboard start --relay wss://my-dash.up.railway.app/relay --relay-token abc123
```

Model B is simpler for the user (one process), but couples the local and remote modes. **Recommendation: Start with Model B** (integrated), extract to Model A later if needed.

### 3.5 Railway Server Changes

The Railway server is a **superset** of the existing local server. It adds:

1. **`/relay` WebSocket endpoint** -- accepts authenticated connections from relay agents
2. **Token-based authentication** -- validates relay token on WebSocket upgrade
3. **Multi-tenant readiness** -- each relay connection is scoped to a token (future: multi-user)
4. **HTTPS** -- Railway provides automatic TLS termination
5. **`/health`** endpoint -- for Railway health checks
6. **Environment-aware binding** -- listens on `0.0.0.0:$PORT` (Railway sets `PORT`)

Changes to existing `server.js`:

```diff
- httpServer.listen(PORT, '127.0.0.1', () => {
+ const HOST = process.env.RAILWAY_ENVIRONMENT ? '0.0.0.0' : '127.0.0.1';
+ httpServer.listen(PORT, HOST, () => {
```

```diff
  httpServer.on('upgrade', (req, socket, head) => {
    if (req.url === '/ws') {
      // ... existing browser WebSocket
+   } else if (req.url?.startsWith('/relay')) {
+     // Authenticate relay agent
+     const token = new URL(req.url, 'http://x').searchParams.get('token');
+     if (token !== process.env.RELAY_TOKEN) {
+       socket.write('HTTP/1.1 401 Unauthorized\r\n\r\n');
+       socket.destroy();
+       return;
+     }
+     relayWss.handleUpgrade(req, socket, head, (ws) => {
+       relayWss.emit('connection', ws, req);
+     });
    } else {
      socket.destroy();
    }
  });
```

The relay WebSocket handler receives events from the local agent and feeds them into the same `handleHookEvent()` and `broadcastEvent()` functions. Zero duplication of state machine logic.

### 3.6 Frontend Changes

**None.** The React frontend (`useWebSocket.ts`) already connects to `${protocol}//${host}/ws` which works for both `localhost:19832` and `my-dash.up.railway.app`. The same built frontend serves locally and on Railway.

The only enhancement for mobile:
- Add `<meta name="viewport" content="width=device-width, initial-scale=1">` (likely already present from Vite scaffold)
- Ensure the existing responsive CSS works on small screens
- Test touch interactions for tab switching

### 3.7 Authentication & Security

**Threat model:** The Railway instance is publicly accessible. We must prevent:
1. Unauthorized event injection (fake BLOCKED/DONE events)
2. Unauthorized dashboard viewing (session metadata is semi-sensitive)
3. Token leakage

**Security measures:**

| Threat | Mitigation |
|--------|------------|
| Fake events via POST /hook | Disable `/hook` endpoint on Railway; events only accepted via authenticated relay WebSocket |
| Unauthorized viewing | Optional dashboard password (HTTP Basic Auth or session cookie) |
| Token interception | Token transmitted only in WSS (TLS-encrypted) query parameter or header |
| Brute-force token | Use 256-bit random tokens (`crypto.randomBytes(32).toString('hex')`) |
| Replay attacks | Each WebSocket connection is stateful; no replay window |
| XSS via event data | Existing React frontend already escapes all rendered data |

**Token management:**
```bash
# On Railway (first boot generates token):
RELAY_TOKEN=<auto-generated-256-bit-hex>  # Set as Railway env var

# On local machine:
claude-dashboard start --relay wss://my-dash.up.railway.app/relay --relay-token $RELAY_TOKEN
```

**Optional dashboard auth:**
```bash
# Railway env var:
DASHBOARD_PASSWORD=mysecretpassword

# Browser prompts for password on first visit (HTTP Basic Auth)
```

---

## 4. Platform Comparison

### 4.1 Railway

| Aspect | Details |
|--------|---------|
| **Pricing** | Hobby: $5/month (includes $5 credits). A tiny Node.js server uses ~$1-2/month in resources. |
| **Always-on** | Yes. Disable "Serverless" in service settings to prevent sleep. |
| **Cold starts** | None on Hobby+ with Serverless disabled |
| **WebSocket support** | Full support. No idle timeout with keep-alive pings. |
| **Custom domains** | Supported on all plans |
| **TLS** | Automatic via Railway proxy |
| **Deployment** | `railway up` or GitHub auto-deploy. Dockerfile or Nixpacks auto-detect. |
| **Resource limits (Hobby)** | 0.5 GB RAM, 1 vCPU (more than enough) |
| **Estimated monthly cost** | ~$5 (subscription) + ~$0.50 usage = **$5.50/month** |

**Railway-specific gotchas:**
- Railway assigns `PORT` environment variable -- must use it
- Health checks: Railway pings the service; add `GET /health` endpoint
- Serverless mode must be explicitly disabled for always-on
- Custom SSH/tunnel not supported -- WebSocket relay is the correct approach

### 4.2 Fly.io

| Aspect | Details |
|--------|---------|
| **Pricing** | Pay-as-you-go. Shared-1x (256MB) ~$1.94/month. |
| **Always-on** | Yes (Fly Machines stay running unless stopped) |
| **WebSocket support** | Excellent -- Fly handles long-lived connections well |
| **Custom domains** | Supported |
| **Deployment** | `fly launch` / `fly deploy` with Dockerfile |
| **Estimated monthly cost** | ~$2-3/month (shared-1x VM + minimal storage) |

**Fly.io advantages:** Cheaper, multi-region support, edge deployment. Better for WebSocket workloads.

### 4.3 Render

| Aspect | Details |
|--------|---------|
| **Pricing** | Free tier: 512MB, 0.1 CPU (spins down after 15 min). Starter: $7/month always-on. |
| **Always-on** | Starter+ only. Free tier sleeps. |
| **WebSocket support** | Supported on all tiers |
| **Estimated monthly cost** | **$0** (free tier with cold starts) or **$7/month** (Starter, always-on) |

### 4.4 Self-Hosted VPS

| Aspect | Details |
|--------|---------|
| **Pricing** | Hetzner CX11: ~$4/month. Oracle Cloud free tier: $0. |
| **Always-on** | Yes |
| **WebSocket support** | Full control |
| **Setup** | More manual (Docker, nginx, certbot) |

### 4.5 Recommendation Matrix

| Priority | Platform | Why |
|----------|----------|-----|
| **Easiest to deploy** | Railway | One-click template, auto-TLS, env vars in UI |
| **Cheapest always-on** | Fly.io | ~$2/month for shared-1x VM |
| **Free** | Render free tier | Works but has 15-min sleep (cold start ~5-10s) |
| **Free + always-on** | Oracle Cloud free tier | Permanent free VM, but manual setup |
| **Power users** | Cloudflare Tunnel / Tailscale | Free, no hosted server, but requires per-user config |

**Primary recommendation: Railway** for the template experience. Support Fly.io and Render as documented alternatives. Document Cloudflare Tunnel as the zero-cost self-service option.

---

## 5. Railway Deployment Guide

### 5.1 One-Click Deploy Template

Create a Railway template that users can deploy with one click:

**`railway.toml`:**
```toml
[build]
builder = "nixpacks"

[deploy]
startCommand = "node src/server.js"
healthcheckPath = "/health"
healthcheckTimeout = 5
restartPolicyType = "always"
```

**Environment variables (set in Railway UI):**
```
PORT=<auto-assigned by Railway>
RELAY_TOKEN=<auto-generated on first deploy>
DASHBOARD_PASSWORD=<optional>
RAILWAY_ENVIRONMENT=true
NODE_ENV=production
```

### 5.2 Dockerfile (Alternative)

```dockerfile
FROM node:22-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY . .
RUN npm run build
EXPOSE ${PORT:-19832}
CMD ["node", "src/server.js"]
```

### 5.3 User Setup Flow

```
Step 1: Deploy to Railway
─────────────────────────
  Click "Deploy on Railway" button in README
  → Railway forks template and deploys
  → Dashboard URL assigned: https://claude-dash-abc.up.railway.app
  → RELAY_TOKEN generated and shown in deploy logs

Step 2: Configure Local Machine
────────────────────────────────
  $ claude-dashboard start \
      --relay wss://claude-dash-abc.up.railway.app/relay \
      --relay-token abc123def456...

  Or set in ~/.claude-dashboard/config.json:
  {
    "relay": {
      "url": "wss://claude-dash-abc.up.railway.app/relay",
      "token": "abc123def456..."
    }
  }

Step 3: Open Dashboard from Anywhere
──────────────────────────────────────
  Open https://claude-dash-abc.up.railway.app on your phone
  → See all your Claude Code sessions in real-time
  → Orange flash when any session is BLOCKED
  → Green flash when any session is DONE
```

### 5.4 Railway Template Button

Add to README.md:
```markdown
[![Deploy on Railway](https://railway.app/button.svg)](https://railway.app/template/...)
```

---

## 6. What Gets Reused vs. What's New

### 6.1 100% Reused (Zero Changes)

| Component | File(s) | Why It Works |
|-----------|---------|-------------|
| React frontend | `src/frontend/**` | Connects to `${host}/ws` -- works for any host |
| Hook script | `src/notify.mjs` | Still POSTs to localhost; relay agent handles forwarding |
| Session state machine | `deriveStatus()`, `handleHookEvent()` in `server.js` | Pure functions, no host dependency |
| Vite build | `vite.config.ts` | Produces static assets served by any HTTP server |
| WebSocket broadcaster | `broadcastEvent()` in `server.js` | Same logic for local and remote clients |
| CSS animations | Orange/green flash | Pure CSS, no server dependency |
| Tab/pane layout | `SplitPaneContainer.tsx`, `TabBar.tsx` | Frontend-only, layout works on any screen |

### 6.2 Minor Modifications

| Component | Change | Effort |
|-----------|--------|--------|
| `server.js` listen host | `127.0.0.1` -> `0.0.0.0` when `RAILWAY_ENVIRONMENT` set | 2 lines |
| `server.js` WebSocket upgrade | Add `/relay` path handling | ~30 lines |
| `server.js` health endpoint | Add `GET /health` returning 200 | 5 lines |
| `server.js` disable `/hook` on Railway | Skip POST /hook when in hosted mode | 3 lines |
| `package.json` scripts | Add `"start:railway": "node src/server.js"` | 1 line |

### 6.3 New Code

| Component | Description | Estimated Size |
|-----------|-------------|----------------|
| Relay agent | Outbound WSS client with reconnect, buffering, heartbeat | ~80 lines |
| Relay auth | Token validation on WebSocket upgrade | ~20 lines |
| Dashboard auth | Optional HTTP Basic Auth middleware | ~30 lines |
| Config loader | Read relay URL/token from config.json or CLI flags | ~40 lines |
| `railway.toml` | Railway deployment config | 10 lines |
| `Dockerfile` | Container build for Railway/Fly/Render | 8 lines |

**Total new code: ~190 lines.** The hosted mode is a thin layer on top of the existing architecture.

---

## 7. Mobile Experience

The hosted dashboard enables phone access. Design considerations:

### 7.1 Responsive Layout (Already Handled)

The React frontend uses `react-resizable-panels` which responds to container width. On small screens:
- Tabs stack horizontally with horizontal scroll
- Split panes collapse to single-column vertical layout
- Session cards fill the full width
- Status dots and flash animations work unchanged

### 7.2 Mobile-Specific Enhancements (P2)

| Feature | Approach |
|---------|----------|
| PWA install | Add `manifest.json` + service worker for "Add to Home Screen" |
| Push notifications | Web Push API (requires VAPID keys + service worker) |
| Haptic feedback | `navigator.vibrate()` on BLOCKED state change |
| Auto-lock screen wake | Not possible in browser (PWA limitation) |
| Touch gestures | Swipe between tabs (add touch event listeners to tab bar) |

### 7.3 PWA Manifest (Minimal)

```json
{
  "name": "Claude Dashboard",
  "short_name": "Claude",
  "start_url": "/",
  "display": "standalone",
  "background_color": "#1a1a2e",
  "theme_color": "#4a9eff",
  "icons": [
    { "src": "/icon-192.png", "sizes": "192x192", "type": "image/png" },
    { "src": "/icon-512.png", "sizes": "512x512", "type": "image/png" }
  ]
}
```

This lets users "install" the dashboard as a home screen app on their phone, removing the browser chrome and giving it a native app feel.

---

## 8. Cloudflare Tunnel as Zero-Cost Alternative

For users who don't want to pay for Railway, document Cloudflare Tunnel as a self-service option:

### 8.1 Quick Tunnel (Temporary)

```bash
# Install cloudflared
brew install cloudflare/cloudflare/cloudflared  # macOS
# or: curl -fsSL https://pkg.cloudflare.com/cloudflared-linux-amd64.deb -o cloudflared.deb && sudo dpkg -i cloudflared.deb

# Start dashboard + tunnel
claude-dashboard start &
cloudflared tunnel --url http://localhost:19832

# Output: https://random-words.trycloudflare.com
# Share this URL -- works from any device
```

**Pros:** Free, instant, no account needed.
**Cons:** Random URL changes on restart. No persistent domain.

### 8.2 Named Tunnel (Persistent, Free)

```bash
# One-time setup (requires free Cloudflare account + domain)
cloudflared tunnel login
cloudflared tunnel create claude-dash
cloudflared tunnel route dns claude-dash dash.yourdomain.com

# Run
claude-dashboard start &
cloudflared tunnel run claude-dash
```

**Pros:** Free, persistent URL, custom domain, DDoS protection.
**Cons:** Requires Cloudflare account and DNS management.

### 8.3 Tailscale Funnel (Free, Persistent)

```bash
# Install Tailscale (if not already)
curl -fsSL https://tailscale.com/install.sh | sh

# Expose dashboard to internet
claude-dashboard start &
tailscale funnel 19832

# Output: https://your-machine.pango-lin.ts.net
# Accessible from anywhere, HTTPS included
```

**Pros:** Free, persistent URL, automatic HTTPS, privacy-focused.
**Cons:** URL is tied to Tailscale device name (not customizable).

---

## 9. Latency Analysis

| Scenario | Path | Expected Latency |
|----------|------|-----------------|
| Local dashboard (existing) | Hook -> localhost HTTP -> WS -> browser | ~32ms |
| Railway relay (same region) | Hook -> localhost -> relay agent -> WSS -> Railway -> WS -> browser | ~130-200ms |
| Railway relay (cross-region) | Hook -> localhost -> relay agent -> WSS -> Railway (remote) -> WS -> browser | ~200-400ms |
| Cloudflare Tunnel | Hook -> localhost -> cloudflared -> CF edge -> browser | ~80-150ms |
| Tailscale Funnel | Hook -> localhost -> tailscale -> TS relay -> browser | ~100-200ms |

All scenarios meet the 2-second acceptance criterion with significant margin. The WebSocket relay adds ~100-170ms of network transit over the local-only approach. This is imperceptible for a dashboard (humans perceive delays > 300ms).

---

## 10. Implementation Roadmap

### Phase 1: Core Relay (1-2 days)

1. Add `GET /health` endpoint to `server.js`
2. Add environment-aware host binding (`0.0.0.0` vs `127.0.0.1`)
3. Add `/relay` WebSocket endpoint with token auth
4. Implement relay agent (outbound WSS client with reconnect + buffering)
5. Add `--relay` and `--relay-token` CLI flags
6. Add `Dockerfile` and `railway.toml`
7. Test locally with two instances (simulating local + remote)

### Phase 2: Security & Polish (1 day)

8. Add optional dashboard HTTP Basic Auth
9. Add RELAY_TOKEN auto-generation on first boot
10. Add relay connection status indicator in frontend (small icon showing "connected to remote")
11. Document setup flow in README

### Phase 3: One-Click Deploy (0.5 day)

12. Create Railway template
13. Add "Deploy on Railway" button to README
14. Document Fly.io and Render alternatives
15. Document Cloudflare Tunnel and Tailscale Funnel as free options

### Phase 4: Mobile Enhancements (P2, 1 day)

16. Add PWA manifest + service worker
17. Add Web Push notifications
18. Test responsive layout on phone screen sizes
19. Add touch-friendly tab switching

---

## 11. Risks and Mitigations

| Risk | Impact | Mitigation |
|------|--------|------------|
| Railway cold start (if Serverless re-enabled) | 5-10s delay on first request | Document: disable Serverless. Add healthcheck to prevent sleep. |
| WebSocket dropped by proxy | Events lost during disconnect | Relay agent buffers up to 1000 events; replays on reconnect |
| Railway pricing changes | Cost increase | Support Fly.io and Render as alternatives; self-hosted VPS as fallback |
| Token leaked in URL | Unauthorized access | Use WSS (encrypted); token in query param is standard for WebSocket auth. Document: rotate token if compromised. |
| Multiple users sharing one Railway instance | State collision | Each relay token creates a separate "space". Future: multi-tenant with user isolation. |
| Browser on phone loses WebSocket | Stale dashboard | Existing reconnect logic in `useWebSocket.ts` handles this (reconnects with exponential backoff, resyncs state) |
| Corporate firewall blocks WebSocket | Relay can't connect | WSS uses port 443 (HTTPS) -- universally allowed. Fallback: long-polling (future enhancement). |
| Railway instance goes down | Dashboard unavailable | Local dashboard still works independently. Railway has 99.9% uptime SLA on Pro. |

---

## 12. Cost Summary

| Scenario | Monthly Cost | Notes |
|----------|-------------|-------|
| Railway Hobby | ~$5/month | Always-on, custom domain, auto-TLS |
| Fly.io shared-1x | ~$2-3/month | Cheapest always-on option |
| Render Starter | $7/month | Simpler UI than Railway/Fly |
| Render Free | $0 | Sleeps after 15 min inactivity |
| Cloudflare Tunnel | $0 | Requires local machine + cloudflared running |
| Tailscale Funnel | $0 | Requires Tailscale installed locally |
| Self-hosted VPS | $0-4/month | Oracle free tier or Hetzner CX11 |

---

## 13. Coordination with Web Engineer

The web-engineer is building the core React frontend. The hosted mode requires:

1. **No frontend changes for Phase 1** -- the existing WebSocket client and React UI work as-is
2. **Phase 2 frontend additions:**
   - Connection status indicator (local vs. remote, connected vs. disconnected)
   - PWA manifest integration
   - Web Push notification setup UI
3. **Server changes are additive** -- no breaking changes to the existing local server. The relay endpoint and auth are new code paths that don't affect existing functionality.

The web-engineer should be informed that:
- `server.js` will gain new WebSocket paths (`/relay`) -- no conflict with `/ws`
- The `HOST` binding change is backward-compatible (still defaults to `127.0.0.1` locally)
- The Dockerfile and railway.toml are new files, no conflicts

---

## 14. Summary

| Decision | Choice | Rationale |
|----------|--------|-----------|
| **Architecture** | WebSocket Relay (Option C) | Outbound-only, no tunnels, works behind NAT/firewalls |
| **Primary platform** | Railway ($5/month) | Best one-click deploy experience |
| **Alternative platforms** | Fly.io ($2/mo), Render ($0-7/mo) | Cheaper or free options |
| **Free option** | Cloudflare Tunnel or Tailscale Funnel | Zero cost, self-managed |
| **Frontend changes** | None (Phase 1) | Same React UI works locally and remotely |
| **New code** | ~190 lines | Relay agent + auth + config |
| **Latency** | ~130-200ms remote | 10x margin on 2-second requirement |
| **Security** | 256-bit relay token + optional dashboard password | Standard WebSocket auth pattern |
| **Mobile** | PWA with Web Push (Phase 2) | "Add to Home Screen" for native feel |

The hosted deployment is a thin relay layer on top of the existing local architecture. It reuses 100% of the React frontend and 95% of the server code. The relay agent is ~80 lines. Users get phone-based monitoring for ~$5/month with zero local configuration changes to their Claude Code setup.
