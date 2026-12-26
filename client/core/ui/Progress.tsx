import type { CSSProperties } from 'react'
import React, { useRef } from './react.ts'
import { playMotion } from './interaction.ts'
import { CountText } from './CountText.tsx'

/** One-based progress for short, linear guides. Keep the rail mounted between steps. */
export function StepProgress({ label, step, total }: { label: string; step: number; total: number }) {
  if (!Number.isInteger(total) || total < 1) return null
  const current = Math.min(total, Math.max(1, Math.trunc(step) || 1))
  return <div className="ab-steps" role="progressbar" data-ui="steps" aria-label={label}
    aria-valuemin={0} aria-valuemax={total} aria-valuenow={current}
    aria-valuetext={'第 ' + current + ' 步，共 ' + total + ' 步'}>
    {total <= 12 ? Array.from({ length: total }, (_, i) =>
      <i key={i} data-filled={i < current || undefined} />)
      : <i style={{ '--step-fill': current / total } as CSSProperties} />}
  </div>
}

/** Paint the new value immediately. Never interpolate the value itself or
 * trigger a component render on each animation frame. */
export function ValueSwap({ value, title }: {
  value: string | number
  title?: string
}) {
  const node = useRef(null)
  const last = useRef(value)
  React.useLayoutEffect(() => {
    if (last.current === value) return
    last.current = value
    const motion = playMotion(node.current, [
      { opacity: .45, transform: 'translateY(.14em)' },
      { opacity: 1, transform: 'translateY(0)' },
    ], { duration: 190 })
    return () => motion?.cancel()
  }, [value])
  return <strong className="ab-value-swap" data-ui="value" title={title} ref={node}>
    {typeof value === 'number' ? <CountText value={value} /> : value}
  </strong>
}
