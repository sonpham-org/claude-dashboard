import { create } from 'zustand'
import type { Tab } from '../types'

interface TabsState {
  tabs: Tab[]
  activeTabId: string
  addTab: (name?: string) => string
  renameTab: (id: string, name: string) => void
  removeTab: (id: string) => void
  setActiveTab: (id: string) => void
}

let nextTabId = 1

export const useTabs = create<TabsState>((set, get) => ({
  tabs: [{ id: 'default', name: 'All Sessions' }],
  activeTabId: 'default',

  addTab: (name) => {
    const id = `tab-${nextTabId++}`
    const tabName = name || `Tab ${get().tabs.length + 1}`
    set((state) => ({
      tabs: [...state.tabs, { id, name: tabName }],
      activeTabId: id,
    }))
    return id
  },

  renameTab: (id, name) => {
    set((state) => ({
      tabs: state.tabs.map((t) => (t.id === id ? { ...t, name } : t)),
    }))
  },

  removeTab: (id) => {
    if (id === 'default') return
    set((state) => {
      const remaining = state.tabs.filter((t) => t.id !== id)
      const newActive = state.activeTabId === id
        ? (remaining[0]?.id ?? 'default')
        : state.activeTabId
      return { tabs: remaining, activeTabId: newActive }
    })
  },

  setActiveTab: (id) => {
    set({ activeTabId: id })
  },
}))
