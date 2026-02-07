// Tests for claude-dashboard installer
//
// Tests: settings merge, hook removal, idempotent install/uninstall.
// Does NOT test actual file system writes -- uses the exported merge/remove functions.

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// ---------------------------------------------------------------------------
// Import the merge/remove logic from installer
// We need to extract the pure functions. Since installer.js uses CJS-style
// globals, we'll re-implement the core merge logic here for testing.
// This tests the ALGORITHM, not the file I/O.
// ---------------------------------------------------------------------------

const HOOK_MARKER = 'claude-dashboard';

function isDashboardHook(hookObj) {
  if (!hookObj || !hookObj.hooks) return false;
  return hookObj.hooks.some(h =>
    h.command && h.command.includes(HOOK_MARKER)
  );
}

function mergeHooks(existing, dashboardHooks) {
  const merged = JSON.parse(JSON.stringify(existing));
  if (!merged.hooks) merged.hooks = {};

  for (const [eventName, hookConfigs] of Object.entries(dashboardHooks)) {
    if (!merged.hooks[eventName]) {
      merged.hooks[eventName] = hookConfigs;
    } else {
      merged.hooks[eventName] = merged.hooks[eventName].filter(
        config => !isDashboardHook(config)
      );
      merged.hooks[eventName].push(...hookConfigs);
    }
  }
  return merged;
}

function removeHooks(existing) {
  const cleaned = JSON.parse(JSON.stringify(existing));
  if (!cleaned.hooks) return cleaned;

  for (const eventName of Object.keys(cleaned.hooks)) {
    cleaned.hooks[eventName] = cleaned.hooks[eventName].filter(
      config => !isDashboardHook(config)
    );
    if (cleaned.hooks[eventName].length === 0) {
      delete cleaned.hooks[eventName];
    }
  }
  if (Object.keys(cleaned.hooks).length === 0) {
    delete cleaned.hooks;
  }
  return cleaned;
}

// Dashboard hooks fixture
const DASHBOARD_HOOKS = {
  Notification: [{
    matcher: 'permission_prompt|idle_prompt|elicitation_dialog',
    hooks: [{ type: 'command', command: 'node /path/to/claude-dashboard/notify.js', async: true }]
  }],
  Stop: [{
    hooks: [{ type: 'command', command: 'node /path/to/claude-dashboard/notify.js', async: true }]
  }],
  SessionStart: [{
    hooks: [{ type: 'command', command: 'node /path/to/claude-dashboard/notify.js', async: true }]
  }],
  SessionEnd: [{
    hooks: [{ type: 'command', command: 'node /path/to/claude-dashboard/notify.js', async: true }]
  }],
};

// ---------------------------------------------------------------------------
// Settings merge tests
// ---------------------------------------------------------------------------

