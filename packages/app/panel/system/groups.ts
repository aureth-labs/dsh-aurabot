import { canvasCatalog } from '../../../../src/core/config/state/files.ts'
import { configRevision } from '../../../../src/core/config/index.ts'
import { UUID } from '../../../../src/core/config/canvas/tree.ts'
import type { TreeEdit } from '../../../../src/core/config/canvas/edit.ts'

function uuid(value: unknown): string {
  if (typeof value !== 'string' || !UUID.test(value)) throw Error('分组或实例 ID 无效')
  return value
}

function label(value: unknown) {
  if (typeof value !== 'string' || !value.trim()) throw Error('请输入分组名称')
  return value.trim()
}

// 客户端只提交一个操作，不能覆盖整棵树、实例状态或插件声明。
function parseChange(change): Exclude<TreeEdit, { type: 'disable' }> {
  switch (change?.type) {
    case 'add':
      return { type: 'add', parentId: uuid(change.parentId), label: label(change.label) }
    case 'move':
      return {
        type: 'move', id: uuid(change.id), groupId: uuid(change.groupId),
        before: change.before === undefined ? undefined : uuid(change.before),
      }
    case 'update': {
      const { enabled, label: name } = change
      if (enabled === undefined && name === undefined) throw Error('请指定分组名称或开关')
      if (enabled !== undefined && typeof enabled !== 'boolean') throw Error('分组开关无效')
      return { type: 'update', id: uuid(change.id), enabled, label: name === undefined ? undefined : label(name) }
    }
    case 'remove':
      return { type: 'remove', id: uuid(change.id) }
    default:
      throw Error('无效的分组操作')
  }
}

export function registerGroupRoutes({ route, readBody }, mods) {
  route('/modules/tree', (req) => {
    if (req.method !== 'GET') return { ok: false, message: '请使用 GET' }
    return { ok: true, ...canvasCatalog() }
  })

  route('/modules/tree/edit', async (req) => {
    if (req.method !== 'POST' || !/^application\/json(?:\s*;|$)/i.test(req.headers?.['content-type'] || ''))
      return { ok: false, message: '请使用 POST JSON 请求' }
    try {
      const { revision, change, dirty = [] } = await readBody(req) ?? {}
      if (!Number.isSafeInteger(revision) || revision < 0 || !Array.isArray(dirty))
        throw Error('无效的分组请求')
      const pending = new Set<string>(dirty.map(uuid))
      let copy
      let created
      if (change?.type === 'reload') {
        await mods.reloadBranch(uuid(change.id), revision, pending)
      } else if (change?.type === 'instance') {
        if (typeof change.moduleId !== 'string' || !change.moduleId) throw Error('插件名称无效')
        created = await mods.addGroupInstance(change.moduleId, uuid(change.groupId), revision)
      } else if (change?.type === 'copy') {
        if (change.preview !== undefined && typeof change.preview !== 'boolean')
          throw Error('复制选项无效')
        copy = mods.cloneGroup({ id: uuid(change.id), revision, dirty: pending, preview: change.preview })
      } else {
        await mods.changeGroup(parseChange(change), revision, pending)
      }
      return { ok: true, ...canvasCatalog(), configRevision: configRevision(), copy, created }
    } catch (error) {
      return { ok: false, message: error.message }
    }
  })
}
