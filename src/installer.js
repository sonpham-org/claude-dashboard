#!/usr/bin/env node
// claude-dashboard installer
//
// Usage:
//   claude-dashboard install   - Install hooks and notify script
//   claude-dashboard uninstall - Remove hooks and notify script
//
// Idempotent: safe to run multiple times.
// Preserves existing settings in ~/.claude/settings.json.
// Uses only Node.js built-in modules.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const DASHBOARD_DIR_NAME = '.claude-dashboard';
const NOTIFY_SCRIPT_NAME = 'notify.mjs';
const CLAUDE_SETTINGS_DIR = '.claude';
const SETTINGS_FILE = 'settings.json';
const HOOK_MARKER = 'claude-dashboard';

// ---------------------------------------------------------------------------
// Path helpers
// ---------------------------------------------------------------------------

function getHomeDir() {
  return os.homedir();
}

function getDashboardDir() {
  return path.join(getHomeDir(), DASHBOARD_DIR_NAME);
}

function getClaudeSettingsPath() {
  return path.join(getHomeDir(), CLAUDE_SETTINGS_DIR, SETTINGS_FILE);
}

function getNotifyScriptPath() {
  return path.join(getDashboardDir(), NOTIFY_SCRIPT_NAME);
}

// ---------------------------------------------------------------------------
// Hook configuration
// ---------------------------------------------------------------------------

function buildHookCommand() {
  const scriptPath = getNotifyScriptPath();
  // Quote the path to handle spaces (common on Windows: C:\Users\First Last\...)
  return `node "${scriptPath}"`;
}

function buildHookEntry() {
  return {
    type: 'command',
    command: buildHookCommand(),
    timeout: 5,
    async: true
  };
}

function buildDashboardHooks() {
  const hookEntry = buildHookEntry();

  return {
    Notification: [
      {
        matcher: 'permission_prompt|idle_prompt|elicitation_dialog',
        hooks: [hookEntry]
      }
    ],
    Stop: [
      {
        hooks: [hookEntry]
      }
    ],
    SessionStart: [
      {
        hooks: [hookEntry]
      }
    ],
    SessionEnd: [
      {
        hooks: [hookEntry]
      }
    ]
  };
}

// ---------------------------------------------------------------------------
// Settings merge (install)
// ---------------------------------------------------------------------------

function readSettings(settingsPath) {
  try {
    const content = fs.readFileSync(settingsPath, 'utf8');
    return JSON.parse(content);
  } catch (err) {
    if (err.code === 'ENOENT') {
      return {};
    }
    throw new Error(`Failed to read ${settingsPath}: ${err.message}`);
  }
}

function writeSettings(settingsPath, settings) {
  const dir = path.dirname(settingsPath);
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  fs.writeFileSync(settingsPath, JSON.stringify(settings, null, 2) + '\n', 'utf8');
}

function isDashboardHook(hookObj) {
  if (!hookObj || !hookObj.hooks) return false;
  return hookObj.hooks.some(h =>
    h.command && h.command.includes(HOOK_MARKER)
  );
}

export function mergeHooks(existing, dashboardHooks) {
  const merged = JSON.parse(JSON.stringify(existing));
  if (!merged.hooks) {
    merged.hooks = {};
  }

  for (const [eventName, hookConfigs] of Object.entries(dashboardHooks)) {
    if (!merged.hooks[eventName]) {
      // No existing hooks for this event -- add ours
      merged.hooks[eventName] = hookConfigs;
    } else {
      // Event already has hooks -- remove old dashboard hooks first (idempotent)
      merged.hooks[eventName] = merged.hooks[eventName].filter(
        config => !isDashboardHook(config)
      );
      // Append our new hooks
      merged.hooks[eventName].push(...hookConfigs);
    }
  }

  return merged;
}

// ---------------------------------------------------------------------------
// Settings cleanup (uninstall)
// ---------------------------------------------------------------------------

export function removeHooks(existing) {
  const cleaned = JSON.parse(JSON.stringify(existing));
  if (!cleaned.hooks) return cleaned;

  for (const eventName of Object.keys(cleaned.hooks)) {
    cleaned.hooks[eventName] = cleaned.hooks[eventName].filter(
      config => !isDashboardHook(config)
    );
    // Remove empty event arrays
    if (cleaned.hooks[eventName].length === 0) {
      delete cleaned.hooks[eventName];
    }
  }

  // Remove empty hooks object
  if (Object.keys(cleaned.hooks).length === 0) {
    delete cleaned.hooks;
  }

  return cleaned;
}

