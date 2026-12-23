import { randomUUID } from 'node:crypto'
import { bindInstances, emptyTree } from '../../src/core/config/canvas/tree.ts'
import { groupState } from '../../src/core/module/kernel/groups.ts'
import { createGroupAccess } from '../../src/core/module/kernel/group-access.ts'

// 建立一个有过滤器的子组，其他实例留在根目录。配置替换后旧工具句柄也要重新判断。
export function filterGroup(key, bot = {}) {
  const [id, instance = ''] = key.split('@')
  const adapterId = randomUUID()
  const tree = bindInstances(emptyTree(), [
    { id: 'gateway', instance: '', uuid: adapterId },
    { id: 'filter', instance: '', uuid: randomUUID() },
    { id, instance, uuid: randomUUID() },
  ])
  const groupId = randomUUID()
  tree.groups.push({ id: groupId, label: '限定', parentId: tree.rootId, order: 10, enabled: true })
  for (const row of tree.instances) if (row.moduleId !== 'gateway') row.groupId = groupId
  const state = groupState(tree)
  let cfg = {}
  const { allows } = createGroupAccess({
    state: () => state, config: () => cfg,
    bot: () => bot, instanceOf: () => 'gateway',
  })
  return {
    adapterId, allows,
    set(rule) {
      cfg = rule ? { modules: { filter: { enabled: true } }, ext: { filter: { rule } } } : {}
    },
  }
}
