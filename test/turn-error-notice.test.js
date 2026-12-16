// 模型请求异常结束时，在当前 QQ 聊天发出简短脱敏错误码提示（不泄密 URL / HTML / Key），
// 主动取消或中断静默，面板开关 chat.errorNotice 控制是否外发。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHub, formatTurnErrorNotice } from '../src/chat/hub.js'
import { normalize } from '../src/core/config.js'

async function waitFor(fn, ms = 2000) {
  const until = Date.now() + ms
  while (Date.now() < until) {
    if (fn()) return true
    await new Promise((r) => setTimeout(r, 15))
  }
  return false
}

function setupHub(t, { chatId = 'group:1034185861', sessionId = 'session-err-test', errorNotice = true } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-err-notice-'))
  const old = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  writeFileSync(join(dir, 'sessions.json'), JSON.stringify({ chats: { [chatId]: { sessionId } } }))
  const sent = []
  const cfg = normalize({
    enabled: true,
    dryRun: false,
    workspaceDir: dir,
    ownerQQ: '1250226509',
    chat: { errorNotice, everyStep: 'auto' },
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

test('formatTurnErrorNotice：常见 HTTP 错误码、超时、步数超限均映射为简短中文且不泄漏敏感信息', () => {
  assert.equal(formatTurnErrorNotice(null), '')
  assert.equal(formatTurnErrorNotice({ kind: 'completed' }), '')
  assert.equal(formatTurnErrorNotice({ kind: 'aborted' }), '')
  assert.equal(formatTurnErrorNotice({ kind: 'cancelled' }), '')
  assert.equal(formatTurnErrorNotice({ kind: 'interrupted' }), '')

  assert.equal(
    formatTurnErrorNotice({ kind: 'error', error: { message: '429 Too Many Requests https://secret.relay/v1?key=sk-123' } }),
    '（模型请求失败：429 限流，请稍后再试）',
  )
  assert.equal(
    formatTurnErrorNotice({ kind: 'error', error: { status: 503, message: 'No available account' } }),
    '（模型请求失败：503 服务繁忙，请稍后再试）',
  )
  assert.equal(
    formatTurnErrorNotice({
      kind: 'error',
      error: { message: '{"error":{"message":"<html><title>Error 405 (Bad Request)!!1</title>https://www.google.com/images</html>","code":405}}' },
    }),
    '（模型请求失败：405 请求异常）',
  )
  assert.equal(
    formatTurnErrorNotice({ kind: 'error', error: { statusCode: 502, message: 'Bad Gateway' } }),
    '（模型请求失败：502 上游服务异常）',
  )
  assert.equal(
    formatTurnErrorNotice({ kind: 'error', error: { status: 401, message: 'Invalid API key sk-xyz' } }),
    '（模型请求失败：401 鉴权异常）',
  )
  assert.equal(
    formatTurnErrorNotice({ kind: 'error', error: { status: 402, message: 'Insufficient balance' } }),
    '（模型请求失败：402 余额不足）',
  )
  assert.equal(
    formatTurnErrorNotice({ kind: 'error', error: { code: 'ETIMEDOUT', message: 'connect ETIMEDOUT 1.2.3.4:443' } }),
    '（模型请求失败：超时）',
  )
  assert.equal(
    formatTurnErrorNotice({ kind: 'timeout' }),
    '（模型请求失败：超时）',
  )
  assert.equal(
    formatTurnErrorNotice({ kind: 'max_steps' }),
    '（本轮执行步数超限，已停止）',
  )

  const unknown = formatTurnErrorNotice({
    kind: 'error',
    error: { message: 'Request failed to https://internal.relay.local/v1?token=secret_tok_999' },
  })
  assert.equal(unknown, '（模型请求失败：error）')
  assert.doesNotMatch(unknown, /http|secret_tok|relay/)
})

test('normalize 默认启用 chat.errorNotice，可显式关闭', () => {
  assert.equal(normalize({}).chat.errorNotice, true)
  assert.equal(normalize({ chat: { errorNotice: false } }).chat.errorNotice, false)
})

test('createHub：chat.errorNotice 开启时，群聊异常 turn/end 向当前群发送简短错误码', async (t) => {
  const { hub, session, msgTexts } = setupHub(t, { chatId: 'group:1034185861', errorNotice: true })
  hub.onSessionEvent(session, { type: 'turn/start', data: { turn: 1 } })
  hub.onSessionEvent(session, {
    type: 'turn/end',
    data: { turn: 1, reason: { kind: 'error', error: { status: 503, message: 'Service Unavailable from https://23.95.68.22:8080' } } },
  })

  assert.ok(await waitFor(() => msgTexts().length === 1), '应向当前群发出错误码提示')
  assert.deepEqual(msgTexts(), ['（模型请求失败：503 服务繁忙，请稍后再试）'])
})

test('createHub：chat.errorNotice 关闭时不发送错误提示', async (t) => {
  const { hub, session, msgTexts } = setupHub(t, { chatId: 'group:1034185861', errorNotice: false })
  hub.onSessionEvent(session, { type: 'turn/start', data: { turn: 1 } })
  hub.onSessionEvent(session, {
    type: 'turn/end',
    data: { turn: 1, reason: { kind: 'error', error: { status: 429, message: 'Too Many Requests' } } },
  })

  await new Promise((r) => setTimeout(r, 80))
  assert.deepEqual(msgTexts(), [])
})

test('createHub：aborted 主动打断与 system: 会话不外发错误提示', async (t) => {
  const grp = setupHub(t, { chatId: 'group:1034185861', sessionId: 'sess-abort', errorNotice: true })
  grp.hub.onSessionEvent(grp.session, { type: 'turn/start', data: { turn: 1 } })
  grp.hub.onSessionEvent(grp.session, { type: 'turn/end', data: { turn: 1, reason: { kind: 'aborted' } } })

  const sys = setupHub(t, { chatId: 'system:purpose', sessionId: 'sess-sys', errorNotice: true })
  sys.hub.onSessionEvent(sys.session, { type: 'turn/start', data: { turn: 1 } })
  sys.hub.onSessionEvent(sys.session, {
    type: 'turn/end',
    data: { turn: 1, reason: { kind: 'error', error: { status: 503, message: 'unavailable' } } },
  })

  await new Promise((r) => setTimeout(r, 80))
  assert.deepEqual(grp.msgTexts(), [])
  assert.deepEqual(sys.msgTexts(), [])
})
