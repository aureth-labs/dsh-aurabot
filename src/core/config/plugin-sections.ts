// 框架自带的基础能力不写入插件树。只使用随框架发布的实现，不能借此自动运行同名本地插件。
export const frameworkDefaults: ReadonlySet<string> = new Set([
  'llm', 'persona', 'chat', 'owner-commands', 'chat-tools', 'image-recovery',
  'memory', 'mood', 'stickers', 'purpose', 'gallery',
])

export const sectionsByPlugin: Record<string, string[]> = {
  browser: ['browser'],
  voice: ['voice'],
  imagegen: ['imageGen'],
  video: ['video'],
  stickers: ['stickers'],
  song: ['song'],
  mood: ['mood'],
  memory: ['memory'],
  purpose: ['speakUp'],
  llm: ['chatModels', 'chatEfforts'],
  persona: ['personaLook'],
  chat: ['group', 'chat', 'chatRooms', 'files', 'media'],
}

// 全局模型、人格资料和工作区不属于某个覆盖实例。删除、复制或重置覆盖时不能带走这些值。
export function instanceSections(id: string, canvas: boolean) {
  const sections = sectionsByPlugin[id] ?? []
  if (!canvas) return sections
  if (id === 'llm' || id === 'persona') return []
  if (id === 'chat') return sections.filter(key => key !== 'files' && key !== 'media')
  return sections
}
