import { readJson, writeJson } from '../../../../src/core/store/index.ts'

export interface HubStats {
  received: number
  sent: number
  totalReceived: number
  totalSent: number
  voice: number
  images: number
  videos: number
  stickers: number
  errors: number
  day: string
}

const KEYS = ['received', 'sent', 'voice', 'stickers', 'images', 'videos', 'errors'] as const

const empty = (day: string): HubStats => ({
  received: 0,
  sent: 0,
  totalReceived: 0,
  totalSent: 0,
  voice: 0,
  stickers: 0,
  images: 0,
  videos: 0,
  errors: 0,
  day,
})

export function createStats({ file, log }) {
  let value: HubStats = (() => {
    const today = new Date().toDateString()
    try {
      const saved = readJson(file, null)
      if (saved && typeof saved === 'object') {
        const next = empty(today)
        const count = (key: string) => {
          const n = Number(saved[key])
          return Number.isSafeInteger(n) && n >= 0 ? n : 0
        }
        next.totalReceived = Math.max(count('received'), count('totalReceived'))
        next.totalSent = Math.max(count('sent'), count('totalSent'))
        if (saved.day === today) for (const k of KEYS) next[k] = count(k)
        return next
      }
    } catch (error) {
      log.debug('今日统计读不出来，从零开始：', error.message)
    }
    return empty(today)
  })()

  let dirty = false
  let timer = null

  function save(force = false) {
    if (force && timer) {
      clearTimeout(timer)
      timer = null
    }
    if (!dirty && !force) return
    dirty = false
    try {
      writeJson(file, value)
    } catch (error) {
      log.debug('今日统计写盘失败：', error.message)
    }
  }

  function schedule() {
    if (timer) return
    timer = setTimeout(() => {
      timer = null
      save()
    }, 5000)
    timer.unref?.()
  }

  function rollDay() {
    const day = new Date().toDateString()
    if (value.day !== day) value = { ...empty(day), totalReceived: value.totalReceived, totalSent: value.totalSent }
  }

  function bump(key: typeof KEYS[number]) {
    rollDay()
    if (key === 'received') value.totalReceived++
    if (key === 'sent') value.totalSent++
    value[key]++
    dirty = true
    schedule()
  }

  return {
    get value() {
      rollDay()
      return value
    },
    bump,
    save,
  }
}
