import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createImageGen } from '../../packages/modules/imagegen/engine.ts'
import { findFfmpeg } from '../../src/core/message/media/resize.ts'
import { mergeFromPanel, normalize } from '../../src/core/config/index.ts'

// Red first frame, green second frame.
const GIF = Buffer.from(
  'R0lGODlhEAAQAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQAFAAAACwAAAAAEAAQAAAIHQABCBxIsKDBgwgTKlzIsKHDhxAjSpxIsaLFgQEBACH5BAEUAAEALAAAAAAQABAAgQAA/wAAAAAAAAAAAAgdAAEIHEiwoMGDCBMqXMiwocOHECNKnEixosWBAQEAOw==',
  'base64',
)
const PNG = Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), Buffer.alloc(64)])
const log = { info() {}, warn() {}, debug() {} }

function setup(extra = {}) {
  const requests = []
  const cfg = normalize({
    imageGen: {
      enabled: true,
      baseUrl: 'https://image.example/v1',
      model: 'test-image',
      ...extra,
    },
  })
  const gen = createImageGen({
    getConfig: () => cfg,
    log,
    fetchImpl: async (url, init) => {
      requests.push({ url, body: init.body })
      return new Response(JSON.stringify({ data: [{ b64_json: PNG.toString('base64') }] }))
    },
  })
  return { gen, requests }
}

test('默认格式及面板配置归一化，GIF 输出设置不受影响', () => {
  const cfg = normalize({})
  assert.deepEqual(cfg.imageGen.referenceFormats, ['png', 'jpeg', 'webp'])
  assert.equal(cfg.imageGen.convertReferencesToPng, false)
  const changed = mergeFromPanel(cfg, {
    imageGen: { referenceFormats: ['image/PNG', 'jpg', 'gif', 'gif'], convertReferencesToPng: true },
  })
  assert.deepEqual(changed.imageGen.referenceFormats, ['png', 'jpeg', 'gif'])
  assert.equal(changed.imageGen.convertReferencesToPng, true)
  assert.equal(changed.imageGen.allowGif, false)
  const panel = readFileSync(new URL('../../packages/modules/imagegen/web/Panel.tsx', import.meta.url), 'utf8')
  assert.match(panel, /允许的参考图格式/)
  assert.match(panel, /不支持的格式转 PNG/)
})

test('默认拒绝第二张 GIF，既不调用主接口也不调用备用接口', async () => {
  const { gen, requests } = setup({
    fallbackEnabled: true,
    fallbacks: [{ provider: 'openai', baseUrl: 'https://other.example/v1', model: 'fallback' }],
  })
  await assert.rejects(gen.generate('改图', { images: [PNG, GIF] }), {
    code: 'IMAGE_REFERENCE_FORMAT',
    message: /参考图 2.*GIF/,
  })
  assert.equal(requests.length, 0)
})

test('转换开启时允许的 GIF 仍原样上传，不打开 GIF 输出', async () => {
  const { gen, requests } = setup({ referenceFormats: ['png', 'gif'], convertReferencesToPng: true })
  await gen.generate('改图', { images: [PNG, GIF] })
  const { url, body } = requests[0]
  assert.match(url, /images\/edits$/)
  const refs = body.getAll('image[]')
  assert.deepEqual(refs.map((x) => x.type), ['image/png', 'image/gif'])
  assert.deepEqual(Buffer.from(await refs[1].arrayBuffer()), GIF)
  assert.equal(body.has('output_format'), false)
})

test('转换开关取首帧，原 PNG 原样保留，GIF 仍占一张', async (t) => {
  const ffmpeg = findFfmpeg()
  if (!ffmpeg) return t.skip('无 FFmpeg')
  const { gen, requests } = setup({ convertReferencesToPng: true })
  await gen.generate('改图', { images: [GIF, PNG] })
  const refs = requests[0].body.getAll('image[]')
  assert.deepEqual(refs.map((x) => x.type), ['image/png', 'image/png'])
  assert.deepEqual(Buffer.from(await refs[1].arrayBuffer()), PNG)
  const pixels = execFileSync(
    ffmpeg,
    ['-v', 'error', '-f', 'png_pipe', '-i', 'pipe:0', '-frames:v', '1', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'],
    { input: Buffer.from(await refs[0].arrayBuffer()), timeout: 5000 },
  )
  assert.ok(pixels[0] > 230 && pixels[1] < 25 && pixels[2] < 25, '首帧应为红色')
  assert.equal(requests[0].body.has('output_format'), false)
})

test('转换配置错误不上传，纯文生图不受限', async () => {
  const { gen, requests } = setup({
    referenceFormats: ['jpeg'],
    convertReferencesToPng: true,
  })
  await assert.rejects(gen.generate('改图', { image: GIF }), { code: 'IMAGE_REFERENCE_FORMAT' })
  assert.equal(requests.length, 0)
  await gen.generate('画图')
  assert.match(requests[0].url, /images\/generations$/)
})

test('转换失败不能悄悄原样上传', async (t) => {
  if (!findFfmpeg()) return t.skip('无 FFmpeg')
  const { gen, requests } = setup({ referenceFormats: ['png'], convertReferencesToPng: true })
  await assert.rejects(gen.generate('改图', { image: GIF.subarray(0, 13) }), {
    code: 'IMAGE_REFERENCE_FORMAT',
    message: /无法转换/,
  })
  assert.equal(requests.length, 0)
})

test('BMP 和 TIFF 预设识别真实格式并保持 MIME；不勾选时才转 PNG', async (t) => {
  const ffmpeg = findFfmpeg()
  if (!ffmpeg) return t.skip('无 FFmpeg')
  const sample = (format) => execFileSync(
    ffmpeg,
    ['-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=16x16', '-frames:v', '1',
      '-c:v', format, '-threads', '1', '-f', 'image2pipe', 'pipe:1'],
    { timeout: 5000 },
  )
  const bmp = sample('bmp')
  const tiff = sample('tiff')
  const { gen, requests } = setup({
    referenceFormats: ['png', 'bmp', 'tif'],
    convertReferencesToPng: true,
  })
  await gen.generate('改图', { images: [bmp, tiff] })
  const files = requests[0].body.getAll('image[]')
  assert.deepEqual(files.map((f) => [f.type, f.name]), [
    ['image/bmp', 'reference-1.bmp'],
    ['image/tiff', 'reference-2.tiff'],
  ])
  assert.deepEqual(Buffer.from(await files[0].arrayBuffer()), bmp)
  assert.deepEqual(Buffer.from(await files[1].arrayBuffer()), tiff)
  const other = setup({ convertReferencesToPng: true })
  await other.gen.generate('改图', { images: [bmp, tiff] })
  assert.deepEqual(other.requests[0].body.getAll('image[]').map((f) => f.type), ['image/png', 'image/png'])
})
