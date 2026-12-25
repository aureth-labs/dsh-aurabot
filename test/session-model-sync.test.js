// DSH 网页端切换 QQ 会话的模型/思考强度时，反向同步到 cfg.chatModels 并清理过期的 cfg.chatEfforts。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalize } from '../src/core/config.js'
import { extractModelSelectionEvent, syncChatModelFromSessionEvent } from '../src/chat/chat-model.js'
import { createHub } from '../src/chat/hub.js'
import { createFakeDsh } from './helpers/fake-dsh.js'
import { makeTestIdentity } from './helpers/identity.js'

const OWNER = '10000001'
const BOT = '20000002'
const GROUP = '777'
const settle = async () => { for (let i = 0; i < 30; i++) await new Promise(setImmediate) }

test('extractModelSelectionEvent: 仅接受合法 model/selection 事件', () => {
  assert.equal(extractModelSelectionEvent(null), null)
  assert.equal(extractModelSelectionEvent({ type: 'user/message', data: { provider: 'p1', model: 'm1' } }), null)
  assert.equal(extractModelSelectionEvent({ type: 'model/selection', data: { provider: '', model: 'm1' } }), null)
  assert.equal(extractModelSelectionEvent({ type: 'model/selection', data: { provider: 'p1', model: ' ' } }), null)
  assert.deepEqual(
    extractModelSelectionEvent({ type: 'model/selection', data: { provider: ' p1 ', model: ' m1 ', reasoningEffort: ' high ' } }),
    { provider: 'p1', model: 'm1', reasoningEffort: 'high' },
  )
  assert.deepEqual(
    extractModelSelectionEvent({ type: 'model/selection', data: { provider: 'p1', model: 'm1' } }),
    { provider: 'p1', model: 'm1', reasoningEffort: '' },
  )
})

test('syncChatModelFromSessionEvent: 群聊与私聊写入对应例外，忽略回显与非法 chatId', () => {
  const base = normalize({ ownerQQ: OWNER, botQQ: BOT })
  const ev = { type: 'model/selection', data: { provider: 'p2', model: 'm2', reasoningEffort: 'high' } }

  // 正在 applyModel 或等于 lastApplied 时跳过
  assert.equal(syncChatModelFromSessionEvent({ cfg: base, chatId: `group:${GROUP}`, event: ev, isApplying: true }), null)
  assert.equal(syncChatModelFromSessionEvent({ cfg: base, chatId: `group:${GROUP}`, event: ev, lastApplied: { provider: 'p2', model: 'm2', reasoningEffort: 'high' } }), null)
  assert.equal(syncChatModelFromSessionEvent({ cfg: base, chatId: 'shared:abc', event: ev }), null)

  const g = syncChatModelFromSessionEvent({ cfg: base, chatId: `group:${GROUP}`, event: ev })
  assert.ok(g)
  assert.equal(g.bucket, 'groups')
  assert.equal(g.id, GROUP)
  assert.deepEqual(g.next.chatModels.groups[GROUP], { provider: 'p2', model: 'm2', reasoningEffort: 'high' })

  const p = syncChatModelFromSessionEvent({ cfg: base, chatId: `private:${OWNER}`, event: { type: 'model/selection', data: { provider: 'p3', model: 'm3', reasoningEffort: 'low' } } })
  assert.ok(p)
  assert.equal(p.bucket, 'privates')
  assert.deepEqual(p.next.chatModels.privates[OWNER], { provider: 'p3', model: 'm3', reasoningEffort: 'low' })

  // 重复同一值不再触发写配置
  assert.equal(syncChatModelFromSessionEvent({ cfg: g.next, chatId: `group:${GROUP}`, event: ev }), null)
})

test('syncChatModelFromSessionEvent: 清理旧 chatEfforts 覆盖，自定义档位保留在 chatEfforts', () => {
  const key = JSON.stringify(['p2', 'm2'])
  const base = normalize({
    ownerQQ: OWNER,
    botQQ: BOT,
    chatModels: { groups: { [GROUP]: { provider: 'p2', model: 'm2', reasoningEffort: 'low' } } },
    chatEfforts: { [`group:${GROUP}`]: { [key]: 'low' } },
  })
  const std = syncChatModelFromSessionEvent({
    cfg: base,
    chatId: `group:${GROUP}`,
    event: { type: 'model/selection', data: { provider: 'p2', model: 'm2', reasoningEffort: 'high' } },
  })
  assert.ok(std)
  assert.equal(std.next.chatModels.groups[GROUP].reasoningEffort, 'high')
  assert.equal(std.next.chatEfforts[`group:${GROUP}`], undefined)

  // 切换到空档位（默认）同样清掉旧 chatEfforts
  const cleared = syncChatModelFromSessionEvent({
    cfg: base,
    chatId: `group:${GROUP}`,
    event: { type: 'model/selection', data: { provider: 'p2', model: 'm2', reasoningEffort: '' } },
  })
  assert.ok(cleared)
  assert.equal(cleared.next.chatModels.groups[GROUP].reasoningEffort, '')
  assert.equal(cleared.next.chatEfforts[`group:${GROUP}`], undefined)

  // 非标准档位写入 chatEfforts，chatModels.reasoningEffort 留空
  const custom = syncChatModelFromSessionEvent({
    cfg: std.next,
    chatId: `group:${GROUP}`,
    event: { type: 'model/selection', data: { provider: 'p2', model: 'm2', reasoningEffort: 'custom-tier' } },
  })
  assert.ok(custom)
  assert.equal(custom.next.chatModels.groups[GROUP].reasoningEffort, '')
  assert.equal(custom.next.chatEfforts[`group:${GROUP}`][key], 'custom-tier')
})

