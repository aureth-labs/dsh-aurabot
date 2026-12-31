import { fencedParts } from './code-fences.ts'

// 只允许明确引用、不带属性的单个 HTML 块标签，不给任意 XML 或工具协议放行。
export const blockTag = /^<\/?(?:div|p|h[1-6]|ul|ol|li|dl|dt|dd|pre|blockquote|section|article|aside|header|footer|main|nav|figure|figcaption|table|thead|tbody|tfoot|tr|th|td|details|summary|hr|address|form|fieldset)\s*\/?>$/i

export function renderInlineTags(text: string, literal = (tag: string) => tag) {
  if (!text.includes('`') || !text.includes('<')) return text
  return fencedParts(text).map(({ code, value }) => code ? value :
    value.replace(/`([^`\n]+)`/g, (whole, body) => blockTag.test(body) ? literal(body) : whole),
  ).join('')
}
