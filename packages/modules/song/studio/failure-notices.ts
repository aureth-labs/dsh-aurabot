import { SongClipError } from '../audio/segment.ts'
import { SongDeliveryError, songFailureReason } from './vocal/audio.ts'

export function songChatFailure(error) {
  if (error instanceof SongDeliveryError) return '这次没有确认语音是否发出，先看看聊天记录吧。'
  if (error instanceof SongClipError) return '这个片段暂时唱不了，换一段试试吧。'
  if (/没有人声|都没有人声/.test(error?.message)) return '这段没找到人声，换一段试试吧。'
  if (/会员|版权限制|没搜到/.test(error?.message)) return '这个版本暂时唱不了，换个版本试试吧。'
  return '这次没唱成，稍后再试吧。'
}

export function createFailureNotices({ sendText, say, log }) {
  const failNoticed = new Map()
  const FAIL_NOTICE_GAP = 60_000

  function noticeFail(job, error, why) {
    const text = (line) =>
      job.destination ? job.destination.text(line) : sendText?.(job.chatId, line)
    const title = job.title || job.query
    const now = Date.now()
    for (const [id, item] of failNoticed)
      if (now - item.at >= FAIL_NOTICE_GAP) failNoticed.delete(id)
    const last = failNoticed.get(job.chatId)
    if (last && now - last.at < FAIL_NOTICE_GAP) {
      log.info(
        `翻唱失败提示刚发过（${Math.round((now - last.at) / 1000)} 秒前），这次不重复：「${title}」`,
      )
      return
    }
    failNoticed.set(job.chatId, { at: now, why })

    const personal = job.destination ? job.destination.target?.type === 'private' : String(job.chatId).startsWith('private:')
    const reason = personal ? songFailureReason(error) : songChatFailure(error)
    const plain = personal ? `「${title}」：${reason}` : reason
    if (!say || error instanceof SongClipError || error instanceof SongDeliveryError) {
      Promise.resolve().then(() => text(plain)).catch(() => {})
      return
    }
    Promise.resolve()
      .then(() =>
        say({
          destination: job.destination,
          chatId: job.chatId,
          title,
          query: job.query,
          why: reason,
          error: reason,
        }),
      )
      .catch((e) => {
        log.warn('翻唱失败提示没说出来，退回一句短的：', e?.message || e)
        Promise.resolve().then(() => text(plain)).catch(() => {})
      })
  }

  return { noticeFail, clearFailures: () => failNoticed.clear() }
}
