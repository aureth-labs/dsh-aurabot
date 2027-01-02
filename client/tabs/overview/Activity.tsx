import { Btn } from '../../core/ui/ui.ts'
import { activityHour, activityPath, activityScale, activityWindow, startsActivityDay } from './activity-scale.ts'
import React, { useEffect, useState } from '../../core/ui/react.ts'
import { watchTokenTotal } from './token-total.ts'
import { FlowNumber } from '../../core/ui/CountText.tsx'
import { fmtTokens } from '../../core/ui/format.ts'
import { Button } from '../../openaffectui/ui/Button.tsx'

const icons = {
  messages: 'M12 3v3M8 3h4M3 9q0-3 3-3h12q3 0 3 3v9q0 3-3 3H6q-3 0-3-3zM8 12v2m8-2v2M1 11v5m22-5v5',
  voice: 'M9 5a3 3 0 0 1 6 0v7a3 3 0 0 1-6 0zM5 10v2a7 7 0 0 0 14 0v-2m-7 9v3m-4 0h8',
  imagegen: 'M14 5H6a3 3 0 0 0-3 3v10a3 3 0 0 0 3 3h12a3 3 0 0 0 3-3v-7M4 18l6-6 4 4 2-2 5 5M19 2v6m-3-3h6',
  tokens: 'M3 7l9-5 9 5-9 5zM3 12l9 5 9-5M3 17l9 5 9-5',
}
export function CompanionStatus({ st, go, add }) {
  const [tokens, setTokens] = useState(null as number | null)
  useEffect(() => watchTokenTotal(setTokens), [])
  const bots = (st.connections || []).filter(b => b.status === 'online' && b.platform !== 'sandbox').length
  const tokenHint = tokens == null ? '用量暂未就绪' : '本地记录的输入与输出合计 ' + tokens.toLocaleString() + ' Token'
  const icon = id => <svg viewBox="0 0 24 24" aria-hidden><path d={icons[id]} /></svg>
  const feature = (id, label) => {
    const mod = st.modules?.find(m => m.id === id)
    const text = label + (mod?.running ? '已启用' : '未启用')
    const open = () => {
      if (mod && mod.configured !== false && !mod.baseDisabled) return go(id)
      const copy = st.config.ext?.[id]?.instances?.[0]
      if (copy) return go('ext:' + id + '@' + copy.id)
      return add(id)
    }
    const action = '打开' + label + '配置'
    return <Button variant="plain" type="button" data-hint={text + ' · ' + action} aria-label={text}
      aria-description={action} data-off={!mod?.running || undefined} onClick={open}>{icon(id)}</Button>
  }
  return <div className="ab-home-status">
    <Button type="button" variant="plain" data-hint={'在线机器人 ' + bots + ' · 查看消息'}
      aria-label={'在线机器人 ' + bots} aria-description="查看消息" onClick={() => go('messages')}>
      {icon('messages')}<FlowNumber value={bots} />
    </Button>
    {feature('voice', '语音')}{feature('imagegen', '画图')}
    <span role="img" data-hint={tokenHint} aria-label={tokenHint}>
      {icon('tokens')}<FlowNumber value={tokens == null ? '—' : fmtTokens(tokens)} />
    </span>
  </div>
}

const dauHint = '截至该小时的当日去重活跃用户数，按服务器时间每天零点重新计数'
const series = [
  ['received', '收到', 'var(--acc)'],
  ['sent', '发出', 'var(--plot-secondary,var(--ok))'],
  ['dau', 'DAU', 'var(--plot-third,var(--warn,#d19350))'],
] as const

