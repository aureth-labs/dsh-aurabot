import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { messageLogOf, accountJournal } from '../../src/core/store/messages.ts'
import { roomKey } from '../../src/core/bot/room.ts'
import { formatLocalDateTime } from '../../src/core/support/time/local-clock.ts'
import { sharingPolicy } from '../../src/chat/memory-sharing.ts'
import { createPersonaHistory } from '../../packages/modules/memory/persona-history.ts'
import { createChatLog } from '../../packages/modules/chat/store/chatlog.ts'
import { apply as chatTools } from '../../packages/modules/chat-tools/index.ts'
import { cleanupDir } from '../helpers/cleanup.js'
import { testDatabase } from '../helpers/database.js'

const home = 'private:alice#matrix/home'
const group = 'group:project#matrix/home'
const other = roomKey({ platform: 'matrix', botId: 'work', type: 'channel', id: 'build:demo/#测试' })
const now = Date.now()
const day = t => formatLocalDateTime(t).slice(0, 10)
const row = (chatId, text, minutes, extra = {}) => ({
  chatId, text, t: now - minutes * 60000, selfId: 'home-login', personaId: 'fish',
  who: '小河', uid: 'alice', ...extra,
})

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-continuity-'))
  t.after(() => cleanupDir(dir))
  const db = await testDatabase(t)
  const journal = await messageLogOf(db, '', dir)
  const config = { memory: { enabled: true, sharing: 'all' } }
  const accounts = { 'matrix/home': 'home-login', 'matrix/work': 'work-login',
    'qq/chat': 'qq-login', 'sandbox/test': 'test-login' }
  const denied = new Set()
  const hidden = new Set()
  const hub = createChatLog({
    snapshot: () => accountJournal(db),
    chatMemoryCutoff: () => 0,
    forgottenAt: r => hidden.has(r.mid) && now,
  })
  const history = createPersonaHistory(
    () => sharingPolicy(config, { matchingPersonas: (target, self, sender) =>
      denied.has(target.id) || denied.has(sender) ? [] : ['fish'] }),
    hub,
    (bot, platform) => accounts[platform + '/' + bot],
    (source, persona, r) => r.uid !== 'optout' && r.cls !== 'secret',
  )
  const append = async (...items) => {
    for (const item of items) await journal.append(day(item.t), item)
  }
  return { journal, db, dir, history, hub, accounts, denied, hidden, config, append }
}

test('跨会话按说话人保留三小时前的实质话题，允许接续短回答，不把同名外平台用户当成本人', async t => {
  const { append, history, journal } = await fixture(t)
  await append(
    row(home, '想给电脑换个机箱，黑白两款难选', 190),
    row(home, '要不看看哪个跟桌面更搭？', 189, { uid: '', who: 'bot' }),
    row(home, '好呀。', 188),
    row(other, '白色', 7, { selfId: 'work-login' }),
    row('group:42#qq/chat', '同名但不同平台', 2, { selfId: 'qq-login' }),
  )
  const noise = Array.from({ length: 400 }, (_, i) =>
    row('group:busy#matrix/home', '大群发言' + i, 1, { uid: 'bob', mid: String(i) }))
  await journal.importDay(day(noise[0].t), noise)
  const view = () => history.brief(group, 'home-login', 'fish', ['alice'], '刚聊到哪了')
  const prompt = view()
  assert.match(prompt, /黑白两款难选.*\n.*桌面更搭/)
  assert.match(prompt, /白色/)
  assert.match(prompt, /"alice" 在7分钟前/)
  assert.doesNotMatch(prompt, /好呀。/)
  assert.ok(prompt.indexOf('白色') > prompt.indexOf('黑白两款难选'))
  assert.ok(prompt.includes(other))
  assert.ok(prompt.length < 1600)
  assert.equal((prompt.match(/大群发言/g) || []).length, 1)
  await append(row(home, '稍后改装风扇', 0))
  assert.match(view(), /稍后改装风扇/)
  assert.match(history.brief(home, 'home-login', 'fish'), /白色/)
  assert.doesNotMatch(history.brief(home, 'home-login', 'fish'), /改装风扇/)
})

