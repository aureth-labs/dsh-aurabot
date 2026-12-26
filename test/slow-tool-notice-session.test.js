// 回归：DSH 内置工具（如 bash）不经过 Aurabot 的 tool.slow 包装，
// 但带过渡正文 + tool-call 的步骤仍应在超过延迟阈值后发一次慢工具提示，
// 并在快速结束、同一轮多次调用、带 ⟦REPLY⟧ 标记以及 system 会话场景下守住边界。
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

function setupHub(t, { chatId = 'group:1034185861', sessionId = 'session-slow-test', everyStep = 'auto', slowNoticeDelayMs = 60 } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-slow-notice-'))
  const old = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  writeFileSync(join(dir, 'sessions.json'), JSON.stringify({ chats: { [chatId]: { sessionId } } }))
  const sent = []
  const cfg = normalize({
    enabled: true,
    dryRun: false,
    workspaceDir: dir,
    ownerQQ: '1250226509',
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
    slowNoticeDelayMs,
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

test('DSH 内置 bash 慢工具：第 1 步正文在超时后提前发出，随后无正文 tool-call 不覆盖它，turn/end 只发最终回复', async (t) => {
  const { hub, session, msgTexts } = setupHub(t)

  hub.onSessionEvent(session, { type: 'turn/start', data: { turn: 1 } })
  hub.onSessionEvent(session, {
    type: 'user/message',
    data: { id: 'u1', source: { kind: 'aurabot' }, message: { content: [{ type: 'text', text: '去查记录' }] } },
  })
  hub.onSessionEvent(session, {
    type: 'assistant/message',
    data: {
      turn: 1,
      step: 1,
      message: {
        content: [
          { type: 'text', text: '我去翻 01:39 那轮的记录，确认思维链里有没有写。' },
          { type: 'tool-call', name: 'bash', arguments: '{"command":"ls"}' },
        ],
      },
    },
  })
  // 第 2 步调内置 bash 时没写正文（真实场景里会把 st.toolText 覆盖成空串）
  hub.onSessionEvent(session, {
    type: 'assistant/message',
    data: {
      turn: 1,
      step: 2,
      message: {
        content: [{ type: 'tool-call', name: 'bash', arguments: '{"command":"grep ..."}' }],
      },
    },
  })

  assert.ok(await waitFor(() => msgTexts().length === 1), '超过阈值后应先发出第 1 步过渡正文')
  assert.deepEqual(msgTexts(), ['我去翻 01:39 那轮的记录，确认思维链里有没有写。'])

  // 最终结论到达并结束本轮
  hub.onSessionEvent(session, {
    type: 'assistant/message',
    data: {
      turn: 1,
      step: 3,
      message: { content: [{ type: 'text', text: '翻到了，当时确实先认出了至冬。' }] },
    },
  })
  hub.onSessionEvent(session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } })

  assert.ok(await waitFor(() => msgTexts().length === 2), 'turn/end 后应补发最终结论')
  await new Promise((r) => setTimeout(r, 80))
  assert.deepEqual(msgTexts(), [
    '我去翻 01:39 那轮的记录，确认思维链里有没有写。',
    '翻到了，当时确实先认出了至冬。',
  ])
})

test('工具在延迟阈值内快速完成时：取消慢工具提示，只发最终回复', async (t) => {
  const { hub, session, msgTexts } = setupHub(t, { slowNoticeDelayMs: 80 })

  hub.onSessionEvent(session, { type: 'turn/start', data: { turn: 2 } })
  hub.onSessionEvent(session, {
    type: 'assistant/message',
    data: {
      turn: 2,
      step: 1,
      message: {
        content: [
          { type: 'text', text: '我很快看一眼。' },
          { type: 'tool-call', name: 'bash', arguments: '{}' },
        ],
      },
    },
  })
  await new Promise((r) => setTimeout(r, 5))
  hub.onSessionEvent(session, {
    type: 'assistant/message',
    data: {
      turn: 2,
      step: 2,
      message: { content: [{ type: 'text', text: '看完了，一切正常。' }] },
    },
  })
  hub.onSessionEvent(session, { type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } })

  assert.ok(await waitFor(() => msgTexts().length >= 1), '最终回复应发出')
  await new Promise((r) => setTimeout(r, 120))
  assert.deepEqual(msgTexts(), ['看完了，一切正常。'])
})

