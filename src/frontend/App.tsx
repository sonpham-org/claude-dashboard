import { TabBar } from './components/layout/TabBar'
import { SplitPaneContainer } from './components/layout/SplitPaneContainer'
import { useWebSocket } from './hooks/useWebSocket'
import { useNotifications } from './hooks/useNotifications'

export function App() {
  useWebSocket()
  useNotifications()

  return (
    <div className="app">
      <header className="app-header">
        <h1 className="app-title">Claude Dashboard</h1>
        <div className="header-controls">
          <ConnectionIndicator />
        </div>
      </header>
      <TabBar />
      <main className="app-main">
        <SplitPaneContainer />
      </main>
    </div>
  )
}

function ConnectionIndicator() {
  return (
    <span className="connection-indicator" title="Connected to dashboard server">
      <span className="connection-dot" />
    </span>
  )
}