function ActivityLine({ samples, labels: marks, x }) {
  const [focus, setFocus] = useState(null as number | null)
  const labels = samples.map(row => String(activityHour(row)).padStart(2, '0') + ':00')
  const { min, max, ticks, step } = React.useMemo(() => {
    const values = series.flatMap(([id]) => samples.map(row => row[id]))
    if (samples.some((row, i) => row.dau != null && startsActivityDay(row, samples[i - 1]))) values.push(0)
    return activityScale(values)
  }, [samples])
  const y = value => 110 - (value - min) / (max - min) * 100
  const curves = series.map(([id]) => activityPath(samples, id, x, y))
  const point = i => labels[i] + ' · ' + series.map(([id, label]) =>
    label + ' ' + (samples[i][id]?.toLocaleString() ?? '—')).join('   ')
  const hover = e => {
    const box = e.currentTarget.getBoundingClientRect()
    const ratio = Math.max(0, Math.min(1, (e.clientX - box.left) / Math.max(box.width, 1)))
    e.currentTarget.style.setProperty('--cursor-x', samples.length === 1 ? '50%' : ratio * 100 + '%')
    setFocus(samples.length === 1 ? 0 : Math.max(0, Math.round((ratio * 600 - x(0)) / (x(1) - x(0)))))
  }
  const reset = event => {
    event.currentTarget.style.removeProperty('--cursor-x')
    setFocus(null)
  }
  return <figure className="ab-activity">
    <figcaption>近 24 小时的消息</figcaption>
    <div className="ab-activity-graph" role="slider" aria-label="近 24 小时的消息和日活跃用户" tabIndex={0} aria-valuemin={1} aria-valuemax={samples.length}
      aria-valuenow={(focus ?? samples.length - 1) + 1} aria-valuetext={point(focus ?? samples.length - 1)}
      onPointerDown={hover} onPointerMove={hover} onPointerLeave={reset} onPointerCancel={reset}
      onFocus={() => setFocus(i => i ?? samples.length - 1)} onBlur={reset}
      style={{ '--hour-x': x(focus ?? 0) / 6 + '%' } as React.CSSProperties}
      onKeyDown={event => {
        if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
        event.preventDefault()
        event.currentTarget.style.removeProperty('--cursor-x')
        const last = samples.length - 1
        setFocus(event.key === 'Home' ? 0 : event.key === 'End' ? last :
          Math.max(0, Math.min(last, (focus ?? last) + (event.key === 'ArrowRight' ? 1 : -1))))
      }}>
      <svg viewBox="0 0 600 120" preserveAspectRatio="none" aria-hidden>
        {Array.from({ length: ticks + 1 }, (_, i) => <path key={i} d={'M0 ' + y(min + i * step) + 'H600'} stroke="currentColor" opacity=".12" vectorEffect="non-scaling-stroke"/>)}
        <path d="M0 10V110H600" fill="none" stroke="currentColor" opacity=".28" vectorEffect="non-scaling-stroke"/>
        {curves.map((path, i) => path && <path key={i} d={path} stroke={series[i][2]} fill="none"
          strokeDasharray={i === 2 ? '5 4' : undefined} strokeWidth="2.2" vectorEffect="non-scaling-stroke"/>)}
      </svg>
      {Array.from({ length: ticks + 1 }, (_, i) => <span className="ab-activity-tick" key={i}
        style={{ top: y(min + i * step) / 1.2 + '%' }}>{(min + i * step).toLocaleString()}</span>)}
      {focus !== null && <><span className="ab-activity-crosshair" aria-hidden /><output>{point(focus)}</output></>}
      {series.map(([id,,color]) => {
        const i = focus ?? samples.length - 1
        return samples[i][id] != null && <i key={id} style={{ background: color, left: x(i) / 6 + '%', top: y(samples[i][id]) / 1.2 + '%' }}/>
      })}
      {samples.map((row, i) => {
        if (row.dau == null || !startsActivityDay(row, samples[i - 1])) return null
        const dot = (at, value) => <i aria-hidden style={{ background: series[2][2], left: at / 6 + '%', top: y(value) / 1.2 + '%' }} />
        return <React.Fragment key={row.at}>
          {i > 0 && samples[i - 1].dau != null && dot(x(i - 1), samples[i - 1].dau)}
          {dot(i === 0 ? 0 : x(i - 0.5), 0)}
        </React.Fragment>
      })}
      <div className="ab-activity-axis">{marks.map(i => <span key={i} style={{ left: x(i) / 6 + '%' }}>{labels[i]}</span>)}</div>
    </div>
    <div className="ab-activity-legend">{series.map(([id, label, color]) =>
      <small key={id} data-hint={id === 'dau' ? dauHint : undefined} aria-description={id === 'dau' ? dauHint : undefined}>
        <i style={{ background: color }} />{label}
        <b><FlowNumber value={id === 'dau' ? samples.at(-1)?.dau :
          samples.reduce((sum, row) => sum + row[id], 0)} /></b>
      </small>)}</div>
  </figure>
}

export function Activity({ stats, addBot }) {
  const hours = stats?.activity?.hours
  const timeline = React.useMemo(() => activityWindow(Array.isArray(hours) ? hours : []), [hours])
  if (!timeline.samples.length) return <div className="ab-activity-empty">
    <p>最近 24 小时还没有消息。接入机器人后，收发消息的变化会显示在这里。</p>
    <Btn kind="primary" onClick={addBot}>点击接入机器人</Btn>
  </div>
  return <ActivityLine key={timeline.samples.length} {...timeline} />
}
