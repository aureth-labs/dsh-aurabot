/** 只接受平台的来源消息编号。空值和适配器的无消息占位值不参与被动回复。 */
export function sourceMessageId(value: unknown): string | undefined {
  if (typeof value !== 'string' && typeof value !== 'number') return
  const id = String(value).trim()
  return id && id !== '0' ? id : undefined
}
