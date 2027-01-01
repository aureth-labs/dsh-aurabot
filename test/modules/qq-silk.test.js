import { createPluginScope } from '../../src/core/module/context/scope.ts'
import { test } from 'node:test'
import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import { fileURLToPath } from 'node:url'
import { bundleAdapters } from '../../scripts/bundle-adapters.mjs'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { decode } from 'silk-wasm'
import { buildWav } from '../../src/core/message/media/wav.ts'
import { h } from '../../src/core/message/element/element.ts'
import { resolveVoice, needsVoiceResolve } from '../../src/core/message/element/voice-element.ts'
import { silkCodec } from '../../packages/adapters/qq/silk/index.ts'
import { prepareQQVoice, qqVoiceData } from '../../packages/adapters/qq/voice.ts'
import { QQOfficialBot } from '../../packages/adapters/qq/qq-official/src/bot.ts'
import { recordFile } from '../../packages/adapters/qq/onebot-v11/src/voice.ts'
import { OneBotBot } from '../../packages/adapters/qq/onebot-v11/src/bot.ts'
import { isDefiniteFailure } from '../../src/core/bot/delivery.ts'

test('独立 QQ 和 OneBot 包的 SILK Worker 可运行，托管网关不携带 Worker', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'aurabot-codec-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  await bundleAdapters(fileURLToPath(new URL('../../', import.meta.url)), dir)
  const file = (name) => join(dir, '@aurabot-plugin', name, 'codec.mjs')
  await assert.rejects(readFile(file('adapter-onebot-notrainmeow')), { code: 'ENOENT' })
  const audio = buildWav(new Int16Array(2400), 24000)
  for (const name of ['adapter-qq-official', 'adapter-onebot']) {
    const worker = new Worker(file(name), {
      workerData: { operation: 'encode', audio, rate: 0 },
      execArgv: [],
    })
    const [result] = await once(worker, 'message')
    assert.equal(Buffer.from(result.data).toString('ascii', 1, 10), '#!SILK_V3')
  }
})

test('非原生音频缺少 FFmpeg 时，内置和外接 OneBot 与官方 QQ 都在提交前返回转码原因', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'aurabot-missing-ffmpeg-'))
  t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  const ctx = {
    root: { config: {} }, scope: createPluginScope(new AbortController().signal),
    tempDir: name => join(dir, name),
  }
  const voice = h.voice('base64://' + Buffer.from('ID3-audio').toString('base64'))
  const submit = () => assert.fail('文件还未准备好，绝不能向 QQ 发送')
  const bots = [
    ...['external', 'notrainmeow'].map(mode => new OneBotBot({
      selfId: '1', isConnected: () => true, call: submit,
      recordFile: (source, release) => recordFile(ctx, source, mode, release),
    })),
    new QQOfficialBot({ api: { request: submit }, voiceData: source => qqVoiceData(ctx, source) }),
  ]
  for (const bot of bots) {
    bot.markOnline()
    for (const send of ['sendMessage', 'sendPrivateMessage']) {
      await assert.rejects(bot[send]('2', [voice], { messageId: '1' }),
        e => isDefiniteFailure(e) && e.voiceReason === 'ffmpeg')
    }
  }
})