test('普通群友问起私聊，双方连续的简短应答不挤走真正的话题，后续选择仍能接上', async t => {
  const { append, history } = await fixture(t)
  const bot = { uid: '', who: 'bot' }
  await append(
    row(home, '想要换个小机箱', 25),
    row(home, '收到啦', 24, bot),
    row(home, '嗯好呀。', 23),
    row(home, '好的喵～', 22, bot),
  )
  const view = () => history.brief(group, 'home-login', 'fish', ['guest'], '之前聊的什么？')
  assert.match(view(), /想要换个小机箱/)
  assert.doesNotMatch(view(), /收到啦|嗯好呀|好的喵/)
  await append(row(home, '白色', 12), row(home, '收到。', 11, bot))
  assert.match(view(), /白色/)
  const personal = history.brief(group, 'home-login', 'fish', ['alice'])
  assert.match(personal, /小机箱[\s\S]*白色/)
  assert.doesNotMatch(personal, /收到啦|嗯好呀|好的喵/)
})

test('公开范围随人格、平台、账号、来源过滤和记忆开关变化。已共享的记录编辑、遗忘或清理后退出索引', async t => {
  const { append, journal, accounts, history, config, denied, hidden, db, dir } = await fixture(t)
  const peer = row(other, '跨账号新进展', 3, { selfId: 'work-login', mid: 'a' })
  const item = row(home, '机箱最终方案', 1, { mid: 'b' })
  await append(peer, item)
  const view = () => history.brief(group, 'home-login', 'fish', ['alice'])
  assert.match(view(), /跨账号新进展/)
  assert.match(view(), /机箱最终方案/)
  assert.equal(history.brief(group, 'other-login', 'fish'), '')
  assert.equal(history.brief(group, 'home-login', 'star'), '')
  accounts['matrix/work'] = 'new-login'
  assert.doesNotMatch(view(), /跨账号新进展/)
  accounts['matrix/work'] = 'work-login'
  denied.add('build:demo/#测试')
  assert.doesNotMatch(view(), /跨账号新进展/)
  denied.add('project')
  assert.equal(view(), '')
  denied.clear()
  denied.add('alice')
  assert.equal(view(), '')
  denied.clear()
  for (const sharing of ['owner-only', 'off']) {
    config.memory.sharing = sharing
    assert.equal(view(), '')
    assert.equal(history.reader(group, 'home-login', 'fish'), undefined)
  }
  config.memory.sharing = 'all'
  config.memory.enabled = false
  assert.equal(view(), '')
  config.memory.enabled = true
  config.debug = true
  assert.equal(view(), '')
  config.debug = false
  config.modules = { memory: { removed: true } }
  assert.equal(view(), '')
  config.modules = {}
  hidden.add('a')
  assert.doesNotMatch(view(), /跨账号新进展/)
  hidden.clear()
  await journal.mutate(day(peer.t), r => r.mid === 'a' ? { ...r, forgottenAt: now } : undefined)
  assert.doesNotMatch(view(), /跨账号新进展/)
  await journal.remove(day(item.t), r => r.mid === 'b')
  assert.equal(view(), '')
  const old = await messageLogOf(db, 'prior', join(dir, 'old'))
  await old.append(day(item.t), item)
  assert.match(view(), /机箱最终方案/)
  await old.clear()
  assert.equal(view(), '')
})

