import React, { useEffect, useMemo, useRef, useState } from '../../../../client/core/ui/react.ts'
import { Btn } from '../../../../client/core/ui/ui.ts'
import { Button } from '../../../../client/openaffectui/ui/Button.tsx'
import type { RequestDetail } from '../../../../src/core/llm/usage/request-types.ts'
import { RequestBodyDialog, type Inspection } from './RequestBodyDialog.tsx'
import { cacheRatio, contextMap, duration, fmt, groupsFor, kinds, origins, states, type PartGroup } from './request-display.ts'

const exact = (n?: number) => n?.toLocaleString('zh-CN') ?? '—'
const percent = (amount: number, total: number) => total ? +(amount * 100 / total).toFixed(2) + '%' : '—'

function RequestSummary({ detail: d }: { detail: RequestDetail }) {
  const cache = cacheRatio(d)
  const input = d.input ?? d.estimate
  const timed = (d.durationMs || 0) - (d.firstTokenMs || 0)
  return <>
    <div className="rq-metrics">
      <div><span>总耗时</span><strong>{duration(d.durationMs)}</strong></div>
      <div><span>首字耗时</span><strong>{duration(d.firstTokenMs)}</strong></div>
      <div><span>输出 Token</span><strong title={exact(d.output)}>{fmt(d.output)}</strong></div>
      <div><span>输出速度</span><strong>{d.output && timed > 0 ? +(d.output * 1000 / timed).toFixed(1) + ' t/s' : '—'}</strong></div>
    </div>
    <div className="rq-totals">
      <div>
        <span>输入 Token{d.input == null && d.estimate > 0 && ' · 估算'}</span>
        <div><b>{d.input == null && !d.estimate ? '—' : exact(input)}</b>
          {d.contextWindow ? ' / ' + fmt(d.contextWindow) : ''}</div>
        <small>{!d.contextWindow ? '上下文上限未知' : d.input == null && !input ? '上下文用量未知' : '占上下文 ' + percent(input, d.contextWindow)}
          {d.total != null && ' · 总计 ' + exact(d.total)}</small>
      </div>
      <div>
        <span>提示词缓存</span>
        <div><b>{cache == null ? '—' : +cache.toFixed(2) + '%'}</b>{cache != null && ' 命中'}</div>
        <div className="rq-track"><i style={{ width: (cache || 0) + '%' }} /></div>
        <small>{d.cached != null ? '读取 ' + exact(d.cached) : '未提供缓存读取量'}
          {d.input != null && d.cached != null && ' · 新输入 ' + exact(Math.max(0, d.input - d.cached))}
          {d.written != null && ' · 写入 ' + exact(d.written)}</small>
      </div>
    </div>
    {d.reasoning != null && <div className="rq-note">推理用量 {exact(d.reasoning)} Token</div>}
  </>
}

