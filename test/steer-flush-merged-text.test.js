// 回归：工具轮产生无工具完整正文后若被同轮 steer（user/message）续跑，
// DSH 不会触发 turn/end；此时应立刻把已攒在 st.mergedText 的回复先发出去，
// 避免被后续步骤压住、插队，或 turn/end 重复发送、报错丢失。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHub } from '../src/chat/hub.js'
import { normalize } from '../src/core/config.js'

async function waitFor(fn, ms = 2000) {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (fn()) return true
    await new Promise((r) => setTimeout(r, 15))
  }
  return false
}

function setupHub(t, { chatId = 'private:10001', sessionId = 'session-steer-test', everyStep = 'auto' } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-steer-flush-'))
  const old = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  writeFileSync(join(dir, 'sessions.json'), JSON.stringify({ chats: { [chatId]: { sessionId } } }))
  const sent = []
  const cfg = normalize({
    enabled: true,
    dryRun: false,
    workspaceDir: dir,
    ownerQQ: '10001',
    chat: { everyStep },
    voice: { enabled: false },
    stickers: { enabled: false },
  })
  const hub = createHub({
    dsh: {},
    stickers: { match: () => null, segmentFor: () => null, pickForReply: () => null, markUsed: () => {} },
    getConfig: () => cfg,
    log: Object.fromEntries(['info', 'warn', 'debug', 'error'].map((k) => [k, () => {}])),
    onebot: {
      async call(action, params) {
        sent.push({ action, params })
        return { message_id: sent.length, status: 'ok' }
      },
    },
  })
  t.after(() => {
    hub.dispose()
    if (old === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = old
    rmSync(dir, { recursive: true, force: true })
  })
  const msgTexts = () => sent
    .filter((c) => c.action === 'send_group_msg' || c.action === 'send_private_msg')
    .map((c) => (c.params?.message || []).map((seg) => seg.data?.text || '').join(''))
  return { hub, session: { id: sessionId }, msgTexts }
}

test('工具步 → 完整正文步 → 同轮 steer 续跑：立刻先发完成回复，且后续 turn/end 按序不重复', async (t) => {
  const { hub, session, msgTexts } = setupHub(t)

  hub.onSessionEvent(session, { type: 'turn/start', data: { turn: 1 } })
  hub.onSessionEvent(session, {
    type: 'user/message',
    data: { id: 'u1', source: { kind: 'aurabot' }, message: { content: [{ type: 'text', text: '先查一下通知' }] } },
  })
  hub.onSessionEvent(session, {
    type: 'assistant/message',
    data: {
      turn: 1,
      step: 1,
      message: { content: [{ type: 'tool-call', name: 'bash', arguments: '{}' }] },
    },
  })
  hub.onSessionEvent(session, {
    type: 'assistant/message',
    data: {
      turn: 1,
      step: 2,
      message: { content: [{ type: 'text', text: '前一段完整结论' }] },
    },
  })

  // 未遇 steer 时仍应等待 turn/end，不提前发
  await new Promise((r) => setTimeout(r, 30))
  assert.deepEqual(msgTexts(), [])

  // 同轮插入 steer user/message，应立刻 flush「前一段完整结论」
  hub.onSessionEvent(session, {
    type: 'user/message',
    data: { id: 'u2', source: { kind: 'aurabot' }, message: { content: [{ type: 'text', text: '记得剔除自己的回复' }] } },
  })
  assert.ok(await waitFor(() => msgTexts().length === 1), 'steer 续跑后应立刻发出前一段完整回复')
  assert.deepEqual(msgTexts(), ['前一段完整结论'])

  // 后续继续调工具再给出最终回复：不应重复发出「前一段完整结论」
  hub.onSessionEvent(session, {
    type: 'assistant/message',
    data: {
      turn: 1,
      step: 3,
      message: { content: [{ type: 'tool-call', name: 'bash', arguments: '{}' }] },
    },
  })
  hub.onSessionEvent(session, {
    type: 'assistant/message',
    data: {
      turn: 1,
      step: 4,
      message: { content: [{ type: 'text', text: '已经改好了。' }] },
    },
  })
  hub.onSessionEvent(session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })
  assert.ok(await waitFor(() => msgTexts().length === 2), 'turn/end 应按序发出最终回复')
  assert.deepEqual(msgTexts(), ['前一段完整结论', '已经改好了。'])
})

test('正常无 steer 工具轮：完整正文仅在 turn/end 发送一次', async (t) => {
  const { hub, session, msgTexts } = setupHub(t)

  hub.onSessionEvent(session, { type: 'turn/start', data: { turn: 2 } })
  hub.onSessionEvent(session, {
    type: 'user/message',
    data: { id: 'u1', source: { kind: 'aurabot' }, message: { content: [{ type: 'text', text: '查一下' }] } },
  })
  hub.onSessionEvent(session, {
    type: 'assistant/message',
    data: { turn: 2, step: 1, message: { content: [{ type: 'tool-call', name: 'bash', arguments: '{}' }] } },
  })
  hub.onSessionEvent(session, {
    type: 'assistant/message',
    data: { turn: 2, step: 2, message: { content: [{ type: 'text', text: '单次正常结果' }] } },
  })
  await new Promise((r) => setTimeout(r, 40))
  assert.deepEqual(msgTexts(), [])

  hub.onSessionEvent(session, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })
  assert.ok(await waitFor(() => msgTexts().length === 1))
  assert.deepEqual(msgTexts(), ['单次正常结果'])
})

test('system: 会话在 steer 续跑时不外发已攒正文', async (t) => {
  const { hub, session, msgTexts } = setupHub(t, { chatId: 'system:purpose', sessionId: 'session-steer-sys' })

  hub.onSessionEvent(session, { type: 'turn/start', data: { turn: 3 } })
  hub.onSessionEvent(session, {
    type: 'assistant/message',
    data: { turn: 3, step: 1, message: { content: [{ type: 'tool-call', name: 'bash', arguments: '{}' }] } },
  })
  hub.onSessionEvent(session, {
    type: 'assistant/message',
    data: { turn: 3, step: 2, message: { content: [{ type: 'text', text: '内部输出不应外发' }] } },
  })
  hub.onSessionEvent(session, {
    type: 'user/message',
    data: { id: 'u2', source: { kind: 'aurabot' }, message: { content: [{ type: 'text', text: '继续' }] } },
  })
  await new Promise((r) => setTimeout(r, 60))
  assert.deepEqual(msgTexts(), [])
  hub.onSessionEvent(session, { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } })
  await new Promise((r) => setTimeout(r, 40))
  assert.deepEqual(msgTexts(), [])
})
