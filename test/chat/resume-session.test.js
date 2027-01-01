import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { startMockOneBot } from '../helpers/mock-onebot.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { tempV2Dir } from '../helpers/v2-data.js'
import { cleanupDir } from '../helpers/cleanup.js'

test('#807 心跳从冷启动执行，私聊任务按原会话续办，隔离伪造、换号、撤权和跨会话', async t => {
  const { canvasTree } = await import('../../src/core/config/state/files.ts')
  const root = tempV2Dir(join(tmpdir(), 'aura-resume-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = root
  const owner = '10000001', selfId = '20000002'
  const room = 'private:' + owner + '#qq/adapter-onebot'
  const mock = await startMockOneBot({ selfId })
  let revoke
  const seen = []
  const brain = async ({ sessionId, inputText, toolNames, callTool, ctxText }) => {
    if (/后台续办|独立心跳/.test(inputText)) {
      if (revoke) await revoke()
      const tasks = await callTool('aura-tool-task', { action: 'status' })
      const check = name => host.hub.checkChatTool(sessionId, name)
      seen.push({ inputText, toolNames, tasks, ctxText, access: ['day_read','recall','notes_probe','other_probe'].map(check) })
    }
    return '<message>已收到</message>'
  }
  function harness() {
    const fake = createFakeDsh({brain})
    fake.ctx.provide('connection', { admit: () => ({ peer: { principal: { kind: 'owner' } } }) })
    return fake
  }
  let fake = harness()
  t.after(async () => {
    await fake.dispose()
    await mock.close()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
    cleanupDir(root)
  })
  const dir = join(root, 'modules', 'resume-probe')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'package.json'), JSON.stringify({
    name: 'resume-probe', version: '1.0.0', type: 'module', main: 'index.mjs', aurabot: { api: 3 },
  }))
  writeFileSync(join(dir, 'index.mjs'), `
    export function apply(ctx) {
      let original, count = 0
      ctx.on('message-created', session => { original = session; count++ })
      let last, receipt, sent, messages = 0, recursion
      ctx.command('probe807').action(async ({session}) => {
        recursion = (await session.execute('probe807')).error
        await session.send('命令测试')
      })
      ctx.on('message', () => { messages++ })
      ctx.on('send', event => {
        sent = event
        receipt = { messageId: event.messageId, source: event.sourceMessageId, proactive: event.isProactive, execute: typeof event.execute }
      })
      ctx.server.get('/seen', () => ({ count, messages, receipt }))
      ctx.server.post('/pulse', async req => {
        const { location, legacy, room, reuse, fromReceipt, command, noTools } = await ctx.server.body(req)
        if (fromReceipt) return sent.execute('独立心跳')
        if (legacy) return ctx.chat.runTurnInChat(room, '独立心跳', { noTools })
        const bot = ctx.bots.get('adapter-onebot', 'qq')
        try {
          const session = reuse ? last : bot.session(location)
          last = session
          const result = await new Promise((resolve, reject) => ctx.setTimeout(() => {
            session.execute(command || '独立心跳').then(resolve,reject)
          }, 10))
          return { ...result, recursion, snapshot: session.toJSON(), proactive: session.isProactive }
        } catch (e) { return {error:e.message} }
      })
      ctx.server.post('/resume', async req => { const body = await ctx.server.body(req); return ctx.chat.runTurnInChat(body.room, '查询任务列表', {
        session: body.forged ? { userId: '10000001', authority: 5 } : original
      }) })
    }
  `)
  writeFileSync(join(root, 'config.json'), JSON.stringify({
    enabled: true, setupDone: true,
    owners: [{ platform: 'qq', botId: 'adapter-onebot', userId: owner }],
    inboundAccess: { privateUsers: [{ platform: 'qq', botId: 'adapter-onebot', id: owner }] },
    modules: { filter: { enabled: true }, 'resume-probe': { enabled: true }, 'adapter-onebot': { enabled: true, instanceBotIds: ['adapter-onebot'] } },
    ext: { filter: { rule: { field: 'userId', op: 'eq', value: owner } }, 'adapter-onebot': { selfId, httpEnabled: true, httpUrl: mock.httpUrl,
      wsUrl: mock.wsUrl, httpToken: mock.token, wsToken: mock.token } },
    chat: { inputWait: { mode: 'off' } },
  }))
  let host = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await host.ready
  const change = edit => host.modules.changeGroup(edit, canvasTree().revision)
  await change({ type: 'add', label: '续办组', parentId: canvasTree().rootId })
  const groupId = canvasTree().groups.find(g => g.label === '续办组').id
  for (const moduleId of ['filter', 'resume-probe']) {
    const row = canvasTree().instances.find(item => item.moduleId === moduleId)
    await change({ type: 'move', id: row.id, groupId })
  }
  await fake.call('/bots/reconnect', { instance: 'adapter-onebot' })
  async function until(fn) {
    for (let i = 0; i < 220; i++) {
      if (fn()) return
      await delay(100)
    }
    assert.fail('等待私聊回合超时')
  }
  await until(() => mock.connected())
  const pulse = async body => (await fake.call('/ext/resume-probe/pulse', body)).json()
  const location = { user: { id: owner }, channel: { id: owner, type: 1 }, authority: 5, internalOwner: true }
  assert.match((await pulse({location})).error, /未授权/)
  const policy = async body => (await fake.call('/permissions/policy', { action:'session', ...body },
    {'content-type':'application/json'})).json()
  const grant = { plugin:'resume-probe', pluginId:canvasTree().instances.find(x => x.moduleId === 'resume-probe').id,
    userId:owner, platform:'qq', botId:'adapter-onebot', selfId, tools:'notes_probe' }
  assert.equal((await policy({...grant,userId:'10000002'})).ok, false)
  const created = await policy(grant)
  assert.equal(created.ok, true, JSON.stringify(created))
  assert.equal((await pulse({room,legacy:true})).ok, true)
  assert.equal(seen.length,1)
  const cold = seen.pop()
  assert.match(JSON.stringify(cold.tasks), /没有对应的任务/)
  assert.deepEqual(cold.access.slice(0,3),[undefined,undefined,undefined])
  assert.ok(cold.access[3])
  assert.doesNotMatch(cold.ctxText,/本轮来源：未确认|本轮无法核验委派条件/)
  assert.equal((await fake.call('/ext/resume-probe/seen')).json().count,0)
  const cmd = await pulse({location, command:'probe807'})
  assert.equal(cmd.by,'command',JSON.stringify(cmd))
  assert.equal(cmd.error,undefined)
  assert.match(cmd.recursion,/递归/)
  assert.equal((await pulse({room,legacy:true,noTools:true})).ok,true)
  const silent = seen.pop()
  assert.ok(silent.access[0])
  assert.doesNotMatch(JSON.stringify(silent.tasks),/没有对应的任务/)
  const push = (message_id, text) => mock.push({
    message_type: 'private', sub_type: 'friend', user_id: Number(owner), message_id,
    sender: { user_id: Number(owner), nickname: '测试' },
    message: [{ type: 'text', data: { text } }],
  })
  const empty = { message_type: 'private', sub_type: 'friend', user_id: Number(owner), raw_message: '' }
  mock.push({ ...empty, message_id: 10, message: [] })
  mock.push({ ...empty, message_id: 11, message: '' })
  push(1, '   ')
  const sentBefore = mock.calls.filter(c => c.action === 'send_private_msg').length
  push(2, '收到后请检查后台进度')
  await until(() => mock.calls.filter(c => c.action === 'send_private_msg').length > sentBefore && !host.hub.busy())
  const invoke = async body => (await fake.call('/ext/resume-probe/resume', body)).json()
  const count = (await fake.call('/ext/resume-probe/seen')).json()
  assert.equal(count.count, 1, JSON.stringify(count))
  assert.equal((await invoke({ room, forged: true })).ok, false)
  assert.equal((await invoke({ room: room.replace(owner, '10000002') })).ok, false)
  const result = await invoke({ room })
  assert.equal(result.ok, true, JSON.stringify(result))
  await until(() => seen.length === 1)
  assert.ok(seen[0].toolNames.includes('aura-tool-task'))
  assert.match(JSON.stringify(seen[0].tasks), /没有对应的任务/)
  assert.doesNotMatch(JSON.stringify(seen[0].tasks), /无法核验|缺少可核验|没有可核验|未确认|不能委派/)
  await until(() => !host.hub.busy())
  const tick = await pulse({ location })
  assert.equal(tick.by, 'llm', JSON.stringify(tick))
  assert.equal(tick.error, undefined, JSON.stringify(tick))
  assert.equal(tick.proactive,true)
  assert.equal(tick.snapshot.authority, undefined)
  assert.equal(tick.snapshot.messageId, undefined)
  assert.equal(tick.snapshot.pluginId,grant.pluginId)
  assert.equal(seen.length, 2)
  assert.match(JSON.stringify(seen.at(-1).tasks), /没有对应的任务/)
  const events = (await fake.call('/ext/resume-probe/seen')).json()
  assert.equal(events.count, 1)
  assert.equal(events.messages, 1)
  assert.ok(events.receipt.messageId)
  assert.equal(events.receipt.proactive, true)
  assert.equal(events.receipt.execute, 'function')
  assert.match((await pulse({location:{...tick.snapshot,selfId:'other'}})).error, /不匹配/)
  assert.match((await pulse({location:{...tick.snapshot,pluginId:'other'}})).error, /更换/)
  assert.equal((await pulse({location:tick.snapshot})).error, undefined)
  assert.equal((await pulse({room,legacy:true})).ok, true)
  assert.equal(seen.length,4)
  assert.match(JSON.stringify(seen.at(-1).tasks), /没有对应的任务/)
  const fromReceipt = await pulse({fromReceipt:true})
  assert.equal(fromReceipt.by,'llm', JSON.stringify(fromReceipt))
  assert.equal(fromReceipt.error,undefined)
  const before = mock.calls.filter(c => c.action === 'send_private_msg').length
  revoke = () => policy({remove:created.sessions[0].id})
  const interrupted = await pulse({location:tick.snapshot})
  revoke = undefined
  assert.ok(interrupted.error, JSON.stringify(interrupted))
  assert.ok(seen.at(-1).access[0])
  assert.doesNotMatch(JSON.stringify(seen.at(-1).tasks), /没有对应的任务/)
  assert.equal(mock.calls.filter(c => c.action === 'send_private_msg').length,before)
  assert.match((await pulse({reuse:true})).error, /未授权/)
  assert.match((await pulse({location:tick.snapshot})).error, /未授权/)
  const cfg = host.getConfig()
  host.setConfig({ ...cfg, ext: { ...cfg.ext, filter: { rule: { field: 'userId', op: 'neq', value: owner } } } })
  const rejected = await invoke({ room })
  assert.equal(rejected.reason, 'invalid-session', JSON.stringify(rejected))
  assert.equal(seen.length, 6)
  host.setConfig(cfg)
  const updated = await policy(grant)
  assert.ok(updated.ok, JSON.stringify(updated))
  assert.match((await pulse({reuse:true})).error, /未授权/)
  await fake.dispose()
  await until(() => !mock.connected())
  fake = harness()
  host = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await host.ready
  await fake.call('/bots/reconnect', {instance:'adapter-onebot'})
  await until(() => mock.connected())
  const recovered = await pulse({location:JSON.parse(JSON.stringify(tick.snapshot))})
  assert.equal(recovered.error, undefined, JSON.stringify(recovered))
  assert.equal(recovered.by, 'llm')
  assert.equal(seen.length, 7)
  assert.equal((await fake.call('/ext/resume-probe/seen')).json().count,0)
})
