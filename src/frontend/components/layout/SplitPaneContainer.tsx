import { useMemo } from 'react'
import { PanelGroup, Panel, PanelResizeHandle } from 'react-resizable-panels'
import { useSessions } from '../../hooks/useSessions'
import { useTabs } from '../../hooks/useTabs'
import { SessionPane } from '../session/SessionPane'
import type { Session } from '../../types'
import type { ReactNode } from 'react'

function sortSessions(sessions: Session[]): Session[] {
  const order: Record<string, number> = {
    blocked: 0,
    working: 1,
    stale: 2,
    done: 3,
    ended: 4,
  }
  return [...sessions].sort(
    (a, b) => (order[a.status] ?? 5) - (order[b.status] ?? 5),
  )
}

export function SplitPaneContainer() {
  const activeTabId = useTabs((s) => s.activeTabId)
  const sessionsMap = useSessions((s) => s.sessions)
  const allSessions = useMemo(() => Array.from(sessionsMap.values()), [sessionsMap])

  const tabSessions =
    activeTabId === 'default'
      ? allSessions
      : allSessions.filter((s) => s.tab_id === activeTabId)

  const sorted = sortSessions(tabSessions)

  if (sorted.length === 0) {
    return (
      <div className="empty-state">
        <div className="empty-icon">C</div>
        <h2>No active sessions</h2>
        <p>
          Start a Claude Code session in any terminal. It will appear here
          automatically once hooks are installed.
        </p>
        <p className="empty-hint">
          Run <code>claude-dashboard install</code> to set up hooks.
        </p>
      </div>
    )
  }

  if (sorted.length === 1) {
    return (
      <div className="pane-container single-pane">
        <SessionPane session={sorted[0]!} />
      </div>
    )
  }

  // Interleave panels and resize handles
  const children: ReactNode[] = []
  for (let i = 0; i < sorted.length; i++) {
    if (i > 0) {
      children.push(
        <PanelResizeHandle key={`handle-${i}`} className="resize-handle" />,
      )
    }
    children.push(
      <Panel key={sorted[i]!.session_id} minSize={15} defaultSize={100 / sorted.length}>
        <SessionPane session={sorted[i]!} />
      </Panel>,
    )
  }

  return (
    <PanelGroup direction="horizontal" className="pane-container">
      {children}
    </PanelGroup>
  )
}