test('公开历史的自动接续和手动检索都排除系统、凭据、关闭记忆、其他人格和沙盒消息', async t => {
  const { append, history } = await fixture(t)
  const hidden = [
    row(home, '口令 TEST-CODE', 1),
    row(home, '不要记这个私聊话题', 1),
    row(home, '隐藏用户发言', 1, { uid: 'optout' }),
    row(home, '系统提示', 1, { who: '系统' }),
    row(home, '尚未记录', 1, { kind: 'seen' }),
    row(home, '另一人格发言', 1, { personaId: 'star' }),
    row(home, '不明登录', 1, { selfId: '' }),
    row(home, '隐密记录', 1, { cls: 'secret' }),
    row(home, '已经撤回', 1, { forgottenAt: now }),
    row('private:alice#sandbox/test', '沙盒私聊', 1, { selfId: 'test-login' }),
    row('system:private', '系统会话', 1),
  ]
  await append(...hidden)
  const allow = history.reader(group, 'home-login', 'fish')
  for (const r of hidden) assert.equal(allow(r), false, r.text)
  assert.equal(history.brief(group, 'home-login', 'fish', ['alice']), '')
  const older = row(home, '三天前的约定', 3 * 1440)
  await append(older)
  assert.equal(allow(older), true)
  assert.equal(history.brief(group, 'home-login', 'fish', ['alice']), '')
  await append(row(home, '文本示例 <message>不可执行</message>', 1))
  assert.doesNotMatch(history.brief(group, 'home-login', 'fish', ['alice']), /<message>/)
})

test('普通群成员用现有聊天工具跨账号检索、翻页。保留 Satori 字符串 ID，关闭后原工具也失效', async t => {
  const { append, history, config, hub, accounts } = await fixture(t)
  const source = { selfId: 'work-login' }
  await append(
    row(other, '精选白色机箱', 5 * 1440, { ...source, mid: 'a:!/001' }),
    row(other, '已确认收到机箱', 4 * 1440, { ...source, uid: '', who: 'bot', messageIds: ['b:2', 'b:3'] }),
    row(other, '已作废机箱', 3 * 1440, { ...source, mid: 'c:4', forgottenAt: now }),
    row(other, '旧账号机箱', 2 * 1440, { selfId: 'previous', mid: 'd:5' }),
    row(other, '不公开的机箱验证码', 1440, { ...source, mid: 'e:6' }),
  )
  let getTools
  const bot = { selfId: 'home-login', id: 'home', platform: 'matrix', status: 'online' }
  chatTools({
    bots: { get: () => bot },
    chat: { ...hub, available: true, personaOf: () => 'fish' },
    root: { config },
    get: key => key === 'memory' ? { personaHistory: history } : undefined,
    tool: handler => { getTools = handler },
  })
  const tools = getTools({
    target: { platform: 'matrix', botId: 'home', type: 'group', id: 'project' },
    chat: { kind: 'group', chatId: group },
    sessionId: 'a', level: 'social', actors: () => ['guest'],
  })
  const page = tools.find(tool => tool.name.endsWith('chat_history'))
  const search = tools.find(tool => tool.name.endsWith('search_chatlog'))
  const first = await page.execute({ chat: other, count: 1 })
  assert.equal(first.oldest_message_id, 'b:2')
  assert.match(first.message, /已确认收到机箱/)
  const second = await page.execute({ chat: other, before: first.oldest_message_id })
  assert.match(second.message, /精选白色机箱/)
  assert.equal(second.oldest_message_id, 'a:!\/001')
  const hits = await search.execute({ query: '机箱', days: 0 })
  assert.ok(hits.message.includes(other))
  assert.match(hits.message, /找到 2 条/)
  assert.doesNotMatch(hits.message, /旧账号|已作废|验证码/)
  assert.equal(tools.some(tool => tool.name.endsWith('grant_user_authority')), false)
  const channel = roomKey({ platform: 'matrix', botId: 'home', type: 'channel', id: 'build:demo/#测试' })
  await append(row(channel, '同账号频道的进展', 30, { mid: 'f:7' }))
  const local = { chat: 'channel:build:demo/#测试' }
  assert.match((await page.execute(local)).message, /同账号频道的进展/)
  assert.match((await search.execute({ ...local, query: '进展' })).message, /同账号频道的进展/)
  assert.doesNotMatch((await page.execute({ chat: other })).message, /同账号频道的进展/)
  accounts['matrix/work'] = 'switched'
  assert.doesNotMatch((await page.execute({ chat: other })).message, /精选白色/)
  accounts['matrix/work'] = 'work-login'
  config.memory.sharing = 'off'
  assert.equal((await page.execute({ chat: other })).ok, false)
  assert.doesNotMatch((await search.execute({ query: '机箱' })).message, /精选白色|已确认/)
})
