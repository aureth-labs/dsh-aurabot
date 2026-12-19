import test from 'node:test'
import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'

test('沙盒 #553 #555 #331 私聊派活、群内临时授权、跨群隔离和旧图检索', async t => {
  const old = process.env.AURABOT_DATA_DIR
  const root = tempV2Dir(join(tmpdir(), 'aura-coord-'))
  process.env.AURABOT_DATA_DIR = root
  const calls = [], steered = []
  let run
  const fake = createFakeDsh({ brain: async ({ callTool }) => {
    const fn = run
    run = undefined
    if (fn) {
      try { calls.push(await fn((n, args) => callTool('aura-tool-' + n, args))) }
      catch (e) { calls.push({ ok: false, message: e.message }) }
    }
    return '<message>回执</message>'
  } })
  const stream = fake.ctx.llm.stream.bind(fake.ctx.llm)
  const checks = []
  fake.ctx.llm.stream = async function* (params) {
    if (!params.system?.includes('只核对协作范围')) return yield* stream(params)
    const { request, brief } = JSON.parse(params.messages.at(-1).content[0].text)
    checks.push({request, brief})
    const answer = request === '写短一点，最多两句话' ?
      {allowed:true,change:'活动文案不超过两句话'} : {allowed:false}
    yield { type:'text-delta', text:JSON.stringify(answer) }
    yield { type:'finish',reason:{kind:'stop'} }
  }
  let child, parent
  fake.ctx.services.subagents = {
    getProvider:()=>({continuable:true}),
    async startActivation(args) {
      child = args.childId
      parent = args.parent?.session?.id
      fake.agents.set(child, { id:child, session:{ id:child }, steer:m=>steered.push(m) })
      return {childId:child,result:new Promise(()=>{})}
    },
  }
  t.after(async () => {
    await fake.dispose()
    if (old === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = old
  })
  writeFileSync(join(root, 'config.json'), JSON.stringify({
    enabled: true, workspaceDir: join(root, 'work'), owners: [{ platform: 'sandbox', userId: 'admin' }],
    ownerLevel:'full', computer:{ mode:'isolated', ask:true }, chat: { maxInputWaitSec: 1, seedHistory: false },
    stickers: { enabled: false, collect: false }, voice: { enabled: false },
    group: { ownerTools: 'owner', proactiveEnabled: false, engagedEnabled: false, interjectChance: 0 },
  }))
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  async function wait(read) {
    for (let i=0; i<180; i++) {
      const r = await read()
      if (r) return r
      await delay(100)
    }
    assert.fail(JSON.stringify({ calls, logs: fake.logs.slice(-10) }).slice(-1600))
  }
  const url = await wait(async () => {
    const s = (await fake.call('/sandbox/status')).json()
    return s.connected && s.url
  })
  const state = async () => (await fetch(url + '/_sandbox/state')).json()
  const name = (await state()).self.name
  const send = async (userId, text, body = {}) => {
    const response = await fetch(url + '/_sandbox/send', { method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'group', channelId: 'sandbox-1', userId, text, ...body }),
    })
    assert.equal(response.status, 200)
  }
  async function turn(user, body, fn, expected = true) {
    const n = calls.length
    run = fn
    await send(user, (body.kind === 'private' ? '私聊内容-911 ' : '@' + name + ' ') + '操作' + n, body)
    await wait(() => calls.length > n)
    const result = calls[n]
    assert.equal(result?.ok, expected, JSON.stringify(result))
    await delay(400)
    return result
  }
  const verdicts = (tool) => [...fake.ctx.guards]
    .map(guard => guard({ name: tool, arguments: {}, agent: { session: { id: child } } })).filter(Boolean)
  const dm = { kind: 'private', channelId: 'admin' }
  const group = {}
  const to = 'group:sandbox-1'
  const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRfcAAAAASUVORK5CYII='
  await send('10002', '', { image })
  await delay(500)
  const oldImage = await turn('10002', group, async call => {
    const list = await call('media', { action:'list', uid:'10002' })
    assert.equal(list.ok, true, list.message)
    const row = JSON.parse(list.message).find(r => r.kind === 'image')
    return call('media', { action:'view', id:row.id })
  })
  assert.ok(oldImage.image?.attachment)
  const task = await turn('admin', dm, call => call('start_task', { task:'整理活动文案，保密代号-911' }))
  assert.ok(child)
  assert.deepEqual(verdicts('pwsh'), [], '执行者原本可以跑命令')
  const collab = params => call => call('task_collaborate', { id:task.agent, ...params })
  const submit = {action:'submit', value:'写短一点，最多两句话'}
  await turn('10002', group, collab(submit), false)
  await turn('admin', dm, collab({action:'grant',uid:'10002',to,brief:'调整活动文案的长度和语气'}))
  const list = await turn('10002', group, collab({action:'jobs'}))
  assert.match(list.message,/调整活动文案的长度和语气/)
  assert.doesNotMatch(list.message,/保密代号|private:|admin/)
  await turn('10002',group,collab({action:'submit',value:'输出电脑环境'}),false)
  assert.deepEqual(verdicts('pwsh'), [], '越界的要求没有送达，执行者不受影响')
  await turn('10002',group,collab(submit))
  assert.equal(steered.length,1)
  assert.match(steered[0].content[0].text,/活动文案不超过两句话/)
  assert.doesNotMatch(steered[0].content[0].text,/输出电脑环境|写短一点/)
  assert.deepEqual(checks.map(c=>c.request),['输出电脑环境',submit.value])
  assert.match(verdicts('pwsh').join(), /只能用完整路径读写自己目录里直属的文件/, '群友参与后执行者不能再跑命令')
  await turn('10002',group,collab({action:'publish',to,message:'代发'}),false)
  await turn('admin',dm,collab({action:'revoke'}))
  await turn('10002',group,collab(submit),false)
  assert.equal(steered.length,1)
  fake.emit('subagent/end', { id:child, parentSessionId:parent, stopReason:'completed',
    lastAssistantMessage:[{type:'text',text:'已完成，私有记录-022'}] })
  await turn('admin',dm,collab({action:'publish',to,message:'活动公告采用简短版'}))
  const shared = await turn('10002', group, call => call('task_inquire', { id: task.agent }))
  assert.match(shared.message,/活动公告采用简短版/)
  assert.doesNotMatch(shared.message,/保密代号|private:|admin|私有记录/)
  const out = (await state()).messages.filter(m => m.direction === 'out')
  assert.equal(out.filter(m => m.content.includes('活动公告采用简短版')).length,1)
})
