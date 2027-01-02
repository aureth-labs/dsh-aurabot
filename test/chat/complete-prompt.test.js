import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createSessionMount } from '../../packages/modules/chat/session/session-mount.ts'
import { currentBotRef } from '../../src/core/bot/target-scope.ts'
import { promptBlock } from '../../src/core/module/kernel/prompts.ts'
import { createFakeDsh } from '../helpers/fake-dsh.js'

const patch = readFileSync(new URL('../../cordis.patch.yml', import.meta.url), 'utf8')
const presets = new Map(patch.replaceAll('\r\n', '\n').split(/^        id: /m)
  .slice(1).map(block => [block.split('\n')[0], block]))

// complete 只保留部署的人格前缀，不能把测试宿主收集的独立 section 当成最终提示词。
function render(agent, variables) {
  const block = presets.get(agent.session.header.agentPreset)
  assert.match(block, /^ +complete: true$/m)
  const prefix = JSON.parse(block.match(/^ +prefix: (".*")$/m)[1])
  return prefix.replace(/\{\{(\w+)\}\}/g, (_, name) => variables.has(name) ? variables.get(name)() : name)
}

function setup(t) {
  const fake = createFakeDsh({ brain: assert.fail })
  const controller = fake.ctx.services.sessionController
  const mounted = new Map()
  const outputSources = new Map()
  const unmount = rec => {
    for (const off of rec.offs) off()
    mounted.delete(rec.agent.session.id)
  }
  t.after(async () => {
    for (const rec of mounted.values()) unmount(rec)
    await fake.dispose()
  })
  const state = { files: ['口吻示例 {{literal}}', '补充说明'], reads: 0 }
  const rule = promptBlock('community', 'section', 'style', () => {
    state.reads++
    return currentBotRef()?.botId === 'bot-a' ? state.files : ''
  })
  const weather = promptBlock('weather', 'context', 'sky', '当前天气')
  const note = promptBlock('clock', 'turn', 'now', '当轮附注')
  const { mount } = createSessionMount({
    mounted, unmount, outputSources, snapshots: new WeakMap(), turnState: new Map(), mounts: new Set(),
    assertActive() {}, sessionFor: () => ({}), getConfig: () => ({}), knownGlobalNames: () => [],
    botSelfId: () => currentBotRef()?.botId, timeContextOn: () => false, replyDifferencesFor: () => '',
    promptBlocks: kind => [rule, weather, note].filter(block => block.kind === kind),
    sourcesFor: () => ({}), log: { warn: assert.fail },
  })
  const create = async (preset, botId = 'bot-a') => {
    const { sessionId } = await controller.create({ agentPreset: preset })
    const agent = fake.agents.get(sessionId)
    agent.session.header = { agentPreset: preset }
    const variables = new Map()
    agent.ctx.systemPrompt.variable = (name, read) => {
      assert.equal(variables.has(name), false, '变量不应重复挂载')
      variables.set(name, read)
      return () => variables.delete(name)
    }
    const kind = preset.includes('private') ? 'private' : 'group'
    const chat = { chatId: kind + ':123#qq/' + botId, kind, noTools: true }
    mount(agent, chat, 'chat')
    return {
      agent, variables, text: () => render(agent, variables),
      snapshot: () => outputSources.get(chat.chatId).context,
      dispose: () => unmount(mounted.get(sessionId)),
    }
  }
  return { state, create, rule, weather }
}

test('五个完整人格模板均包含当前实例的固定段落且只读取一次，动态内容另走上下文', async t => {
  const { state, create, weather } = setup(t)
  for (const id of ['aurabot-private', 'aurabot-private-long', 'aurabot-social', 'aurabot-group-owner', 'aurabot-autotelic']) {
    const item = await create(id)
    const before = state.reads
    const text = item.text()
    assert.equal(state.reads, before + 1, id)
    assert.match(text, /aurabot_persona[\s\S]*aurabot_rules_\w+[\s\S]*【回复格式】/)
    assert.equal(text.split(state.files.join('\n\n')).length, 2, id)
    assert.doesNotMatch(text, /当前天气|当轮附注/)
    assert.equal(item.agent.contexts.get(weather.name).text(), '当前天气')
    assert.match(item.snapshot(), /口吻示例/)
    assert.equal(item.agent.sections.size, 0)
    item.dispose()
    assert.equal(item.variables.size, 0)
  }
  assert.doesNotMatch(presets.get('aurabot-subagent'), /aurabot_sections/)
})

test('同一会话改选文件、清空后立即重算，另一实例和自定义预设保持隔离', async t => {
  const { state, create, rule } = setup(t)
  const a = await create('aurabot-social')
  const b = await create('aurabot-social', 'bot-b')
  assert.match(a.text(), /补充说明/)
  assert.doesNotMatch(b.text(), /口吻示例|补充说明/)
  state.files.pop()
  assert.match(a.text(), /口吻示例/)
  assert.doesNotMatch(a.text(), /补充说明/)
  const custom = await create('external')
  assert.equal(custom.variables.size, 0)
  assert.equal(custom.agent.sections.get(rule.name).text(), '口吻示例 {{literal}}')
  state.files = []
  assert.doesNotMatch(a.text(), /口吻示例|补充说明/)
  assert.doesNotMatch(a.snapshot(), /口吻示例|补充说明/)
})
