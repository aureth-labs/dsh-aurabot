import { ownerId } from '../../../core/config/owners.ts'

type CreateNoticeRelayOptions = Partial<
  Record<
    | 'getConfig'
    | 'workspaceOf'
    | 'compose'
    | 'log'
    | 'windowMs'
    | 'maxItems'
    | 'retryMax'
    | 'retryDelayMs',
    any
  >
>

const KEY = { approval: 'approval', question: 'question' }

export function normalizeWorkspace(path) {
  return String(path || '')
    .trim()
    .replace(/[\\/]+$/, '')
    .replace(/\\/g, '/')
    .toLowerCase()
}

export function createNoticeRelay({
  getConfig,
  workspaceOf,
  compose,
  log,
  windowMs = 8000,
  maxItems = 8,
  retryMax = 2,
  retryDelayMs = 10000,
}: CreateNoticeRelayOptions = {}) {
  const seen = new Map()
  const buf = new Map()
  let timer = null
  let disposed = false
  const inFlight = new Map()
  const retries = new WeakMap<object, number>()

  function windowMsNow() {
    try {
      const sec = Number(getConfig?.()?.notice?.windowSec)
      if (!Number.isFinite(sec)) return windowMs
      return Math.min(60, Math.max(1, Math.round(sec))) * 1000
    } catch (error) {
      return windowMs
    }
  }

  function enabled(kind, sessionId) {
    const cfg = getConfig?.() || {}
    if (disposed || !cfg.enabled || !ownerId(cfg)) return false
    const n = cfg.notice || {}
    if (n.enabled === false) return false
    if (n[kind] === false) return false
    const ws = normalizeWorkspace(workspaceOf?.(sessionId))
    const override = ws ? n.workspaces?.[ws] : undefined
    if (override && typeof override[kind] === 'boolean') return override[kind]
    return true
  }

  function prune() {
    if (seen.size <= 200) return
    for (const [k, t] of seen) if (Date.now() - t > 6 * 3600_000) seen.delete(k)
  }

  function take() {
    const items = [...buf.values()]
    buf.clear()
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
    return items
  }

  function schedule(ms) {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => {
      Promise.resolve()
        .then(flush)
        .catch(() => {})
    }, ms)
    timer.unref?.()
  }

  async function flush() {
    const items = take().filter(item => enabled(item.kind, item.sessionId))
    if (!items.length) return false
    for (const item of items) inFlight.set(item.id, item)
    let ok = false
    try {
      ok = (await compose?.(items)) === true
    } catch (error) {
      log?.warn?.('上报推送失败：', error.message)
    }
    // Resolution notifications can arrive while the transport still owns this batch.
    // Object identity prevents a late completion from touching a new batch after clear().
    let pending = 0
    for (const item of items) {
      if (inFlight.get(item.id) !== item) continue
      inFlight.delete(item.id)
      if (ok || !enabled(item.kind, item.sessionId)) continue
      const attempts = retries.get(item) ?? 0
      if (attempts >= retryMax) {
        log?.warn?.('上报达到重试次数上限，停止推送：' + (item.title || item.tool || item.kind))
        continue
      }
      retries.set(item, attempts + 1)
      buf.set(item.id, item)
      pending++
    }
    if (ok) log?.info?.(`上报已提交至会话：${items.length} 条`)
    if (pending && !timer) schedule(retryDelayMs)
    return ok
  }

  function announce(kind, info) {
    if (!KEY[kind]) return false
    if (!enabled(kind, info?.sessionId)) return false
    const key = String(info?.id || '')
    if (!key || seen.has(key)) return false
    seen.set(key, Date.now())
    prune()
    buf.set(key, { ...info, kind, id: key, at: Date.now() })
    if (buf.size >= maxItems) {
      schedule(0)
      return true
    }

    if (!timer) schedule(windowMsNow())
    return true
  }

  function cancel(id) {
    const key = String(id || '')
    if (!key) return false
    const had = inFlight.delete(key) || buf.delete(key)
    if (had && buf.size === 0 && timer) {
      clearTimeout(timer)
      timer = null
    }
    return had
  }

  function clear() {
    take()
    inFlight.clear()
    seen.clear()
  }
  function dispose() {
    disposed = true
    clear()
  }
  return { announce, enabled, cancel, flush, clear, dispose, pending: () => buf.size, seen }
}
