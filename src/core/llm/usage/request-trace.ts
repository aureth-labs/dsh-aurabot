import { AsyncLocalStorage } from 'node:async_hooks'
import { channel } from 'node:diagnostics_channel'
import { currentPromptSources } from '../../../security/leak-guard.ts'
import { safeBody } from './request-content.ts'
import type { RequestLog, RequestMeta, ReportedUsage } from './request-log.ts'
import type { RequestState } from './request-types.ts'

const MAX_BYTES = 16 * 1024 * 1024
const scope = new AsyncLocalStorage<Trace>()
let active: { log: RequestLog; enabled: () => boolean } | undefined

// Diagnostics subscribers must never throw into the transport or interfere with a stream.
function optional<T>(run: () => T) {
  try { return run() } catch { return undefined }
}

function failure(error) {
  return String(error?.message || error?.code || error || '请求失败').slice(0, 1200)
}

class Trace {
  readonly at = Date.now()
  private sources = currentPromptSources()
  readonly token: number
  id?: string
  ended = false
  status?: number
  first?: number
  usage?: ReportedUsage
  error?: string
  private terminal?: RequestState
  private text = new Map<number, string>()
  private calls = new Map<number, { name: string; args: string }>()

  readonly log: RequestLog
  readonly meta: RequestMeta
  private request: any
  readonly direct: boolean

  constructor(log: RequestLog, meta: RequestMeta, request: any, direct: boolean) {
    this.log = log
    this.meta = meta
    this.request = request
    this.direct = direct
    this.token = log.token()
  }

  sent(at: number, body: any, bytes: number, note?: string) {
    if (this.ended || this.token !== this.log.token()) return
    if (this.id) {
      this.log.finish(this.id, 'error', { error: this.error || '已重试' }, this.usage, this.first)
      this.first = this.error = this.status = this.usage = this.terminal = undefined
      this.calls.clear()
      this.text.clear()
    }
    const model = typeof body?.model === 'string' ? body.model : this.meta.model
    this.id = this.log.open(this.token, { ...this.meta, model }, at, 'http', body, this.sources, bytes, note)
    this.request = undefined
    return this.id
  }

  response(id: string, status: number) {
    if (id !== this.id) return
    this.status = status
    this.log.headers(id, status)
    if (status >= 400) this.error = 'HTTP ' + status
  }

  chunk(chunk: any) {
    const index = chunk.index ?? 0
    if (chunk.type === 'usage') this.usage = chunk.usage
    if (chunk.type === 'finish') {
      const kind = chunk.reason?.kind
      if (chunk.reason?.failure || kind === 'error') this.error = failure(chunk.reason?.failure)
      this.terminal = kind === 'aborted' ? 'cancelled' : this.error ? 'error' : 'success'
    }
    if (chunk.type === 'text-delta' && chunk.text) {
      this.first ??= Date.now()
      this.text.set(index, (this.text.get(index) || '') + chunk.text)
    }
    if (chunk.type === 'tool-call-delta') {
      this.first ??= Date.now()
      const call = this.calls.get(index) ?? { name: '', args: '' }
      if (chunk.name) call.name = chunk.name
      call.args += chunk.argumentsDelta || ''
      this.calls.set(index, call)
    }
    // The completed block is authoritative. Do not append it a second time after deltas.
    if (chunk.type === 'block-end' && chunk.block?.type === 'text') {
      this.first ??= Date.now()
      this.text.set(index, chunk.block.text)
    }
    if (chunk.type === 'block-end' && chunk.block?.type === 'tool-call') {
      this.first ??= Date.now()
      const { name, arguments: args } = chunk.block
      this.calls.set(index, { name, args: typeof args === 'string' ? args : JSON.stringify(args ?? {}) })
    }
  }

