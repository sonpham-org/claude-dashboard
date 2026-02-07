import type { SessionStatus } from '../../types'

const STATUS_CONFIG: Record<SessionStatus, { label: string; className: string }> = {
  working: { label: 'WORKING', className: 'badge-working' },
  blocked: { label: 'BLOCKED', className: 'badge-blocked' },
  done: { label: 'DONE', className: 'badge-done' },
  ended: { label: 'ENDED', className: 'badge-ended' },
  stale: { label: 'STALE', className: 'badge-stale' },
}

interface Props {
  status: SessionStatus
}

export function StatusBadge({ status }: Props) {
  const config = STATUS_CONFIG[status]
  return <span className={`status-badge ${config.className}`}>{config.label}</span>
}
