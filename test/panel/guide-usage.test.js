import test from 'node:test'
import assert from 'node:assert/strict'
import { cancelSlot, untouchedSettings, reconcileGuideRequests } from '../../packages/app/panel/platform/guide-slot.ts'
import { createOwnerPairing } from '../../src/core/bot/owner-pairing.ts'
import { DEFAULTS } from '../../src/core/config/shape/defaults.ts'
import { distribution } from '../../client/core/ui/distribution.ts'
import { groupPlugins } from '../../client/core/canvas.ts'

test('只有当前接入向导的槽位允许撤销，重复关闭与同名重建不会误删', () => {
  const request = 'b'.repeat(32)
  const slot = { id: 'uuid', groupId: 'root', moduleId: 'qq', instance: '', enabled: false }
  const cancel = (row, creation = '', empty = true, bound = false, key = 'qq') =>
    cancelSlot([row], slot, key, request, creation, empty, bound)
  assert.equal(cancel(slot), 'remove')
  assert.equal(cancel({ ...slot, groupId: 'other' }), 'changed')
  assert.equal(cancel({ ...slot, id: 'other' }), 'absent')
  assert.equal(cancel({ ...slot, enabled: true }), 'changed')
  assert.equal(cancel(slot, 'a'.repeat(32)), 'changed')
  assert.equal(cancel(slot, '', false), 'changed')
  assert.equal(cancel(slot, request, false, true), 'bound')
  assert.equal(cancel({ ...slot, enabled: true }, request, false), 'remove')
  assert.equal(cancel({ ...slot, instance: 'second' }, request), 'changed')
  assert.equal(cancel({ ...slot, instance: 'second' }, request, false, false, 'qq@second'), 'remove')
  assert.equal(untouchedSettings([{ key: 'a', default: 'a' }], { a: 'a' }), true)
  assert.equal(untouchedSettings([{ key: 'a' }], { a: 'a' }), false)
})

test('另一窗口改动同一份配置后，旧向导不能再撤销它或丢失未编辑副本的标识', () => {
  const previous = {
    modules: { qq: { baseCreationId: 'a', instanceBotIds: ['qq', 'qq@b', 'qq@c'] } },
    ext: { qq: { appId: 'old', instances: [
      { id: 'b', config: { appId: 'second' }, creationId: 'b' },
      { id: 'c', config: { appId: 'third' }, creationId: 'c' },
    ] } },
  }
  const next = structuredClone(previous)
  for (const row of next.ext.qq.instances) delete row.creationId
  next.ext.qq.appId = 'updated'
  next.adapterChat = { 'qq@b': { personaId: 'b' } }
  reconcileGuideRequests(previous, next)
  assert.equal(next.modules.qq.baseCreationId, undefined)
  assert.equal(next.ext.qq.instances[0].creationId, undefined)
  assert.equal(next.ext.qq.instances[1].creationId, 'c')
  assert.equal(previous.ext.qq.instances[0].creationId, 'b')
  const editCopy = structuredClone(previous)
  editCopy.ext.qq.instances[1].config.appId = 'changed'
  reconcileGuideRequests(previous, editCopy)
  assert.equal(editCopy.modules.qq.baseCreationId, 'a')
  assert.equal(editCopy.ext.qq.instances[1].creationId, undefined)
})

test('取消接入后同名账号不可使用旧验证码，其他实例仍能正常绑定', () => {
  let config = { owners: [], inboundAccess: structuredClone(DEFAULTS.inboundAccess) }
  const pairing = createOwnerPairing(() => config, next => { config = next })
  const stale = pairing.issue('qq', 'adapter', 'self').code
  const live = pairing.issue('qq', 'adapter@b', 'self').code
  pairing.revoke(account => account.botId === 'adapter')
  assert.equal(pairing.redeem('qq', 'adapter', 'self', 'admin', stale), false)
  assert.equal(pairing.redeem('qq', 'adapter@b', 'self', 'admin', live), true)
  assert.equal(config.owners[0].botId, 'adapter@b')
})

test('添加平台机器人只列出适配器，排除聊天沙盒和名称含适配器的普通插件', () => {
  const mods = [{ id: 'adapter-sandbox', kind: 'adapter' }, { id: 'qq', kind: 'adapter', name: 'QQ 官方开放平台' },
    { id: 'fork', kind: 'adapter', navigationKind: 'plugin', name: 'Other' },
    { id: 'other', name: '适配器扩展 QQ', kind: 'service' }]
  const tree = { rootId: 'root', instances: [] }
  assert.deepEqual(groupPlugins(tree, mods, '适配器').map(row => row.id).sort(), ['fork', 'qq'])
  assert.deepEqual(groupPlugins(tree, mods, '适配器QQ').map(row => row.id), ['qq'])
  assert.deepEqual(groupPlugins(tree, mods, ' 适配器 qq  官方 ').map(row => row.id), ['qq'])
  assert.deepEqual(groupPlugins(tree, mods, 'qq').map(row => row.id).sort(), ['other', 'qq'])
})

test('饼图合并小项后仍保留列表顺序、数据和操作，百分比总和不变', () => {
  const rows = Array.from({ length: 15 }, (_, i) => ({
    key: String(i), label: '来源' + i, value: i === 0 ? 9900 : 1, open: () => i,
  }))
  const { total, arcs, items } = distribution(rows)
  assert.equal(arcs.length, 2)
  assert.equal(arcs[1].value, 14)
  assert.equal(items.length, 15)
  assert.equal(items[14].open(), 14)
  assert.equal(items[14].arc, arcs[1])
  assert.equal(items.reduce((sum, row) => sum + row.value, 0), total)
  assert.equal(arcs.reduce((sum, row) => sum + row.length, 0), 100)
  assert.equal(distribution([{ value: NaN }, { value: -1 }, { value: 0 }]).arcs.length, 0)
})

test('小项夹在大项之间时，合并扇区不吞掉后面的大项或改变图例顺序', () => {
  const data = [1, 50, 2, 47].map((value, i) => ({ key: String(i), label: '项' + i, value }))
  const { items, arcs } = distribution(data)
  assert.deepEqual(arcs.map(arc => arc.value), [50, 47, 3])
  assert.deepEqual(items.map(item => item.value), [1, 50, 2, 47])
  assert.deepEqual(items.map(item => item.arc.value), [3, 50, 3, 47])
})