// ---------------------------------------------------------------------------
// Notify script management
// ---------------------------------------------------------------------------

function getNotifyScriptSource() {
  const candidates = [
    path.join(__dirname, 'notify.mjs'),
    path.join(__dirname, '..', 'src', 'notify.mjs')
  ];
  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return fs.readFileSync(candidate, 'utf8');
    }
  }
  throw new Error(
    'Could not find notify.mjs source. Expected at: ' + candidates.join(' or ')
  );
}

function installNotifyScript() {
  const dashboardDir = getDashboardDir();
  if (!fs.existsSync(dashboardDir)) {
    fs.mkdirSync(dashboardDir, { recursive: true });
  }

  const source = getNotifyScriptSource();
  const dest = getNotifyScriptPath();
  fs.writeFileSync(dest, source, { mode: 0o755 });
  return dest;
}

function removeNotifyScript() {
  const dest = getNotifyScriptPath();
  try {
    fs.unlinkSync(dest);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  // Remove config.json if present
  const configPath = path.join(getDashboardDir(), 'config.json');
  try {
    fs.unlinkSync(configPath);
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }

  // Remove dashboard directory if empty
  const dashboardDir = getDashboardDir();
  try {
    const remaining = fs.readdirSync(dashboardDir);
    if (remaining.length === 0) {
      fs.rmdirSync(dashboardDir);
    }
  } catch {
    // Directory doesn't exist or not empty -- fine
  }
}

// ---------------------------------------------------------------------------
// Install command
// ---------------------------------------------------------------------------

export function install() {
  console.log('claude-dashboard: Installing...\n');

  // 1. Place notify script
  const scriptPath = installNotifyScript();
  console.log(`  Hook script installed: ${scriptPath}`);

  // 2. Read existing settings
  const settingsPath = getClaudeSettingsPath();
  const existing = readSettings(settingsPath);

  // 3. Merge hooks
  const dashboardHooks = buildDashboardHooks();
  const merged = mergeHooks(existing, dashboardHooks);

  // 4. Write back
  writeSettings(settingsPath, merged);
  console.log(`  Hooks merged into:    ${settingsPath}`);

  // 5. Summary
  const eventNames = Object.keys(dashboardHooks);
  console.log(`  Hook events:          ${eventNames.join(', ')}`);
  console.log(`  Hook command:         ${buildHookCommand()}`);
  console.log(`  All hooks async:      true`);
  console.log(`  Dashboard port:       19832`);

  console.log('\nInstallation complete.');
  console.log('NOTE: Claude Code sessions started BEFORE installation will not');
  console.log('have hooks. Restart those sessions for hooks to take effect.');
}

// ---------------------------------------------------------------------------
// Uninstall command
// ---------------------------------------------------------------------------

export function uninstall() {
  console.log('claude-dashboard: Uninstalling...\n');

  // 1. Remove hooks from settings
  const settingsPath = getClaudeSettingsPath();
  try {
    const existing = readSettings(settingsPath);
    const cleaned = removeHooks(existing);
    writeSettings(settingsPath, cleaned);
    console.log(`  Hooks removed from:   ${settingsPath}`);
  } catch (err) {
    console.log(`  Settings file:        ${err.message}`);
  }

  // 2. Remove notify script and directory
  removeNotifyScript();
  console.log(`  Script removed from:  ${getDashboardDir()}`);

  console.log('\nUninstallation complete.');
}

// ---------------------------------------------------------------------------
// CLI entry point
// ---------------------------------------------------------------------------

function main() {
  const command = process.argv[2];

  switch (command) {
    case 'install':
    case 'setup':
      install();
      break;
    case 'uninstall':
    case 'remove':
      uninstall();
      break;
    default:
      console.log('Usage: claude-dashboard <install|uninstall>');
      console.log('');
      console.log('Commands:');
      console.log('  install    Install hook script and configure Claude Code hooks');
      console.log('  uninstall  Remove hooks and clean up files');
      process.exit(1);
  }
}

// Only run main when executed directly (not imported)
const isMain = process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(__filename);
if (isMain) {
  main();
}