test('同一轮内多次出现「正文 + tool-call」时，最多只发 1 次慢工具提示', async (t) => {
  const { hub, session, msgTexts } = setupHub(t, { slowNoticeDelayMs: 40 })

  hub.onSessionEvent(session, { type: 'turn/start', data: { turn: 3 } })
  hub.onSessionEvent(session, {
    type: 'assistant/message',
    data: {
      turn: 3,
      step: 1,
      message: {
        content: [
          { type: 'text', text: '第一步先定位文件。' },
          { type: 'tool-call', name: 'bash', arguments: '{}' },
        ],
      },
    },
  })

  assert.ok(await waitFor(() => msgTexts().length === 1), '第 1 次慢工具提示应发出')

  hub.onSessionEvent(session, {
    type: 'assistant/message',
    data: {
      turn: 3,
      step: 2,
      message: {
        content: [
          { type: 'text', text: '第二步再搜索关键字。' },
          { type: 'tool-call', name: 'bash', arguments: '{}' },
        ],
      },
    },
  })

  await new Promise((r) => setTimeout(r, 100))
  assert.deepEqual(msgTexts(), ['第一步先定位文件。'], '同轮第二次不应再发慢工具提示')

  hub.onSessionEvent(session, {
    type: 'assistant/message',
    data: { turn: 3, step: 3, message: { content: [{ type: 'text', text: '查完收工。' }] } },
  })
  hub.onSessionEvent(session, { type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } })

  assert.ok(await waitFor(() => msgTexts().length === 2), 'turn/end 应发出最终回复')
  assert.deepEqual(msgTexts(), ['第一步先定位文件。', '查完收工。'])
})

test('带 ⟦REPLY⟧ 标记的正文 + tool-call 不触发慢工具提前发送，留给正常回复链路', async (t) => {
  const { hub, session, msgTexts } = setupHub(t, { slowNoticeDelayMs: 40 })

  hub.onSessionEvent(session, { type: 'turn/start', data: { turn: 4 } })
  hub.onSessionEvent(session, {
    type: 'assistant/message',
    data: {
      turn: 4,
      step: 1,
      message: {
        content: [
          { type: 'text', text: '⟦REPLY⟧我去查一下。⟦/REPLY⟧' },
          { type: 'tool-call', name: 'bash', arguments: '{}' },
        ],
      },
    },
  })

  await new Promise((r) => setTimeout(r, 100))
  assert.deepEqual(msgTexts(), [], '已有正文标记时不应走 sendSlowNotice 提前发出')

  hub.onSessionEvent(session, { type: 'turn/end', data: { turn: 4, reason: { kind: 'completed' } } })

  assert.ok(await waitFor(() => msgTexts().length === 1), 'turn/end 后正常回复链路应发出')
  assert.deepEqual(msgTexts(), ['我去查一下。'])
})

test('system: 会话出现「正文 + tool-call」时绝不向 QQ 泄漏慢工具提示', async (t) => {
  const { hub, session, msgTexts } = setupHub(t, { chatId: 'system:purpose', slowNoticeDelayMs: 30 })

  hub.onSessionEvent(session, { type: 'turn/start', data: { turn: 5 } })
  hub.onSessionEvent(session, {
    type: 'assistant/message',
    data: {
      turn: 5,
      step: 1,
      message: {
        content: [
          { type: 'text', text: '后台思考过程，不该外发。' },
          { type: 'tool-call', name: 'bash', arguments: '{}' },
        ],
      },
    },
  })

  await new Promise((r) => setTimeout(r, 90))
  assert.deepEqual(msgTexts(), [])

  hub.onSessionEvent(session, { type: 'turn/end', data: { turn: 5, reason: { kind: 'completed' } } })
  await new Promise((r) => setTimeout(r, 50))
  assert.deepEqual(msgTexts(), [])
})
