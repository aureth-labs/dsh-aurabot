import type { CanvasTree, CanvasGroup, CanvasInstance } from '../../src/core/config/canvas/types.ts'

export type GroupEntry = CanvasGroup | CanvasInstance
export type GroupCatalog = Omit<CanvasTree, 'format'>

export function groupView(tree: GroupCatalog, selected: string) {
  const groups = new Map(tree.groups.map(row => [row.id, row]))
  const current = groups.get(selected) ?? groups.get(tree.rootId)!
  const path = (group: CanvasGroup) => {
    const result: CanvasGroup[] = []
    for (let row = group; row; row = groups.get(row.parentId)) result.push(row)
    return result.reverse()
  }
  const breadcrumbs = path(current)
  const children: GroupEntry[] = [
    ...tree.groups.filter(row => row.parentId === current.id),
    ...tree.instances.filter(row => row.groupId === current.id),
  ].sort((a, b) => a.order - b.order)
  // 目录文件的读取顺序可能与侧栏顺序不同。沿每层保存的顺序列出目标。
  const subgroups = new Map<string, CanvasGroup[]>()
  for (const row of tree.groups) {
    const siblings = subgroups.get(row.parentId) ?? []
    siblings.push(row)
    subgroups.set(row.parentId, siblings)
  }
  const ordered: CanvasGroup[] = []
  const pending = [groups.get(tree.rootId)!]
  while (pending.length) {
    const row = pending.pop()!
    ordered.push(row)
    pending.push(...(subgroups.get(row.id) ?? []).sort((a, b) => b.order - a.order))
  }
  const destinations = ordered.map(row => {
    const chain = path(row)
    return {
      label: chain.map(group => group.label).join(' / '),
      value: row.id,
      ancestors: chain.map(group => group.id),
    }
  })
  return {
    current, children, breadcrumbs,
    frozen: breadcrumbs.some(row => !row.enabled),
    destinations: (id: string) => destinations.filter(option => !option.ancestors.includes(id)),
    shift(index: number, by: -1 | 1) {
      if (!children[index + by]) return
      return {
        type: 'move', id: children[index].id, groupId: current.id,
        before: children[index + (by === -1 ? -1 : 2)]?.id,
      } as const
    },
  }
}

export function groupRegistrations(children: GroupEntry[], modules: any[]) {
  const byId = new Map(modules.map(row => [row.id, row]))
  const entries = new Map<string, { label: string; status: any; instance: CanvasInstance }>()
  for (const row of children) {
    if ('parentId' in row) continue
    const mod = byId.get(row.moduleId)
    const instance = row.instance ? mod?.instances?.find(item => item.id === row.instance) : mod
    const name = mod?.name || row.moduleId
    entries.set(row.id, {
      instance: row, status: instance?.running ? instance : undefined,
      label: row.label || (row.instance ? name + ' · ' + row.instance.slice(0, 8) : name),
    })
  }
  const list = [...entries.values()]
  const count = (get: (item: any) => string[]) =>
    list.reduce((n, { status }) => n + (status ? get(status)?.length ?? 0 : 0), 0)
  return {
    entries, list,
    services: count(row => row.services),
    commands: count(row => row.commands),
    tools: count(row => row.tools),
    renderers: count(row => row.renderers?.components),
  }
}

// 未创建过的过滤器不会出现在运行状态目录里，只有添加配置时才提供入口。
export function groupPlugins(tree: GroupCatalog, mods: any[], query: string, groupId = tree.rootId) {
  const existing = new Set(tree.instances.map(row => row.moduleId))
  const items = mods.filter(row => !['chat-tools', 'image-recovery'].includes(row.id))
  if (!items.some(row => row.id === 'filter'))
    items.unshift({ id: 'filter', name: '过滤器', reusable: true, builtin: true })
  const match = query.trim().toLowerCase()
  return items.filter(row => [row.name, row.id, row.author, row.description].join(' ').toLowerCase().includes(match)).map(row => ({
    id: row.id, name: row.name || row.id, description: row.description || '',
    kind: row.navigationKind || row.kind || 'plugin',
    source: row.localDevelopment ? '本地插件' : row.community || !row.builtin ? '社区插件' : '内置插件',
    reason: row.id === 'hook' && groupId !== tree.rootId ? '仅限全局设置' : (!row.reusable && existing.has(row.id))
      ? '仅允许一份配置' : '',
  }))
}
