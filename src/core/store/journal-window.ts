import { roomOf } from '../bot/room.ts'
import { isConversationFiller } from '../../chat/memory-text.ts'

export interface JournalWindow {
  persona: string
  destination: string
  speakers: string[]
  since: number
}

type Row = Record<string, any>

// Keep references into the existing journal. Authorization and redaction still run on every read.
// Index by speaker as well as room so a busy group cannot displace a quieter conversation.
export function journalWindow() {
  const rooms = new Map<string, Map<string, Row[]>>()
  const people = new Map<string, Row[]>()
  function keep(map: Map<string, Row[]>, key: string, row: Row) {
    let list = map.get(key)
    if (!list) map.set(key, (list = []))
    let i = list.length
    while (i && list[i - 1].t > row.t) i--
    list.splice(i, 0, row)
    if (list.length > 24) list.shift()
  }
  function add(row: Row) {
    if (!row.personaId || !row.selfId || !row.text || row.forgottenAt || row.kind === 'seen') return
    const room = roomOf(row.chatId)
    if (!room) return
    let sources = rooms.get(row.personaId)
    if (!sources) rooms.set(row.personaId, (sources = new Map()))
    // Keep acknowledgements for the last-interaction time, not the room's topic.
    if (!isConversationFiller(row.text)) keep(sources, row.chatId, row)
    const ids = room.kind === 'private' ? [room.id] : row.uid ? [row.uid] : row.interaction
    if (Array.isArray(ids)) {
      for (const id of ids) keep(people, JSON.stringify([row.personaId, room.platform, String(id)]), row)
    }
  }
  function select({ persona, destination, speakers, since }: JournalWindow) {
    const sources = rooms.get(persona)
    const dest = roomOf(destination)
    if (!sources || !dest) return []
    const latest: Row[] = []
    for (const [room, rows] of sources) {
      if (room === destination || rows.at(-1).t < since) continue
      latest.push(...rows.slice(-3))
    }
    const byTime = (a: Row, b: Row) => a.t - b.t
    const picked = new Set(latest.sort(byTime).slice(-48))
    for (const uid of speakers.slice(0, 8)) {
      const key = JSON.stringify([persona, dest.platform, uid])
      for (const row of people.get(key) ?? []) {
        if (row.chatId !== destination && row.t >= since) picked.add(row)
      }
    }
    return [...picked].filter((row) => row.t >= since).sort(byTime).map((row) => structuredClone(row))
  }
  return { add, select }
}
