export type Portion = { key: string; label: string; value: number; note?: string; open?: () => void }

const palette = [
  'var(--plot-main, var(--acc))', 'var(--plot-secondary, var(--ok))', 'var(--plot-third, var(--warn))',
  'var(--plot-4, #dc7881)', 'var(--plot-5, #54b8d5)', 'var(--plot-6, #48a391)',
  'var(--plot-7, #9976cb)', 'var(--plot-other, #92a2bc)',
]

// Drawing true wedges keeps both radial edges at the origin even for tiny slices.
export function sector(start: number, length: number) {
  const at = (percent: number) => {
    const angle = percent * Math.PI / 50
    return [92 * Math.sin(angle), -92 * Math.cos(angle)].join(' ')
  }
  if (length >= 100) return 'M0 -92 A92 92 0 1 1 0 92 A92 92 0 1 1 0 -92 Z'
  return 'M0 0 L' + at(start) + ' A92 92 0 ' + (length > 50 ? 1 : 0) + ' 1 ' + at(start + length) + ' Z'
}

// Limit the number of sectors, never the underlying data. Tiny sources retain
// their names, values and navigation targets in the list.
export function distribution(rows: Portion[]) {
  const visible = rows.filter(row => Number.isFinite(row.value) && row.value > 0)
  const total = visible.reduce((sum, row) => sum + row.value, 0)
  // Keep the caller's semantic legend order even if small rows occur first.
  // Only collapse when at least two items would share a sector.
  const major = visible.filter(row => row.value / total >= .035)
  const merge = visible.length > palette.length || (visible.length > 3 && visible.length - major.length > 1)
  const keep = new Set(merge
    ? (major.length ? major : [...visible]).sort((a, b) => b.value - a.value).slice(0, palette.length - 1)
    : visible)
  const slices = visible.filter(row => keep.has(row))
  if (merge) slices.push({
    key: '', label: '其他', value: visible.reduce((sum, row) => keep.has(row) ? sum : sum + row.value, 0),
  })
  let start = 0
  const arcs = slices.map((row, index) => {
    const length = index === slices.length - 1 ? Math.max(0, 100 - start) : 100 * row.value / total
    const arc = { ...row, color: palette[index], length, start }
    start += length
    return arc
  })
  let index = 0
  return { total, arcs, items: visible.map(row => ({
    ...row, arc: arcs[keep.has(row) ? index++ : arcs.length - 1],
  })) }
}
