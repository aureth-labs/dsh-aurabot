import { acknowledged, sendToTarget } from '../../../src/core/bot/send-events.ts'
import { h } from '../../../src/core/message/element/element.ts'
import { isHostOwner } from '../../../src/core/runtime/host-owner.ts'
import type { FeedMessage } from '../../../src/types/core/feed-message.ts'
import type { createHttp } from '../http.ts'
import type { ResolveBot } from './feed-media.ts'
import { clean, preview } from './feed-preview.ts'

const limit = 5 * 1024 * 1024
const mediaCapabilities = [
  ['quote', '引用回复'], ['image', '图片'], ['voice', '语音'], ['video', '视频'], ['file', '文件'],
] as const

export function composeFeedMessage(text: unknown, files: unknown) {
  if (typeof text !== 'string' || text.length > 8000 || !Array.isArray(files) || files.length > 5)
    throw Error('消息过长或附件过多')
  const elements = text.trim() ? [h.text(text)] : []
  let size = 0
  for (const file of files) {
    if (!file || typeof file.name !== 'string' || typeof file.data !== 'string') throw Error('附件格式不正确')
    const name = file.name.trim()
    if (!name || name.length > 255 || /[\/\\:\x00-\x1f]/.test(name) || /^\.+$/.test(name)) throw Error('附件名称无效')
    const prefix = /^data:([\w.+-]+\/[\w.+-]+)?;base64,/i.exec(file.data)
    if (!prefix) throw Error('请从本地选择附件')
    const data = file.data.slice(prefix[0].length)
    if (!data || data.length % 4 || /[^a-z0-9+/=]/i.test(data) || Buffer.from(data, 'base64').toString('base64') !== data)
      throw Error('附件内容无效')
    size += Buffer.byteLength(data, 'base64')
    if (size > limit) throw Error('附件合计不能超过 5 MB')
    const mime = prefix[1]?.toLowerCase() || 'application/octet-stream'
    const kind = /^image\/(png|jpeg|gif|webp|avif|bmp)$/.test(mime) ? 'image'
      : mime.startsWith('audio/') ? 'voice' : mime.startsWith('video/') ? 'video' : 'file'
    elements.push(h(kind, { url: 'data:' + mime + ';base64,' + data, name, mime }))
  }
  if (!elements.length) throw Error('请输入消息或添加附件')
  return elements
}

export interface FeedAddress {
  channelId: string
  guildId?: string
  replyTo?: string
  messageId?: string
}

export function registerFeedActions(http: ReturnType<typeof createHttp>, ctx,
  locate: (epoch: string, seq: number) => FeedMessage | undefined, resolve: ResolveBot,
  address: (row: FeedMessage) => FeedAddress | undefined) {
  const denied = res => {
    res.statusCode = 403
    return { ok: false, message: '仅 DSH 所有者可操作消息' }
  }
  function account(row: FeedMessage) {
    const bot = resolve(row.botId, row.platform)
    if (bot?.status === 'online' && bot.id === row.botId && bot.platform === row.platform && bot.selfId === row.selfId)
      return bot
  }

  http.route('/panel/messages/send', async (req, res) => {
    if (!isHostOwner(ctx, req)) return denied(res)
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST' }
    let body
    try {
      body = JSON.parse((await http.readRaw(req, 7 * 1024 * 1024)).toString('utf8'))
    } catch {
      return { ok: false, message: '请求无效或附件过大' }
    }
    const row = locate(body?.epoch, body?.seq)
    // Client fields are assertions, never routing instructions. Older group
    // composers only sent room, epoch and seq.
    const destination = row && address(row)
    if (!row || !destination || row.room !== body.room ||
        (body.type !== undefined && body.type !== row.type) ||
        (body.guildId !== undefined && body.guildId !== (destination.guildId || '')))
      return { ok: false, message: '会话已变更、过期或目标不明确，请刷新后重新选择' }
    const bot = account(row)
    if (!bot) return { ok: false, message: '机器人已离线或已切换账号' }
    let content: ReturnType<typeof composeFeedMessage>
    let replyTo = destination.replyTo
    try {
      content = composeFeedMessage(body.text, body.files ?? [])
      if (body.quoteSeq !== undefined) {
        // Accept a feed reference, never client-provided XML or a raw platform ID.
        const original = locate(body.epoch, body.quoteSeq)
        const source = original?.quotable && address(original)
        if (!source?.messageId || original.type !== row.type || original.room !== row.room || source.guildId !== destination.guildId ||
            original.platform !== row.platform || original.botId !== row.botId || original.selfId !== row.selfId)
          return { ok: false, message: '引用消息已过期或不属于当前会话，请重新选择或取消引用' }
        replyTo = source.messageId
        content.unshift(h.quote(replyTo))
      }
    } catch (error) {
      return { ok: false, message: error.message }
    }
    // Some adapters render unsupported elements as plain placeholders. Avoid
    // delivering a partial message while telling the operator it was sent.
    for (const [capability, label] of mediaCapabilities) {
      if (content.some(node => node.type === capability) && bot.supports?.(capability, row.type) === false)
        return { ok: false, message: '当前适配器在此会话不支持' + label + '，请移除后再发送' }
    }
    const target = { platform: row.platform, botId: row.botId, type: row.type, id: row.room } as const
    if (!isHostOwner(ctx, req)) return denied(res)
    try {
      const result = await sendToTarget(bot, target, content, {
        signal: AbortSignal.timeout(60000),
        ...(destination.guildId && { guildId: destination.guildId }),
        ...(replyTo && { replyTo }),
      })
      if (acknowledged(result)) return { ok: true }
    } catch {
      // The adapter may have delivered part of the message. Never retry here.
    }
    return { ok: false, message: '未确认发送成功，请先核对会话记录和适配器日志' }
  })

  http.route('/panel/messages/detail', async (req, res) => {
    if (!isHostOwner(ctx, req)) return denied(res)
    const { epoch, seq, index } = http.query(req)
    const row = locate(epoch, Number(seq))
    const part = row?.parts?.[Number(index)]
    const bot = row && account(row)
    if (!bot || !part || typeof part === 'string' || !part.id) return { ok: false }
    try {
      if (part.kind === 'quote') {
        const channel = address(row)?.channelId
        if (!channel) return { ok: false }
        const message = await bot.getMessage(channel, part.id)
        if (!message || message.channelId !== channel || message.id !== part.id ||
          message.channelType && message.channelType !== row.type) return { ok: false }
        if (!isHostOwner(ctx, req) || account(row) !== bot) return { ok: false }
        return { ok: true, name: clean(message.userName || message.userId),
          text: preview(message, row.platform).text.slice(0, 240) }
      }
      if (part.kind === 'at' && part.id !== 'all') {
        const user = await bot.getUser(part.id)
        if (user.id !== part.id || !isHostOwner(ctx, req) || account(row) !== bot) return { ok: false }
        return { ok: true, name: clean(user.nick || user.name || part.name) }
      }
    } catch {}
    return { ok: false }
  })
}
