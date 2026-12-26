import React from './react.ts'
import { fmtTokens } from './format.ts'

export const exactCount = new Intl.NumberFormat('zh-CN').format

/** The enclosing card decides when an abbreviated value is necessary. */
export function CountText({ value }: { value: number }) {
  const full = exactCount(value)
  if (value < 10000) return <>{full}</>
  return <>
    <span className="ab-count-full">{full}</span>
    <span className="ab-count-short" title={full} aria-label={full}>{fmtTokens(value)}</span>
  </>
}
