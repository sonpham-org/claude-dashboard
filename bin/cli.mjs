#!/usr/bin/env node

// Claude Dashboard CLI
// Usage:
//   claude-dashboard start   - Start the dashboard server
//   claude-dashboard install - Install Claude Code hooks
//   claude-dashboard uninstall - Remove Claude Code hooks
//   claude-dashboard status  - Show running sessions

import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { existsSync } from 'node:fs'
import { exec } from 'node:child_process'
import http from 'node:http'

const __filename = fileURLToPath(import.meta.url)
const __dirname = dirname(__filename)
const projectRoot = join(__dirname, '..')

const command = process.argv[2] || 'start'

async function main() {
  switch (command) {
    case 'start': {
      const serverPath = join(projectRoot, 'src', 'server.js')
      if (!existsSync(serverPath)) {
        console.error('Server file not found:', serverPath)
        process.exit(1)
      }
      const { start } = await import(serverPath)
      await start()
      // Open browser unless --no-open flag is passed
      if (!process.argv.includes('--no-open')) {
        const port = process.env.CLAUDE_DASHBOARD_PORT || '19832'
        const url = `http://127.0.0.1:${port}`
        const openCmd = process.platform === 'darwin' ? 'open'
          : process.platform === 'win32' ? 'start'
          : 'xdg-open'
        exec(`${openCmd} ${url}`, () => {
          // Ignore errors -- browser open is best-effort
        })
      }
      break
    }

    case 'install': {
      const installerPath = join(projectRoot, 'src', 'installer.js')
      if (!existsSync(installerPath)) {
        console.error('Installer not found:', installerPath)
        process.exit(1)
      }
      const { install } = await import(installerPath)
      await install()
      break
    }

    case 'uninstall': {
      const installerPath = join(projectRoot, 'src', 'installer.js')
      if (!existsSync(installerPath)) {
        console.error('Installer not found:', installerPath)
        process.exit(1)
      }
      const { uninstall } = await import(installerPath)
      await uninstall()
      break
    }

    case 'status': {
      const port = process.env.CLAUDE_DASHBOARD_PORT || '19832'
      const url = `http://127.0.0.1:${port}/api/sessions`
      const req = http.get(url, (res) => {
        let body = ''
        res.on('data', (chunk) => { body += chunk })
        res.on('end', () => {
          try {
            const sessions = JSON.parse(body)
            if (sessions.length === 0) {
              console.log('No active sessions.')
              return
            }
            console.log(`${sessions.length} active session(s):\n`)
            for (const s of sessions) {
              const project = s.cwd ? s.cwd.replace(/\\/g, '/').split('/').pop() : 'unknown'
              const status = s.status.toUpperCase()
              const msg = s.message || ''
              console.log(`  [${status}] ${project} (${s.session_id.slice(0, 8)})`)
              if (msg) console.log(`          ${msg}`)
            }
          } catch {
            console.error('Failed to parse response from dashboard server.')
            process.exit(1)
          }
        })
      })
      req.on('error', () => {
        console.error(`Dashboard server is not running on port ${port}.`)
        console.error('Start it with: claude-dashboard start')
        process.exit(1)
      })
      break
    }

    case '--help':
    case '-h':
    case 'help': {
      console.log(`
Claude Dashboard - Multi-instance Claude Code session monitor

Usage:
  claude-dashboard [command]

Commands:
  start       Start the dashboard server (default)
  status      Show active Claude Code sessions
  install     Install Claude Code hooks into ~/.claude/settings.json
  uninstall   Remove Claude Code hooks from ~/.claude/settings.json
  help        Show this help message

Options:
  --help, -h  Show this help message

Environment:
  CLAUDE_DASHBOARD_PORT  Server port (default: 19832)
`)
      break
    }

    default: {
      console.error(`Unknown command: ${command}`)
      console.error('Run "claude-dashboard help" for usage information.')
      process.exit(1)
    }
  }
}

main().catch((err) => {
  console.error('Fatal error:', err.message || err)
  process.exit(1)
})
