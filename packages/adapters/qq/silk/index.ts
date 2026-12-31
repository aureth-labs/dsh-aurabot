import { Worker } from 'node:worker_threads'
import { randomUUID, createHash } from 'node:crypto'
import { mkdir, readFile, stat, rename, rm, writeFile } from 'node:fs/promises'
import { isAbsolute, join } from 'node:path'
import { getDuration, getWavFileInfo, isSilk, isWav } from 'silk-wasm'
import { fileLimitBytes } from '../../../../src/core/message/media/limits.ts'
import type { PluginContext } from '../../../../src/types/plugin/ctx.ts'
import type { SilkAudioResult, SilkCodec } from './types.ts'
import { VoicePreparationError } from '../../../../src/core/bot/voice-feedback.ts'

const codecs = new WeakMap<PluginContext, SilkCodec>()

export function runCodec(
  operation: 'encode' | 'decode',
  audio: ArrayBufferView | ArrayBuffer,
  rate: number,
  signal: AbortSignal,
) {
  signal.throwIfAborted()
  return new Promise<SilkAudioResult>((resolve, reject) => {
    const bytes = ArrayBuffer.isView(audio)
      ? new Uint8Array(audio.buffer, audio.byteOffset, audio.byteLength)
      : new Uint8Array(audio)
    const worker = new Worker(new URL('./codec.mjs', import.meta.url), {
      workerData: { operation, audio: bytes, rate },
      execArgv: [],
    })
    const abort = () => {
      reject(signal.reason)
      void worker.terminate()
    }
    signal.addEventListener('abort', abort, { once: true })
    worker.once('message', resolve)
    worker.once('error', reject)
    worker.once('exit', () => {
      signal.removeEventListener('abort', abort)
      reject(Error('SILK 编解码已中断'))
    })
  })
}

function nativeWav(audio: Buffer) {
  if (!isWav(audio)) return false
  const { fmt } = getWavFileInfo(audio)
  return (
    fmt.formatCode === 1 &&
    fmt.numberOfChannels === 1 &&
    fmt.bitsPerSample === 16 &&
    [8000, 12000, 16000, 24000, 32000, 44100, 48000].includes(fmt.sampleRate)
  )
}

function silkFrames(audio: Buffer) {
  const qq = audio[0] === 2
  const start = qq ? 10 : 9
  if (audio.toString('ascii', qq ? 1 : 0, start) !== '#!SILK_V3') return
  // 标准 SILK 文件可能带结束标记。QQ 要求开头有 0x02 且去掉结束标记。
  let offset = start
  let end = audio.length
  while (offset + 2 <= end) {
    const size = audio.readUInt16LE(offset)
    if (size === 0xffff && offset + 2 === end) {
      end = offset
      break
    }
    if (!size) throw Error('SILK 帧长度无效')
    offset += 2 + size
  }
  if (offset === start || offset !== end) throw Error('SILK 帧不完整')
  if (qq) return end === audio.length ? audio : audio.subarray(0, end)
  return Buffer.concat([Buffer.from([2]), audio.subarray(0, end)])
}

async function encodeVoice(
  audio: Buffer,
  file: string,
  ffmpeg: PluginContext['ffmpeg'],
  signal: AbortSignal,
) {
  let pcm: Uint8Array = audio
  let rate = 0
  if (!nativeWav(audio)) {
    if (!ffmpeg) throw new VoicePreparationError('ffmpeg', '转换此音频需要启用 FFmpeg 服务')
    try {
      pcm = (await ffmpeg.run([
        '-nostdin', '-v', 'error',
        '-protocol_whitelist', 'file',
        '-format_whitelist', 'wav,mp3,mov,ogg,flac,matroska,webm,aac,amr',
        '-i', file,
        '-map', '0:a:0',
        '-ac', '1', '-ar', '24000', '-f', 's16le', 'pipe:1',
      ], { signal })).stdout
    } catch (error) {
      if (error.code === 'FFMPEG_NOT_FOUND' || error.code === 'ENOENT')
        throw new VoicePreparationError('ffmpegMissing', '未找到 FFmpeg，请安装或指定程序路径')
      throw error
    }
    rate = 24000
  }
  const { data, duration } = await runCodec('encode', pcm, rate, signal)
  if (!duration || data.length <= 10) throw Error('音频没有可编码的语音帧')
  return data
}

// 面板自检使用发送时相同的编码器，额外解码一次验证，既不写入发送缓存也不联系 QQ。
export async function testQQVoice(file: string, ffmpeg: PluginContext['ffmpeg'], signal: AbortSignal) {
  const audio = await readFile(file, { signal })
  const silk = silkFrames(audio) ?? await encodeVoice(audio, file, ffmpeg, signal)
  const { duration, data } = await runCodec('decode', silk, 24000, signal)
  if (!duration || !data.length) throw Error('SILK 解码没有得到音频')
  return duration
}

export function silkCodec(ctx: PluginContext): SilkCodec {
  const existing = codecs.get(ctx)
  if (existing) return existing

  async function convert(file: string) {
    if (!isAbsolute(file)) throw Error('Silk 需要本地文件的绝对路径')
    const info = await stat(file)
    if (!info.isFile() || !info.size || info.size > fileLimitBytes(ctx.root.config))
      throw Error('音频为空、过大或不是普通文件')
    const audio = await ctx.scope.run((signal) => readFile(file, { signal }))
    const silk = silkFrames(audio)
    if (silk === audio) return file
    const dir = ctx.tempDir('silk-encoded')
    await mkdir(dir, { recursive: true })
    const output = join(dir, createHash('sha256').update(audio).digest('hex') + '.silk')
    try {
      if ((await stat(output)).size > 10) return output
    } catch (e) {
      if (e.code !== 'ENOENT') throw e
    }
    const encoded = silk ?? await ctx.scope.run((signal) => encodeVoice(audio, file, ctx.ffmpeg, signal))
    const tmp = output + '.' + randomUUID()
    try {
      await ctx.scope.run((signal) => writeFile(tmp, encoded, { flag: 'wx', signal }))
      await rename(tmp, output)
    } finally {
      await rm(tmp, { force: true })
    }
    return output
  }
  let queue = Promise.resolve()
  function enqueue<T>(work: () => Promise<T>) {
    const next = queue.then(work)
    queue = next.then(
      () => {},
      () => {},
    )
    return next
  }
  const silk: SilkCodec = {
    encode: (input, rate) =>
      enqueue(() => ctx.scope.run((signal) => runCodec('encode', input, rate, signal))),
    decode: (input, rate) =>
      enqueue(() => ctx.scope.run((signal) => runCodec('decode', input, rate, signal))),
    getDuration,
    getWavFileInfo,
    isSilk,
    isWav,
    transfer: (file) => enqueue(() => convert(file)),
  }
  codecs.set(ctx, silk)
  return silk
}
