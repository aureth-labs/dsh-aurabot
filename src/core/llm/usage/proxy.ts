import { caller } from '../caller.ts'
import { AsyncLocalStorage } from 'node:async_hooks'
import { AURA_TOOL_PREFIX } from '../../../tools/index.ts'
import type { ChatRequest, ChatParts } from './context.ts'
import { moduleLabel, recordUsage, type RecordUsageOptions } from './usage.ts'
import { traceProvider, traceStream } from './request-trace.ts'

const directDispatch = new AsyncLocalStorage<boolean>()
type Usage = RecordUsageOptions['usage']
type Attribution = Omit<RecordUsageOptions, 'usage' | 'id' | 'at'>

async function* meter<T extends { type?: string; usage?: Usage; reason?: { failure?: unknown } }>(
  stream: AsyncIterable<T>,
  source: Attribution,
  onFailure?: (provider: string, error: unknown) => void,
  account = true,
) {
  let last: Usage
  try {
    for await (const chunk of stream) {
      if (chunk?.type === 'usage' && chunk.usage) last = chunk.usage
      if (chunk?.type === 'finish' && chunk.reason?.failure)
        onFailure?.(source.provider, chunk.reason.failure)
      yield chunk
    }
  } catch (error) {
    onFailure?.(source.provider, error)
    throw error
  } finally {
    if (last && account) recordUsage({ ...source, usage: last })
  }
}

export function modelProxy(
  llm,
  source: Attribution,
  observeChat?: (request: ChatRequest) => ChatParts | void,
) {
  return {
    stream: (params) => {
      const parts = observeChat?.(params)
      return meter<any>(
        traceStream(params, source, () => directDispatch.run(true, () => llm.stream(params))),
        parts ? { ...source, parts } : source,
      )
    },
  }
}

// DSH 在会话中追加完整人格的替换记录。只在模型请求里用最后一版替换原来的
// 系统消息，避免已移除的插件正文仍被发送，或让适配器把追加的指令降为用户消息。
function completePersona(message) {
  const source = message.source
  return message.role === 'system' && source?.kind === 'system-prompt' &&
    source.reset === true && source.complete === true && source.sections?.length === 1 &&
    source.sections[0]?.name === 'deployment:persona-prefix' && source.sections[0].state === 'active'
}

function modelRequest(options, visibleTool?: (id: string, name: string) => boolean) {
  if (Array.isArray(options.messages)) {
    let messages = options.messages
    const first = messages.findIndex(completePersona)
    const latest = first < 0 ? -1 : messages.findLastIndex(completePersona)
    if (latest > first) {
      messages = messages.filter((m, i) => i <= first || !completePersona(m))
      messages[first] = options.messages[latest]
    }
    const snapshot = (m) =>
      m.role === 'user' && m.source?.kind === 'runtime-context' && m.source.form === 'snapshot'
    const last = messages.findLastIndex(snapshot)
    if (last > 0 && messages.some((m, i) => i < last && snapshot(m)))
      messages = messages.filter((m, i) => i >= last || !snapshot(m))
    if (messages !== options.messages)
      options = Object.freeze({ ...options, messages: Object.freeze(messages) })
  }
  const hidden = new Set<string>()
  const active = new Set<string>()
  for (const tool of options.tools ?? []) {
    if ((tool.name.startsWith(AURA_TOOL_PREFIX) && tool.deferLoading === true) ||
        visibleTool?.(options.sessionId, tool.name) === false) hidden.add(tool.name)
    else active.add(tool.name)
  }
  const history = options.toolHistory
  if (history) {
    const excludeStale = ({ name }) => {
      if (!active.has(name)) hidden.add(name)
    }
    history.tools.forEach(excludeStale)
    for (const update of history.updates) update.additions.forEach(excludeStale)
  }
  if (!hidden.size) return options

  const visible = ({ name }) => !hidden.has(name)
  const request = { ...options, tools: options.tools?.filter(visible) }
  if (history) {
    request.toolHistory = {
      ...history,
      tools: history.tools.filter(visible),
      updates: history.updates.map((update) => ({
        ...update,
        additions: update.additions.filter(visible),
      })),
    }
    request.messages = options.messages.map((message) => {
      if (message.role !== 'developer') return message
      const content = message.content.filter((block) => !hidden.has(block.toolName))
      return content.length === message.content.length ? message : { ...message, content }
    })
  }
  return Object.freeze(request)
}

