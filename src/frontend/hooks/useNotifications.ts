import { useEffect, useMemo, useRef } from 'react'
import { useSessions, projectName } from './useSessions'
import type { Session, SessionStatus } from '../types'

export function useNotifications() {
  const sessionsMap = useSessions((s) => s.sessions)
  const sessions = useMemo(() => Array.from(sessionsMap.values()), [sessionsMap])
  const prevStatusRef = useRef<Map<string, SessionStatus>>(new Map())

  // Request notification permission on mount
  useEffect(() => {
    if ('Notification' in window && Notification.permission === 'default') {
      Notification.requestPermission()
    }
  }, [])

  // Watch for state transitions -> fire browser notifications
  useEffect(() => {
    if (!('Notification' in window) || Notification.permission !== 'granted') {
      return
    }

    const prevMap = prevStatusRef.current

    for (const session of sessions) {
      const prevStatus = prevMap.get(session.session_id)

      // Only fire on transitions, not on first load
      if (prevStatus === undefined) continue

      if (prevStatus !== 'blocked' && session.status === 'blocked') {
        fireBlockedNotification(session)
      }

      if (prevStatus !== 'done' && session.status === 'done') {
        fireDoneNotification(session)
      }
    }

    // Update prev map
    const newMap = new Map<string, SessionStatus>()
    for (const s of sessions) {
      newMap.set(s.session_id, s.status)
    }
    prevStatusRef.current = newMap
  }, [sessions])

  // Update document title based on aggregate status
  useEffect(() => {
    const blockedCount = sessions.filter((s) => s.status === 'blocked').length
    if (blockedCount > 0) {
      document.title = `(${blockedCount}) BLOCKED - Claude Dashboard`
    } else {
      document.title = 'Claude Dashboard'
    }
  }, [sessions])
}

function fireBlockedNotification(session: Session) {
  const name = projectName(session.cwd)
  new Notification('Claude Code - Attention Needed', {
    body: `${name}: ${session.message || 'Waiting for input'}`,
    tag: `blocked-${session.session_id}`,
    requireInteraction: true,
    icon: makeIcon('#f97316'),
  })
}

function fireDoneNotification(session: Session) {
  const name = projectName(session.cwd)
  new Notification('Claude Code - Task Complete', {
    body: `${name}: Work finished`,
    tag: `done-${session.session_id}`,
    icon: makeIcon('#22c55e'),
  })
}

function makeIcon(color: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><circle cx="32" cy="32" r="28" fill="${color}"/></svg>`
  return `data:image/svg+xml,${encodeURIComponent(svg)}`
}
