import { readFileSync } from 'node:fs'
import { writeJson } from '../../../../../src/core/store/index.ts'
import { ticketError } from './ticket-policy.ts'

type Pending = {
  ticket: any
  expiresAt: number
  reference?: any
  plan?: any
}

// Only pending work survives a restart. Never serialize callbacks or observation text.
// Re-read on each operation so a reloaded module cannot consume another copy of a ticket.
export function pendingQueue(file: string) {
  let memory = new Map<string, Pending>()
  function read() {
    if (!file) return new Map(memory)
    const rows = new Map<string, Pending>()
    let saved
    try {
      saved = JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''))
    } catch (error) {
      if (error.code === 'ENOENT') return rows
      throw Error('待确认行动单文件读取失败，请检查 pending-confirms.json')
    }
    if (saved?.version !== 1 || !Array.isArray(saved.items))
      throw Error('无法读取待确认行动单，已保留原文件，请检查日志')
    for (const row of saved.items) {
      const ticket = row?.ticket
      if (ticketError(ticket) || !Number.isFinite(row.expiresAt) ||
          rows.has(String(ticket.id)) || ticket.steps.some(step => !step || typeof step.desc !== 'string'))
        throw Error('待确认行动单文件格式有误，已保留原文件')
      rows.set(String(ticket.id), { ticket, expiresAt: row.expiresAt, reference: row.reference })
    }
    return rows
  }
  function commit(rows: Map<string, Pending>) {
    if (!file) memory = rows
    else writeJson(file, { version: 1, items: [...rows.values()].map(({ ticket, expiresAt, reference }) => ({
      ticket, expiresAt, reference,
    })) })
  }
  return {
    add(item: Pending) {
      const rows = read()
      const key = String(item.ticket.id)
      if (rows.has(key)) return false
      rows.set(key, item)
      commit(rows)
      return true
    },
    take(id: string) {
      const rows = read()
      const item = rows.get(id)
      if (rows.delete(id)) commit(rows) // Commit before any async execution or side effect.
      return item
    },
    list(now: number, expire: (item: Pending) => void) {
      const rows = read()
      const expired = [...rows.values()].filter(item => item.expiresAt <= now)
      if (expired.length) {
        for (const item of expired) rows.delete(String(item.ticket.id))
        commit(rows)
        for (const item of expired) expire(item)
      }
      return [...rows.values()]
    },
  }
}
