import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DEFAULTS } from '../../src/core/config/shape/defaults.ts'
import { createSongStudio } from '../../packages/modules/song/studio/studio.ts'
import { cleanFailLine } from '../../packages/modules/song/feedback.ts'
import { cleanupDir } from '../helpers/cleanup.js'

function fixture(t, render, receipt) {
  const root = mkdtempSync(join(tmpdir(), 'aura-song-feedback-'))
  const output = []
  const sung = []
  const renderer = { render }
  const studio = createSongStudio({
    getConfig: () => ({ song: { ...DEFAULTS.song, enabled: true, root } }),
    workDir: root, renderer: () => renderer, log: { info() {}, warn() {} },
    onSung: title => sung.push(title),
    say: async () => { throw Error('模拟生成失败') },
  })
  t.after(() => { studio.dispose(); cleanupDir(root) })
  const input = { song: '测试曲目', chatId: 'group:1#qq/one', destination: {
    target: { type: 'group' }, current: () => true, voice: async () => receipt,
    text: async text => output.push(text),
  } }
  return { input, studio, output, sung }
}

test('#843 当轮下载失败只向工具交代一次，不在群里另发账号排查信息', async t => {
  const { input, studio, output } = fixture(t, async () => { throw Error('版权限制 /home/private') })
  const result = await studio.requestForTool(input)
  assert.equal(result.ok, false)
  assert.equal(result.status, 'failed')
  assert.doesNotMatch(result.message, /排上了|等语音|主人|账号|home|private/)
  assert.deepEqual(output, [])
  assert.equal(cleanFailLine('排上了，等语音'), '')
  const queued = studio.request(input)
  assert.equal(queued.status, 'pending')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(output.length, 1)
  assert.match(output[0], /换个版本/)
  assert.doesNotMatch(output[0], /主人|账号|面板|home|private/)
})

test('#844 翻唱只在收到语音消息编号后写入经历，排队及空回执均不写', async t => {
  for (const receipt of [undefined, true, {}, [], { queued: true }, ['voice-id']]) {
    const { input, studio, sung } = fixture(t, async () => ({ file: 'test' }), receipt)
    const result = await studio.requestForTool(input)
    const sent = Array.isArray(receipt) && receipt.length > 0
    assert.equal(result.status, sent ? 'sent' : receipt?.queued ? 'pending' : 'failed')
    assert.equal(sung.length, Number(sent))
  }
})
