import { groupOrder, hitEdge } from '../../client/core/group-order.ts'
import test from 'node:test'
import assert from 'node:assert/strict'
import { groupPlugins, groupView, groupRegistrations } from '../../client/core/canvas.ts'

const tree = {
  rootId: 'root',
  groups: [
    { id: 'b', label: '乙', parentId: 'root', enabled: false, order: 2 },
    { id: 'inner', label: '子组', parentId: 'b', enabled: true, order: 0 },
    { id: 'root', label: '全局设置', parentId: null, enabled: true, order: 0 },
    { id: 'a', label: '甲', parentId: 'root', enabled: true, order: 0 },
  ],
  instances: [
    { id: 'x', moduleId: 'voice', instance: '', groupId: 'root', order: 1 },
    { id: 'y', moduleId: 'voice', instance: '2', groupId: 'a', order: 0 },
    { id: 'z', moduleId: 'voice', instance: '3', groupId: 'a', order: 1 },
  ],
}

test('分组视图按树序混排，禁止移入自身及后代，停用祖先不改子项开关', () => {
  const view = groupView(tree, 'removed')
  assert.deepEqual(view.children.map(x => x.id), ['a', 'x', 'b'])
  assert.deepEqual(view.destinations('b').map(x => x.value), ['root', 'a'])
  assert.deepEqual(view.destinations('x').map(x => x.value), ['root', 'a', 'b', 'inner'])
  assert.deepEqual(view.shift(1, -1), { type: 'move', id: 'x', groupId: 'root', before: 'a' })
  assert.equal(view.shift(1, 1).before, undefined)
  assert.equal(view.shift(0, 1).before, 'b')
  assert.equal(view.shift(0, -1), undefined)
  assert.equal(view.shift(2, 1), undefined)
  const inner = groupView(tree, 'inner')
  assert.deepEqual(inner.breadcrumbs.map(row => row.id), ['root', 'b', 'inner'])
  assert.equal(inner.frozen, true)
  assert.equal(inner.current.enabled, true)
})

test('分组只统计本组运行实例，主实例、附加实例、停用和适配器支持列表不混算', () => {
  const mods = [{
    id: 'voice', name: '语音', running: 'builtin', tools: ['speak'], commands: ['声音'],
    renderers: { components: ['voice'], standard: ['audio'], extensions: ['face'] },
    instances: [
      { id: '2', running: 'builtin', tools: ['speak_2'], services: ['tts'], commands: [], renderers: { components: ['voice'] } },
      { id: '3', running: null, tools: ['speak_3'] },
    ],
  }]
  const a = groupRegistrations(groupView(tree, 'a').children, mods)
  assert.deepEqual([a.commands, a.tools, a.renderers], [0, 1, 1])
  assert.equal(a.services, 1)
  assert.equal(a.entries.get('y').status.tools[0], 'speak_2')
  assert.equal(a.entries.get('z').status, undefined)
  const root = groupRegistrations(groupView(tree, 'root').children, mods)
  assert.deepEqual([root.commands, root.tools, root.renderers], [1, 1, 1])
})

test('侧栏拖放按 UUID 区分上方、下方、组内与根目录，不按视觉行号保存', () => {
  const index = groupOrder(tree)
  assert.equal(hitEdge(index, 'root', .1), 'inside')
  assert.deepEqual([.1, .5, .9].map(y => hitEdge(index, 'b', y)), ['before', 'inside', 'after'])
  assert.equal(hitEdge(index, 'x', .6), 'after')
  assert.deepEqual(index.move('y', 'x', 'after'), { type: 'move', id: 'y', groupId: 'root', before: 'b' })
  assert.equal(index.move('b', 'a', 'before').before, 'a')
  assert.equal(index.move('x', 'a', 'inside').groupId, 'a')
  assert.equal(index.move('inner', 'root', 'inside').groupId, 'root')
  assert.equal(index.move('inner', 'a', 'after').before, 'x')
  assert.equal(index.move('b', 'inner', 'inside'), undefined)
  assert.equal(index.move('b', 'inner', 'before'), undefined)
  assert.equal(index.move('root', 'a', 'inside'), undefined)
  assert.equal(index.move('x', 'b', 'before'), undefined)
  assert.equal(index.move('x', 'a', 'after'), undefined)
  assert.equal(index.move('y', 'a', 'inside').groupId, 'a')
  assert.equal(index.move('z', 'a', 'inside'), undefined)
})

test('禁止拖动未保存实例和祖先，独立的插件仍能移动，Hook 固定在根目录', () => {
  const index = groupOrder({ ...tree, instances: [...tree.instances,
    { id: 'hook', moduleId: 'hook', groupId: 'root', order: 3 },
    { id: 'pending', moduleId: 'voice', groupId: 'inner', order: 0 },
  ] })
  const dirty = new Set(['pending'])
  assert.deepEqual(index.ancestors('pending'), ['inner', 'b', 'root'])
  for (const id of ['pending', 'inner', 'b']) assert.equal(index.dirtySubtree(id, dirty), true)
  assert.equal(index.dirtySubtree('a', dirty), false)
  assert.equal(index.move('hook', 'a', 'inside'), undefined)
})

test('根目录按分类显示，只能对同类插队，移到子组后可混排', () => {
  const index = groupOrder(tree, new Map([['x', '服务'], ['y', '服务'], ['z', '社区插件']]))
  assert.equal(index.move('x', 'root', 'inside'), undefined)
  assert.equal(index.move('z', 'x', 'before'), undefined)
  assert.equal(index.move('b', 'x', 'before'), undefined)
  assert.equal(index.move('x', 'a', 'after'), undefined)
  assert.equal(index.move('y', 'x', 'before').before, 'x')
  assert.equal(index.move('b', 'a', 'before').before, 'a')
  assert.equal(index.move('x', 'z', 'before').before, 'z')
  assert.equal(index.move('z', 'root', 'inside').groupId, 'root')
})

test('搜索按插件来源和名称匹配，过滤器只补一次，固定及不可复用项不可再次添加', () => {
  const mods = [
    { id: 'voice', name: '语音', builtin: true },
    { id: 'hook', name: 'Hook', builtin: true },
    { id: 'author/echo', name: '复读', description: '返回原始消息', localDevelopment: true, reusable: true },
    { id: 'image-recovery', name: '内部服务' },
  ]
  assert.equal(groupPlugins(tree, mods, '语音')[0].reason, '仅允许一份配置')
  assert.equal(groupPlugins(tree, mods, 'HoOk')[0].reason, '')
  assert.equal(groupPlugins(tree, mods, 'hook', 'a')[0].reason, '仅限全局设置')
  const installed = { ...tree, instances: [...tree.instances, { moduleId: 'hook', groupId: 'root' }] }
  assert.equal(groupPlugins(installed, mods, 'hook')[0].reason, '仅允许一份配置')
  assert.equal(groupPlugins(tree, mods, 'echo')[0].source, '本地插件')
  assert.equal(groupPlugins(tree, mods, '原始消息')[0].id, 'author/echo')
  assert.equal(groupPlugins(tree, mods, '内部服务').length, 0)
  const [filter] = groupPlugins(tree, mods, '过滤器')
  assert.equal(filter.id, 'filter')
  assert.equal(groupPlugins(tree, [...mods, filter], 'filter').length, 1)
})
