import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as flush } from 'node:timers/promises'
import { mergeFromPanel, normalize, publicConfig } from '../../src/core/config/index.ts'
import { schemaToSettings, schemaToField } from '../../src/core/config/shape/schema.ts'
import { createImageProviders } from '../../src/core/service/image-providers.ts'
import { config as video } from '../../packages/modules/video/config.ts'
import { loadPanel, find, text } from '../helpers/panel-render.js'

test('五类供应商都可选自定义本地脚本，界面保留独立的脚本文件管理与测试', async () => {
  const p = loadPanel(['Voice', 'VoiceInstance', 'Asr', 'SongInstallation', 'ImageGen', 'LocalApi'])
  const draft = normalize({
    voice: { engine: 'script', asrApi: { provider: 'script' } },
    song: { provider: 'script' }, imageGen: { provider: 'script' },
  })
  const props = { draft, st: { config: draft }, config: draft.voice, setDraft() {}, running: true }
  const selected = options => options?.find(o => o.value === 'script')?.label === '自定义本地脚本'
  for (const name of ['Voice', 'VoiceInstance', 'Asr', 'SongInstallation']) {
    const { raw, tree } = p.render(name, { ...props, f: { sw: () => null }, saved: draft.song, status: {} })
    assert.ok(find(raw, n => selected(n.props?.options)), name)
    assert.match(text(tree), /自定义本地脚本/)
    assert.doesNotMatch(text(tree), /API Key|测试云端识别|待安装/)
  }
  const { tree } = p.render('ImageGen', props)
  assert.match(text(tree), /image.mjs/)
  assert.doesNotMatch(text(tree), /API Key|生图失败自动切换/)
  assert.ok(selected(schemaToField(createImageProviders().options(), 'provider').options))
  assert.ok(selected(schemaToSettings(video).find(f => f.key === 'video.provider').options))
  p.setReply({ ok: true, list: [{ slot: 'tts', title: '语音合成', file: 'tts.mjs', path: '/test/tts.mjs', exists: true, active: false }] })
  p.render('LocalApi', props)
  await flush()
  const files = p.render('LocalApi', props).tree
  assert.match(text(files), /未启用/)
  assert.match(text(files), /测试 QQ 编码/)
  assert.equal(find(files, n => n.props?.role === 'switch'), null)
})

test('通过面板保存和恢复服务选择时，保留原供应商参数和密钥', () => {
  const original = normalize({
    voice: { engine: 'breeze', breeze: { key: 'brz_saved', voiceId: 'voc_saved' }, asrApi: { provider: 'openai', apiKey: 'asr_saved' } },
    imageGen: { provider: 'openai', baseUrl: 'https://image.invalid/v1', apiKey: 'img_saved' },
    video: { provider: 'minimax', minimax: { apiKey: 'video_saved' } },
  })
  const form = publicConfig(original)
  form.voice.engine = form.voice.asrApi.provider = form.imageGen.provider = form.video.provider = 'script'
  const local = normalize(mergeFromPanel(original, form))
  assert.deepEqual([local.voice.engine, local.voice.asrApi.provider, local.imageGen.provider, local.video.provider], Array(4).fill('script'))
  const restored = normalize(mergeFromPanel(local, publicConfig(original)))
  assert.equal(restored.voice.breeze.key, 'brz_saved')
  assert.equal(restored.voice.breeze.voiceId, 'voc_saved')
  assert.equal(restored.voice.asrApi.apiKey, 'asr_saved')
  assert.equal(restored.imageGen.apiKey, 'img_saved')
  assert.equal(restored.video.minimax.apiKey, 'video_saved')
})
