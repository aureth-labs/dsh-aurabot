import { randomUUID } from 'node:crypto'
import { deflateRawSync, inflateRawSync } from 'node:zlib'
import { requestContent, safeText } from './request-content.ts'
import type { PromptSources } from '../../../security/leak-guard.ts'
import type { CaptureSource, RequestDetail, RequestRow, RequestState } from './request-types.ts'

export const REQUEST_LIMIT = 500
const MEMORY_LIMIT = 128 * 1024 * 1024

export type RequestMeta = Pick<RequestRow, 'module' | 'provider' | 'model' | 'chat' | 'task' | 'sessionId'>
export type ReportedUsage = {
  inputTokens?: number; outputTokens?: number; cacheReadTokens?: number; cacheWriteTokens?: number
  totalTokens?: number; reasoningTokens?: number
}
type Reply = Pick<RequestDetail, 'reply' | 'calls' | 'error'>
type Stored = { row: RequestRow; request: Buffer; response?: Buffer }

const pack = (value: unknown) => deflateRawSync(JSON.stringify(value), { level: 2 })
const unpack = (data: Buffer) => JSON.parse(inflateRawSync(data).toString())
const count = (value: unknown) => Number.isSafeInteger(value) && Number(value) >= 0 ? Number(value) : undefined
const label = (value: string) => safeText(value).slice(0, 256)

function applyUsage(row: RequestRow, usage: ReportedUsage) {
  // DSH reports uncached input separately from cache reads and writes.
  const input = count(usage.inputTokens)
  row.cached = count(usage.cacheReadTokens)
  row.written = count(usage.cacheWriteTokens)
  row.reasoning = count(usage.reasoningTokens)
  row.input = input == null ? undefined : input + (row.cached ?? 0) + (row.written ?? 0)
  row.output = count(usage.outputTokens)
  row.total = count(usage.totalTokens) ?? (row.input != null && row.output != null ? row.input + row.output : undefined)
}

export class RequestLog {
  private entries = new Map<string, Stored>()
  private size = 0
  private revision = randomUUID()
  private generation = 0

  private readonly windowFor?: (provider: string, model: string) => number | undefined

  constructor(windowFor?: (provider: string, model: string) => number | undefined) {
    this.windowFor = windowFor
  }

  private changed() {
    this.revision = randomUUID()
    while (this.entries.size > REQUEST_LIMIT || (this.size > MEMORY_LIMIT && this.entries.size > 1)) {
      const oldest = this.entries.values().next().value
      this.size -= oldest.request.length + (oldest.response?.length ?? 0)
      this.entries.delete(oldest.row.id)
    }
  }

  list(revision?: string) {
    return {
      revision: this.revision, limit: REQUEST_LIMIT, memoryMiB: MEMORY_LIMIT / 1024 / 1024,
      ...(revision !== this.revision && { rows: [...this.entries.values()].reverse().map(e => ({ ...e.row })) }),
    }
  }

  detail(id: string): RequestDetail | undefined {
    const entry = this.entries.get(id)
    if (!entry) return
    return { ...entry.row, ...unpack(entry.request), ...(entry.response && unpack(entry.response)) }
  }

  clear() {
    this.generation++
    this.entries.clear()
    this.size = 0
    this.changed()
  }

  // Clear and plugin disposal also cancel any captures that haven't received a body yet.
  token() { return this.generation }

  open(token: number, meta: RequestMeta, at: number, source: CaptureSource, body: unknown,
    sources?: PromptSources, bytes?: number, note?: string) {
    if (token !== this.generation) return
    const snapshot = requestContent(body, sources, note)
    const row: RequestRow = {
      id: randomUUID(), revision: 0, at, source, bytes, state: 'running',
      provider: label(meta.provider), model: label(meta.model), module: label(meta.module),
      chat: meta.chat && label(meta.chat), task: meta.task && label(meta.task),
      sessionId: meta.sessionId && label(meta.sessionId),
      contextWindow: this.windowFor?.(meta.provider, meta.model),
      estimate: snapshot.parts.reduce((n, p) => n + p.estimate, 0),
    }
    const request = pack(snapshot)
    this.entries.set(row.id, { row, request })
    this.size += request.length
    this.changed()
    return row.id
  }

  headers(id: string, status: number) {
    const entry = this.entries.get(id)
    if (!entry || entry.row.httpStatus === status) return
    entry.row.httpStatus = status
    entry.row.revision++
    this.changed()
  }

  finish(id: string, state: RequestState, result: Reply, usage?: ReportedUsage, first?: number) {
    const entry = this.entries.get(id)
    if (!entry) return
    const row = entry.row
    row.revision++
    row.state = state
    row.durationMs = Math.max(0, Date.now() - row.at)
    if (first != null) row.firstTokenMs = Math.max(0, first - row.at)
    if (usage) applyUsage(row, usage)
    const response = pack({
      reply: result.reply && safeText(result.reply), error: result.error && safeText(result.error).slice(0, 1200),
      calls: result.calls?.map(c => ({ name: label(c.name), args: safeText(c.args) })),
    })
    this.size += response.length - (entry.response?.length ?? 0)
    entry.response = response
    this.changed()
  }
}