test('hub 集成：applyModel 回显不写入例外；网页端切换反向同步且下一条 QQ 消息不被冲回', async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'aurabot-model-sync-'))
  const oldDir = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = join(root, 'data')
  const fake = createFakeDsh({ brain: async () => '[沉默]' })
  let setCount = 0
  let cfg = normalize({
    enabled: true, dryRun: true, setupDone: true, ownerQQ: OWNER, botQQ: BOT,
    workspaceDir: join(root, 'workspace'),
    merge: { enabled: false },
    voice: { enabled: false },
    stickers: { autoChance: 0, reactChance: 0 },
    allow: { groups: [GROUP] },
    group: { interjectChance: 0, cooldownSec: 0, maxPerHour: 100, wakeWords: ['鱼'] },
    model: { provider: 'p1', model: 'm1', reasoningEffort: 'low' },
    chatEfforts: { [`group:${GROUP}`]: { [JSON.stringify(['p2', 'm2'])]: 'low' } },
    speakUp: { awakeFrom: 0, awakeTo: 24, nudge: false },
  })
  const hub = createHub({
    dsh: fake.ctx,
    getConfig: () => cfg,
    identity: makeTestIdentity(OWNER),
    setConfig: (next) => { setCount++; cfg = normalize(next); return cfg },
    log: { info() {}, warn() {}, error() {}, debug() {} },
    onebot: { async call() { return { message_id: 1 } } },
  })
  fake.ctx.effect(() => fake.ctx.on('session/event', hub.onSessionEvent))
  t.after(() => {
    hub.dispose()
    fake.dispose()
    if (oldDir === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = oldDir
    rmSync(root, { recursive: true, force: true })
  })

  const groupAt = (id, text) => ({
    post_type: 'message', message_type: 'group', sub_type: 'normal',
    self_id: Number(BOT), group_id: Number(GROUP), user_id: Number(OWNER), message_id: id,
    sender: { user_id: Number(OWNER), nickname: '主人' },
    message: [{ type: 'at', data: { qq: BOT } }, { type: 'text', data: { text } }],
  })
  const lastSelOf = (agent) => agent.events.filter((x) => x.type === 'model/selection').at(-1)?.data

  // 1. 首条消息触发 applyModel(p1/m1/low)，异步回显同样不应触发 setConfig 或创建例外
  await hub.onMessage(groupAt(1, ' 你好'))
  await settle()
  const agent = [...fake.agents.values()][0]
  assert.ok(agent)
  const firstSel = lastSelOf(agent)
  assert.ok(firstSel)
  assert.equal(firstSel.provider, 'p1')
  assert.equal(firstSel.model, 'm1')
  fake.emit('session/event', agent.session, { type: 'model/selection', data: firstSel })
  assert.equal(setCount, 0)
  assert.equal(cfg.chatModels.groups[GROUP], undefined)

  // 2. 网页端切换到 p2/m2/high → 写入 chatModels.groups[GROUP] 并清理旧 chatEfforts
  hub.onSessionEvent(agent.session, { type: 'model/selection', data: { provider: 'p2', model: 'm2', reasoningEffort: 'high' } })
  assert.equal(setCount, 1)
  assert.deepEqual(cfg.chatModels.groups[GROUP], { provider: 'p2', model: 'm2', reasoningEffort: 'high' })
  assert.equal(cfg.chatEfforts[`group:${GROUP}`], undefined)

  // 3. 下一条 QQ 消息应保持 p2/m2，不被全局默认冲回 p1/m1
  const beforeLen = agent.events.filter((x) => x.type === 'model/selection').length
  await hub.onMessage(groupAt(2, ' 再说一句'))
  await settle()
  const afterSels = agent.events.filter((x) => x.type === 'model/selection')
  assert.ok(afterSels.length > beforeLen)
  assert.equal(afterSels.at(-1).data.provider, 'p2')
  assert.equal(afterSels.at(-1).data.model, 'm2')

  // 4. 网页端切回 p1/m1/low → 反向同步更新
  hub.onSessionEvent(agent.session, { type: 'model/selection', data: { provider: 'p1', model: 'm1', reasoningEffort: 'low' } })
  assert.equal(setCount, 2)
  assert.deepEqual(cfg.chatModels.groups[GROUP], { provider: 'p1', model: 'm1', reasoningEffort: 'low' })
})
