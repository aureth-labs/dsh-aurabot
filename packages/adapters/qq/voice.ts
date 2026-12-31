import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, isAbsolute } from 'node:path'
import { fileURLToPath } from 'node:url'
import { fileLimitBytes } from '../../../src/core/message/media/limits.ts'
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import { audioFormat } from '../../../src/core/message/media/audio-input.ts'
import { VoicePreparationError } from '../../../src/core/bot/voice-feedback.ts'

export type ReleaseFile = (remove: () => Promise<void>) => void

export async function prepareQQVoice(
  ctx: PluginContext,
  source: string,
  release: ReleaseFile,
): Promise<string> {
  const limit = fileLimitBytes(ctx.root.config)
  let file = source.startsWith('file:') ? fileURLToPath(source) : source
  if (isAbsolute(file)) {
    const info = await stat(file)
    if (!info.isFile() || !info.size || info.size > limit) throw Error('音频为空或超过文件大小上限')
  } else {
    let bytes: Buffer
    if (/^https?:\/\//i.test(source)) bytes = await ctx.media.download(source, limit)
    else {
      const prefix = /^(?:base64:\/\/|data:[^,;]+;base64,)/i.exec(source)
      if (!prefix) throw Error('语音需要本地绝对路径、音频数据或 HTTP 地址')
      if (source.length - prefix[0].length > Math.ceil(limit / 3) * 4)
        throw Error('语音超过文件大小上限')
      bytes = Buffer.from(source.slice(prefix[0].length), 'base64')
    }
    if (!bytes.length || bytes.length > limit) throw Error('音频为空或超过文件大小上限')
    file = ctx.tempDir(randomUUID() + '.' + audioFormat(bytes, 'audio'))
    await mkdir(dirname(file), { recursive: true })
    await writeFile(file, bytes, { flag: 'wx' })
    release(() => rm(file, { force: true, maxRetries: 3 }))
  }
  const { silkCodec } = await import('./silk/index.ts')
  try {
    return await silkCodec(ctx).transfer(file)
  } catch (error) {
    if (error instanceof VoicePreparationError) throw error
    throw new VoicePreparationError('convert', error.message)
  }
}

export async function qqVoiceData(ctx: PluginContext, source: string): Promise<string> {
  let cleanup: (() => Promise<void>) | undefined
  try {
    const result = await prepareQQVoice(ctx, source, (remove) => {
      cleanup = remove
    })
    return (await readFile(result)).toString('base64')
  } finally {
    await cleanup?.()
  }
}
