import type { FeedMessage } from '../../types/core/feed-message.ts'

// A receipt sometimes has no guild. Only associate it with a known server
// when there is a single possible destination for this account and room.
export function indexFeedGuilds(rows: FeedMessage[]) {
  const guilds = new Map<string, string | null>()
  const keyOf = (m: FeedMessage) => JSON.stringify([m.platform, m.botId, m.selfId, m.type, m.room])
  for (const row of rows) {
    if (row.outgoing && !row.guildId && !row.guildHint) continue
    const key = keyOf(row)
    const guild = row.guildId || row.guildHint || ''
    guilds.set(key, guilds.has(key) && guilds.get(key) !== guild ? null : guild)
  }
  return (row: FeedMessage) => row.guildHint === null ? null : guilds.get(keyOf(row))
}
