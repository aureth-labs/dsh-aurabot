import React from './react.ts'
import { validArtwork } from '../../../src/core/config/plugin-themes.ts'

export function ThemeArtwork({ artwork }: { artwork?: unknown }) {
  if (!validArtwork(artwork)) return null
  return (
    <svg className="ab-theme-artwork" viewBox="0 0 1600 900" preserveAspectRatio="xMidYMid slice"
      aria-hidden="true" focusable="false" pointerEvents="none">
      {artwork.map(({ d, fill }, i) => <path key={i} d={d} fill={fill} />)}
    </svg>
  )
}