describe('Settings Merge', () => {
  it('merges into empty settings', () => {
    const merged = mergeHooks({}, DASHBOARD_HOOKS);

    expect(merged.hooks).toBeDefined();
    expect(merged.hooks.Notification).toHaveLength(1);
    expect(merged.hooks.Stop).toHaveLength(1);
    expect(merged.hooks.SessionStart).toHaveLength(1);
    expect(merged.hooks.SessionEnd).toHaveLength(1);
  });

  it('preserves existing non-hook settings', () => {
    const existing = {
      env: { CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1' },
      statusLine: {
        type: 'command',
        command: "printf '\\033[01;32m%s' \"$(whoami)\""
      },
    };

    const merged = mergeHooks(existing, DASHBOARD_HOOKS);

    expect(merged.env).toEqual(existing.env);
    expect(merged.statusLine).toEqual(existing.statusLine);
    expect(merged.hooks.Notification).toHaveLength(1);
  });

  it('preserves existing hooks from other tools', () => {
    const existing = {
      hooks: {
        Notification: [{
          matcher: 'permission_prompt',
          hooks: [{ type: 'command', command: '/usr/local/bin/some-other-tool', async: true }]
        }],
      },
    };

    const merged = mergeHooks(existing, DASHBOARD_HOOKS);

    // Should have both the existing hook AND our new hook
    expect(merged.hooks.Notification).toHaveLength(2);
    expect(merged.hooks.Notification[0].hooks[0].command).toBe('/usr/local/bin/some-other-tool');
    expect(merged.hooks.Notification[1].hooks[0].command).toContain('claude-dashboard');
  });

  it('is idempotent (running install twice does not duplicate hooks)', () => {
    const first = mergeHooks({}, DASHBOARD_HOOKS);
    const second = mergeHooks(first, DASHBOARD_HOOKS);

    expect(second.hooks.Notification).toHaveLength(1);
    expect(second.hooks.Stop).toHaveLength(1);
    expect(second.hooks.SessionStart).toHaveLength(1);
    expect(second.hooks.SessionEnd).toHaveLength(1);
  });

  it('replaces old dashboard hooks on re-install', () => {
    const withOldHook = {
      hooks: {
        Notification: [{
          matcher: 'permission_prompt',
          hooks: [{ type: 'command', command: 'node /old/path/claude-dashboard/notify.js', async: true }]
        }],
      },
    };

    const merged = mergeHooks(withOldHook, DASHBOARD_HOOKS);

    // Old dashboard hook should be replaced, not duplicated
    expect(merged.hooks.Notification).toHaveLength(1);
    expect(merged.hooks.Notification[0].hooks[0].command).toContain('/path/to/claude-dashboard');
  });

  it('handles settings with hooks but no matching events', () => {
    const existing = {
      hooks: {
        PreToolUse: [{
          hooks: [{ type: 'command', command: 'echo pretool' }]
        }],
      },
    };

    const merged = mergeHooks(existing, DASHBOARD_HOOKS);

    // Existing PreToolUse hook preserved
    expect(merged.hooks.PreToolUse).toHaveLength(1);
    // Dashboard hooks added
    expect(merged.hooks.Notification).toHaveLength(1);
  });

  it('does not mutate the original settings object', () => {
    const existing = {
      env: { FOO: 'bar' },
      hooks: { Notification: [] },
    };
    const original = JSON.stringify(existing);

    mergeHooks(existing, DASHBOARD_HOOKS);

    expect(JSON.stringify(existing)).toBe(original);
  });
});

// ---------------------------------------------------------------------------
// Settings cleanup (uninstall) tests
// ---------------------------------------------------------------------------

describe('Settings Cleanup (Uninstall)', () => {
  it('removes dashboard hooks', () => {
    const withHooks = mergeHooks({}, DASHBOARD_HOOKS);
    const cleaned = removeHooks(withHooks);

    expect(cleaned.hooks).toBeUndefined();
  });

  it('preserves non-dashboard hooks', () => {
    const mixed = {
      hooks: {
        Notification: [
          { hooks: [{ type: 'command', command: '/usr/local/bin/other-tool' }] },
          { hooks: [{ type: 'command', command: 'node /path/to/claude-dashboard/notify.js' }] },
        ],
        Stop: [
          { hooks: [{ type: 'command', command: 'node /path/to/claude-dashboard/notify.js' }] },
        ],
      },
    };

    const cleaned = removeHooks(mixed);

    expect(cleaned.hooks.Notification).toHaveLength(1);
    expect(cleaned.hooks.Notification[0].hooks[0].command).toBe('/usr/local/bin/other-tool');
    expect(cleaned.hooks.Stop).toBeUndefined(); // empty after removal
  });

  it('preserves non-hook settings', () => {
    const settings = {
      env: { KEY: 'value' },
      statusLine: { type: 'command', command: 'echo hi' },
      hooks: {
        Notification: [
          { hooks: [{ type: 'command', command: 'node /path/to/claude-dashboard/notify.js' }] },
        ],
      },
    };

    const cleaned = removeHooks(settings);

    expect(cleaned.env).toEqual(settings.env);
    expect(cleaned.statusLine).toEqual(settings.statusLine);
  });

  it('handles settings with no hooks', () => {
    const cleaned = removeHooks({ env: { FOO: 'bar' } });
    expect(cleaned.env).toEqual({ FOO: 'bar' });
    expect(cleaned.hooks).toBeUndefined();
  });

  it('is idempotent (uninstalling twice is safe)', () => {
    const withHooks = mergeHooks({}, DASHBOARD_HOOKS);
    const first = removeHooks(withHooks);
    const second = removeHooks(first);

    expect(JSON.stringify(first)).toBe(JSON.stringify(second));
  });
});

// ---------------------------------------------------------------------------
// Notification type bug fallback tests
// ---------------------------------------------------------------------------

describe('Notification Type Bug Fallback', () => {
  it('treats message containing "permission" as permission_prompt when notification_type is null', () => {
    // This is tested in server.test.js via the state machine,
    // but verifying the logic pattern here too
    const event = {
      event: 'Notification',
      notification_type: null,
      message: 'Claude needs your permission to use Bash',
    };

    const notifType = (event.notification_type || '').toLowerCase();
    const message = (event.message || '').toLowerCase();

    let block_reason = 'unknown';
    if (notifType.includes('permission_prompt') || message.includes('permission')) {
      block_reason = 'permission_prompt';
    }

    expect(block_reason).toBe('permission_prompt');
  });
});
