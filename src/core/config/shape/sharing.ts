// 旧版自动写入 owner。使用独立的 owner-only 值，避免下次读取时覆盖用户的新选择。
export function resolveSharing(value: unknown, legacyEnabled?: boolean) {
  if (value === 'off' || value === false) return 'off'
  if (value === 'owner-only' || value === 'all') return value
  return legacyEnabled === false ? 'off' : 'all'
}
