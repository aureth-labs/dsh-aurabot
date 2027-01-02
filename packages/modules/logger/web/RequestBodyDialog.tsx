import React, { useEffect, useMemo, useRef, useState } from '../../../../client/core/ui/react.ts'
import { Btn } from '../../../../client/core/ui/ui.ts'
import { DialogSurface } from '../../../../client/openaffectui/ui/Modal.tsx'
import { FieldControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import type { RequestDetail } from '../../../../src/core/llm/usage/request-types.ts'
import { fmt, kinds, origins, type PartGroup } from './request-display.ts'

export type Inspection = 'body' | 'reply' | PartGroup[]
interface Block { title: string; text: string; path?: string; tokens?: number }

function blocksOf(detail: RequestDetail, view: Inspection): Block[] {
  if (view === 'body') return [{ title: origins[detail.source], text: JSON.stringify(detail.body, null, 2) ?? '' }]
  if (view === 'reply') {
    const blocks: Block[] = []
    if (detail.reply) blocks.push({ title: '助手', text: detail.reply })
    for (const call of detail.calls || []) blocks.push({ title: '工具调用 · ' + call.name, text: call.args })
    if (detail.error) blocks.push({ title: '错误信息', text: detail.error })
    return blocks
  }
  return view.flatMap(g => g.items.map(p => ({ title: g.title, text: p.text, path: p.path, tokens: p.tokens })))
}

function BlockText({ text, query }: { text: string; query: string }) {
  const [copied, setCopied] = useState('')
  const [limit, setLimit] = useState(32000)
  const copy = async () => {
    try { await navigator.clipboard.writeText(text); setCopied('已复制') }
    catch { setCopied('复制失败，请手动选择文本') }
  }
  const index = query ? text.toLowerCase().indexOf(query) : -1
  const start = index < limit ? 0 : Math.max(0, index - 200)
  const end = start + limit
  return <>
    <div className="rq-line rq-copy">
      <span>{text.length.toLocaleString()} 字符</span>
      <span role="status">{copied}</span>
      <Btn small onClick={copy}>复制全文</Btn>
    </div>
    <pre>{start > 0 && '…'}{index < 0 ? text.slice(0, end) : <>
      {text.slice(start, index)}<mark>{text.slice(index, index + query.length)}</mark>
      {text.slice(index + query.length, end)}
    </>}{end < text.length && '…'}</pre>
    {(start > 0 || end < text.length) &&
      <Btn small onClick={() => setLimit(text.length)}>显示全文</Btn>}
  </>
}

function ContentBlock({ block, expanded, query }: { block: Block; expanded: boolean; query: string }) {
  const [open, setOpen] = useState(expanded)
  return <details open={open} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary>{block.title}
      {block.tokens != null && <span>约 {fmt(block.tokens)} Token</span>}
      {block.path && <code>{block.path}</code>}
    </summary>
    {open && <BlockText text={block.text} query={query} />}
  </details>
}

export function RequestBodyDialog({ detail, view, change }: {
  detail: RequestDetail; view: Inspection; change: (view: Inspection | null) => void
}) {
  const dialog = useRef(null)
  const [query, search] = useState('')
  const [limit, setLimit] = useState(40)
  const blocks = useMemo(() => blocksOf(detail, view), [view, detail])
  const word = query.trim().toLowerCase()
  const matches: Block[] = word ? blocks.filter(b =>
    [b.title, b.path, b.text].some(value => value?.toLowerCase().includes(word))) : blocks
  const title = view === 'body' ? '请求体' : view === 'reply' ? '回复' :
    kinds[view[0].kind] + (view.length === 1 ? ' · ' + view[0].title : ' · ' + blocks.length + ' 项')
  useEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => element?.close()
  }, [])
  return <DialogSurface className="ab-dialog rq-dialog" aria-label={title} elementRef={dialog}
    onCancel={e => { e.preventDefault(); change(null) }}>
    <header className="rq-line">
      <strong>{title}</strong>
      <span>{view === 'reply' ? fmt(detail.output) : Array.isArray(view)
        ? '约 ' + fmt(view.reduce((n, g) => n + g.tokens, 0)) : fmt(detail.input)} Token</span>
    </header>
    <div className="rq-line rq-find">
      <FieldControl className="ab-input" type="search" aria-label="查找正文" value={query}
        onKeyDown={e => { if (e.key === 'Escape') { e.preventDefault(); change(null) } }}
        placeholder="查找文字、名称或字段路径" onChange={e => { search(e.target.value); setLimit(40) }} />
      <span>{matches.length} / {blocks.length} 项</span>
    </div>
    <div className="rq-dialog-scroll" key={word}>
      <div className="rq-note">{view === 'reply' ? '模型返回的正文与工具调用' :
        detail.source === 'http' ? '发往模型接口的请求正文' : origins[detail.source] + '，未捕获最终 HTTP 请求体'}。
        已对常见凭据和二进制数据脱敏。复制前请检查隐私信息。</div>
      {detail.note && view !== 'reply' && <div className="rq-note">{detail.note}</div>}
      {!matches.length && <p>{word ? '未找到匹配内容' : detail.state === 'running' ? '正在等待模型回复' : '未收到可展示的回复'}</p>}
      {matches.slice(0, limit).map((block, i) =>
        <ContentBlock key={i} block={block} expanded={i === 0 || (view === 'reply' && i < 4)} query={word} />)}
      {matches.length > limit && <Btn small onClick={() => setLimit(n => n + 40)}>显示更多</Btn>}
    </div>
    <footer className="rq-line">
      {view !== 'body' && <Btn small onClick={() => change('body')}>请求体</Btn>}
      {view !== 'reply' && <Btn small onClick={() => change('reply')}>回复</Btn>}
      <Btn kind="primary" onClick={() => change(null)}>关闭</Btn>
    </footer>
  </DialogSurface>
}
