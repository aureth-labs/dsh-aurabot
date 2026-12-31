import { DeliveryError } from './delivery.ts'

// 这些短句会到达聊天、实时消息和下一轮模型输入。不要拼接供应商响应、路径或聊天正文。
export const voiceReasons = {
  unavailable: '当前会话没有可用的语音服务',
  unsupported: '当前平台不支持发语音',
  empty: '没有可朗读的文字',
  synthesis: '语音合成失败',
  script: '本地语音脚本执行失败',
  scriptFile: '本地语音脚本没有返回可读的音频文件',
  scriptAudio: '本地语音脚本返回的音频无效',
  ffmpeg: '语音转码需要启用 FFmpeg',
  ffmpegMissing: '语音转码找不到 FFmpeg 程序',
  convert: '语音转码失败',
  upload: '语音上传失败',
  rejected: '语音发送失败',
} as const
export type VoiceReason = keyof typeof voiceReasons

export function synthesisFailure(error: unknown): VoiceReason {
  const stage = (error as { voiceReason?: unknown })?.voiceReason
  return stage === 'script' || stage === 'scriptFile' || stage === 'scriptAudio' ? stage : 'synthesis'
}

export function voiceFallbackText(text: string, reason: VoiceReason = 'synthesis') {
  return text + '\n（' + voiceReasons[reason] + '，已改发文字）'
}

// 准备文件、转码和只上传不发送的请求都发生在平台消息提交之前。
export class VoicePreparationError extends DeliveryError {
  readonly voiceReason: VoiceReason
  constructor(reason: 'ffmpeg' | 'ffmpegMissing' | 'convert' | 'upload', message: string) {
    super(message, 'rejected')
    this.voiceReason = reason
  }
}

export function voiceRejection(error: { voiceReason?: string; message?: string }): VoiceReason {
  // 适配器可以单独打包，按稳定字段识别阶段。
  const stage = error.voiceReason
  if (stage === 'ffmpeg' || stage === 'ffmpegMissing' || stage === 'convert' || stage === 'upload') return stage
  if (/NotRainMeow\.Media\.(?:Probe|DecodeSilk)/i.test(error.message)) return 'convert'
  if (/highway|upload/i.test(error.message)) return 'upload'
  return 'rejected'
}
