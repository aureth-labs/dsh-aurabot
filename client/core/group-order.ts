import type { GroupCatalog, GroupEntry } from './canvas.ts'

export type Edge = 'before' | 'after' | 'inside'
export const rowParent = (row: GroupEntry) => 'parentId' in row ? row.parentId : row.groupId

// Drag operations refer to saved UUIDs, never a filtered index in the navigation bar.
export function groupOrder(tree: GroupCatalog, rootLists?: Map<string, string>) {
  const nodes = new Map<string, GroupEntry>()
  const children = new Map<string, GroupEntry[]>(tree.groups.map(g => [g.id, []]))
  for (const row of [...tree.groups, ...tree.instances]) {
    nodes.set(row.id, row)
    children.get(rowParent(row))?.push(row)
  }
  for (const entries of children.values()) entries.sort((a, b) => a.order - b.order)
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
    const over = nodes.get(target)
    if (!source || !over || source.id === tree.rootId || source === over ||
        ('moduleId' in source && source.moduleId === 'hook')) return
    const groupId = edge === 'inside' ? target : rowParent(over)
    // 根目录按来源分类展示，跨分类插队没有对应的可见落点。分组内则混排。
    if (rootLists && groupId === tree.rootId) {
      if (edge === 'inside' && rowParent(source) === groupId) return
      if (edge !== 'inside' && rootLists.get(id) !== rootLists.get(target)) return
    }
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

export function hitEdge(index: GroupOrder, target: string, ratio: number): Edge {
  if (target === index.rootId) return 'inside'
  if (index.children.has(target) && ratio >= .25 && ratio <= .75) return 'inside'
  return ratio < .5 ? 'before' : 'after'
}