export function sessionStreamProxy(
  chatOfSession: (id: string) => string,
  parentOf?: (id: string) => string | undefined,
  observeChat?: (request: ChatRequest) => ChatParts | void,
  onFailure?: (provider: string, error: unknown) => void,
  stream?: (request: any) => AsyncIterable<any>,
  remember?: (id: string, parts?: ChatParts) => void,
  visibleTool?: (id: string, name: string) => boolean,
  prepare?: (chat: string, input: any, run: () => AsyncIterable<any>) => AsyncIterable<any>,
) {
  function owningChat(id?: string) {
    const seen = new Set<string>()
    while (id && !seen.has(id)) {
      seen.add(id)
      const chat = chatOfSession(id)
      if (chat) return chat
      id = parentOf?.(id)
    }
  }
  return (options, next) => {
    let chat: string | undefined
    let request = options
    let sessionEvent = false
    let parts: ChatParts | void = undefined
    if (!directDispatch.getStore()) {
      try {
        chat = chatOfSession(options.sessionId)
        sessionEvent = Boolean(remember && chat && options.toolHistory)
        if (chat && /^(private|group|channel):/.test(chat)) {
          if (stream) request = modelRequest(options, visibleTool)
          parts = observeChat?.(request)
          if (sessionEvent) remember(options.sessionId, parts || undefined)
        }
        if (!chat) chat = owningChat(parentOf?.(options.sessionId))
      } catch {}
    }
    const dispatch = () =>
      stream && request !== options ? directDispatch.run(true, () => stream(request)) : next()
    const run = () => chat ? traceStream(request, { chat, module: moduleLabel(chat) }, dispatch) : dispatch()
    const upstream = chat && prepare ? prepare(chat, request, run) : run()
    return chat
      ? meter(
          upstream,
          {
            chat,
            module: moduleLabel(chat),
            ...(parts && { parts }),
            provider: options.provider,
            model: options.model,
          },
          onFailure,
          !sessionEvent,
        )
      : upstream
  }
}

type HttpAttribution = Pick<RecordUsageOptions, 'module' | 'provider' | 'model' | 'task' | 'id'>

export function providerFetch(
  source: HttpAttribution,
  transport: typeof fetch = (...args) => globalThis.fetch(...args),
): typeof fetch {
  return async (input, init) => {
    const owner = caller.getStore()
    const module = owner ? moduleLabel(owner) : source.module
    const { response, record } = await traceProvider({ ...source, module }, input, init, () => transport(input, init))
    let settled = false
    function account(payload) {
      const u = payload?.usage ?? payload?.usageMetadata
      if (settled) return
      if (!u || typeof u !== 'object') {
        record?.(undefined, payload)
        return
      }
      const output = u.output_tokens ?? u.completion_tokens ?? u.candidatesTokenCount
      const total = u.total_tokens ?? u.totalTokenCount
      const input = u.input_tokens ?? u.prompt_tokens ?? u.promptTokenCount ??
        (Number.isSafeInteger(total) && Number.isSafeInteger(output) ? Math.max(0, total - output) : undefined)
      const cached =
        u.input_tokens_details?.cached_tokens ??
        u.prompt_tokens_details?.cached_tokens ??
        u.cachedContentTokenCount ?? u.prompt_cache_hit_tokens ?? u.cache_read_input_tokens
      // Anthropic reports cache reads/writes outside input_tokens. On OpenAI-style
      // and Gemini responses cache hits are already part of the input count.
      const separate = u.cache_read_input_tokens != null || u.cache_creation_input_tokens != null
      const usage = {
        inputTokens: input == null || separate ? input : Math.max(0, input - (cached ?? 0)),
        outputTokens: output,
        cacheReadTokens: cached,
        cacheWriteTokens: u.cache_creation_input_tokens,
      }
      record?.({
        ...usage, totalTokens: total,
        reasoningTokens: u.output_tokens_details?.reasoning_tokens ?? u.completion_tokens_details?.reasoning_tokens ??
          u.thoughtsTokenCount,
      }, payload)
      if (input || output || cached || usage.cacheWriteTokens || total) {
        // Keep the historical aggregate for total-only providers without inventing
        // an input/output split for the request inspector.
        const aggregate = input == null && output == null && Number.isSafeInteger(total)
          ? { ...usage, inputTokens: Math.max(0, total - (cached ?? 0) - (usage.cacheWriteTokens ?? 0)) } : usage
        recordUsage({ ...source, module, usage: aggregate })
        settled = true
      }
    }
    return new Proxy(response, {
      get(target, key) {
        if (key === 'json')
          return async () => {
            const json = await target.json()
            account(json)
            return json
          }
        if (key === 'text')
          return async () => {
            const raw = await target.text()
            if (record || raw.includes('"usage"') || raw.includes('"usageMetadata"')) {
              try {
                account(JSON.parse(raw))
              } catch { record?.(undefined, raw) }
            }
            return raw
          }
        const value = Reflect.get(target, key, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
  }
}
