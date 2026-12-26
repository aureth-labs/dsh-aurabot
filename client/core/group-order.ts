import type { GroupCatalog, GroupEntry } from './canvas.ts'
import { rootSingleton, siblingOrder } from '../../src/core/config/canvas/placement.ts'

// The global settings link is a shortcut, never a scope or a server-side UUID.
export const GLOBAL_LINK = ':global-settings'
export const globalOrderKey = (rootId: string) => 'global-position:' + rootId
export type Edge = 'before' | 'after' | 'inside'
export const rowParent = (row: GroupEntry) => 'parentId' in row ? row.parentId : row.groupId

// Drag operations refer to saved UUIDs, never a filtered index in the navigation bar.
export function groupOrder(tree: GroupCatalog, preceding?: readonly string[]) {
  const nodes = new Map<string, GroupEntry>()
  const children = new Map<string, GroupEntry[]>(tree.groups.map(g => [g.id, []]))
  for (const row of [...tree.groups, ...tree.instances]) {
    nodes.set(row.id, row)
    children.get(rowParent(row))?.push(row)
  }
  for (const entries of children.values()) entries.sort(siblingOrder)
  if (preceding) {
    const root = children.get(tree.rootId)!
    const keys = new Set(preceding)
    const slot = root.filter(entry => keys.has(entry.id)).length
    const link = { id: GLOBAL_LINK, groupId: tree.rootId, order: slot, label: '全局设置',
      moduleId: GLOBAL_LINK, instance: '', packageId: '' }
    nodes.set(link.id, link)
    root.splice(slot, 0, link)
  }
  const ancestors = (id: string) => {
    const result: string[] = []
    for (let row = nodes.get(id); row && rowParent(row); row = nodes.get(rowParent(row)))
      result.push(rowParent(row))
    return result
  }
  const dirtySubtree = (id: string, dirty: Set<string>) => {
    for (const item of dirty) if (item === id || ancestors(item).includes(id)) return true
    return false
  }
  function move(id: string, target: string, edge: Edge) {
    const source = nodes.get(id)
    if (target === GLOBAL_LINK && edge === 'inside') {
      if (!source || rowParent(source) === tree.rootId) return
      target = tree.rootId
    }
    const over = nodes.get(target)
    if (!source || !over || source.id === tree.rootId || source === over) return
    const groupId = edge === 'inside' ? target : rowParent(over)
    if ('moduleId' in source && (id === GLOBAL_LINK || rootSingleton(source.moduleId)) && groupId !== tree.rootId) return
    const siblings = children.get(groupId)
    if (!siblings || id === groupId || ancestors(groupId).includes(id)) return
    const rest = siblings.filter(row => row.id !== id)
    const index = edge === 'inside' ? rest.length :
      rest.indexOf(over) + (edge === 'after' ? 1 : 0)
    if (rowParent(source) === groupId && siblings.indexOf(source) === index) return
    return { type: 'move' as const, id, groupId, before: rest[index]?.id }
  }
  return { rootId: tree.rootId, revision: tree.revision, nodes, children, ancestors, dirtySubtree, move }
}
export type GroupOrder = ReturnType<typeof groupOrder>

// Split a visible move into a real change of plugin order and a local shortcut
// position. Crossing the shortcut alone must never restart or move a plugin.
export function navigationMove(index: GroupOrder, move: ReturnType<GroupOrder['move']>) {
  if (!move) return
  const root = index.children.get(index.rootId)!
  const before = root.map(row => row.id)
  const after = before.filter(id => id !== move.id)
  if (move.groupId === index.rootId) {
    const slot = move.before ? after.indexOf(move.before) : after.length
    if (slot < 0) return
    after.splice(slot, 0, move.id)
  }
  const position = after.indexOf(GLOBAL_LINK)
  if (position < 0) return { change: move, preceding: undefined }
  const preceding = after.slice(0, position)
  const real = after.filter(id => id !== GLOBAL_LINK)
  const previous = before.filter(id => id !== GLOBAL_LINK)
  const local = move.id === GLOBAL_LINK || (move.groupId === index.rootId &&
    real.length === previous.length && real.every((id, i) => id === previous[i]))
  const change = local ? undefined : move.before === GLOBAL_LINK
    ? { ...move, before: after[position + 1] } : move
  return { change, preceding }
}

// 没有在目录中央停稳时，经过子项只允许对原层级的兄弟节点排序。
export function dragPlacement(index: GroupOrder, source: string, over: string, ratio: number, armed: boolean) {
  const item = index.nodes.get(source)
  if (!item || !index.nodes.has(over)) return
  if (armed && hitEdge(index, over, ratio) === 'inside') return { target: over, edge: 'inside' as const }
  const parent = rowParent(item)
  const target = [over, ...index.ancestors(over)].find(key => rowParent(index.nodes.get(key)) === parent)
  if (!target || target === source) return
  return { target, edge: target === over && ratio < .5 ? 'before' as const : 'after' as const }
}

export function edgeVelocity(y: number, top: number, bottom: number) {
  const band = Math.min(76, (bottom - top) / 4)
  if (band <= 0) return 0
  const distance = y < top + band ? y - top - band : Math.max(0, y - bottom + band)
  if (!distance) return 0
  return Math.sign(distance) * (65 + 740 * Math.min(1, Math.abs(distance) / band) ** 2)
}

export function hitEdge(index: GroupOrder, target: string, ratio: number): Edge {
  if (target === index.rootId) return 'inside'
  if ((target === GLOBAL_LINK || index.children.has(target)) && ratio >= .25 && ratio <= .75) return 'inside'
  return ratio < .5 ? 'before' : 'after'
}
