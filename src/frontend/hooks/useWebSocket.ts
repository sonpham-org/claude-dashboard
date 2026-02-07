import { useEffect, useRef, useCallback } from 'react'
import { useSessions } from './useSessions'
import type { HookEvent, Session } from '../types'

const RECONNECT_DELAY_MS = 2000
const MAX_RECONNECT_DELAY_MS = 30000

export function useWebSocket() {
  const wsRef = useRef<WebSocket | null>(null)
  const reconnectDelayRef = useRef(RECONNECT_DELAY_MS)
  const handleEvent = useSessions((s) => s.handleEvent)
  const loadSessions = useSessions((s) => s.loadSessions)

  const connect = useCallback(() => {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'
    const host = window.location.host
    const ws = new WebSocket(`${protocol}//${host}/ws`)
    wsRef.current = ws

    ws.onopen = () => {
      reconnectDelayRef.current = RECONNECT_DELAY_MS
    }

    ws.onmessage = (evt) => {
      try {
        const data = JSON.parse(evt.data)

        if (data.type === 'init' && Array.isArray(data.sessions)) {
          loadSessions(data.sessions as Session[])
          return
        }

        if (data.type === 'event' && data.payload) {
          handleEvent(data.payload as HookEvent)
          return
        }

        // Legacy: bare hook event
        if (data.session_id) {
          handleEvent(data as HookEvent)
        }
      } catch {
        // Ignore malformed messages
      }
    }

    ws.onclose = () => {
      wsRef.current = null
      const delay = reconnectDelayRef.current
      reconnectDelayRef.current = Math.min(delay * 1.5, MAX_RECONNECT_DELAY_MS)
      setTimeout(connect, delay)
    }

    ws.onerror = () => {
      ws.close()
    }
  }, [handleEvent, loadSessions])

  useEffect(() => {
    connect()
    return () => {
      wsRef.current?.close()
    }
  }, [connect])
}
