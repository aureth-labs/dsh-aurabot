import test from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { pathToFileURL } from 'node:url'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createLocal } from '../../src/local/index.ts'
import { normalize } from '../../src/core/config/index.ts'
import { buildWav } from '../../src/core/message/media/wav.ts'
import { apply } from '../../packages/modules/voice/index.ts'
import { registerLocalRoutes } from '../../packages/app/panel/system/local.ts'

async function fixture(t, url) {
  const previous = process.env.AURABOT_DATA_DIR
  const root = tempV2Dir(join(tmpdir(), 'aurabot-tts-script-'))
  process.env.AURABOT_DATA_DIR = root
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  const config = normalize({ voice: {
    enabled: true, engine: 'script',
    breeze: { mode: 'cloud', key: 'brz_fixture', voiceId: 'voc_fixture', url, autoClaim: false },
  } })
  const log = { info() {}, warn() {}, error() {} }
  const getConfig = () => config
  const local = createLocal({ getConfig, log })
  await mkdir(local.dir(), { recursive: true })
  const install = body => writeFile(local.pathOf('tts'), 'export default async () => {' + body + '}')
  const routes = {}
  const route = (key, fn) => { routes[key] = fn }
  const http = { get: route, post: route, route, readBody: async r => r, body: async r => r }
  let ffmpeg
  registerLocalRoutes({ http, local, getConfig, getFFmpeg: () => ffmpeg })
  let render
  apply({
    root: { config }, get: key => key === 'local-scripts' ? local : undefined,
    logger: log, dataDir: () => root, server: http, on() {}, setInterval() {}, provide() {},
    renderer: { register: (_, fn) => { render = fn } },
  })
  const speak = async () => (await render({}, [{ type: 'text', attrs: { content: '你好' } }], {}))[0]
  const check = () => routes['/local/test']({ slot: 'tts', qq: true })
  return { config, local, install, speak, routes, check, setFFmpeg: value => { ffmpeg = value } }
}

test('生成模板不改变 Breeze 试听和聊天，保存切换、切回和脚本丢失时按当前供应商处理', async t => {
  const { config, local, speak, routes, check } = await fixture(t, 'https://breeze.invalid')
  config.voice.engine = 'breeze'
  config.local.tts = true // 旧版留下的状态不能接管
  const audio = buildWav(Int16Array.from({ length: 6000 }, (_, i) => 5000 * Math.sin(i / 10)), 24000)
  const calls = []
  t.mock.method(globalThis, 'fetch', async path => {
    const url = new URL(path)
    calls.push(url.hostname)
    if (url.hostname !== 'breeze.invalid') assert.equal(url.origin + url.pathname, 'http://127.0.0.1:9880/tts')
    return new Response(audio, { headers: { 'content-type': 'audio/wav' } })
  })
  const preview = () => routes['/voice/test']({ text: '试听' })
  const both = async hostname => {
    calls.length = 0
    const result = await preview()
    assert.equal(result.ok, true, result.message)
    assert.equal((await speak()).type, 'voice')
    assert.deepEqual(calls, [hostname, hostname])
  }
  local.template('tts')
  assert.equal(local.active('tts'), false)
  await both('breeze.invalid')
  const draft = await routes['/voice/test']({ text: '试听', voice: { engine: 'script' } })
  assert.equal(draft.ok, true, draft.message)
  assert.equal(calls.at(-1), '127.0.0.1')
  assert.equal(local.active('tts'), false)
  await both('breeze.invalid')
  assert.equal((await check()).ok, true)
  assert.equal(local.active('tts'), false)
  config.voice.engine = 'script'
  await both('127.0.0.1')
  config.voice.engine = 'breeze'
  await both('breeze.invalid')
  assert.equal(local.exists('tts'), true)
  config.voice.engine = 'script'
  local.remove('tts', local.digest('tts'))
  calls.length = 0
  assert.match((await preview()).message, /未找到 tts.mjs/)
  assert.equal((await speak()).type, 'text')
  assert.deepEqual(calls, [])
})

