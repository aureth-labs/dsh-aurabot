import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadPanel, find, text } from '../helpers/panel-render.js'
import { rendererInfo } from '../../src/core/module/kernel/renderers.ts'
import { accountServicePreview } from '../../client/tabs/manage/renderers.ts'

test('账号专用服务只有绑定信息一致时可以折叠，保留原始名称供查看', () => {
  const names = ['voice-source/["qq","adapter@1"]', 'face-table/["qq","adapter@1"]']
  assert.deepEqual(accountServicePreview(names), ['voice-source', 'face-table'])
  assert.equal(names[0], 'voice-source/["qq","adapter@1"]')
  assert.equal(accountServicePreview([...names, 'face-table/["qq","adapter@2"]']), undefined)
  assert.equal(accountServicePreview(['database', 'foo/bar']), undefined)
  assert.equal(accountServicePreview(['foo/[bad]']), undefined)
})

test('XML 目录按实例合并私聊、群和频道能力，忽略不支持的目标类型', () => {
  const bots = ['first', 'second'].map((id) => ({
    platform: 'qq', id, replyElements: { ['qq:' + id]: {} },
    supports(cap, target) {
      if (target === 'group') throw Error('unsupported')
      return cap === 'text' || (cap === 'image' && target === 'channel')
    },
  }))
  const rec = { key: 'example@second', def: { kind: 'adapter' } }
  const resolve = (_, id) => 'example@' + id
  const data = rendererInfo(rec, bots, resolve)
  assert.deepEqual(data.standard, ['text', 'img'])
  assert.deepEqual(data.extensions, ['qq:second'])
  assert.equal(rendererInfo(rec, [], resolve).reported, false)
})

test('XML 目录可以按标签检索并跳转到提供者，生图不虚报 XML 注册', () => {
  const p = loadPanel(['ManageRenderers'])
  const mods = [
    { id: 'imagegen', name: '生图', renderers: rendererInfo({ source: 'builtin', moduleId: 'imagegen', def: {} }, []) },
    { id: 'demo', name: '示例', instances: [
      { id: 'a', key: 'demo@a', renderers: { components: ['greet'] } },
      { id: 'b', key: 'demo@b', renderers: { standard: ['img'], extensions: ['qq:face'] } },
    ] },
  ]
  let destination
  const render = () => p.render('ManageRenderers', { mods, st: {}, go: (v) => { destination = v } }).tree
  const tree = render()
  assert.match(text(tree), /draw_image/)
  assert.doesNotMatch(text(tree), /<generate-image>/)
  assert.match(text(tree), /<greet>/)
  find(tree, (n) => n.type === 'input').props.onChange({ target: { value: 'qq:face' } })
  const filtered = render()
  assert.doesNotMatch(text(filtered), /greet|draw_image/)
  assert.match(text(filtered), /<qq:face>/)
  find(filtered, (n) => n.type === 'button' && text(n) === '打开插件设置').props.onClick()
  assert.equal(destination, 'ext:demo@b')
  assert.equal(p.calls.length, 0)
})
