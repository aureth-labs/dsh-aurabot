import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resolve } from 'node:path'
import { testDatabase } from '../helpers/database.js'
import { openBotMemories, openPersonaMemories, MemoryConflictError } from '../../packages/modules/memory/engine/store/store.ts'

for (const driver of ['sqlite', 'records']) {
  test(driver + ' 热重载期间五个独立模块交错写入同一分区，短操作仅执行一次且各代读到完整结果', async t => {
    const db = await testDatabase(t, driver)
    const stores = []
    for (let i = 0; i < 5; i++) {
      const copy = await import('../../packages/modules/memory/engine/store/store.ts?generation=' + i)
      stores.push((await copy.openBotMemories(db)).open('shared'))
    }
    let attempts = 0
    const ids = Array.from({ length: 60 }, (_, i) => String(i))
    await Promise.all(ids.map((id, index) => {
      const store = stores[index % stores.length]
      return store.write(() => {
        attempts++
        const state = store.load()
        state.items.push({ id, text: '并发写入 ' + id })
        store.save(state)
      })
    }))
    assert.equal(attempts, ids.length)
    for (const store of stores) assert.deepEqual(store.load().items.map(it => it.id), ids)
    const [saved] = await db.get('bot_memory', { scope: 'shared' })
    assert.deepEqual(saved.state.items.map(it => it.id), ids)
  })

  test(driver + ' 并发短写入保留全部变更，跨代冲突从数据库刷新，失败不阻塞后续写入', async (t) => {
    const db = await testDatabase(t, driver)
    const old = (await openBotMemories(db)).open('bot')
    const current = await openBotMemories(db)
    const a = current.open('bot'), b = current.open('bot')
    const append = (store, id) => store.write(() => {
      const state = store.load()
      state.items.push({ id, text: 'test ' + id })
      store.save(state)
    })
    await append(old, 'old')
    const ids = Array.from({ length: 20 }, (_, i) => String(i))
    await Promise.all(ids.map((id, i) => append(i % 2 ? a : b, id)))
    let attempts = 0
    await assert.rejects(a.write(() => { attempts++; throw new MemoryConflictError() }), MemoryConflictError)
    assert.equal(attempts, 4)
    await append(b, 'last')
    const stored = (await openBotMemories(db)).open('bot').load()
    assert.deepEqual(stored.items.map(m => m.id), ['old', ...ids, 'last'])
  })
}

test('热重载写队列按数据库、表和分区隔离，关闭旧句柄后不阻塞新一代', { timeout: 10000 }, async t => {
  const db = await testDatabase(t)
  const nextDb = await testDatabase(t)
  const old = (await openBotMemories(db)).open('alice')
  const live = await openBotMemories(db)
  const others = [live.open('bob'), (await openPersonaMemories(db)).open('alice'),
    (await openBotMemories(nextDb)).open('alice')]
  const started = Promise.withResolvers(), gate = Promise.withResolvers()
  const pending = old.write(async () => {
    old.save({ items: [], tag: 'late' })
    started.resolve()
    await gate.promise
  })
  await started.promise
  const current = live.open('alice')
  const fresh = current.write(() => current.save({ items: [], tag: 'current' }))
  try {
    for (const [i, other] of others.entries())
      await other.write(() => other.save({ items: [], tag: 'neighbor-' + i }))
    assert.equal(current.load().tag, undefined)
    old.close()
  } finally {
    gate.resolve()
  }
  await assert.rejects(pending, /已关闭/)
  await fresh
  assert.equal(current.load().tag, 'current')
  assert.deepEqual(others.map(store => store.load().tag), ['neighbor-0', 'neighbor-1', 'neighbor-2'])
})

test('真实向量模型跨热重载和并发调用只建一次会话', async () => {
  const instances = await Promise.all([1, 2, 3].map(async (i) =>
    (await import('../../packages/modules/memory/engine/vector/embed.ts?hmr=' + i)).createEmbedder(resolve('data/models')),
  ))
  const vectors = await Promise.all(instances.map(instance => instance.embed('热重载测试')))
  assert.equal(globalThis[Symbol.for('aurabot.memory.wasm.v1')].sessions.size, 1)
  assert.equal(vectors[0].length, 512)
  assert.ok(Math.abs(Math.hypot(...vectors[0]) - 1) < 1e-5)
  for (const v of vectors) assert.deepEqual(v, vectors[0])
})

test('#782 断句模型跨热重载共享加载与推理队列，失败后仍能重试', async t => {
  const { InferenceSession } = await import('onnxruntime-web/wasm')
  const create = InferenceSession.create
  let loads = 0, running = 0, peak = 0
  t.mock.method(InferenceSession, 'create', async function (...args) {
    if (++loads === 1) throw new Error('temporary load error')
    const session = await create.apply(this, args)
    const run = session.run
    t.mock.method(session, 'run', async function (...inputs) {
      peak = Math.max(peak, ++running)
      try {
        await new Promise(resolve => setImmediate(resolve))
        return await run.apply(this, inputs)
      } finally {
        running--
      }
    })
    return session
  })
  const clock = t.mock.method(Date, 'now', () => 120_000)
  const [a, b, c] = await Promise.all([1, 2, 3].map(async i =>
    (await import('../../packages/modules/chat/turn/completeness.ts?hmr=' + i)).completionScore))
  const text = '今天聊到这里吧。'
  await assert.rejects(a(text), /temporary load error/)
  assert.equal(await b(text), undefined)
  assert.equal(loads, 1)
  clock.mock.mockImplementation(() => 181_000)
  const scores = await Promise.all([a(text), b(text), c(text), c(text, () => false)])
  assert.equal(loads, 2)
  assert.equal(peak, 1)
  assert.ok(Number.isFinite(scores[0]))
  assert.deepEqual(scores, [scores[0], scores[0], scores[0], undefined])
  await assert.rejects(a(text, () => { throw new Error('stale task') }), /stale task/)
  assert.equal(await b(text), scores[0])
})