test('语音副实例独立选择脚本，主实例与副实例不会相互接管', async t => {
  const { config, local, speak } = await fixture(t, 'https://breeze.invalid')
  const secondary = { ...config.voice, engine: 'script' }
  config.ext.voice = { instances: [{ id: 'extra', config: secondary }] }
  config.voice.engine = 'breeze'
  local.template('tts')
  const audio = buildWav(Int16Array.from({ length: 6000 }, (_, i) => 5000 * Math.sin(i / 10)), 24000)
  const calls = []
  t.mock.method(globalThis, 'fetch', async path => {
    calls.push(new URL(path).hostname)
    return new Response(audio, { headers: { 'content-type': 'audio/wav' } })
  })
  const copy = apply({
    root: { config }, id: 'voice', instanceId: 'voice@extra', config: secondary,
    get: key => key === 'local-scripts' ? local : undefined,
    logger: { info() {}, warn() {}, error() {} }, server: { post() {} },
  })
  assert.equal(local.active('tts'), false)
  assert.equal(local.status().find(x => x.slot === 'tts').active, true)
  await speak()
  await copy.speak('测试')
  secondary.engine = 'breeze'
  config.voice.engine = 'script'
  await speak()
  await copy.speak('测试')
  assert.deepEqual(calls, ['breeze.invalid', '127.0.0.1', '127.0.0.1', 'breeze.invalid'])
})

test('tts.mjs 接管聊天时独立测试 QQ 编解码，单独试听 Breeze 被拒绝不冒充系统语音成功', async t => {
  let calls = 0
  const server = createServer((req, res) => {
    calls++
    res.writeHead(401).end('{}')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close(); server.closeAllConnections() })
  const { local, install, speak, check, routes } = await fixture(t, 'http://127.0.0.1:' + server.address().port)
  const file = join(local.dir(), 'sample.wav')
  const samples = Int16Array.from({ length: 6000 }, (_, i) => 5000 * Math.sin(i / 10))
  const audio = buildWav(samples, 24000)
  await writeFile(file, audio)
  await install('return {file:' + JSON.stringify(pathToFileURL(file).href) + '}')
  assert.equal((await speak()).attrs.url, 'base64://' + audio.toString('base64'))
  const status = await check()
  assert.equal(status.ok, true, status.message)
  assert.match(status.message, /QQ 编解码通过.*未发送消息/)
  assert.equal(calls, 0)
  const sample = await routes['/voice/test']({ text: '试听' })
  assert.equal(sample.data, audio.toString('base64'))
  const preview = await routes['/voice/test']({ text: '试听', voice: { engine: 'breeze' } })
  assert.equal(preview.ok, false)
  assert.match(preview.message, /Breeze HTTP 401/)
  assert.equal(calls, 1)
})

test('脚本出错、缺少文件、空文件、JSON 或网页伪装成 WAV 均不报成功，聊天只展示安全原因', async t => {
  const { local, install, speak, check } = await fixture(t, 'http://127.0.0.1:1')
  const path = join(local.dir(), 'output.wav')
  for (const [body, reason] of [
    ['throw Error("token=secret123456")', '本地语音脚本执行失败'],
    ['return null', '本地语音脚本没有返回可读的音频文件'],
    ['return ' + JSON.stringify(path), '本地语音脚本没有返回可读的音频文件'],
    ...['', '{"error":"secret123456"}', '<html>服务暂时不可用</html>'].map(text => [
      'const file=' + JSON.stringify(path) + '; (await import("node:fs")).writeFileSync(file,' +
        JSON.stringify(text) + '); return { output: file }',
      '本地语音脚本返回的音频无效',
    ]),
  ]) {
    await install(body)
    const result = await check()
    assert.equal(result.ok, false)
    const last = local.status().find(row => row.slot === 'tts').last
    assert.equal(last.ok, false)
    assert.doesNotMatch(result.message + last.message, /secret123456/)
    const element = await speak()
    assert.equal(element.type, 'text')
    assert.equal(element.attrs.content, '你好\n（' + reason + '，已改发文字）')
  }
})

test('脚本输出 MP3 时区分 FFmpeg 未启用、路径缺失和音频解码失败', async t => {
  const { install, local, check, setFFmpeg } = await fixture(t, 'http://127.0.0.1:1')
  const file = join(local.dir(), 'actually-mp3.wav')
  await writeFile(file, Buffer.concat([Buffer.from('ID3'), Buffer.alloc(420)]))
  await install('return ' + JSON.stringify(file))
  assert.match((await check()).message, /启用 FFmpeg/)
  setFFmpeg({ run: async () => { throw Object.assign(Error('no exe'), { code: 'FFMPEG_NOT_FOUND' }) } })
  assert.match((await check()).message, /安装或指定程序路径/)
  setFFmpeg({ run: async () => { throw Error('failed to decode secret') } })
  const status = await check()
  assert.equal(status.ok, false)
  assert.match(status.message, /QQ 编解码失败/)
  assert.doesNotMatch(status.message, /secret/)
})
