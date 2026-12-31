import { canvasTree } from '../../src/core/config/state/files.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createFakeDsh } from '../helpers/fake-dsh.js'
import { buildWav } from '../../src/core/message/media/wav.ts'

test('沙盒聊天在发送前审查之后才调用内置渲染器，语音条和回执均为一次', async t => {
  const root = tempV2Dir(join(tmpdir(), 'canvas-voice-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = root
  const calls = []
  const bytes = buildWav(new Int16Array(3200).fill(55), 16000)
  const server = createServer((req, res) => {
    calls.push(new URL(req.url, 'http://localhost').searchParams.get('text'))
    if (calls.length > 1) {
      res.writeHead(503, { 'Content-Type': 'text/plain' })
      return res.end('secret/token /internal/path')
    }
    res.writeHead(200, { 'Content-Type': 'audio/wav' })
    res.end(bytes)
  })
  let answer = '<message><voice>测试语音</voice></message>'
  const prompts = []
  const fake = createFakeDsh({ brain: async ({ inputText, ctxText }) => {
    prompts.push(inputText + '\n' + ctxText)
    return answer
  } })
  t.after(() => {
    fake.dispose()
    server.close()
    server.closeAllConnections()
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const folder = join(root, 'modules', 'xml-probe')
  const trace = join(root, 'events')
  mkdirSync(folder, { recursive: true })
  writeFileSync(trace, '')
  writeFileSync(join(folder, 'package.json'), JSON.stringify({
    name: 'xml-probe', type: 'module', main: 'index.mjs', aurabot: { api: 3 },
  }))
  writeFileSync(join(folder, 'index.mjs'), [
    "import { appendFileSync } from 'node:fs'",
    'export function apply(ctx) {',
    'const trace = ' + JSON.stringify(trace),
    "ctx.on('before-send', event => {",
    "  const voice = event.elements.find(n => n.type === 'voice')",
    "  if (!voice) return",
    "  appendFileSync(trace, voice.children?.[0]?.attrs.content ?? '已合成')",
    "  voice.children[0].attrs.content = '审查后的语音'",
    "})",
    "ctx.on('send', event => {",
    "  if (event.elements.some(n => n.type === 'voice' && n.attrs.url?.startsWith('base64://'))) appendFileSync(trace, '已发送')",
    "})",
    '}',
  ].join('\n'))
  writeFileSync(join(root, 'config.json'), JSON.stringify({
    enabled: true, modules: { 'xml-probe': { enabled: true }, voice: { enabled: true } },
    voice: { enabled: true, engine: 'http', autoChance: 0,
      http: { urlTemplate: 'http://127.0.0.1:' + server.address().port + '/?text={text}', fallback: 'text' } },
    owners: [{ platform: 'sandbox', userId: '10001' }],
    inboundAccess: { groups: [{ platform: 'sandbox', id: 'room' }] },
    group: { proactiveEnabled: false, engagedEnabled: false, interjectChance: 0 },
    chat: { maxInputWaitSec: 1 },
  }))
  const app = (await import('../../packages/app/index.ts')).apply(fake.ctx)
  await app.ready
  let state
  for (let i = 0; i < 130; i++) {
    state = await (await fake.call('/sandbox/status')).json()
    if (state.connected) break
    await delay(75)
  }
  assert.ok(state.connected)
  const view = async () => (await fetch(state.url + '/_sandbox/state')).json()
  const { self } = await view()
  const response = await fetch(state.url + '/_sandbox/send', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'group', channelId: 'room', userId: '10001', userName: '小林',
      text: '@' + self.name + ' 请发语音' }),
  })
  assert.ok(response.ok)
  let sent = []
  for (let i = 0; i < 180 && !sent.length; i++) {
    await delay(75)
    sent = (await view()).messages.filter(m => m.direction === 'out')
  }
  for (let i = 0; i < 30 && !readFileSync(trace, 'utf8').includes('已发送'); i++) await delay(25)
  assert.equal(readFileSync(trace, 'utf8'), '测试语音已发送', fake.logs.slice(-10).join('\n'))
  assert.deepEqual(calls, ['审查后的语音'], fake.logs.slice(-12).join('\n'))
  assert.equal(sent.length, 1)
  const path = sent[0].content.match(/\/_sandbox\/assets\/[\w-]+/)?.[0]
  assert.ok(path, sent[0].content.slice(0, 100))
  assert.deepEqual(Buffer.from(await (await fetch(state.url + path)).arrayBuffer()), bytes)

  const change = edit => app.modules.changeGroup(edit, canvasTree().revision)
  const tree = await change({ type: 'add', label: '子组', parentId: canvasTree().rootId })
  const groupId = tree.groups.find(row => row.label === '子组').id
  await change({ type: 'move', id: tree.instances.find(row => row.moduleId === 'voice').id, groupId })
  answer = '<message>保留这句<voice>禁止透出原文</voice></message>'
  const second = await fetch(state.url + '/_sandbox/send', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ kind: 'group', channelId: 'room', userId: '10001', userName: '小林',
      text: '@' + self.name + ' 再发一段' }),
  })
  assert.ok(second.ok)
  for (let i = 0; i < 180 && sent.length < 2; i++) {
    await delay(75)
    sent = (await view()).messages.filter(m => m.direction === 'out')
  }
  assert.equal(sent.length, 2, fake.logs.slice(-12).join('\n'))
  assert.match(sent[1].content, /保留这句/)
  assert.doesNotMatch(sent[1].content, /禁止透出原文|voice|assets/)
  assert.deepEqual(calls, ['审查后的语音'])

  await change({ type: 'move', id: tree.instances.find(row => row.moduleId === 'voice').id, groupId: tree.rootId })
  const send = async (text, count) => {
    const response = await fetch(state.url + '/_sandbox/send', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'group', channelId: 'room', userId: '10001', userName: '小林',
        text: '@' + self.name + ' ' + text }),
    })
    assert.ok(response.ok)
    for (let i = 0; i < 180 && sent.length < count; i++) {
      await delay(75)
      sent = (await view()).messages.filter(m => m.direction === 'out')
    }
    assert.equal(sent.length, count, fake.logs.slice(-8).join('\n'))
  }
  answer = '<message><voice>听得到吗</voice></message>'
  await send('试试合成失败', 3)
  assert.match(sent[2].content, /审查后的语音.*语音合成失败，已改发文字/s)
  assert.doesNotMatch(sent[2].content, /听得到吗|secret|internal|assets/)
  const panel = await (await fake.call('/state')).json()
  assert.match(panel.voice.lastFailure.message, /语音.*已改发文字/)
  assert.deepEqual((await (await fake.call('/panel/pulse')).json()).voiceFailure, panel.voice.lastFailure)
  assert.doesNotMatch(JSON.stringify(panel.voice.lastFailure), /secret|internal|审查后的语音/)
  answer = '<message>我再检查一下</message>'
  await send('刚才只收到文字', 4)
  assert.match(prompts.at(-1), /已改发文字/)
  assert.deepEqual(calls, ['审查后的语音', '审查后的语音'])
})
