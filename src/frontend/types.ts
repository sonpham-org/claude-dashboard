export type SessionStatus = 'working' | 'blocked' | 'done' | 'ended' | 'stale'

export type BlockReason = 'permission_prompt' | 'idle_prompt' | 'elicitation_dialog' | 'unknown'

export interface Session {
  session_id: string
  cwd: string
  status: SessionStatus
  block_reason?: BlockReason
  message?: string
  last_event_time: string
  started_at?: string
  tab_id: string
}

export interface Tab {
  id: string
  name: string
}

export interface HookEvent {
  event: string
  session_id: string
  cwd: string
  notification_type: string | null
  message: string | null
  transcript_path: string | null
  timestamp: string
  platform: string
}

export type AggregatedStatus = 'blocked' | 'working' | 'done' | 'idle'
