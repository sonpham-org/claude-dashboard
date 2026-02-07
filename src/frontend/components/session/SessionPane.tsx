import { useEffect, useState } from 'react'
import type { Session } from '../../types'
import { projectName } from '../../hooks/useSessions'
import { StatusBadge } from './StatusBadge'

interface Props {
  session: Session
}

function formatDuration(since: string): string {
  const ms = Date.now() - new Date(since).getTime()
  if (ms < 0) return '0s'
  const seconds = Math.floor(ms / 1000)
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  const secs = seconds % 60
  if (minutes < 60) return `${minutes}m ${secs}s`
  const hours = Math.floor(minutes / 60)
  const mins = minutes % 60
  return `${hours}h ${mins}m`
}

function statusLabel(session: Session): string {
  if (session.status === 'blocked') {
    if (session.block_reason === 'permission_prompt') return 'Permission needed'
    if (session.block_reason === 'idle_prompt') return 'Waiting for input'
    if (session.block_reason === 'elicitation_dialog') return 'Question asked'
    return 'Attention needed'
  }
  if (session.status === 'done') return 'Task complete'
  if (session.status === 'ended') return 'Session ended'
  if (session.status === 'stale') return 'No recent activity'
  return 'Working...'
}

export function SessionPane({ session }: Props) {
  const [, setTick] = useState(0)

  // Update timer display every second
  useEffect(() => {
    const interval = setInterval(() => setTick((t) => t + 1), 1000)
    return () => clearInterval(interval)
  }, [])

  const name = projectName(session.cwd)
  const stateTime = formatDuration(session.last_event_time)
  const uptime = session.started_at ? formatDuration(session.started_at) : null

  return (
    <div className={`session-pane session-${session.status}`}>
      <div className="session-header">
        <span className="session-name" title={session.cwd}>{name}</span>
        <StatusBadge status={session.status} />
      </div>
      <div className="session-message">
        {session.message || statusLabel(session)}
      </div>
      <div className="session-timing">
        <span>{statusLabel(session)} for {stateTime}</span>
        {uptime && <span className="session-uptime">Up {uptime}</span>}
      </div>
    </div>
  )
}
