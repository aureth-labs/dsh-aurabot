import React from './react.ts'

// Replaced by theme artwork through --ab-brand-image, without adding page-wide listeners.
export function BrandMark({ size = 34 }: { size?: number }) {
  return (
    <span className="ab-brand-mark" data-ui="brand" aria-hidden="true" style={{ width: size, height: size }}>
      <svg viewBox="0 0 40 40" fill="none">
        <path d="M6.5 31 18 7.8Q19.4 5.4 21 7.8L28 19 25 24H10" stroke="currentColor"
          strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
        <path d="M30.2 22.4c1.2 2.1 4.1 5 4.1 7a4.1 4.1 0 1 1-8.2 0c0-2 3-4.9 4.1-7Z" fill="currentColor" />
      </svg>
    </span>
  )
}
