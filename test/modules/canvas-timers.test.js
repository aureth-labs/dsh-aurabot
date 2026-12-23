import test from 'node:test'
import assert from 'node:assert/strict'
import { getEventListeners, once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { WebSocketServer } from 'ws'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { mkdirSync, writeFileSync } from 'node:fs'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { tempV2Dir } from '../helpers/v2-data.js'
import { prepareStorage } from '../../src/core/store/layout.ts'
import { canvasTree, writeSettings } from '../../src/core/config/state/files.ts'
import { executingPlugin, runPlugin } from '../../src/core/module/context/execution.ts'
import { installNetworkHook } from '../../src/core/module/context/network-hook.ts'
import { installTimerHook } from '../../src/core/module/context/timer-hook.ts'

function setup(t) {
  const kernel = () => undefined
  const off = installTimerHook(kernel)
  t.after(off)
  const plugin = (key = 'demo') => ({ key, lifetime: new AbortController(), network: kernel })
  return { kernel, off, plugin }
}

const count = rec => getEventListeners(rec.lifetime.signal, 'abort').length

test('原生计时器保留句柄、回调 this、参数和刷新行为，完成或清除时解除跟踪', async t => {
  const original = promisify(setTimeout)
  const { plugin } = setup(t)
  const owner = plugin()
  assert.equal(promisify(setTimeout), original)
  const run = fn => runPlugin(owner, fn)
  const events = []
  const done = Promise.withResolvers()
  const timer = run(() => setTimeout(function (...args) {
    events.push([this === timer, executingPlugin() === owner, ...args])
    if (events.length === 1) this.refresh()
    else done.resolve()
  }, 5, 7, '参数'))
  assert.equal(timer.unref(), timer)
  assert.equal(timer.hasRef(), false)
  assert.equal(timer.ref(), timer)
  assert.equal(timer.hasRef(), true)
  await done.promise
  assert.deepEqual(events, [[true, true, 7, '参数'], [true, true, 7, '参数']])
  assert.equal(count(owner), 0)
  assert.equal(timer.refresh(), timer)
  assert.equal(count(owner), 1)
  clearInterval(timer)
  assert.equal(count(owner), 0)
  for (let i = 0; i < 5; i++) {
    const handles = run(() => Array.from({ length: 50 }, () => setInterval(assert.fail, 60000)))
    assert.equal(count(owner), 1)
    for (const handle of handles) {
      if (i === 0) clearTimeout(handle)
      if (i === 1) clearTimeout(+handle)
      if (i === 2) clearInterval(String(handle))
      if (i === 3) handle.close()
      if (i === 4) handle[Symbol.dispose]()
    }
    assert.equal(count(owner), 0)
  }
  assert.throws(() => run(() => setTimeout(null, 100)), TypeError)
  assert.equal(count(owner), 0)
})

test('跨组刷新已执行的定时器仍使用创建者身份，避免借用其他分组的代理', async t => {
  const { plugin } = setup(t)
  const first = plugin('first')
  const second = plugin('second')
  const seen = []
  const fired = Promise.withResolvers()
  const again = Promise.withResolvers()
  const timer = runPlugin(first, () => setTimeout(() => {
    seen.push(executingPlugin()?.key)
    if (seen.length === 1) fired.resolve()
    else again.resolve()
  }, 3))
  await fired.promise
  runPlugin(second, () => timer.refresh())
  assert.equal(count(first), 1)
  assert.equal(count(second), 0)
  await again.promise
  assert.deepEqual(seen, ['first', 'first'])
  assert.equal(count(first), 0)
})

test('回收按内核和代次隔离，过期异步任务不能重新挂定时器，宿主保持运行', async t => {
  const original = [setTimeout, clearTimeout, setInterval, clearInterval]
  const a = setup(t)
  const b = setup(t)
  const old = a.plugin()
  const next = a.plugin()
  const other = b.plugin()
  const calls = []
  const wait = Promise.withResolvers()
  const later = runPlugin(old, async () => {
    setTimeout(() => calls.push('old'), 8)
    await wait.promise
    return setInterval(() => calls.push('stale'), 4)
  })
  old.stopped = true
  old.lifetime.abort()
  wait.resolve()
  const stale = await later
  stale.refresh()
  const second = runPlugin(next, () => setInterval(() => calls.push('next'), 4))
  runPlugin(other, () => setTimeout(() => calls.push('other'), 6))
  setTimeout(() => calls.push('host'), 10)
  assert.equal(count(old), 0)
  assert.equal(count(next), 1)
  a.off()
  a.off()
  assert.equal(count(next), 0)
  assert.equal(count(other), 1)
  second.refresh()
  await delay(30)
  assert.deepEqual(calls.sort(), ['host', 'other'])
  assert.equal(count(other), 0)
  b.off()
  assert.deepEqual([setTimeout, clearTimeout, setInterval, clearInterval], original)
})

test('Hook 卸载保留宿主后装的包装，重新挂载不会重复登记，预缓存的原函数由调用者清理', async t => {
  const original = globalThis.setTimeout
  t.after(() => { globalThis.setTimeout = original })
  const first = setup(t)
  const inherited = globalThis.setTimeout
  let calls = 0
  const host = (...args) => {
    calls++
    return inherited(...args)
  }
  globalThis.setTimeout = host
  first.off()
  assert.equal(globalThis.setTimeout, host)
  const next = setup(t)
  const owner = next.plugin()
  const fired = []
  runPlugin(owner, () => {
    original(() => fired.push('cached'), 4)
    setTimeout(() => fired.push('owned'), 4)
  })
  assert.equal(calls, 1)
  assert.equal(count(owner), 1)
  owner.lifetime.abort()
  await delay(25)
  assert.deepEqual(fired, ['cached'])
  next.off()
  assert.equal(globalThis.setTimeout, host)
})

test('WebSocket 事件里创建的定时器归属建连插件，连接层的内部计时不计入实例', { timeout: 5000 }, async t => {
  const { plugin, kernel } = setup(t)
  const rec = plugin()
  const server = createServer()
  const wss = new WebSocketServer({ server })
  t.after(() => {
    for (const socket of wss.clients) socket.terminate()
    wss.close()
    server.close()
  })
  t.after(installNetworkHook(kernel))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  wss.on('connection', socket => socket.send('hello'))
  const ws = runPlugin(rec, () => new WebSocket('ws://127.0.0.1:' + server.address().port))
  const callback = Promise.withResolvers()
  ws.onmessage = () => {
    const before = count(rec)
    setInterval(assert.fail, 60000)
    callback.resolve({ before, owner: executingPlugin() })
  }
  const result = await callback.promise
  assert.equal(result.owner, rec)
  assert.equal(result.before, 0)
  assert.equal(count(rec), 1)
  const closed = once(ws, 'close')
  rec.stopped = true
  rec.lifetime.abort()
  await closed
  assert.equal(count(rec), 0)
})

test('沙盒实际加载的社区插件移动、反复停用、恢复后只有新一代继续工作', { timeout: 45000 }, async t => {
  const previous = process.env.AURABOT_DATA_DIR
  const original = [setTimeout, setInterval, clearTimeout, clearInterval]
  const dir = tempV2Dir(join(tmpdir(), 'canvas-timers-'))
  process.env.AURABOT_DATA_DIR = dir
  const fake = createFakeDsh({})
  t.after(async () => {
    await fake.dispose()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  prepareStorage()
  const name = 'timer-probe'
  const folder = join(dir, 'data', 'modules', name)
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'package.json'), JSON.stringify({
    name, type: 'module', main: 'index.mjs', aurabot: { api: 3 },
  }))
  writeFileSync(join(folder, 'index.mjs'), `
    export function apply(ctx) {
      const gate = Promise.withResolvers()
      const info = { ticks: 0, scheduled: 0, stale: 0, done: false, resume: gate.resolve }
      const ready = Promise.withResolvers()
      info.ready = ready.promise
      setInterval(() => { ++info.ticks; ready.resolve() }, 5).unref()
      ctx.setInterval(() => { ++info.scheduled }, 5)
      gate.promise.then(() => setTimeout(() => ++info.stale, 5))
      ctx.effect(() => () => { info.done = true })
      return info
    }
  `)
  writeSettings({ enabled: true, modules: { [name]: { enabled: true } } }, {})
  const parentId = canvasTree().rootId
  const tree = canvasTree({ type: 'add', parentId, label: '计时器' }, canvasTree().revision)
  const id = tree.groups.find(row => row.label === '计时器').id
  const item = tree.instances.find(row => row.moduleId === name)
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  const change = edit => app.modules.changeGroup(edit, canvasTree().revision)
  const read = async () => {
    const state = app.modules.use(name, name)
    assert.ok(state, JSON.stringify(fake.logs.slice(-15)))
    await state.ready
    assert.ok(state.ticks > 0 && !state.done)
    return state
  }
  let state = await read()
  const retired = new Map()
  const retire = () => {
    assert.ok(state.done)
    retired.set(state, [state.ticks, state.scheduled])
    state.resume()
  }
  await change({ type: 'move', id: item.id, groupId: id })
  retire()
  for (let n = 0; n < 4; n++) {
    state = await read()
    await change({ type: 'update', id, enabled: false })
    retire()
    assert.ok(!app.modules.running(name))
    await change({ type: 'update', id, enabled: true })
  }
  state = await read()
  await delay(35)
  assert.ok(state.scheduled > 0)
  for (const [prior, snapshot] of retired) {
    assert.deepEqual([prior.ticks, prior.scheduled], snapshot)
    assert.equal(prior.stale, 0)
  }
  await fake.dispose()
  assert.ok(state.done)
  assert.deepEqual([setTimeout, setInterval, clearTimeout, clearInterval], original)
})
