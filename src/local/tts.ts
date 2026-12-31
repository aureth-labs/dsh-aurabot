import { open, stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { audioFormat } from '../core/message/media/audio-input.ts'
import { fileLimitBytes } from '../core/message/media/limits.ts'

export class ScriptVoiceError extends Error {
  readonly voiceReason: 'script' | 'scriptFile' | 'scriptAudio'
  constructor(voiceReason: ScriptVoiceError['voiceReason'], message: string) {
    super(message)
    this.voiceReason = voiceReason
  }
}

// 文件名可能是 .wav，但 HTTP 服务实际返回了错误页。日常发送只检查文件头，
// 解码和转码交给对应的适配器，避免每次合成都做两遍。
export async function checkScriptVoice(value: unknown, config: Parameters<typeof fileLimitBytes>[0]) {
  if (typeof value !== 'string' || !value.trim())
    throw new ScriptVoiceError('scriptFile', 'tts.mjs 需返回音频文件路径或包含 file 的对象')
  try {
    const file = /^file:\/\//i.test(value) ? fileURLToPath(value) : resolve(value)
    const info = await stat(file)
    if (!info.isFile()) throw new ScriptVoiceError('scriptFile', 'tts.mjs 返回的路径没有指向文件')
    if (!info.size) throw new ScriptVoiceError('scriptAudio', 'tts.mjs 返回了空音频')
    if (info.size > fileLimitBytes(config))
      throw new ScriptVoiceError('scriptAudio', 'tts.mjs 返回的音频超过文件大小上限')
    const handle = await open(file, 'r')
    try {
      const header = Buffer.alloc(64)
      const { bytesRead } = await handle.read(header)
      const format = audioFormat(header.subarray(0, bytesRead), 'unknown')
      if (format === 'unknown')
        throw new ScriptVoiceError('scriptAudio', 'tts.mjs 返回的文件无法识别为音频，请检查接口是否返回了错误页面或 JSON')
      if (info.size <= (format === 'wav' ? 44 : 10))
        throw new ScriptVoiceError('scriptAudio', 'tts.mjs 返回的音频过短或不完整')
      return file
    } finally {
      await handle.close()
    }
  } catch (error) {
    if (error instanceof ScriptVoiceError) throw error
    throw new ScriptVoiceError('scriptFile', 'tts.mjs 返回的文件不存在或无法读取，请确认脚本已写完文件')
  }
}