  finish(state: RequestState, error?: unknown) {
    if (this.ended) return
    this.ended = true
    try {
      if (this.token !== this.log.token()) return
      if (!this.id && this.request) {
        const { system, messages, tools, model, maxTokens, temperature, reasoningEffort, toolChoice } = this.request
        const input = this.direct ? this.request : { system, messages, tools, model, maxTokens, temperature, reasoningEffort, toolChoice }
        this.id = this.log.open(this.token, this.meta, this.at, this.direct ? 'provider' : 'dsh', input, this.sources)
      }
      if (!this.id) return
      if (this.status) this.log.headers(this.id, this.status)
      // Some consumers stop iterating as soon as DSH emits its terminal event.
      const outcome = this.terminal ?? (state === 'success' && this.error ? 'error' : state)
      this.log.finish(this.id, outcome, {
        error: error ? failure(error) : this.error,
        reply: [...this.text.values()].join('\n') || undefined,
        calls: this.calls.size ? [...this.calls.values()] : undefined,
      }, this.usage, this.first)
    } finally {
      // An SDK's idle timer may outlive the call and retain the async context.
      this.request = this.sources = undefined
      this.text.clear()
      this.calls.clear()
    }
  }
}

type Outgoing = {
  trace: Trace; at: number; bytes: number; chunks: Buffer[]; id?: string
  detach?: () => void
}

function collect(item: Outgoing, chunk: Uint8Array | string) {
  if (item.trace.ended || item.trace.token !== item.trace.log.token()) return
  item.bytes += Buffer.byteLength(chunk)
  if (item.bytes <= MAX_BYTES) item.chunks.push(Buffer.from(chunk))
  else item.chunks.length = 0
}

// Node 22 ships Undici 6, which calls onBodySent but does not publish bodyChunkSent.
// Observe only this request after the socket write. Never consume its body iterator.
function observeLegacyBody(request, item: Outgoing) {
  if (!process.versions.undici?.startsWith('6.') || typeof request.onBodySent !== 'function') return
  const original = request.onBodySent
  const own = Object.hasOwn(request, 'onBodySent')
  function onBodySent(this: unknown, ...args: any[]) {
    optional(() => collect(item, args[0]))
    return Reflect.apply(original, this, args)
  }
  request.onBodySent = onBodySent
  item.detach = () => {
    if (request.onBodySent !== onBodySent) return
    if (own) request.onBodySent = original
    else delete request.onBodySent
  }
}

// Only POSTs inside an AuraBot model invocation can be collected. Never save URLs or headers.
export function installRequestLog(log: RequestLog, enabled = () => true) {
  const binding = { log, enabled }
  active = binding
  const pending = new WeakMap<object, Outgoing>()
  const disposers: Array<() => void> = []
  function listen(event: string, handler: (data: any) => void) {
    const ch = channel('undici:request:' + event)
    const listener = (data: any) => { optional(() => handler(data)) }
    ch.subscribe(listener)
    disposers.push(() => ch.unsubscribe(listener))
  }
  listen('create', ({ request }) => {
    const trace = scope.getStore()
    if (trace?.log !== log || trace.ended || request.method !== 'POST') return
    if (/\/(?:oauth2?|auth|token|login|refresh)(?:[/?]|$)/i.test(request.path)) return
    const item: Outgoing = { trace, at: Date.now(), bytes: 0, chunks: [] }
    pending.set(request, item)
    observeLegacyBody(request, item)
  })
  listen('bodyChunkSent', ({ request, chunk }) => {
    const item = pending.get(request)
    // A newer standalone Undici can publish this event on a Node 22 host too.
    if (item && !item.detach) collect(item, chunk)
  })
  listen('bodySent', ({ request }) => {
    const item = pending.get(request)
    item?.detach?.()
    if (!item || item.trace.ended || !item.bytes) return
    const { trace, bytes, at } = item
    const parts = item.chunks
    item.chunks = []
    if (bytes > MAX_BYTES) {
      item.id = trace.sent(at, null, bytes, '请求超过 16 MiB，仅保留统计。')
      return
    }
    const body = optional(() => JSON.parse(Buffer.concat(parts).toString('utf8')))
    if (!body || typeof body !== 'object') return
    if (!trace.direct && !['messages', 'input', 'contents', 'prompt', 'system', 'instructions'].some(k => Object.hasOwn(body, k))) return
    item.id = trace.sent(at, body, bytes)
  })
  listen('headers', ({ request, response }) => {
    const item = pending.get(request)
    if (item?.id) item.trace.response(item.id, response.statusCode)
  })
  listen('error', ({ request, error }) => {
    const item = pending.get(request)
    item?.detach?.()
    if (item?.id && item.id === item.trace.id) item.trace.error = failure(error)
    pending.delete(request)
  })
  listen('trailers', ({ request }) => {
    pending.get(request)?.detach?.()
    pending.delete(request)
  })
  return () => {
    if (active === binding) active = undefined
    for (const dispose of disposers) dispose()
    log.clear()
  }
}

