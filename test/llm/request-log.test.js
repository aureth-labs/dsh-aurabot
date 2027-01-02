import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { channel } from 'node:diagnostics_channel'
import { fetch as undiciFetch } from 'undici'
import { modelProxy, providerFetch, sessionStreamProxy } from '../../src/core/llm/usage/proxy.ts'
import { RequestLog } from '../../src/core/llm/usage/request-log.ts'
import { installRequestLog } from '../../src/core/llm/usage/request-trace.ts'
import { requestContent } from '../../src/core/llm/usage/request-content.ts'
import { withPromptCapture } from '../../src/security/leak-guard.ts'
import { groupsFor, contextMap } from '../../packages/modules/logger/web/request-display.ts'

const meta = { provider: 'test-provider', model: 'requested', module: '记忆整理' }
const usage = { inputTokens: 50, cacheReadTokens: 100, cacheWriteTokens: 30, outputTokens: 5 }
const payload = { model: 'actual-model', messages: [
  { role: 'system', content: '代理补充\n本次实际注入的提示\n结束' },
  { role: 'user', content: '本次用户正文' },
] }
const post = (body) => ({ method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

async function fixture(t) {
  const received = []
  const log = new RequestLog((provider, model) =>
    provider === 'test-provider' && model === 'actual-model' ? 1024 : undefined)
  const dispose = installRequestLog(log)
  const server = createServer(async (req, res) => {
    const data = []
    for await (const chunk of req) data.push(chunk)
    const body = JSON.parse(Buffer.concat(data).toString())
    received.push(body)
    res.writeHead(req.url === '/retry' ? 429 : 200, { 'content-type': 'application/json' })
    res.end(JSON.stringify({
      result: '本机回复', api_key: 'unsafe-result',
      usage: { prompt_tokens: 101, completion_tokens: 23, prompt_tokens_details: { cached_tokens: 70 } },
    }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(async () => {
    dispose()
    await new Promise(resolve => server.close(resolve))
  })
  return { log, received, url: 'http://127.0.0.1:' + server.address().port }
}

test('会话只记实际发出的模型请求，按次保留重试，回复块和缓存均只算一次', async t => {
  const { log, received, url } = await fixture(t)
  const proxy = sessionStreamProxy(id => id === 'bot-session' && 'private:demo')
  const options = { ...meta, sessionId: 'bot-session', messages: [{ role: 'user', content: '被替换的入参' }] }
  const chunks = [
    { type: 'text-delta', index: 0, text: '你好' },
    { type: 'block-end', index: 0, block: { type: 'text', text: '你好！' } },
    { type: 'tool-call-delta', index: 1, name: 'lookup', argumentsDelta: '{"a":1}' },
    { type: 'block-end', index: 1, block: { type: 'tool-call', name: 'lookup', arguments: { a: 1 } } },
    { type: 'usage', usage },
  ]
  async function* send() {
    assert.equal((await fetch(url + '/retry', post({ ...payload, model: 'busy' }))).status, 429)
    const res = await fetch(url, post(payload))
    await res.json()
    yield* chunks
  }
  const sources = { chatId: 'private:demo', system: new Map(), sections: new Map([
    ['plugin:section:human.md', '本次实际注入的提示'], ['unused:section:other.md', '未组合的另一份提示'],
  ]) }
  const stream = withPromptCapture(sources, () => proxy(options, send))
  const consumed = []
  for await (const event of stream) {
    if (!consumed.length) {
      assert.equal(log.list().rows[0].state, 'running')
      await fetch(url + '/unrelated', post({ messages: [{ content: '消费者自己的请求' }] }))
    }
    consumed.push(event)
  }
  assert.deepEqual(consumed, chunks)
  const other = proxy({ ...options, sessionId: 'unrelated' }, async function* () {
    yield (await fetch(url, post({ messages: [{ content: '非 AuraBot 会话' }] }))).status
  })
  assert.deepEqual(await Array.fromAsync(other), [200])
  assert.equal(received.length, 4)
  const { rows, revision } = log.list()
  assert.equal(rows.length, 2)
  assert.deepEqual(rows.map(r => [r.model, r.httpStatus, r.state]), [['actual-model', 200, 'success'], ['busy', 429, 'error']])
  assert.ok(!JSON.stringify(rows).includes('本次用户正文'))
  assert.equal(log.list(revision).rows, undefined)
  const detail = log.detail(rows[0].id)
  assert.equal(detail.source, 'http')
  assert.equal(detail.chat, 'private:demo')
  assert.equal(detail.bytes, Buffer.byteLength(JSON.stringify(received[1])))
  assert.deepEqual(detail.body, received[1])
  assert.deepEqual(log.detail(rows[1].id).body, received[0])
  assert.equal(detail.reply, '你好！')
  assert.deepEqual(detail.calls, [{ name: 'lookup', args: '{"a":1}' }])
  assert.equal(detail.contextWindow, 1024)
  assert.ok(detail.firstTokenMs >= 0 && detail.durationMs >= detail.firstTokenMs)
  assert.deepEqual([detail.input, detail.output, detail.cached, detail.written, detail.total], [180, 5, 100, 30, 185])
  assert.deepEqual(detail.parts.filter(p => p.title.endsWith('.md')).map(p => p.title), ['human.md'])
  const groups = groupsFor(detail)
  assert.equal(groups.reduce((n, g) => n + g.tokens, 0), 180)
  for (const aspect of [3.2, 1.4]) {
    const { tiles, total } = contextMap(groups, 844, aspect)
    assert.equal(total, 1024)
    assert.ok(tiles.length > 1)
    for (const tile of tiles)
      assert.ok(Math.abs(tile.width * tile.height / (aspect * 10000) - tile.tokens / total) < 1e-8)
  }
})

test('后台任务并发不串话，直接服务调用按实际发送的 JSON 记录并保留原返回值', async t => {
  const { log, received, url } = await fixture(t)
  const gate = Promise.withResolvers()
  const stream = modelProxy({
    async *stream({ task }) {
      const res = await fetch(url, post({ input: task, model: task }))
      await res.json()
      if (task === 'first') await gate.promise
      else gate.resolve()
      yield { type: 'text-delta', text: 'result-' + task }
    },
  }, meta)
  await Promise.all(['first', 'second'].map(task => Array.fromAsync(stream.stream({ task }))))
  for (const { id, model } of log.list().rows) {
    assert.equal(log.detail(id).body.input, model)
    assert.equal(log.detail(id).reply, 'result-' + model)
  }
  const api = providerFetch(meta, (target, options) =>
    fetch(target, { ...options, body: JSON.stringify({ model: 'wire-model', input: 'new', api_key: 'unsafe-input' }) }))
  const res = await api(url, post({ input: 'old' }))
  const before = log.list().rows[0]
  const original = await res.json()
  assert.equal(original.api_key, 'unsafe-result')
  const { rows } = log.list()
  assert.equal(rows.length, 3)
  assert.equal(received.length, 3)
  assert.ok(rows[0].revision > before.revision)
  const detail = log.detail(before.id)
  assert.deepEqual(detail.body, { ...received[2], api_key: '***' })
  assert.equal(detail.body.input, 'new')
  assert.equal(JSON.parse(detail.reply).result, '本机回复')
  assert.doesNotMatch(JSON.stringify(detail), /unsafe-/)
  assert.deepEqual([detail.input, detail.cached, detail.total], [101, 70, 124])
})

test('只保留最近 500 条，清空撤销在途采集，禁用和卸载后不再采集', async t => {
  const log = new RequestLog()
  const token = log.token()
  const ids = Array.from({ length: 502 }, (_, i) => log.open(token, meta, Date.now(), 'http', { input: 'text-' + i }))
  const { rows, revision } = log.list()
  assert.equal(rows.length, 500)
  assert.deepEqual(rows.map(r => r.id), ids.slice(2).reverse())
  assert.equal(log.detail(ids[1]), undefined)
  assert.equal(log.detail(ids[2]).body.input, 'text-2')
  const dispose = installRequestLog(log, () => enabled)
  let enabled = true
  t.after(dispose)
  const proxy = modelProxy({ async *stream() { yield { type: 'text-delta', text: 'ok' } } }, meta)
  const pending = proxy.stream(payload)
  log.clear()
  assert.notEqual(log.list().revision, revision)
  log.finish(ids[501], 'success', { reply: 'too late' })
  await Array.fromAsync(pending)
  assert.deepEqual(log.list().rows, [])
  enabled = false
  await Array.fromAsync(proxy.stream(payload))
  assert.equal(log.list().rows.length, 0)
  enabled = true
  await Array.fromAsync(proxy.stream(payload))
  assert.equal(log.list().rows[0].source, 'dsh')
  dispose()
  await Array.fromAsync(proxy.stream(payload))
  assert.equal(log.list().rows.length, 0)
})

test('取消和异常不改变原流语义，宿主入参单独标明且不抄入信号和凭据', async t => {
  const log = new RequestLog()
  t.after(installRequestLog(log))
  const stream = modelProxy({ async *stream() {
    yield { type: 'text-delta', text: 'partial' }
    throw new Error('provider failed api_key=missing-secret')
  } }, meta)
  for await (const event of stream.stream({ ...payload, password: 'sensitive', signal: new AbortController().signal })) {
    assert.equal(event.text, 'partial')
    break
  }
  await assert.rejects(Array.fromAsync(stream.stream(payload)), /provider failed/)
  const { rows } = log.list()
  assert.deepEqual(rows.map(r => r.state), ['error', 'cancelled'])
  assert.equal(log.detail(rows[1].id).reply, 'partial')
  assert.deepEqual(log.detail(rows[1].id).body, payload)
  assert.match(log.detail(rows[0].id).error, /provider failed/)
  assert.doesNotMatch(log.detail(rows[0].id).error, /missing-secret/)
})

test('不同协议的字段路径可回查，凭据、签名链接、二进制不进入正文或分项', () => {
  const body = {
    instructions: '规则', system: [{ type: 'text', text: '分块' }], systemInstruction: { parts: [{ text: '系统' }] },
    messages: [{ role: 'assistant', content: null, tool_calls: [{ function: { name: 'one', arguments: '{}' } }] }],
    tools: [{ function: { name: 'example', parameters: { properties: { count: { type: 'number' } } } } }],
    input: [
      { type: 'function_call_output', output: '工具结果' },
      { role: 'user', content: [
        { type: 'input_image', image_url: 'data:image/png;base64,c2VjcmV0' },
        { type: 'input_text', text: 'https://unsafe-name:unsafe-pw@demo.test/path?key=unsafe-link' },
      ] },
    ],
    credentials: { token: 'unsafe-auth' }, apiKey: ['unsafe-key'], Authorization: 'Bearer unsafe-secret',
    headers: { cookie: 'unsafe-cookie' }, access_token: 'unsafe-token', max_tokens: 300,
  }
  const snapshot = requestContent(body)
  assert.doesNotMatch(JSON.stringify(snapshot), /unsafe-|c2VjcmV0/)
  assert.equal(snapshot.body.max_tokens, 300)
  assert.equal(body.access_token, 'unsafe-token')
  assert.deepEqual(snapshot.parts.map(x => [x.kind, x.path]), [
    ['system', 'system[0].text'], ['system', 'instructions'], ['system', 'systemInstruction.parts[0].text'],
    ['conversation', 'messages[0].tool_calls'], ['results', 'input[0].output'], ['files', 'input[1].content[0]'],
    ['conversation', 'input[1].content[1].text'], ['tools', 'tools[0]'],
  ])
})

test('消费者在 finish 时停止迭代，仍以 DSH 的终态为准', async t => {
  const log = new RequestLog()
  t.after(installRequestLog(log))
  for (const kind of ['stop', 'aborted', 'error']) {
    const proxy = modelProxy({ async *stream() {
      yield { type: 'usage', usage }
      yield { type: 'finish', reason: { kind, ...(kind !== 'stop' && { failure: { message: kind } }) } }
    } }, meta)
    for await (const chunk of proxy.stream(payload)) if (chunk.type === 'finish') break
  }
  assert.deepEqual(log.list().rows.map(r => [r.state, r.total]), [['error', 185], ['cancelled', 185], ['success', 185]])
})

test('Request 对象直接发出的 JSON 同样按真实正文入账，GET 不会制造空记录', async t => {
  const { log, url } = await fixture(t)
  const api = providerFetch(meta)
  const result = await api(new Request(url, post(payload)))
  await result.text()
  const read = providerFetch(meta, async () => Response.json({ ok: true }))
  assert.deepEqual(await (await read(url)).json(), { ok: true })
  const { rows } = log.list()
  assert.equal(rows.length, 1)
  assert.equal(rows[0].source, 'http')
  assert.deepEqual(log.detail(rows[0].id).body, payload)
})

test('只返回总量时保留未知的输入输出，分开返回缓存时不漏计和重复累加', async t => {
  const log = new RequestLog()
  t.after(installRequestLog(log))
  const report = async usage => {
    const fetcher = providerFetch(meta, async () => Response.json({ usage }))
    await (await fetcher('https://example.invalid', post(payload))).json()
    const { input, cached, written, output, total, source } = log.list().rows[0]
    assert.equal(source, 'provider')
    return [input, cached, written, output, total]
  }
  assert.deepEqual(await report({ total_tokens: 35 }), [undefined, undefined, undefined, undefined, 35])
  assert.deepEqual(await report({ input_tokens: 5, output_tokens: 2, cache_read_input_tokens: 3, cache_creation_input_tokens: 4 }),
    [12, 3, 4, 2, 14])
  assert.deepEqual(await report({ prompt_tokens: 15, prompt_cache_hit_tokens: 6, completion_tokens: 9 }),
    [15, 6, undefined, 9, 24])
})

test('内置 fetch 和独立 Undici 的分块正文各记一次，发送后恢复请求回调', async t => {
  const sent = []
  const create = channel('undici:request:create')
  const observe = ({ request }) => sent.push({ request, original: request.onBodySent })
  create.subscribe(observe)
  t.after(() => create.unsubscribe(observe))
  const { log, received, url } = await fixture(t)
  for (const transport of [globalThis.fetch, undiciFetch]) {
    const body = { ...payload, seq: received.length }
    const raw = Buffer.from(JSON.stringify(body))
    // Split inside a UTF-8 character, so decoding each chunk separately would corrupt the body.
    const split = raw.indexOf('代理') + 1
    assert.ok(split > 1)
    async function* parts() {
      yield raw.subarray(0, split)
      yield raw.subarray(split, split + 2)
      yield raw.subarray(split + 2)
    }
    const api = providerFetch(meta, transport)
    const response = await api(url, {
      method: 'POST', duplex: 'half', body: parts(), headers: { 'content-type': 'application/json' },
    })
    await response.json()
    assert.deepEqual(received.at(-1), body)
    const row = log.list().rows[0]
    assert.equal(row.source, 'http')
    assert.equal(row.bytes, raw.length)
    assert.deepEqual(log.detail(row.id).body, body)
    assert.equal(sent.at(-1).request.onBodySent, sent.at(-1).original)
  }
  assert.equal(sent.length, 2)
  assert.equal(log.list().rows.length, 2)
})
