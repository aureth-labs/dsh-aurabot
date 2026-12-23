import { createBackup, pendingRestore, stageRestore } from '../../packages/app/backup/backup.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFileSync } from 'node:fs'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { prepareStorage } from '../../src/core/store/layout.ts'
import { canvasTree, writeSettings } from '../../src/core/config/state/files.ts'
import { savePersona } from '../../src/persona/personas.ts'
import { taskFile } from '../../packages/modules/chat/subagent/tasks.ts'

test('ZIP 还原到已配置的沙盒，恢复子组计划后只唤醒原会话，使用当前模型，撤销过滤资格的计划不执行', async t => {
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = tempV2Dir(join(tmpdir(), 'canvas-task-'))
  const seen = [], calls = [], children = []
  const owner = '10001'
  const fake = createFakeDsh({ brain: async ({ inputText, persona, callTool }) => {
    const role = persona.match(/专属设定(\w+)/)?.[1]
    const due = inputText.includes('【定时操作到期】')
    const review = inputText.includes('【后台任务结束通知】')
    seen.push({ role, due, review })
    const call = async args => calls.push(await callTool('aura-tool-task', args))
    if (due) await call({ action: 'start' })
    else if (review) await call({ action: 'accept', id: calls.at(-1)?.id })
    else if (role === 'work') await call({ action: 'schedule', goal: '检查签到结果，显示五分才算完成',
      at: new Date(Date.now() + 4000).toISOString() })
    return '<message>已处理</message>'
  } })
  t.after(async () => {
    await fake.dispose()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  fake.ctx.services.subagents = {
    getProvider: () => ({ continuable: true }),
    async startActivation(spec) {
      children.push(spec.childId)
      return { childId: spec.childId, dispose() {}, result: delay(100, {
        stopReason: 'completed', output: [{ type: 'text', text: '签到完成，获得五分' }],
      }) }
    },
  }
  fake.ctx.llm.listModels = async () => ['fake-1', 'latest-model'].map(id => ({ id, name: id }))
  prepareStorage()
  for (const id of ['home', 'work']) savePersona(id, { name: id, body: '专属设定' + id })
  const extra = config => [{ id: 'work', config, enabled: true, detached: true }]
  const rule = value => ({ field: 'userId', op: 'eq', value })
  writeSettings({
    enabled: true, ownerLevel: 'full', workspaceDir: join(process.env.AURABOT_DATA_DIR, 'work'),
    modules: { filter: { enabled: true }, persona: { enabled: true }, chat: { enabled: true }, llm: { enabled: true } },
    owners: [{ platform: 'sandbox', userId: owner }],
    chat: { maxInputWaitSec: 1, seedHistory: false },
    persona: { current: 'home' },
    ext: {
      filter: { rule: rule(owner) },
      persona: { personaId: 'home', instances: extra({ personaId: 'work' }) },
      chat: { instances: extra({}) },
      llm: { model: 'fake-1', provider: 'fake' },
    },
  }, {})
  const tree = canvasTree({ type: 'add', label: '工作', parentId: canvasTree().rootId }, canvasTree().revision)
  const groupId = tree.groups.find(g => g.label === '工作').id
  for (const row of tree.instances.filter(r => r.instance === 'work' || r.moduleId === 'filter'))
    canvasTree({ type: 'move', id: row.id, groupId }, canvasTree().revision)
  const zip = await createBackup({ version: '2.0.0-canvas.1' })
  process.env.AURABOT_DATA_DIR = tempV2Dir(join(tmpdir(), 'canvas-task-replace-'))
  prepareStorage()
  writeSettings({ enabled: true, modules: { chat: { enabled: false } }, owners: [{ platform: 'sandbox', userId: '54321' }] }, {})
  const oldTree = canvasTree()
  canvasTree({ type: 'add', label: '旧账号分组', parentId: oldTree.rootId }, oldTree.revision)
  await stageRestore(zip.file)
  assert.ok(pendingRestore())
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  assert.equal(!!pendingRestore(), false)
  assert.deepEqual(canvasTree().groups, tree.groups)
  assert.ok(!app.getConfig().owners.some(row => row.userId === '54321'))
  const debug = () => JSON.stringify({ seen, calls, children, logs: fake.logs.slice(-9) })
  async function until(check) {
    for (let i = 0; i < 180; i++) {
      const value = await check()
      if (value) return value
      await delay(100)
    }
    assert.fail(debug())
  }
  const url = await until(async () => {
    const s = (await fake.call('/sandbox/status')).json()
    return s.connected && s.url
  })
  const bot = app.bots.list().find(b => b.platform === 'sandbox')
  const target = { platform: 'sandbox', botId: bot.id, type: 'private', id: owner }
  const plans = () => JSON.parse(readFileSync(taskFile(target, 'work') + '.schedules', 'utf8'))
  async function send(text) {
    const start = calls.length
    const res = await fetch(url + '/_sandbox/send', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'private', userId: owner, text }) })
    assert.ok(res.ok)
    await until(() => calls.length > start && !app.hub.busy())
    assert.ok(calls[start]?.ok, debug())
    assert.equal(plans().length, 1)
    return plans()[0]
  }
  const toggle = enabled => app.modules.changeGroup({ type: 'update', id: groupId, enabled }, canvasTree().revision)
  const plan = await send('工作人格创建签到计划')
  assert.deepEqual(seen.map(r => r.role).sort(), ['home', 'work'])
  await toggle(false)
  app.modules.services.get('llm').config.model.set(target, bot.selfId, { provider: 'fake', model: 'latest-model' })
  await toggle(true)
  await until(() => calls.some(row => row?.message?.includes('已记录验收')) && !app.hub.busy())
  assert.equal(children.length, 1, debug())
  assert.deepEqual(seen.slice(2), [{ role: 'work', due: true, review: false }, { role: 'work', due: false, review: true }])
  for (const turn of fake.turns.slice(2)) assert.equal(turn.sessionId, plan.sid)
  const events = fake.agents.get(plan.sid).events
  assert.equal(events.findLast(event => event.type === 'model/selection')?.data.model, 'latest-model')
  assert.deepEqual(plans(), [])
  await send('再创建计划后取消过滤资格')
  const cfg = app.getConfig()
  app.setConfig({ ...cfg, ext: { ...cfg.ext, filter: { rule: rule('another') } } })
  await until(() => !plans().length)
  assert.equal(children.length, 1)
  assert.equal(seen.filter(row => row.due).length, 1, debug())
})
