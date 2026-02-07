import { create } from 'zustand'
import type { Session, SessionStatus, BlockReason, HookEvent } from '../types'

interface SessionsState {
  sessions: Map<string, Session>
  getSession: (id: string) => Session | undefined
  getSessions: () => Session[]
  handleEvent: (event: HookEvent) => void
  loadSessions: (sessions: Session[]) => void
  markStale: (sessionId: string) => void
  removeSession: (sessionId: string) => void
}

function deriveStatus(event: HookEvent): { status: SessionStatus; block_reason?: BlockReason } {
  const eventName = event.event?.toLowerCase() ?? ''

  if (eventName === 'notification') {
    const notifType = event.notification_type?.toLowerCase() ?? ''
    let block_reason: BlockReason = 'unknown'
    if (notifType.includes('permission_prompt') || event.message?.toLowerCase().includes('permission')) {
      block_reason = 'permission_prompt'
    } else if (notifType.includes('idle_prompt')) {
      block_reason = 'idle_prompt'
    } else if (notifType.includes('elicitation_dialog')) {
      block_reason = 'elicitation_dialog'
    }
    return { status: 'blocked', block_reason }
  }

  if (eventName === 'stop') {
    return { status: 'done' }
  }

  if (eventName === 'sessionstart') {
    return { status: 'working' }
  }

  if (eventName === 'sessionend') {
    return { status: 'ended' }
  }

  if (eventName === 'pretooluse') {
    return { status: 'working' }
  }

  return { status: 'working' }
}

function projectName(cwd: string): string {
  if (!cwd) return 'unknown'
  const parts = cwd.replace(/\\/g, '/').split('/')
  return parts[parts.length - 1] || cwd
}

export const useSessions = create<SessionsState>((set, get) => ({
  sessions: new Map(),

  getSession: (id) => get().sessions.get(id),

  getSessions: () => Array.from(get().sessions.values()),

  handleEvent: (event) => {
    set((state) => {
      const sessions = new Map(state.sessions)
      const existing = sessions.get(event.session_id)
      const { status, block_reason } = deriveStatus(event)

      const session: Session = {
        session_id: event.session_id,
        cwd: event.cwd || existing?.cwd || '',
        status,
        block_reason,
        message: event.message || existing?.message,
        last_event_time: event.timestamp,
        started_at: existing?.started_at || event.timestamp,
        tab_id: existing?.tab_id || 'default',
      }

      sessions.set(event.session_id, session)
      return { sessions }
    })
  },

  loadSessions: (sessionList) => {
    set(() => {
      const sessions = new Map<string, Session>()
      for (const s of sessionList) {
        sessions.set(s.session_id, s)
      }
      return { sessions }
    })
  },

  markStale: (sessionId) => {
    set((state) => {
      const sessions = new Map(state.sessions)
      const existing = sessions.get(sessionId)
      if (existing && existing.status !== 'ended') {
        sessions.set(sessionId, { ...existing, status: 'stale' })
      }
      return { sessions }
    })
  },

  removeSession: (sessionId) => {
    set((state) => {
      const sessions = new Map(state.sessions)
      sessions.delete(sessionId)
      return { sessions }
    })
  },
}))

export { projectName }
