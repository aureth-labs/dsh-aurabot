// The list never carries the request body. Only the selected detail includes content.
export type RequestKind = 'system' | 'tools' | 'memory' | 'files' | 'results' | 'conversation' | 'other'
export type RequestState = 'running' | 'success' | 'error' | 'cancelled'
export type CaptureSource = 'http' | 'dsh' | 'provider'

export interface RequestPart {
  kind: RequestKind
  title: string
  path: string
  text: string
  estimate: number
}

export interface RequestRow {
  id: string
  revision: number
  at: number
  state: RequestState
  source: CaptureSource
  model: string
  provider: string
  module: string
  task?: string
  chat?: string
  sessionId?: string
  contextWindow?: number
  httpStatus?: number
  durationMs?: number
  firstTokenMs?: number
  bytes?: number
  estimate: number
  input?: number
  output?: number
  cached?: number
  written?: number
  reasoning?: number
  total?: number
}

export interface RequestBody {
  body: unknown
  parts: RequestPart[]
  note?: string
}

export interface RequestDetail extends RequestRow, RequestBody {
  reply?: string
  calls?: { name: string; args: string }[]
  error?: string
}
