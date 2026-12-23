import type { Target } from '../../../src/core/pipeline/target.ts'
import { roomKey } from '../../../src/core/bot/room.ts'
import type { ChatLogFacade } from '../../../src/types/plugin/ctx.ts'

interface JournalRow {
  t: number
  chatId: string
  who: string
  text: string
  uid?: string
  forgottenAt?: number
}

interface DailyLog {
  readChatLog(day: string): Promise<JournalRow[]>
  logChat(room: string, who: string, text: string, uid?: string): Promise<boolean | void>
}

export const journalRoom = (target: Target) => roomKey(target)

export function createPluginJournal(source: DailyLog | ((target: Target) => DailyLog | undefined)): ChatLogFacade {
  const journal = (target: Target) => typeof source === 'function' ? source(target) : source
  return {
    async read(target, day) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw Error('日期格式应为 YYYY-MM-DD')
      const room = journalRoom(target)
      return (await journal(target)?.readChatLog(day) ?? [])
        .filter((row) => row.chatId === room && !row.forgottenAt)
        .map(({ t, who, text, uid }) => ({ target: { ...target }, t, who, text, userId: uid }))
    },
    async append(target, who, text, userId) {
      return (await journal(target)?.logChat(journalRoom(target), who, text, userId)) === true
    },
  }
}