function Breakdown({ groups, remaining, open }: {
  groups: PartGroup[]; remaining: number; open: (view: Inspection) => void
}) {
  const used = groups.reduce((sum, g) => sum + g.tokens, 0)
  const [showSpace, setShowSpace] = useState(null as boolean | null)
  const full = showSpace ?? (remaining <= used * 2)
  const map = useRef(null)
  const [aspect, setAspect] = useState(3.2)
  const { categories, tiles, total } = contextMap(groups, full ? remaining : 0, aspect)
  useEffect(() => {
    if (!map.current || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(([{ contentRect: { width, height } }]) => {
      if (width && height) setAspect(width / height)
    })
    observer.observe(map.current)
    return () => observer.disconnect()
  }, [!!total])
  const [hot, hover] = useState(-1)
  const [filter, setFilter] = useState('')
  const [limit, setLimit] = useState(10)
  const visible = groups.filter(g => !filter || g.kind === filter)
  const focus = tiles[hot]
  function choose(kind: string) { setFilter(kind); setLimit(10) }
  return <>
    {remaining > 0 && <div className="rq-line rq-zoom">
      <strong>{full ? '上下文分布' : '输入分布'}</strong>
      <span>剩余 {fmt(remaining)} Token</span>
      <Btn small onClick={() => { setShowSpace(!full); hover(-1) }}>{full ? '只看输入' : '显示整个窗口'}</Btn>
    </div>}
    {total > 0 && <div ref={map} className="rq-map" role="group" aria-label="上下文占比" data-active={!!focus}>
      {tiles.map((t, i) => {
        const props = {
          className: 'rq-tile', 'data-kind': t.kind, 'data-hot': hot === i,
          style: { left: t.x / aspect + '%', top: t.y + '%', width: t.width / aspect + '%', height: t.height + '%' },
          onMouseEnter: () => hover(i), onMouseLeave: () => hover(-1),
          'aria-label': t.title + ' · ' + exact(t.tokens) + ' Token · ' + percent(t.tokens, total),
        }
        const label = <>
          <strong>{t.title}</strong>
          <span>{fmt(t.tokens)}{t.kind !== 'space' && <small> · {kinds[t.kind]}</small>}</span>
        </>
        return t.kind === 'space' ? <div key={i} {...props}>{label}</div> :
          <Button key={i} {...props} variant="plain" onClick={() => open(t.groups)}
            onFocus={() => hover(i)} onBlur={() => hover(-1)}>{label}</Button>
      })}
      {focus && <div className="rq-tip" role="tooltip" data-kind={focus.kind}
        style={{ left: Math.min(78, Math.max(22, (focus.x + focus.width / 2) / aspect)) + '%',
          bottom: (focus.y < 30 ? 103 : 102 - focus.y) + '%' }}>
        <strong><i />{focus.title}</strong>
        {focus.kind === 'space' ? '剩余空间' : kinds[focus.kind]} · 约 {exact(focus.tokens)} Token · {percent(focus.tokens, total)}
      </div>}
    </div>}
    <div className="rq-legend" role="group" aria-label="按内容分类">
      <Button variant="plain" aria-pressed={!filter} onClick={() => choose('')}>全部</Button>
      {categories.map(c => c.kind === 'space' ?
        <span key={c.kind} data-kind={c.kind}><i />{c.title} {fmt(c.tokens)}</span> :
        <Button key={c.kind} variant="plain" data-kind={c.kind} aria-pressed={filter === c.kind}
          onClick={() => choose(c.kind === filter ? '' : c.kind)}><i />{c.title} {fmt(c.tokens)}</Button>)}
    </div>
    <div className="rq-line rq-section">
      <strong>内容 · {visible.length} 项</strong>
      {filter && visible.length > 1 && <Btn small onClick={() => open(visible)}>查看本类全文</Btn>}
      <span>估算 Token</span>
    </div>
    {visible.slice(0, limit).map(g => <Button variant="plain" className="rq-group" key={g.kind + '/' + g.title}
      data-kind={g.kind} title={kinds[g.kind] + ' · ' + g.title} onClick={() => open([g])}>
      <i /><span>{g.title}</span>
      <small>{g.items.length > 1 && '×' + g.items.length}</small>
      <div className="rq-track"><i style={{ width: percent(g.tokens, visible[0].tokens) }} /></div>
      <span>{exact(g.tokens)}</span>
    </Button>)}
    {visible.length > 10 && <Btn small onClick={() => setLimit(limit >= visible.length ? 10 : limit + 50)}>
      {limit >= visible.length ? '收起' : '显示更多（剩余 ' + (visible.length - limit) + ' 项）'}
    </Btn>}
  </>
}

export function RequestInspector({ detail: d }: { detail: RequestDetail }) {
  const [view, open] = useState(null as Inspection | null)
  const groups: PartGroup[] = useMemo(() => groupsFor(d), [d])
  const remaining = Math.max(0, (d.contextWindow || 0) - (d.input ?? d.estimate))
  return <article className="rq-detail">
    <header className="rq-line">
      <strong>{d.model || d.provider || d.module}</strong>
      <span className="rq-state" data-state={d.state}>{states[d.state]} {d.httpStatus}</span>
      <div className="rq-line"><Btn small onClick={() => open('body')}>请求体</Btn>
        <Btn small onClick={() => open('reply')}>回复</Btn></div>
    </header>
    <div className="rq-meta">
      {[new Date(d.at).toLocaleString('zh-CN', { hour12: false }), d.provider, d.module, d.task, origins[d.source],
        d.bytes != null && exact(d.bytes) + ' B'].filter(Boolean).join(' · ')}
      {(d.chat || d.sessionId) && <div>{[d.chat, d.sessionId].filter(Boolean).join(' · ')}</div>}
    </div>
    {d.source !== 'http' && <div className="rq-warn">未捕获最终 HTTP 请求体，以下展示{origins[d.source]}。</div>}
    {d.note && <div className="rq-warn">{d.note}</div>}
    {d.error && <div className="rq-error">{d.error}</div>}
    <RequestSummary detail={d} />
    {!!groups.length && <>
      <Breakdown groups={groups} remaining={remaining} open={open} />
      <div className="rq-note">{d.input != null
        ? '输入量来自模型服务，分项按文本估算占比分摊。' : '模型服务未返回输入用量，分项按文本估算。'}
        附件仅按描述估算。点选色块或明细可查看脱敏正文。</div>
    </>}
    {view && <RequestBodyDialog key={typeof view === 'string' ? view : 'parts'} detail={d} view={view} change={open} />}
  </article>
}
