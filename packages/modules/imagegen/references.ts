import { spawn } from 'node:child_process'
import {
  isReferenceFormat,
  normalizeReferenceFormats,
  REFERENCE_FORMATS,
  REFERENCE_PNG_LIMITS,
  type ReferenceFormat,
} from '../../../src/core/config/shape/image-reference.ts'
import { imageSize, mimeOf } from '../../../src/core/message/media/inspect.ts'
import { findFfmpeg, findSharp } from '../../../src/core/message/media/resize.ts'

const DEMUXERS = {
  jpeg: 'jpeg_pipe',
  webp: 'webp_pipe',
  gif: 'gif',
  bmp: 'bmp_pipe',
  tiff: 'tiff_pipe',
} as const
type ConvertibleFormat = keyof typeof DEMUXERS
const limits = REFERENCE_PNG_LIMITS
const error = (message: string) => Object.assign(new Error(message), { code: 'IMAGE_REFERENCE_FORMAT' })

type Decoder = { sharp: unknown; ffmpeg: string | null | undefined }

export function referenceFormatOf(buf: Buffer): ReferenceFormat | undefined {
  const type = mimeOf(buf).split('/')[1]
  if (isReferenceFormat(type)) return type
  if (buf.length >= 26 && buf[0] === 0x42 && buf[1] === 0x4d) return 'bmp'
  if (buf.length >= 8 && [0x49492a00, 0x4d4d002a].includes(buf.readUInt32BE(0))) return 'tiff'
}

async function staticPng(
  input: Buffer,
  format: ConvertibleFormat,
  { sharp, ffmpeg }: Decoder,
): Promise<Buffer | null> {
  const { width, height } = imageSize(input)
  if (!input.length || input.length > limits.bytes || width * height > limits.pixels) return null
  if (typeof sharp === 'function') {
    try {
      const out = await sharp(input, { pages: 1, limitInputPixels: limits.pixels })
        .timeout({ seconds: limits.timeoutMs / 1000 })
        .rotate()
        .resize({ width: limits.side, height: limits.side, fit: 'inside', withoutEnlargement: true })
        .png()
        .toBuffer()
      if (Buffer.isBuffer(out) && out.length <= limits.bytes && mimeOf(out) === 'image/png')
        return out
    } catch {
      // The bundled Sharp build may not support the source format; try FFmpeg next.
    }
  }
  if (!ffmpeg) return null

  return new Promise<Buffer | null>((resolve) => {
    let proc: ReturnType<typeof spawn>
    try {
      proc = spawn(
        ffmpeg,
        [
          '-hide_banner', '-loglevel', 'error', '-nostdin', '-protocol_whitelist', 'pipe',
          '-f', DEMUXERS[format],
          // TIFF cannot reliably delimit an image on a non-seekable pipe.
          ...(format === 'tiff' ? ['-frame_size', String(input.length)] : []),
          '-max_pixels', String(limits.pixels), '-threads', '1', '-i', 'pipe:0',
          '-vf', `scale=w='min(iw,${limits.side})':h='min(ih,${limits.side})':force_original_aspect_ratio=decrease`,
          '-frames:v', '1', '-c:v', 'png', '-threads', '1', '-f', 'image2pipe', 'pipe:1',
        ],
        { windowsHide: true },
      )
    } catch {
      return resolve(null)
    }
    const chunks: Buffer[] = []
    let total = 0
    let settled = false
    const finish = (value: Buffer | null, kill = false) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      if (kill) {
        try {
          proc.kill('SIGKILL')
        } catch {
          // The decoder may have already exited.
        }
      }
      resolve(value)
    }
    const timer = setTimeout(() => finish(null, true), limits.timeoutMs)
    proc.stdout.on('data', (chunk: Buffer) => {
      if (settled) return
      total += chunk.length
      if (total > limits.bytes) return finish(null, true)
      chunks.push(chunk)
    })
    proc.stderr.resume()
    proc.stdin.on('error', (cause) => {
      if ((cause as NodeJS.ErrnoException).code !== 'EPIPE') finish(null, true)
    })
    proc.on('error', () => finish(null))
    proc.on('close', (code) => {
      if (settled) return
      const out = code === 0 ? Buffer.concat(chunks, total) : null
      finish(out && mimeOf(out) === 'image/png' ? out : null)
    })
    proc.stdin.end(input)
  })
}

type ReferenceSettings = { referenceFormats?: unknown; convertReferencesToPng?: boolean }

/** Process outbound references only; keep incoming media, previews and GIF output unchanged. */
export async function prepareImageReferences(
  refs: Buffer[],
  config: ReferenceSettings,
  ffmpegPath = '',
): Promise<Buffer[]> {
  if (!refs.length) return refs
  const formats = normalizeReferenceFormats(config.referenceFormats)
  const toPng = config.convertReferencesToPng === true
  let decoder: Decoder
  const result: Buffer[] = []
  for (const [index, input] of refs.entries()) {
    const type = referenceFormatOf(input)
    if (!type) throw error(`参考图 ${index + 1} 不是可识别的图片格式`)
    if (formats.includes(type)) {
      result.push(input)
    } else if (toPng && type !== 'png') {
      if (!formats.includes('png'))
        throw error('已开启参考图转 PNG，但允许格式未包含 PNG；请勾选 PNG 或关闭转换')
      decoder ??= { sharp: await findSharp(), ffmpeg: findFfmpeg(ffmpegPath) }
      if (typeof decoder.sharp !== 'function' && !decoder.ffmpeg)
        throw error('参考图转 PNG 需要运行 AuraBot 的电脑上有 Sharp 或 FFmpeg；也可以先手动转成 PNG')
      const out = await staticPng(input, type, decoder)
      if (!out)
        throw error(`参考图 ${index + 1}（${REFERENCE_FORMATS[type]}）无法转换为 PNG，或超出转换限制；请换一张静态 PNG`)
      result.push(out)
    } else {
      throw error(`参考图 ${index + 1} 的格式 ${REFERENCE_FORMATS[type]} 不在允许列表（${formats.map((f) => REFERENCE_FORMATS[f]).join('、')}）；可以换图、调整允许格式或开启转 PNG`)
    }
  }
  return result
}
