import { redact } from '../../support/log/redact.ts'
import type { PromptSources } from '../../../security/leak-guard.ts'
import { estimateText } from './context.ts'
import type { RequestBody, RequestKind, RequestPart } from './request-types.ts'

const secret = /^(?:authorization|proxyauthorization|cookie|setcookie|headers?|(?:x|openai)?apikey|(?:api|auth|access|refresh|session|id|bearer)?token|(?:client|app)?secret|password|passwd|credential[s]?|signature|privatekey|signedurl)$/i
const media = /^(?:image|audio|video|file|document|input_image|input_audio|input_file|output_image|image_url)$/i

export function safeText(value: unknown) {
  return redact(String(value ?? '')
    .replace(/data:[\w.+/-]+(?:;[\w=.-]+)*;base64,[\w+/=_-]+/gi, '[已省略内嵌文件]')
    .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1***@')
    .replace(/(https?:\/\/[^\s?#"'<>]+)\?[^\s"'<>]+/gi, '$1?***')
    .replace(/((?:api[_-]?key|(?:access|refresh|auth|session)?[_-]?token|authorization|cookie|password|secret)["']?\s*[:=]\s*)(["'])(?:\\.|(?!\2)[^\\\n])*\2/gi, '$1$2***$2'))
}

function scrub(value: any, depth = 0): any {
  if (depth > 64) return '[嵌套层级过深]'
  if (typeof value === 'string') {
    if (value.length > 1024 && /^[A-Za-z0-9+/=_-]+$/.test(value) && /[+/=]/.test(value))
      return '[已省略编码数据]'
    return safeText(value)
  }
  if (Array.isArray(value)) return value.map(item => scrub(item, depth + 1))
  if (value && typeof value === 'object') {
    const result = Object.create(null)
    for (const [key, item] of Object.entries(value)) {
      const name = key.replace(/[-_]/g, '')
      if (secret.test(name)) result[key] = '***'
      else if (typeof item === 'string' && /^(data|image|audio|b64json|filedata|base64)$/i.test(name) &&
        (value.type === 'base64' || item.length > 1024)) result[key] = '[已省略文件数据]'
      else result[key] = scrub(item, depth + 1)
    }
    return result
  }
  return value
}

export function safeBody(value: unknown) {
  // Take a detached JSON snapshot. Never retain AbortSignals, callbacks or transport objects.
  return scrub(JSON.parse(JSON.stringify(value ?? null)))
}

const titles: Record<string, string> = {
  aurabot_system: '框架提示词', aurabot_persona: '人格设定', 'aurabot:chat': '会话规则',
  aurabot_rules_social: '社交规则', aurabot_rules_private: '私聊规则',
  aurabot_rules_group_owner: '群聊规则',
}
const format = (value: any): string => typeof value === 'string' ? value : JSON.stringify(value, null, 2) || ''
const newlines = (value: string) => value.replaceAll('\r\n', '\n')

// Source names are annotations only. A section must occur verbatim in this payload.
function sourcesFor(sources?: PromptSources) {
  const entries = [...(sources?.system ?? []), ...(sources?.sections ?? [])]
  return entries.filter(([, value]) => value?.trim()).map(([key, value]) => ({
    label: titles[key] || key.split(':section:').at(-1) || key,
    text: newlines(safeText(value)).trim(),
  })).sort((a, b) => b.text.length - a.text.length)
}

export function requestContent(payload: unknown, sources?: PromptSources, note?: string): RequestBody {
  const body = safeBody(payload)
  const parts: RequestPart[] = []
  const names = sourcesFor(sources)
  const add = (kind: RequestKind, title: string, path: string, item: unknown) => {
    const text = format(item)
    if (!text.trim()) return
    const estimate = estimateText(typeof item === 'string' ? text : JSON.stringify(item))
    parts.push({ kind, title: safeText(title).slice(0, 256), path, text, estimate })
  }
  function system(value: any, path: string) {
    const text = newlines(format(value))
    const found: Array<{ label: string; from: number; to: number }> = []
    for (const item of names) {
      const from = text.indexOf(item.text)
      const to = from + item.text.length
      if (from < 0 || found.some(s => from < s.to && to > s.from)) continue
      found.push({ label: item.label, from, to })
    }
    let offset = 0
    for (const section of found.sort((a, b) => a.from - b.from)) {
      add('system', '系统提示词', path, text.slice(offset, section.from))
      add('system', section.label, path, text.slice(section.from, section.to))
      offset = section.to
    }
    add('system', '系统提示词', path, text.slice(offset))
  }
  let turn = 0
  function message(item: any, path: string, defaultRole = 'user') {
    if (item == null) return
    const role = item.role || defaultRole
    const isTool = /^(tool|function)$/.test(role) || /^(function_call_output|tool_result|tool-result)$/.test(item.type)
    const isSystem = role === 'system' || role === 'developer'
    const isContext = /^(runtime-context|memory|time-context)$/.test(item.source?.kind)
    const key = ['content', 'parts', 'output'].find(key => Object.hasOwn(item, key))
    const content = key ? item[key] : item
    const blocks = Array.isArray(content) ? content : [content]
    if (role === 'user' && !isTool && !isContext &&
      blocks.some(b => b != null && !b.functionResponse && !/^(tool_result|tool-result|function_call)$/.test(b.type))) turn++
    blocks.forEach((block, i) => {
      if (block == null) return
      const loc = path + (key ? '.' + key : '') + (Array.isArray(content) ? '[' + i + ']' : '')
      const val = block.text ?? block
      const textPath = block.text == null ? loc : loc + '.text'
      if (media.test(block.type) || block.inlineData || block.fileData || block.image_url)
        add('files', block.mimeType || block.type || '附件', loc, block)
      else if (isTool || /^(tool_result|tool-result)$/.test(block.type) || block.functionResponse)
        add('results', item.name || block.name || block.functionResponse?.name || '工具结果', loc, block)
      else if (isSystem) system(val, textPath)
      else if (isContext) add('memory', '运行时上下文', textPath, val)
      else if (/^(function_call|tool_use|tool-call)$/.test(block.type) || block.functionCall)
        add('conversation', '调用 ' + (block.name || block.functionCall?.name || '工具'), loc, block)
      else add('conversation', '第 ' + Math.max(1, turn) + ' 轮 · ' +
        (role === 'assistant' || role === 'model' ? '助手' : '用户'), textPath, val)
    })
    if (key && item.tool_calls) add('conversation', '工具调用', path + '.tool_calls', item.tool_calls)
  }
  for (const key of ['system', 'instructions', 'systemInstruction', 'system_instruction']) {
    if (body?.[key] != null) message(body[key], key, 'system')
  }
  for (const key of ['messages', 'input', 'contents', 'prompt']) {
    const value = body?.[key]
    if (Array.isArray(value)) value.forEach((item, i) => message(item, key + '[' + i + ']'))
    else if (value != null) message(value, key)
  }
  if (Array.isArray(body?.tools)) body.tools.forEach((tool, i) =>
    add('tools', tool?.function?.name || tool?.name || tool?.type || '工具', 'tools[' + i + ']', tool))
  if (!parts.length && body != null) add('other', '请求正文', '$', body)
  return { body, parts, note }
}
