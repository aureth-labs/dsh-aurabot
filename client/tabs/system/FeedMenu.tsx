import React, { useRef } from '../../core/ui/react.ts'
import { API } from '../../core/api/api.ts'
import { copy } from '../../core/ui/format.ts'
import type { FeedMessage } from '../../../src/types/core/feed-message.ts'

async function copyMessage(m: FeedMessage, toast) {
  const image = m.parts?.length === 1 && m.parts[0]
  if (!image || typeof image === 'string' || image.kind !== 'image')
    return copy(m.text, toast, '已复制消息')
  try {
    const response = await fetch(API + '/panel/messages/media?id=' + encodeURIComponent(image.id))
    if (!response.ok) throw Error()
    const blob = await response.blob()
    if (blob.type === 'image/png' || (blob.type === 'image/gif' && ClipboardItem.supports?.(blob.type))) {
      await navigator.clipboard.write([new ClipboardItem({ [blob.type]: blob })])
      toast('已复制图片', 'ok')
    } else {
      // Most webviews only support PNG for image clipboard writes.
      const bitmap = await createImageBitmap(blob)
      const canvas = document.createElement('canvas')
      canvas.width = bitmap.width
      canvas.height = bitmap.height
      try { canvas.getContext('2d').drawImage(bitmap, 0, 0) } finally { bitmap.close() }
      const png = await new Promise<Blob>(resolve => canvas.toBlob(resolve))
      if (!png) throw Error()
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })])
      toast(blob.type === 'image/gif' ? '已复制动图首帧' : '已复制图片', 'ok')
    }
  } catch {
    toast('无法复制图片，请打开原图后重试', 'err')
  }
}

export function FeedMenu({ view, setView, onQuote, toast }) {
  const menu = useRef(null as HTMLDivElement | null)
  const m: FeedMessage = view.message
  React.useLayoutEffect(() => {
    const el = menu.current
    const close = () => setView(null)
    const outside = event => { if (!el.contains(event.target)) close() }
    const keys = (event: KeyboardEvent) => {
      if (event.key === 'Escape') return close()
      if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
      event.preventDefault()
      const items = [...el.querySelectorAll('button:enabled')] as HTMLButtonElement[]
      const current = items.indexOf(document.activeElement as HTMLButtonElement)
      const i = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1 :
        (current + (event.key === 'ArrowUp' ? -1 : 1) + items.length) % items.length
      items[i].focus({ preventScroll: true })
    }
    el.showPopover()
    el.style.left = Math.max(8, Math.min(view.x, innerWidth - el.offsetWidth - 8)) + 'px'
    el.style.top = Math.max(8, Math.min(view.y, innerHeight - el.offsetHeight - 8)) + 'px'
    el.querySelector('button')?.focus({ preventScroll: true })
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', keys)
    document.addEventListener('scroll', outside, true)
    window.addEventListener('resize', close)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', keys)
      document.removeEventListener('scroll', outside, true)
      window.removeEventListener('resize', close)
      el.hidePopover()
    }
  }, [view, setView])

  const icon = (path: string) => <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16"
    fill="none" stroke="currentColor" strokeWidth="1.75" strokeLinejoin="round" strokeLinecap="round"><path d={path}/></svg>
  return <div className="feed-context" ref={menu} popover="manual" role="menu" aria-label="消息操作">
    <button type="button" role="menuitem" onClick={() => { setView(null); void copyMessage(m, toast) }}>
      {icon('M8 8h13v13H8zM16 5V3H3v13h2')}复制</button>
    <button type="button" role="menuitem" onClick={() => setView({ kind: 'raw', message: m })}>
      {icon('m7 7-5 5 5 5m10-10 5 5-5 5M14 4l-4 16')}查看原始消息元素</button>
    <button type="button" role="menuitem" disabled={!onQuote || !m.quotable}
      title={!onQuote ? '无法确定所属服务器' : !m.quotable ? '缺少可用的平台消息 ID，无法引用' : undefined}
      onClick={() => { setView(null); onQuote(m) }}>
      {icon('m10 5-7 6 7 6v-4c5 0 8 1 11 6 0-8-3-10-11-10z')}引用</button>
  </div>
}
