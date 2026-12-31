import { findFfmpeg } from '../../../../src/core/runtime/executable.ts'
import { fileOf, toImageBuffer } from '../../../../src/local/index.ts'
import { voiceReasons } from '../../../../src/core/bot/voice-feedback.ts'

export function registerLocalRoutes({ http, local, openFolder, getConfig, getFFmpeg }) {
  const { route, readBody } = http

  route('/local/status', async () => ({
    ok: true,
    dir: local.dir(),
    list: local.status(),
    ffmpeg: findFfmpeg(getConfig().local.ffmpegPath),
  }))
  route('/local/template', async (req) => {
    if (req.method !== 'POST') return { ok: false, message: '请使用生成模板按钮' }
    const slot = String((await readBody(req)).slot || '')
    if (!local.has(slot)) return { ok: false, message: '没有这一项' }
    return local.template(slot)
  })
  route('/local/delete', async (req) => {
    if (req.method !== 'POST') return { ok: false, message: '请使用删除按钮' }
    const { slot, digest, confirmed } = await readBody(req)
    if (!local.has(slot) || confirmed !== true || typeof digest !== 'string')
      return { ok: false, message: '请确认要删除的脚本' }
    return local.remove(slot, digest)
  })
  route('/local/open', async () => openFolder(local.dir()))
  route('/local/test', async (req) => {
    const body = await readBody(req)
    const slot = String(body.slot || '')
    try {
      if (slot === 'tts') {
        const file = fileOf(
          await local.call('tts', { text: '你好呀，我是大肥鱼，这是本地语音测试。' }),
        )
        if (body.qq !== true)
          return { ok: true, message: 'tts.mjs 已生成音频，尚未测试平台转码和发送' }
        try {
          const { testQQVoice } = await import('../../../adapters/qq/silk/index.ts')
          const duration = await testQQVoice(file, getFFmpeg(), AbortSignal.timeout(30000))
          return { ok: true, message: `tts.mjs 已生成音频，QQ 编解码通过（${(duration / 1000).toFixed(1)} 秒），未发送消息` }
        } catch (error) {
          const detail = error.voiceReason === 'ffmpeg' ? voiceReasons.ffmpeg
            : error.voiceReason === 'ffmpegMissing' ? '请在 FFmpeg 插件中安装或指定程序路径'
            : 'QQ 编解码失败，请检查音频是否损坏或格式不受支持'
          return { ok: false, message: 'tts.mjs 已生成文件，' + detail }
        }
      }
      if (slot === 'image') {
        const buf = await toImageBuffer(
          await local.call('image', {
            prompt: '一条胖乎乎的蓝色小鱼，可爱，插画',
            size: getConfig().imageGen.size || '1024x1024',
          }),
        )
        return {
          ok: true,
          message: `画好了（${Math.round(buf.length / 1024)} KB）`,
          image: buf.toString('base64'),
        }
      }
      return {
        ok: false,
        message: '这一项没法单独试：翻唱换声去 QQ 里点首歌，语音识别发条语音条试试',
      }
    } catch (error) {
      if (error.voiceReason === 'script')
        return { ok: false, message: 'tts.mjs 执行失败，请查看本地接口的脚本日志' }
      return { ok: false, message: '出错了：' + error.message }
    }
  })
}
