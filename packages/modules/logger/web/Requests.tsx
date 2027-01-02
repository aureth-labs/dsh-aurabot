import React, { useEffect, useRef, useState } from '../../../../client/core/ui/react.ts'
import { panelGet, post } from '../../../../client/core/api/api.ts'
import { Btn, Empty, Select, Switch } from '../../../../client/core/ui/ui.ts'
import { LoadSkeleton } from '../../../../client/core/ui/Pending.tsx'
import { Button } from '../../../../client/openaffectui/ui/Button.tsx'
import { FieldControl } from '../../../../client/openaffectui/ui/FieldControl.tsx'
import type { RequestDetail, RequestRow } from '../../../../src/core/llm/usage/request-types.ts'
import { cacheRatio, clock, duration, origins, states, summary } from './request-display.ts'
import { RequestInspector } from './RequestInspector.tsx'
import styles from './requests.css'

function RequestListItem({ row, selected, choose }: { row: RequestRow; selected: boolean; choose: () => void }) {
  const cache = cacheRatio(row)
  return <Button variant="plain" className="rq-entry" aria-pressed={selected} onClick={choose}
    title={[row.provider, row.model, row.chat, row.task].filter(Boolean).join(' · ')}>
    <span className="rq-line">
      <span className="rq-state" data-state={row.state}>{states[row.state]}{row.httpStatus >= 400 && ' ' + row.httpStatus}</span>
      <strong>{row.model || row.provider || row.module}</strong>
      <time>{clock(row.at)}</time>
    </span>
    <span className="rq-entry-source">{[row.module, row.task, row.chat, row.provider].filter(Boolean).join(' · ')}</span>
    <span className="rq-line rq-numbers">
      {summary(row)}<span>{duration(row.durationMs)}</span>
      {cache != null && <span>缓存 {+cache.toFixed(1)}%</span>}
    </span>
  </Button>
}

function Selection({ row }: { row: RequestRow }) {
  const [result, setResult] = useState(null as RequestDetail | null)
  const [error, setError] = useState('')
  const [retry, setRetry] = useState(0)
  useEffect(() => {
    const requests = new Set<AbortController>()
    let active = true
    setError('')
    panelGet('/logs/requests?id=' + encodeURIComponent(row.id), { registry: requests, timeout: 12000 }).then(data => {
      if (!active) return
      if (data?.detail?.id === row.id) setResult(data.detail)
      else { setResult(null); setError(data?.message || '请求详情暂时不可用') }
    })
    return () => { active = false; for (const r of requests) r.abort() }
  }, [row.id, row.revision, retry])
  if (error) return <p role="alert">{error} <Btn small onClick={() => setRetry(r => r + 1)}>重试</Btn></p>
  if (!result) return <LoadSkeleton label="正在读取请求详情" />
  return <RequestInspector detail={result} />
}

export function RequestLogPanel() {
  const [rows, setRows] = useState(null as RequestRow[] | null)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState('all')
  const [auto, setAuto] = useState(true)
  const [selected, select] = useState('')
  const [reload, refresh] = useState(0)
  const [confirming, confirm] = useState(false)
  const revision = useRef('')
  const generation = useRef(0)
  const [policy, setPolicy] = useState({ limit: 500, memoryMiB: 128 })
  useEffect(() => {
    const requests = new Set<AbortController>()
    const current = ++generation.current
    let timer
    async function load() {
      const data = await panelGet('/logs/requests?revision=' + encodeURIComponent(revision.current), { registry: requests })
      if (current !== generation.current) return
      if (data?.ok && data.revision) {
        setError('')
        revision.current = data.revision
        if (Array.isArray(data.rows)) {
          setPolicy({ limit: data.limit, memoryMiB: data.memoryMiB })
          setRows(data.rows)
          select(id => data.rows.some(r => r.id === id) ? id : '')
        }
      } else {
        setError(data?.message || '请求日志读取失败')
        setRows(null)
        revision.current = ''
      }
      if (auto) timer = setTimeout(load, 3000)
    }
    void load()
    return () => {
      generation.current++
      clearTimeout(timer)
      for (const r of requests) r.abort()
    }
  }, [auto, reload])
  const clear = async () => {
    const data = await post('/logs/requests/clear', { confirm: true })
    confirm(false)
    if (!data?.ok) { setError(data?.message || '清空失败'); return }
    generation.current++
    revision.current = ''
    setRows([])
    select('')
    refresh(n => n + 1)
  }
  const word = query.trim().toLowerCase()
  const visible: RequestRow[] = (rows || []).filter(row =>
    (status === 'all' || status === row.state) && (!word ||
      [row.model, row.provider, row.module, row.chat, row.sessionId, row.task, row.httpStatus, row.id, origins[row.source]]
        .join(' ').toLowerCase().includes(word)))
  const chosen = visible.find(r => r.id === selected) || visible[0]
  const list = useRef(null)
  return <div className="rq-panel">
    <style>{styles}</style>
    <div className="rq-toolbar">
      <FieldControl type="search" className="ab-input" value={query} aria-label="搜索请求"
        placeholder="搜索模型、会话、插件或状态码" onChange={e => setQuery(e.target.value)} />
      <Select value={status} onChange={setStatus} ariaLabel="筛选请求状态" width={112}
        options={[{ value: 'all', label: '全部状态' }, ...Object.entries(states).map(([value, label]) => ({ value, label }))]} />
      <span className="ab-switch-row"><Switch label="实时刷新请求" on={auto} onChange={setAuto} />实时刷新</span>
      <Btn small onClick={() => refresh(n => n + 1)}>刷新</Btn>
      {confirming ? <>
        <Btn small onClick={() => confirm(false)}>取消</Btn>
        <Btn small kind="danger" onClick={clear}>确认清空</Btn>
      </> : <Btn small disabled={!rows?.length} onClick={() => confirm(true)}>清空</Btn>}
    </div>
    <div className="rq-note">仅所有者可见 · 在内存中保留最近 {policy.limit} 次请求，上限 {policy.memoryMiB} MiB。重启后清空。</div>
    {error ? <div role="alert" className="rq-error">{error}</div>
      : !rows ? <LoadSkeleton label="正在读取请求日志" />
      : !rows.length ? <Empty text="暂无请求。机器人下次调用模型后，详情会出现在这里。" />
      : !chosen ? <Empty text="没有符合条件的请求" />
      : <div className="rq-layout">
        <aside className="rq-sidebar">
          <header className="rq-line"><strong>请求记录</strong><span>{visible.length} 条</span>
            {selected && <Btn small onClick={() => { select(''); list.current?.scrollTo(0, 0) }}>跟随最新</Btn>}
          </header>
          <div ref={list} className="rq-list" aria-label="请求记录">
            {visible.map(row => <RequestListItem key={row.id} row={row} selected={chosen.id === row.id}
              choose={() => select(row.id)} />)}
          </div>
        </aside>
        <div className="rq-main" key={chosen.id} onPointerDown={() => select(chosen.id)}
          onFocus={() => select(chosen.id)} onScroll={e => { if (e.currentTarget.scrollTop > 1) select(chosen.id) }}>
          <Selection row={chosen} />
        </div>
      </div>}
  </div>
}