function start(request: any, source: Partial<RequestMeta>, direct = false) {
  if (!active || !optional(active.enabled)) return
  return new Trace(active.log, {
    provider: source.provider || request?.provider || '', model: source.model || request?.model || '',
    module: source.module || '模型调用', task: source.task, chat: source.chat,
    sessionId: source.sessionId ?? request?.sessionId,
  }, request, direct)
}

export function traceStream<T>(request: any, source: Partial<RequestMeta>, run: () => AsyncIterable<T>): AsyncIterable<T> {
  const trace = start(request, source)
  if (!trace) return run()
  let stream: AsyncIterable<T>
  try { stream = scope.run(trace, run) } catch (error) {
    optional(() => trace.finish('error', error))
    throw error
  }
  // DSH opens lazy streams on the first next(). Keep the scope off the caller and its tools.
  return (async function* () {
    let iterator: AsyncIterator<T> | undefined
    let done = false
    try {
      iterator = scope.run(trace, () => stream[Symbol.asyncIterator]?.() ?? (stream as any)[Symbol.iterator]())
      for (;;) {
        const step = await scope.run(trace, () => iterator.next())
        if (step.done) { done = true; break }
        optional(() => trace.chunk(step.value))
        yield step.value
      }
      optional(() => trace.finish('success'))
    } catch (error) {
      optional(() => trace.finish(request?.signal?.aborted ? 'cancelled' : 'error', error))
      throw error
    } finally {
      if (!done) {
        optional(() => trace.finish('cancelled'))
        await iterator?.return?.()
      }
    }
  })()
}

export async function traceProvider(
  source: Partial<RequestMeta>, input: Parameters<typeof fetch>[0], init: RequestInit | undefined,
  run: () => Promise<Response>,
) {
  const body = init?.body
  const trace = active && (body || (input instanceof Request && input.body)) ? optional(() => {
    const data = typeof body === 'string' && Buffer.byteLength(body) <= MAX_BYTES ? optional(() => JSON.parse(body)) :
      body instanceof FormData ? Object.fromEntries([...body].map(([k,v]) =>
        [k, typeof v === 'string' ? v : { type: v.type, size: v.size }])) : undefined
    return start(data, source, true)
  }) : undefined
  if (!trace) return { response: await run() }
  try {
    const response = await scope.run(trace, run)
    trace.status = response.status
    optional(() => trace.finish(response.ok ? 'success' : 'error', response.ok ? undefined : 'HTTP ' + response.status))
    return { response, record(usage: ReportedUsage | undefined, result: unknown) {
      optional(() => {
        if (!trace.id || trace.token !== trace.log.token()) return
        const reply = typeof result === 'string' ? result : JSON.stringify(safeBody(result), null, 2)
        trace.log.finish(trace.id, response.ok ? 'success' : 'error',
          response.ok ? { reply } : { error: reply }, usage)
      })
    } }
  } catch (error) {
    optional(() => trace.finish(init?.signal?.aborted ? 'cancelled' : 'error', error))
    throw error
  }
}