test('真实音频编码、缓存、私聊和群语音上传以及 OneBot 的录音段', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'aurabot-silk-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const ctx = {
    root: { config: {} },
    scope: createPluginScope(new AbortController().signal),
    tempDir: (name) => join(dir, name),
  }
  const codec = silkCodec(ctx)
  assert.equal(silkCodec(ctx), codec)
  const input = join(dir, 'tone.wav')
  const wav = buildWav(
    Array.from({ length: 24000 }, (_, i) => Math.round(8000 * Math.sin(i * 0.1))),
    24000,
  )
  await writeFile(input, wav)
  const output = await codec.transfer(input)
  assert.ok(isAbsolute(output))
  assert.equal(await codec.transfer(input), output)
  assert.equal(await codec.transfer(output), output)
  await assert.rejects(codec.transfer('relative.wav'), /绝对路径/)
  const silk = await readFile(output)
  assert.equal(silk[0], 2)
  assert.equal(silk.toString('ascii', 1, 10), '#!SILK_V3')
  const standard = join(dir, 'standard.silk')
  await writeFile(standard, Buffer.concat([silk.subarray(1), Buffer.from([255, 255])]))
  assert.deepEqual(await readFile(await codec.transfer(standard)), silk)
  await writeFile(standard, silk.subarray(1, -1))
  await assert.rejects(codec.transfer(standard), /帧不完整/)
  assert.equal(typeof codec, 'object')
  assert.equal(codec.isWav(wav), true)
  assert.equal(codec.getWavFileInfo(wav).fmt.sampleRate, 24000)
  const encoded = await codec.encode(wav, 0)
  assert.deepEqual(Buffer.from(encoded.data), silk)
  assert.equal(codec.isSilk(encoded.data), true)
  assert.equal(codec.getDuration(encoded.data), encoded.duration)
  const decoded = await codec.decode(encoded.data, 24000)
  const pcm = await decode(silk, 24000)
  assert.deepEqual(decoded, pcm)
  assert.ok(Math.abs(pcm.duration - 1000) <= 40, '解码时长应接近输入的一秒音频')
  assert.ok(pcm.data.some((byte) => byte !== 0))
  const voiceData = (source) => qqVoiceData(ctx, source)
  const xml = '<silk><voice>base64://' + wav.toString('base64') + '</voice></silk>'
  assert.equal(needsVoiceResolve(h.parse(xml)), false)
  await resolveVoice(xml, () => assert.fail('文件地址不应送入 TTS'))
  assert.equal(await voiceData(output), silk.toString('base64'))
  const expected = silk.toString('base64')
  assert.equal(await voiceData('base64://' + wav.toString('base64')), expected)
  const downloads = []
  const ready = await prepareQQVoice(
    { ...ctx, media: { download: async () => wav } },
    'https://example.org/test.wav',
    (remove) => downloads.push(remove),
  )
  assert.equal(ready, output)
  assert.equal(downloads.length, 1)
  await downloads[0]()
  const original = wav.toString('base64')
  const managed = {
    ...ctx,
    media: { download: t.mock.fn(async () => wav) },
  }
  for (const source of [input, 'base64://' + original, 'data:audio/wav;base64,' + original, 'https://example.org/sample.wav'])
  {
    let cleanup
    const url = await recordFile(managed, source, 'notrainmeow', (remove) => { cleanup = remove })
    assert.match(url, /^file:.*\.silk$/)
    assert.deepEqual(await readFile(new URL(url)), silk)
    await cleanup?.()
  }
  assert.equal(await recordFile(ctx, input, 'external'), 'base64://' + expected)
  assert.equal(await recordFile(ctx, 'opaque-id', 'notrainmeow'), 'opaque-id')
  assert.equal(managed.media.download.mock.callCount(), 1)
  await assert.rejects(recordFile(managed, 'base64://', 'notrainmeow'), /音频为空/)
  const sent = []
  const api = {
    async request(method, path, body) {
      sent.push({ method, path, body })
      return path.endsWith('/files') ? { file_info: 'voice-info' } : { id: 'sent' }
    },
  }
  const bot = new QQOfficialBot({ api, voiceData })
  bot.markOnline()
  for (const [send, dest] of [
    ['sendPrivateMessage', 'users'],
    ['sendMessage', 'groups'],
  ]) {
    sent.length = 0
    await bot[send]('target', [{ type: 'voice', attrs: { file: input } }], { messageId: dest })
    assert.deepEqual(sent, [
      {
        method: 'POST',
        path: '/v2/' + dest + '/target/files',
        body: { file_type: 3, file_data: expected, srv_send_msg: false },
      },
      {
        method: 'POST',
        path: '/v2/' + dest + '/target/messages',
        body: { msg_type: 7, media: { file_info: 'voice-info' }, msg_id: dest, msg_seq: 1 },
      },
    ])
  }
  const onebot = new OneBotBot({
    selfId: '1',
    isConnected: () => true,
    call: async (_, body) => sent.push(body),
    recordFile: (file) => recordFile(ctx, file, 'external'),
  })
  onebot.markOnline()
  for (const message of [
    xml,
    '<voice>base64://' + original + '</voice>',
    [{ type: 'record', data: { file: input } }],
    [{ type: 'voice', attrs: { url: input } }],
  ]) {
    await onebot.sendPrivateMessage('2', message)
    assert.equal(sent.at(-1).message[0].data.file, 'base64://' + expected)
  }
  const native = new OneBotBot({
    selfId: '1',
    isConnected: () => true,
    call: async (_, body) => {
      const url = new URL(body.message[0].data.file)
      assert.equal(url.protocol, 'file:')
      assert.deepEqual(await readFile(url), silk)
      sent.push(url)
      if (sent.at(-2) instanceof URL) throw Error('Probe failed')
    },
    recordFile: (file, release) => recordFile(managed, file, 'notrainmeow', release),
  })
  native.markOnline()
  await native.sendMessage('2', xml)
  assert.equal(fileURLToPath(sent.at(-1)), output)
  await assert.rejects(native.sendMessage('2', '<voice>https://example.org/sample.wav</voice>'), /Probe failed/)
  assert.equal(fileURLToPath(sent.at(-1)), output)
  assert.deepEqual(await readFile(input), wav)
})
