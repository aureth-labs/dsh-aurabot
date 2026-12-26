// This module is also used by the browser. Keep it free of loader and Node dependencies.
const rootOnly = new Set([
  'hook', 'adapter-sandbox', 'database-sqlite', 'database', 'browser', 'ffmpeg',
  'asr', 'subscriptions', 'mood', 'memory', 'owner-commands', 'purpose', 'meme-wiki',
  'autotelic', 'gif-to-grid',
])

export function rootSingleton(id: string | undefined) {
  if (typeof id !== 'string' || !id) return false
  const key = id.toLowerCase()
  // subscriptions was originally stored in the local namespace. Never match a
  // community package just because it happens to have the same unscoped name.
  return key === '@local/subscriptions' || rootOnly.has(key.replace(/^@aurabot-plugin\//, ''))
}

type Ordered = { id: string; order: number }

// File enumeration and the plugin catalog have no display order. Use the
// persisted mixed sibling list (plugins AND folders) everywhere.
export const siblingOrder = (a: Ordered, b: Ordered) =>
  a.order - b.order || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)

export function appendOrder(siblings: readonly Ordered[]) {
  let max = -1
  for (const row of siblings) max = Math.max(max, row.order)
  return max + 1
}
