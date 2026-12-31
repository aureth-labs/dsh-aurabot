import { searchableText } from './inspect.ts'
import { reviewCategory } from '../../../src/core/config/shape/outbound-patterns.ts'
import { isOwnerVerification } from '../../../src/core/bot/owner-pairing.ts'
import { trustedPrivateReply } from '../../../src/core/bot/review.ts'
import type { Element, Ctx } from '../../sdk/aurabot.d.ts'

const metadata = ['alt', 'title', 'name', 'filename', 'href', 'url', 'src']
function searchable(elements: Element[]) {
  const text: string[] = [],
    fields: string[] = []
  const visit = (el: Element) => {
    if (el.type === 'text') text.push(String(el.attrs.content || ''))
    if (el.type === 'br') text.push('\n')
    for (const key of metadata) {
      const value = el.attrs[key]
      const upload =
        ['src', 'url'].includes(key) &&
        ['image', 'audio', 'voice', 'video', 'file'].includes(el.type)
      if (
        upload &&
        typeof value === 'string' &&
        /^(?:file:|[a-z]:[\\/]|\/(?!\/)|\\\\)/i.test(value)
      )
        continue
      if (typeof value === 'string' && !(upload && /^(?:data:|base64:\/\/)/i.test(value)))
        fields.push(value)
    }
    el.children?.forEach(visit)
  }
  elements.forEach(visit)
  return [text.join(''), ...fields].flatMap(searchableText)
}

export function apply(ctx: Ctx) {
  let saved = ''
  let expressions: { pattern: RegExp; category: ReturnType<typeof reviewCategory> }[] = []
  let invalid = false
  ctx.on('before-send', (event) => {
    if (trustedPrivateReply(event)) return
    const { elements, platform, botId } = event
    const patterns = ctx.config.patterns ?? []
    const revision = JSON.stringify(patterns)
    if (saved !== revision) {
      saved = revision
      try {
        expressions = patterns.filter(Boolean).map(source => ({
          pattern: new RegExp(source, 'iu'), category: reviewCategory(source),
        }))
        invalid = false
      } catch {
        invalid = true
        ctx.logger.warn('出站正则格式无效，发送已暂停')
      }
    }
    if (invalid) {
      event.review = 'invalid'
      return false
    }
    const content = searchable(elements)
    const verification = isOwnerVerification(event)
    const match = expressions.find(({ pattern, category }) =>
      !(verification && category === 'credential') &&
      content.some(field => pattern.test(field) || pattern.test(field.normalize('NFKC'))))
    if (match) {
      event.review = match.category
      ctx.logger.warn('已拦截含敏感内容的出站消息（' + platform + ' / ' + botId + '）')
      return false
    }
  })
}
