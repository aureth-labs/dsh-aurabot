const protocolLabels: Record<string, string> = {
  'adapter-sandbox': '聊天沙盒',
  'adapter-onebot': 'OneBot v11',
  'adapter-onebot-notrainmeow': 'OneBot v11 · NotRainMeow',
  'adapter-qq-official': 'QQ 官方开放平台',
  'adapter-yunhu': '云湖',
  'adapter-iirose': '蔷薇花园',
  'adapter-bilibili': '哔哩哔哩',
  'adapter-satori': 'Satori 协议',
  'adapter-telegram': 'Telegram Bot API',
}

export function adapterLabel(adapter: { id: string; name: string }) {
  const slug = adapter.id.split('/').pop()
  if (slug && adapter.name === slug && protocolLabels[slug]) return protocolLabels[slug]
  return protocolLabels[adapter.id] || adapter.name || adapter.id
}
