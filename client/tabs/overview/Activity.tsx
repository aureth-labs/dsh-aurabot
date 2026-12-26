import React, { useEffect, useState } from '../../core/ui/react.ts'
import { getCached } from '../../core/api/api.ts'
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
  useEffect(() => {
    let live = true
    const load = async () => {
      if (typeof document === 'undefined' || document.hidden) return
      const r = await getCached('/usage?range=7')
      if (live && Number.isFinite(r?.ranges?.all?.totalTokens)) setTokens(r.ranges.all.totalTokens)
    }
    void load()
    const timer = setInterval(load, 60000)
    return () => { live = false; clearInterval(timer) }
  }, [])
  const bots = (st.connections || []).filter(b => b.status === 'online' && b.platform !== 'sandbox').length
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
    return <Button variant="plain" type="button" title={text} aria-label={text} data-off={!mod?.running || undefined} onClick={open}>{icon(id)}</Button>
  }
  return <div className="ab-home-status">
    <Button type="button" variant="plain" title="在线机器人" aria-label={'在线机器人 ' + bots} onClick={() => go('messages')}>{icon('messages')}{bots}</Button>
    {feature('voice', '语音')}{feature('imagegen', '画图')}
    <span title={tokens == null ? '用量暂未就绪' : '本地记录的输入与输出合计 ' + tokens.toLocaleString() + ' Token'}>
      {icon('tokens')}{tokens == null ? '—' : fmtTokens(tokens)}
    </span>
  </div>
}

const colors = ['var(--acc)', 'var(--plot-secondary,var(--ok))']
function ActivityLine({ title, samples, series, labels }) {
  const [focus, setFocus] = useState(null as number | null)
  const max = Math.max(1, ...series.flatMap(([id]) => samples.map(row => row[id])))
  const x = i => i * 600 / (samples.length - 1)
  const y = value => 110 - value / max * 100
  const curves = series.map(([id]) => {
    let path = 'M0 ' + y(samples[0][id])
    for (let i = 1; i < samples.length; i++) {
      const mid = (x(i - 1) + x(i)) / 2
      path += ' C' + [mid, y(samples[i - 1][id]), mid, y(samples[i][id]), x(i), y(samples[i][id])].join(' ')
    }
    return path
  })
  const uid = 'signal-' + React.useId().replace(/[^a-z0-9]/gi, '')
  const point = i => labels[i] + ' · ' + series.map(([id, label]) => label + ' ' + samples[i][id].toLocaleString()).join('   ')
  const hover = e => {
    const box = e.currentTarget.getBoundingClientRect()
    setFocus(Math.min(samples.length - 1, Math.max(0, Math.round((e.clientX - box.left) * (samples.length - 1) / box.width))))
  }
  return <figure className="ab-activity">
    <figcaption>{title}<span>{series.map(([id, label], i) =>
      <small key={id}><i style={{background:colors[i]}} />{label}</small>)}</span></figcaption>
    <div className="ab-activity-graph" role="slider" aria-label={title} tabIndex={0} aria-valuemin={1} aria-valuemax={samples.length}
      aria-valuenow={(focus ?? samples.length - 1) + 1} aria-valuetext={point(focus ?? samples.length - 1)}
      onPointerDown={hover} onPointerMove={hover} onPointerLeave={() => setFocus(null)}
      onFocus={() => setFocus(i => i ?? samples.length - 1)} onBlur={() => setFocus(null)}
      onKeyDown={event => {
        if (!['ArrowLeft','ArrowRight','Home','End'].includes(event.key)) return
        event.preventDefault()
        const last = samples.length - 1
        setFocus(event.key === 'Home' ? 0 : event.key === 'End' ? last :
          Math.max(0, Math.min(last, (focus ?? last) + (event.key === 'ArrowRight' ? 1 : -1))))
      }}>
      <svg viewBox="0 0 600 120" preserveAspectRatio="none" aria-hidden>
        {[10,60,110].map(pos => <path key={pos} d={'M0 '+pos+'H600'} stroke="currentColor" opacity=".12" vectorEffect="non-scaling-stroke"/>)}
        {curves.map((path,i) => <g key={i}>
          <defs><linearGradient id={uid+i} x2="0" y2="1">
            <stop stopColor={colors[i]} stopOpacity=".2"/><stop offset="1" stopColor={colors[i]} stopOpacity="0"/>
          </linearGradient></defs>
          <path d={path+' V110 H0Z'} fill={'url(#'+uid+i+')'} stroke="none"/>
          <path d={path} stroke={colors[i]} fill="none" strokeWidth="2.3" vectorEffect="non-scaling-stroke"/>
        </g>)}
        {focus !== null && <path d={'M'+x(focus)+' 0V110'} stroke="currentColor" opacity=".5" strokeDasharray="3 4" />}
      </svg>
      {focus !== null && <><output style={{left:x(focus)/6+'%', transform:'translateX(-'+x(focus)/6+'%)'}}>{point(focus)}</output>
        {series.map(([id],i) => <i key={id} style={{background:colors[i],left:x(focus)/6+'%',top:y(samples[focus][id])/1.2+'%'}}/>)}</>}
    </div>
    <div className="ab-activity-axis">{[0,6,12,18,23].map(i => <span key={i}>{labels[i]}</span>)}</div>
  </figure>
}

export function Activity({ stats }) {
  const data = stats?.activity
  if (!Array.isArray(data?.hours) || !Array.isArray(data?.days) || data.hours.length !== 24 || data.days.length !== 24) return null
  const times = data.hours.map(row => new Date(row.at).toTimeString().slice(0,5))
  return <div className="ab-activity-pair">
    <ActivityLine title="近 24 小时消息" samples={data.hours} series={[[ 'received','收到' ],[ 'sent','发出' ]]} labels={times} />
    <ActivityLine title="近 24 天活跃用户" samples={data.days} series={[[ 'users','DAU' ]]} labels={data.days.map(row => row.day.slice(5).replace('-', '/'))} />
  </div>
}
