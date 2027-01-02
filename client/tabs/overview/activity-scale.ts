type ActivitySample = { at?: number; day?: string; hour?: number; received?: number; sent?: number; dau?: number | null }

export function activityHour(row: ActivitySample) {
  return row.hour ?? new Date(row.at).getHours()
}

function dayOf(row: ActivitySample) {
  return row.day || new Date(row.at).toDateString()
}

export function startsActivityDay(row: ActivitySample, previous?: ActivitySample) {
  return activityHour(row) === 0 && (!previous || dayOf(row) !== dayOf(previous))
}

export function activityWindow<T extends ActivitySample>(hours: T[]) {
  const first = hours.findIndex(row => row.received > 0 || row.sent > 0 || row.dau > 0)
  const samples = first < 0 ? [] : hours.slice(first)
  const last = samples.length - 1
  const count = Math.min(5, samples.length)
  const labels = Array.from({ length: count }, (_, i) => Math.round(i * last / Math.max(1, count - 1)))
  // Leave room for the midnight baseline when the first visible bucket is 00:00.
  const inset = last > 0 && samples[0].dau != null && startsActivityDay(samples[0]) ? 0.5 : 0
  const x = (index: number) => last > 0 ? (index + inset) * 600 / (last + inset) : 300
  return { samples, labels, x }
}

export function activityPath(samples: ActivitySample[], id: 'received' | 'sent' | 'dau',
  x: (index: number) => number, y: (value: number) => number) {
  let path = ''
  for (let i = 0; i < samples.length; i++) {
    const row = samples[i]
    const value = row[id]
    if (value == null) continue
    const previous = samples[i - 1]
    const newDay = id === 'dau' && (!previous || dayOf(previous) !== dayOf(row))
    let from = previous?.[id]
    let left = x(i - 1)
    if (newDay && activityHour(row) === 0) {
      // An hourly sample is cumulative through that hour. Midnight precedes
      // the first sample, so draw a separate segment without changing the data.
      left = i === 0 ? 0 : x(i - 0.5)
      from = 0
      path += 'M' + left + ' ' + y(0)
    } else if (newDay || from == null || (id === 'dau' && value < from)) {
      path += 'M' + x(i) + ' ' + y(value)
      continue
    }
    const mid = (left + x(i)) / 2
    path += ' C' + [mid, y(from), mid, y(value), x(i), y(value)].join(' ')
  }
  return path
}

export function activityScale(samples: number[]) {
  const values = samples.filter(Number.isFinite)
  const low = values.length ? Math.min(...values) : 0
  const high = values.length ? Math.max(...values) : 0
  const range = Math.max(1, high - low)
  const unit = 10 ** Math.floor(Math.log10(range / 4))
  const step = Math.max(1, [1, 2, 2.5, 5, 10].map(n => n * unit)
    .find(n => Number.isInteger(n) && n >= range / 4) ?? 1)
  const min = Math.max(0, Math.floor(low / step) * step - (low === high ? step : 0))
  const max = Math.max(min + step, Math.ceil(high / step) * step)
  return { min, max, step, ticks: (max - min) / step }
}
