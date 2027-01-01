import type { SendOptions } from '../../../../src/types/adapter/bot.ts'
import { cleanOutboundSegments, capOutboundSegments, stripAcpLeak } from '../../../../src/chat/reply/index.ts'
import { activeCapture, failStore } from '../context/context.ts'
import { renderInlineTags } from '../../../../src/chat/reply/format/inline-html.ts'
import { roomOf } from '../../../../src/core/bot/room.ts'
import { confirmedActions, messageIds, partialIds, sentIds as receiptIds } from '../../../../src/core/bot/receipts.ts'
import { captureSentContent, withSendTarget } from '../../../../src/core/bot/send-events.ts'
import { voiceReasons } from '../../../../src/core/bot/voice-feedback.ts'
import { DeliveryError, isDefiniteFailure } from '../../../../src/core/bot/delivery.ts'

type SendSegmentsOptions = Record<string, any>

export function createTransport({
  botOf, outputScope, deps, hooks, isDisposed, log, groupChatAllowed, wantsOutbound,
  passOutbound, getConfig, cleaningFor, settleOutbound, pnow, sentIds, bump, noteProactive,
  outbox,
}) {
  function targetOf(chatId) {
    const room = roomOf(chatId)
    return room ? { kind: room.kind, id: room.id } : null
  }

  const text = (content) => ({ type: 'text', attrs: { content: String(content ?? '') } })
  const partText = (part) => String(part?.attrs?.content ?? '')
  const textOf = (parts) =>
    parts
      .filter((part) => part.type === 'text')
      .map(partText)
      .join('')

  function transmit(tgt, message, selfId: string | undefined, options: SendOptions) {
    const bot = botOf()
    if (!bot)
      throw Object.assign(new Error('机器人不在线'), {
        code: 'AURABOT_DELIVERY',
        outcome: 'rejected',
      })
    const turnSignal = outputScope?.getStore()?.replyToken?.delivery?.signal
    const signal =
      turnSignal && deps.signal
        ? AbortSignal.any([turnSignal, deps.signal])
        : turnSignal || deps.signal
    signal?.throwIfAborted()
    options = { ...options, signal }
    const target = { platform: bot.platform, botId: bot.id, type: tgt.kind, id: tgt.id }
    const send = () => {
      if (selfId && (botOf() !== bot || bot.selfId !== selfId || bot.status !== 'online'))
        throw Object.assign(new Error('原发送账号已离线或切换'), {
          code: 'AURABOT_DELIVERY', outcome: 'rejected', transport: true,
        })
      return withSendTarget(bot, target, () => tgt.kind === 'private'
        ? bot.sendPrivateMessage(tgt.id, message, options)
        : bot.sendMessage(tgt.id, message, options))
    }
    return hooks?.transmit ? hooks.transmit(send) : send()
  }

  function confirmReply(chatId, scope) {
    const token = scope?.chatId === chatId && scope.incomingReply && scope.replyToken
    // 中间回复、分条、部分送达都共享原轮次的 sent 标记。
    if (!token || token.sent) return
    token.sent = true
    if (token.sceneMode !== 'interject' || !deps.groupInterjects) return
    const now = Date.now()
    const times = (deps.groupInterjects.get(chatId) || []).filter(at => now - at < 3600_000)
    deps.groupInterjects.set(chatId, [...times, now])
  }

  function recordDeliveryTypes(chatId, message, queued = false) {
    const scope = outputScope.getStore()
    if (scope?.chatId !== chatId) return
    const types = queued ? scope.queuedTypes : scope.sentTypes
    for (const segment of message) types?.add(segment.type)
  }

  function reportDelivery(chatId, result, scope, isCurrent) {
    if (!scope || !hooks?.delivery || isDisposed() || result?.queued) return
    try {
      for (const id of receiptIds(result)) {
        if (isCurrent && !isCurrent()) break
        hooks.delivery(chatId, id, scope)
      }
    } catch (error) {
      log.debug?.('发送回执通知失败')
    }
  }

  function stripAcpSegments(message) {
    const out = []
    for (const part of message) {
      if (part.type !== 'text') {
        out.push(part)
        continue
      }
      const value = stripAcpLeak(partText(part))
      if (value) out.push(text(value))
    }
    return out
  }

  async function sendSegments(chatId, message, note, opts: SendSegmentsOptions = {}) {
    const {
      force = false,
      isCurrent = null,
      throwOnError = false,
      timeoutMs,
      quiet = false,
      queueKind = 'reply',
      queueTtlMs,
      sensitive = false,
    } = opts
    if (isDisposed()) return null
    const selfId = botOf()?.selfId
    const scope = outputScope.getStore()
    const replyCurrent = () =>
      scope?.chatId !== chatId ||
      !scope.incomingReply ||
      (!scope.replyToken?.superseded && groupChatAllowed(chatId))
    if (!replyCurrent()) return null
    let verdict = opts.outboundVerdict || null
    if (wantsOutbound(opts)) {
      verdict = passOutbound({
        chatId,
        note,
        sourceModule: opts.sourceModule,
        enginePolicy: opts.enginePolicy,
        cause: opts.cause,
        itemId: opts.itemId,
        kind: 'segments',
      })
      if (verdict.action === 'deny') {
        log.info(
          `出站被策略拦下（${verdict.reason || 'deny'}）→ ${chatId}：${opts.sourceModule || opts.enginePolicy || ''} [${note || ''}]`,
        )
        return null
      }
      opts = {
        ...opts,
        sourceModule: undefined,
        enginePolicy: undefined,
        cause: undefined,
        itemId: undefined,
      }
    }
    const cfg = getConfig()
    const tgt = targetOf(chatId)
    if (!tgt) return settleOutboundFailed(verdict)
    const cleaning = cleaningFor(chatId)
    const attempted = !sensitive && scope?.bubbles ? textOf(message) : ''
    message = cleanOutboundSegments(message, cleaning)
    if (!message.length) return settleOutboundFailed(verdict)
    if (!sensitive && hooks?.send) {
      try {
        const next = await hooks.send(message, { chatId, note, force })
        if (next === null) {
          log.info(`扩展模块拦下了 → ${chatId}：${note}`)
          return settleOutboundFailed(verdict)
        }
        if (Array.isArray(next)) message = next
      } catch (error) {
        log.warn('扩展模块改写发送内容出错：', sensitive ? '敏感命令回执' : error.message)
      }
    }

    message = cleanOutboundSegments(message, cleaning)

    if (cfg.chat?.acpSanitize?.enabled !== false) {
      message = stripAcpSegments(message)
      if (!message.length) return settleOutboundFailed(verdict)
    }
    message = message.map(part => {
      if (part.type !== 'text') return part
      const content = renderInlineTags(partText(part))
      return content === partText(part) ? part : text(content)
    })
    const capped = capOutboundSegments(message)
    if (capped.trimmed) {
      const kept = capped.message
        .filter((part) => part.type === 'text')
        .reduce((n, part) => n + partText(part).length, 0)
      log.warn(`出站正文超长，已截断 → ${chatId}：${capped.total} 字 → ${kept} 字`)
      message = capped.message
    }
    if (!message.length || isDisposed() || !replyCurrent() || (isCurrent && !isCurrent()))
      return settleOutboundFailed(verdict)
    const cap = activeCapture()
    if (cap) {
      cap.push({ chatId, note, message })
      recordDeliveryTypes(chatId, message)
      if (outputScope.getStore()?.chatId === chatId) outputScope.getStore().sent++
      settleOutbound(verdict, 'sent')
      return { message_id: 'sim-' + cap.length, simulated: true }
    }
    if (!force && !cfg.enabled) {
      log.info(`总开关关着，没发 → ${chatId}：${note}`)
      return settleOutboundFailed(verdict)
    }
    const deliveryScope =
      !sensitive ? hooks?.deliveryScope?.(chatId, pnow(), selfId) : null
    const reply = scope?.chatId === chatId && scope.incomingReply ? scope.replyToken : undefined
    const messageId = !opts.proactive && reply?.messageId && !reply.revoked?.has(reply.messageId)
      ? reply.messageId : undefined
    try {
      if (reply) reply.sending = true
      const { result: r, elements, review, voiceReason } = await captureSentContent<any>(botOf(), tgt.id, () =>
        transmit(tgt, message, selfId, {
          timeoutMs,
          sourceUserId: opts.sourceUserId,
          ...(messageId && { messageId }),
          ...(scope?.chatId === chatId && scope.replyToken?.replyTo && { replyTo: scope.replyToken.replyTo }),
        }),
      ).finally(() => {
        if (reply) reply.sending = false
      })
      if (review && scope?.chatId === chatId) scope.review ??= review
      const ids = receiptIds(r)
      if (!ids.length) {
        const actions = confirmedActions(r)
        if (actions.length && message.every(part => actions.includes(part.type))) {
          recordDeliveryTypes(chatId, message)
          settleOutbound(verdict, 'sent')
          return ids
        }
        if (review || r?.cancelled || r?.skipped || r?.simulated || r?.queued)
          return settleOutboundFailed(verdict)
        throw new DeliveryError('未取得有效消息编号，无法确认送达，请先核对聊天记录', 'unknown')
      }
      confirmReply(chatId, scope)
      message = elements ?? message
      // 语音渲染发生在发送前审查之后。收到编号只说明消息发出，类型要看实际元素。
      opts.onVoiceReceipt?.(message.some(part => part.type === 'voice'), voiceReason)
      if (voiceReason && !opts.onVoiceReceipt && scope?.chatId === chatId && !review) {
        scope.voiceNotice = voiceReasons[voiceReason] + '，已改发文字'
        scope.textChanged = true
      }
      let rendered = ''
      if (scope?.chatId === chatId && !sensitive && scope.bubbles) {
        if (attempted !== textOf(message)) scope.textChanged = true
        rendered = message
          .map((part) => {
            if (part.type === 'text') return partText(part)
            if (part.type === 'voice') return opts.spoken || '[语音]'
            if (part.type === 'image') return '[图片]'
            if (part.type === 'video') return '[视频]'
            if (part.type === 'file') return '[文件]'
            if (part.type === 'face' || part.type === 'sticker') return '[表情]'
            if (part.type === 'forward') return '[合并转发]'
            if (part.type === 'at') return '@' + (part.attrs?.name || part.attrs?.id || '')
            return ''
          })
          .join('')
          .trim()
        if (rendered) scope.bubbles.push(rendered)
      }
      if (scope?.chatId === chatId && tgt.kind === 'private')
        scope.directChannelId ??= messageIds(ids)[0]?.channelId
      for (const sentId of ids) {
        if (scope?.chatId === chatId) {
          scope.messageIds?.push(String(sentId))
          const answered = scope.replyToken?.answeredIds
          if (answered && rendered) {
            answered.add(String(sentId))
            if (answered.size > 128) answered.delete(answered.values().next().value!)
          }
          if (rendered) scope.receipts?.push({ mid: String(sentId), text: rendered })
        }
        bump('sent')
        sentIds.add(String(sentId))
        if (sentIds.size > 500) sentIds.delete(sentIds.values().next().value)
      }
      if (message.some((part) => part.type === 'voice')) bump('voice')
      if (message.some((part) => part.type === 'image')) bump('images')
      if (message.some((part) => part.type === 'video')) bump('videos')
      recordDeliveryTypes(chatId, message)
      if (scope?.chatId === chatId) scope.sent += ids.length
      settleOutbound(verdict, 'sent')
      if (opts.proactive) {
        try {
          await noteProactive(chatId, message, { ...opts, messageIds: ids })
        } catch {
          log.warn('消息已发送，记录主动发言失败')
        }
      }
      reportDelivery(chatId, ids, deliveryScope, isCurrent)
      return ids
    } catch (error) {
      if (scope?.chatId === chatId && !isDefiniteFailure(error)) scope.uncertain = true
      const partial = partialIds(error)
      for (const id of partial) {
        bump('sent')
        sentIds.add(id)
        if (sentIds.size > 500) sentIds.delete(sentIds.values().next().value)
        if (scope?.chatId === chatId) scope.messageIds?.push(id)
      }
      if (partial.length) {
        if (scope?.chatId === chatId) {
          scope.sent += partial.length
          scope.partialCount = (scope.partialCount || 0) + partial.length
          confirmReply(chatId, scope)
        }
        reportDelivery(chatId, partial, deliveryScope, isCurrent)
      }
      if (isDisposed() || !replyCurrent()) return settleOutboundFailed(verdict)
      if (
        !scope?.replyToken?.replyTo &&
        opts.queue !== false &&
        !sensitive &&
        selfId &&
        outbox &&
        isDefiniteFailure(error)
      ) {
        const q = outbox.add({
          selfId,
          message,
          chatId,
          note,
          kind: queueKind,
          ttlMs: queueTtlMs,
          deliveryScope,
          proactive: opts.proactive ? String(opts.proactiveCause || 'proactive') : '',
          // 补发仍需复核群聊模式，包括没有来源消息的戳一戳等事件。
          incomingReply: scope?.chatId === chatId && Boolean(scope.incomingReply),
          messageId,
          replySenders:
            scope?.chatId === chatId && scope.replyToken?.replySenders
              ? [...scope.replyToken.replySenders]
              : undefined,
        })
        if (q.ok) {
          log.warn(`发到 ${chatId} 时网关还没就绪，已排队补发：${note || error.message}`)
          recordDeliveryTypes(chatId, message, true)
          return { queued: true, queuedId: q.id }
        }
        log.warn(`发到 ${chatId} 失败，且无法入队（${q.message}）：`, error.message)
      }
      bump('errors')
      const detail = sensitive ? '敏感命令回执发送失败' : error.message
      log.warn(`发到 ${chatId} 失败：`, detail)
      settleOutbound(verdict, isDefiniteFailure(error) ? 'failed' : 'uncertain')
      if (throwOnError) throw error
      if (!quiet) failStore.getStore()?.push(detail)
      return null
    }
  }

  function settleOutboundFailed(verdict) {
    settleOutbound(verdict, 'failed')
    return null
  }

  const quote = (chatId, replyId) =>
    replyId && botOf()?.supports('quote', roomOf(chatId)?.kind) !== false
      ? [{ type: 'quote', attrs: { id: String(replyId) } }]
      : []

  return {
    settleOutboundFailed, text, partText, sendSegments, quote, targetOf, transmit,
    recordDeliveryTypes, reportDelivery, stripAcpSegments,
  }
}
