import React, { useEffect, useRef } from './react.ts'
import { trackPointerLight } from './pointer-light.ts'
import { spotlight } from '../../react-bits/SpotlightCard.ts'
import type { CSSProperties } from 'react'

export function PointerLight() {
  const light = useRef(null)
  useEffect(() => light.current ? trackPointerLight(light.current) : undefined, [])
  return <span className="ab-pointer-layer" aria-hidden="true">
    <span data-ui="pointer-light" ref={light} style={{ '--ab-spotlight': spotlight } as CSSProperties} />
  </span>
}
