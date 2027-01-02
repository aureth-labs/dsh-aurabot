import type { RequestDetail, RequestKind, RequestPart, RequestRow } from '../../../../src/core/llm/usage/request-types.ts'

export const kinds: Record<RequestKind, string> = {
  system: '系统提示词', tools: '工具定义', memory: '运行时上下文', files: '附件',
  results: '工具结果', conversation: '会话内容', other: '其他',
}
export const states = { success: '成功', error: '失败', cancelled: '已取消', running: '进行中' }
export const origins = { http: 'HTTP 请求', dsh: 'DSH 入参', provider: '服务入参' }
export const fmt = (n?: number) => n == null ? '—' : n < 1000 ? String(n) :
  (n < 1e6 ? +(n / 1000).toFixed(1) + 'K' : +(n / 1e6).toFixed(2) + 'M')
export const duration = (ms?: number) => ms == null ? '—' : ms < 1000 ? ms + ' ms' : +(ms / 1000).toFixed(2) + ' s'
export const cacheRatio = (r: RequestRow) => r.cached == null || !r.input ? undefined :
  Math.min(100, r.cached / r.input * 100)
export const clock = (at: number) => new Date(at).toLocaleTimeString('zh-CN', { hour12: false })
export const summary = (r: RequestRow) => r.total != null ? fmt(r.total) + ' Token'
  : r.input != null ? '输入 ' + fmt(r.input) : r.estimate ? '输入约 ' + fmt(r.estimate) : '用量未知'

export type PartGroup = {
  kind: RequestKind
  title: string
  tokens: number
  items: Array<RequestPart & { tokens: number }>
}

// Attribute the known input total by relative text weights. Running totals keep rounding additive.
export function groupsFor(detail: RequestDetail): PartGroup[] {
  const groups = new Map<string, PartGroup>()
  let seen = 0, allocated = 0
  const ratio = detail.estimate ? (detail.input ?? detail.estimate) / detail.estimate : 0
  for (const part of detail.parts) {
    const key = part.kind + '/' + part.title
    const group = groups.get(key) ?? { kind: part.kind, title: part.title, tokens: 0, items: [] }
    seen += part.estimate
    const tokens = Math.round(seen * ratio) - allocated
    allocated += tokens
    group.tokens += tokens
    group.items.push({ ...part, tokens })
    groups.set(key, group)
  }
  return [...groups.values()].sort((a, b) => b.tokens - a.tokens)
}

export interface Tile {
  kind: RequestKind | 'space'
  title: string
  tokens: number
  groups: PartGroup[]
}

type Rect = { x: number; y: number; width: number; height: number }

// Split along the longer side, keeping related sections together and small items accessible.
function divide<T extends { tokens: number }>(items: T[], box: Rect, place: (item: T, rect: Rect) => void) {
  if (!items.length) return
  if (items.length === 1) return place(items[0], box)
  const total = items.reduce((sum, item) => sum + item.tokens, 0)
  let cut = 1, left = items[0].tokens
  while (cut + 1 < items.length && Math.abs(total / 2 - left - items[cut].tokens) < Math.abs(total / 2 - left))
    left += items[cut++].tokens
  const fraction = left / total
  const a = { ...box }, b = { ...box }
  if (box.width >= box.height) {
    a.width *= fraction
    b.x += a.width
    b.width -= a.width
  } else {
    a.height *= fraction
    b.y += a.height
    b.height -= a.height
  }
  divide(items.slice(0, cut), a, place)
  divide(items.slice(cut), b, place)
}

export function contextMap(groups: PartGroup[], remaining: number, aspect = 3.2) {
  const categories: Tile[] = []
  for (const [kind, title] of Object.entries(kinds)) {
    const items = groups.filter(g => g.kind === kind)
    const tokens = items.reduce((total, g) => total + g.tokens, 0)
    if (tokens) categories.push({ kind: kind as RequestKind, title, tokens, groups: items })
  }
  if (remaining > 0) categories.push({ kind: 'space', title: '剩余空间', tokens: remaining, groups: [] })
  const tiles: Array<Tile & Rect> = []
  const total = categories.reduce((sum, c) => sum + c.tokens, 0)
  divide(categories, { x: 0, y: 0, width: aspect * 100, height: 100 }, (category, box) => {
    const items = category.groups.filter(g => g.tokens > 0)
    if (items.length < 2 || category.tokens < total * .075) {
      tiles.push({ ...category, ...box, title: items.length === 1 ? items[0].title : category.title })
      return
    }
    const parts: Tile[] = []
    for (const group of items) {
      if (parts.length >= 4 || group.tokens < total * .025) break
      parts.push({ ...group, groups: [group] })
    }
    const rest = items.slice(parts.length)
    if (rest.length) parts.push({
      kind: category.kind, title: rest.length === 1 ? rest[0].title : '另 ' + rest.length + ' 项',
      tokens: rest.reduce((sum, g) => sum + g.tokens, 0), groups: rest,
    })
    divide(parts, box, (tile, area) => tiles.push({ ...tile, ...area }))
  })
  return { categories, tiles, total }
}
