import { isAsyncFunction } from 'node:util/types'

const operations: Record<string, readonly string[]> = {
  generateImage: ['generate'],
  generateVideo: ['generate'],
  tts: ['say', 'render'],
  asr: ['recognize', 'cloud'],
  sing: ['convertSpeech'],
  convertSpeech: ['convertSpeech'],
  transcribe: ['transcribe'],
  http: ['fetch'],
  ffmpeg: ['run'],
  puppeteer: ['render', 'launch', 'page'],
  browser: [],
  bilibili: [],
  paintings: [],
  database: ['get', 'set', 'create', 'remove', 'upsert', 'eval', 'getStats'],
  'database-backend': [],
}
const metadata = new Set([
  'status',
  'ready',
  'configured',
  'active',
  'enabled',
  'serviceReady',
  'checkService',
  'testService',
  'dispose',
])

type Finish = (status: 'ready' | 'failed', message?: string) => void
export function observeService<T extends object>(
  target: T,
  name: string,
  begin: () => Finish | undefined,
  active?: () => boolean,
  run: <R>(fn: () => R) => R = fn => fn(),
): T {
  function stale(fn: Function) {
    const error = Error('服务已停止或重新加载：' + name)
    if (isAsyncFunction(fn)) return Promise.reject(error)
    throw error
  }
  const methods = new Map<PropertyKey, { original: Function; call: Function }>()
  function invoke(fn: Function, receiver: unknown, args: unknown[], method?: string) {
    if (active && !active()) return stale(fn)
    const finish = begin()
    if (!finish) return run(() => Reflect.apply(fn, receiver, args))
    const reject = (error: unknown) => {
      finish('failed', error instanceof Error ? error.message : String(error))
      throw error
    }
    const settle = (value) => {
      if (value?.ok === false)
        finish(
          'failed',
          value.message ||
            (value.status ? 'HTTP ' + value.status + ' ' + (value.statusText || '') : '请求失败'),
        )
      else if (name === 'asr' && method === 'recognize' && !value?.text)
        finish('failed', '未取得识别结果')
      else finish('ready')
      return value
    }
    try {
      const result = run(() => Reflect.apply(fn, receiver, args))

      if (result instanceof Promise) return result.then(settle, reject)
      if (!method || operations[name]?.includes(method) || result?.ok !== undefined) settle(result)
      return result
    } catch (error) {
      return reject(error)
    }
  }
  return new Proxy(target, {
    apply: (fn, self, args) => invoke(fn as Function, self, args),
    get(obj, key) {
      const value = Reflect.get(obj, key, obj)
      if (typeof value !== 'function' || typeof key !== 'string') return value
      const fixed = Reflect.getOwnPropertyDescriptor(obj, key)
      if (fixed && !fixed.configurable && fixed.writable === false) return value
      const cached = methods.get(key)
      if (cached?.original === value) return cached.call
      const track = operations[name] ? operations[name].includes(key) : !metadata.has(key)
      const call = new Proxy(value, {
        apply(fn, _self, args) {
          if (track) return invoke(fn, obj, args, key)
          if (active && !active()) return stale(fn)
          return run(() => Reflect.apply(fn, obj, args))
        },
      })
      methods.set(key, { original: value, call })
      return call
    },
  })
}
