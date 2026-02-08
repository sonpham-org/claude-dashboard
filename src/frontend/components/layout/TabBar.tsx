import { useMemo } from 'react'
import { useTabs } from '../../hooks/useTabs'
import { useSessions } from '../../hooks/useSessions'
import type { Tab, AggregatedStatus, Session } from '../../types'

function aggregateStatus(sessions: Session[]): AggregatedStatus {
  if (sessions.length === 0) return 'idle'
  if (sessions.some((s) => s.status === 'blocked')) return 'blocked'
  if (sessions.some((s) => s.status === 'working')) return 'working'
  if (sessions.every((s) => s.status === 'done' || s.status === 'ended')) return 'done'
  return 'idle'
}

const STATUS_DOT_CLASS: Record<AggregatedStatus, string> = {
  blocked: 'tab-dot-blocked',
  working: 'tab-dot-working',
  done: 'tab-dot-done',
  idle: 'tab-dot-idle',
}

function TabItem({ tab, isActive }: { tab: Tab; isActive: boolean }) {
  const setActiveTab = useTabs((s) => s.setActiveTab)
  const removeTab = useTabs((s) => s.removeTab)
  const sessionsMap = useSessions((s) => s.sessions)
  const allSessions = useMemo(() => Array.from(sessionsMap.values()), [sessionsMap])
  const tabSessions =
    tab.id === 'default'
      ? allSessions
      : allSessions.filter((s) => s.tab_id === tab.id)
  const status = aggregateStatus(tabSessions)

  return (
    <button
      className={`tab-item ${isActive ? 'tab-active' : ''}`}
      onClick={() => setActiveTab(tab.id)}
    >
      <span className={`tab-dot ${STATUS_DOT_CLASS[status]}`} />
      <span className="tab-name">{tab.name}</span>
      {tab.id !== 'default' && (
        <span
          className="tab-close"
          onClick={(e) => {
            e.stopPropagation()
            removeTab(tab.id)
          }}
        >
          x
        </span>
      )}
    </button>
  )
}

export function TabBar() {
  const tabs = useTabs((s) => s.tabs)
  const activeTabId = useTabs((s) => s.activeTabId)
  const addTab = useTabs((s) => s.addTab)

  return (
    <div className="tab-bar">
      {tabs.map((tab) => (
        <TabItem key={tab.id} tab={tab} isActive={tab.id === activeTabId} />
      ))}
      <button className="tab-add" onClick={() => addTab()} title="New tab">
        +
      </button>
    </div>
  )
}
