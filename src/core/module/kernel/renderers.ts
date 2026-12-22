import { standardMessageElements } from '../../message/satori/satori.ts'
import type { BotLike } from '../../../types/adapter/bot.ts'
import { withAuraToolPrefix } from '../../../tools/index.ts'
import type { ModuleRecord } from '../loader.ts'

// These reply elements are handled by the built-in chat delivery pipeline,
// independently of Satori component registration.
const replyTags = new Map([
  ['voice', ['voice']],
  ['stickers', ['sticker']],
  ['chat', ['message', 'text', 'img', 'file', 'quote', 'reply']],
])

export function rendererInfo(
  rec: Pick<ModuleRecord, 'source' | 'moduleId' | 'components' | 'key' | 'def'>,
  bots: readonly BotLike[],
  instanceOf?: (platform: string, id: string) => string | undefined,
) {
  const components = [...new Set(rec.components?.values())]
  const reply = rec.source === 'builtin' ? replyTags.get(rec.moduleId) : undefined
  const imageTool = rec.source === 'builtin' && rec.moduleId === 'imagegen'
    ? withAuraToolPrefix('draw_image')
    : undefined
  if (rec.def.kind !== 'adapter')
    return components.length || reply || imageTool ? { components, reply, imageTool } : undefined

  const standard = new Set<string>()
  const extensions = new Set<string>()
  let reported = false
  for (const bot of bots) {
    if (instanceOf?.(bot.platform, bot.id) !== rec.key) continue
    try {
      for (const name of Object.keys(bot.replyElements ?? {})) extensions.add(name)
    } catch {
      // An adapter can be disconnecting while the panel is reading its status.
    }
    for (const [cap, name] of standardMessageElements) {
      for (const type of ['private', 'group', 'channel'] as const) {
        try {
          const supported = bot.supports(cap, type)
          reported = true
          if (supported) {
            standard.add(name)
            break
          }
        } catch {
          // Unsupported target types must not hide other capabilities.
        }
      }
    }
  }
  return { components, standard: [...standard], extensions: [...extensions], reported }
}
