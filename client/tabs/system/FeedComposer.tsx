import React, { useEffect, useRef, useState } from '../../core/ui/react.ts'
import { ChatBar } from '../../openaffectui/ui/ChatComposer'
import { FoldSend } from '../../react-bits/FoldSend'
import { IconButton } from '../../affectui/IconButton.tsx'
import { Button } from '../../openaffectui/ui/Button.tsx'
import { post } from '../../core/api/api.ts'
import { upload } from '../overview/CompanionMedia.tsx'
import { roomType, type FeedBot, type FeedRoom } from './feed-model.ts'
import type { FeedMessage } from '../../../src/types/core/feed-message.ts'

export function FeedComposer({ bot, room, compact, epoch, onSent, quote, clearQuote }: {
  bot: FeedBot; room: FeedRoom; compact: boolean; epoch: string; onSent: () => void
  quote: FeedMessage | null; clearQuote: (seq: number) => void
}) {
  const [text, setText] = useState('')
  const [files, setFiles] = useState([] as File[])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const field = useRef(null)
  const picker = useRef(null)
  const active = useRef(false)
  const pending = useRef(false)
  const sequence = useRef(0)
  const unavailable = !bot.online ? '机器人已离线' : room.unresolvedGuild ? '无法确定所属服务器，请选择对应的会话' : ''
  const label = roomType[room.type] + '消息'
  const prompt = compact ? '输入' + label : '以' + bot.name + '的身份发到「' + room.name + '」'
  const disabled = busy || !!unavailable
  useEffect(() => {
    if (quote && !disabled) field.current?.focus()
  }, [quote, disabled])
  useEffect(() => {
    active.current = true
    return () => { active.current = false }
  }, [])
  const ready = text.trim() || files.length
  async function send() {
    if (pending.current || disabled || !ready) return
    pending.current = true
    sequence.current++
    setBusy(true)
    setError('')
    try {
      const data = await Promise.all(files.map(upload))
      if (!active.current) return
      const result = await post('/panel/messages/send',
        { epoch, seq: room.last.seq, room: room.id, type: room.type, guildId: room.guildId || '',
          text, files: data, quoteSeq: quote?.seq }, AbortSignal.timeout(65000))
      if (!active.current) return
      if (!result?.ok) return setError(result?.message || '发送失败，请核对会话记录')
      setText('')
      setFiles([])
      if (quote) clearQuote(quote.seq)
      onSent()
      requestAnimationFrame(() => field.current?.focus())
    } catch {
      if (active.current) setError('附件读取或发送失败，请检查后重试')
    } finally {
      pending.current = false
      if (active.current) setBusy(false)
    }
  }
  function add(incoming: File[]) {
    const next = [...files, ...incoming]
    if (next.length > 5 || next.reduce((total, file) => total + file.size, 0) > 5242880)
      return setError('每次最多 5 个附件，合计不超过 5 MB')
    setFiles(next)
    setError('')
  }
  return <div className="feed-compose" onPaste={e => {
    if (disabled || !e.clipboardData.files.length) return
    e.preventDefault()
    add(Array.from(e.clipboardData.files))
  }}>
    {error && <small role="alert">{error}</small>}
    {quote && <div className="feed-reply" role="group" aria-label="正在引用">
      <span title={quote.text}><b>{quote.outgoing ? bot.name : quote.sender}</b> {quote.text}</span>
      <Button variant="plain" type="button" aria-label="取消引用" disabled={busy}
        onClick={() => clearQuote(quote.seq)}>×</Button>
    </div>}
    {!!files.length && <div className="companion-files">{files.map((f, i) =>
      <Button variant="plain" type="button" key={i} disabled={busy} aria-label={'移除附件 ' + f.name}
        onClick={() => setFiles(files.filter((_, n) => n !== i))}>{f.name} ×</Button>)}</div>}
    <ChatBar label={label} field={field} value={text} onValue={v => { setError(''); setText(v) }}
      disabled={disabled} placeholder={unavailable || prompt}
      onSend={() => { void send() }} leading={
        <IconButton data-glide label="添加附件" disabled={disabled} onClick={() => picker.current.click()}
          icon={<svg viewBox="0 0 24 24" width="21" height="21" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><path d="M12 3v18M3 12h18" /></svg>} />}>
      <input hidden ref={picker} type="file" multiple onChange={e => {
        add(Array.from(e.currentTarget.files))
        e.currentTarget.value = ''
      }} />
      <FoldSend sequence={sequence.current} pending={busy} disabled={disabled || !ready} />
    </ChatBar>
  </div>
}
