import test from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as flush } from 'node:timers/promises'
import { webcrypto } from 'node:crypto'
import { watchScan } from '../../client/tabs/bots/scan-session.ts'
import { loadPanel, find, findAll, text } from '../helpers/panel-render.js'

function mount(name, replies) {
  const page = loadPanel([name])
  const requests = []
  Object.assign(page.env, {
    crypto: webcrypto,
    AbortController,
    ResizeObserver: class { observe() {} disconnect() {} },
    fetch: async (url, options) => {
      const body = options?.body && JSON.parse(options.body)
      const path = url.replace('/aurabot/api', '').split('?')[0]
      requests.push({ path, body })
      assert.ok(path in replies, 'unexpected request ' + path)
      return { status: 200, ok: true, json: async () => replies[path] }
    },
  })
  return { render: props => page.render(name, props), requests }
}

const button = (tree, label) => find(tree, el => el.type === 'button' && text(el) === label)
const folder = {
  ok: true, rootId: 'top', revision: 39, groups: [
    { id: 'top', parentId: null, label: '全局设置', enabled: true },
    { id: 'sub', parentId: 'top', label: '工作', enabled: true },
  ], instances: [],
}
const qq = {
  id: 'adapter-qq-official', name: 'QQ 官方开放平台', kind: 'adapter', platforms: ['qq'],
  fields: [{ key: 'appId', label: 'App ID', required: true, type: 'string' }],
}
const created = { id: 'reservation', groupId: 'top', moduleId: qq.id, instance: '', enabled: false }

test('旧二维码延迟返回时只撤销自己的扫码请求，不丢失新二维码的取消操作', async () => {
  const late = Promise.withResolvers()
  const updates = []
  const cancelled = []
  let starts = 0
  const request = async ({ action, ticket }) => {
    if (action === 'start') return ++starts === 1 ? late.promise : { ok: true, ticket: 'new' }
    if (action === 'cancel') cancelled.push(ticket)
    return { ok: true, phase: 'waiting' }
  }
  const first = watchScan(request, row => updates.push(row.ticket))
  first()
  const second = watchScan(request, row => updates.push(row.ticket))
  late.resolve({ ok: true, ticket: 'old' })
  await flush()
  assert.deepEqual(updates, ['new'])
  assert.deepEqual(cancelled, ['old'])
  second()
  second()
  assert.deepEqual(cancelled, ['old', 'new'])
})

test('关闭期间收到授权状态也不进入绑定步骤，获取失败后释放二维码', async () => {
  const response = Promise.withResolvers()
  const updates = []
  const cancelled = []
  const request = async ({ action, ticket }) => {
    if (action === 'start') return { ok: true, ticket: 'qr' }
    if (action === 'status') return response.promise
    if (action === 'cancel') cancelled.push(ticket)
    return { ok: true }
  }
  const stop = watchScan(request, row => updates.push(row.phase))
  await flush()
  stop()
  response.resolve({ ok: true, phase: 'authorized', instance: qq.id })
  await flush()
  assert.deepEqual(updates, [])
  assert.deepEqual(cancelled, ['qr'])
  const failure = watchScan(body => body.action === 'status'
    ? Promise.reject(Error('offline')) : request(body), row => updates.push(row.phase))
  await flush()
  failure()
  assert.deepEqual(updates, ['failed'])
  assert.deepEqual(cancelled, ['qr', 'qr'])
})

test('实时消息无账号也能直达全局设置，账号刷新失败仍能取得本次取消所需的配置 ID', async () => {
  const groups = mount('useGroups', {
    '/modules/tree': folder,
    '/modules/tree/edit': { ...folder, revision: 40, created: created.id, instances: [created] },
  })
  const toast = []
  const canvas = ready => groups.render(ready).raw.connect({
    tab: 'folder:sub', dirtyIds: () => [], toast: message => toast.push(message),
    reloadAccounts: async () => { throw Error('refresh failed') },
  })
  const initial = canvas(false)
  const feed = mount('MessageFeed', { '/panel/messages': { ok: true, rows: [], seq: 0, epoch: 'a' } })
  const props = { st: { connections: [] }, onAddBot: initial.pickRoot }
  feed.render(props)
  await flush()
  await button(feed.render(props).tree, '添加机器人').props.onClick()
  canvas(true)
  await flush()
  const ctx = canvas(false)
  assert.equal(ctx.picker, 'top')
  assert.equal(ctx.pickerSearch, '适配器')
  const picker = mount('GroupPicker', {})
  const mods = [qq, { id: 'adapter-sandbox', kind: 'adapter' }, { id: 'browser', kind: 'service' }]
  let added
  const { tree } = picker.render({ canvas: ctx, mods, onAdded: (group, row) => { added = { group, row } } })
  assert.equal(find(tree, el => el.props.type === 'search').props.value, '适配器')
  const choices = findAll(tree, el => el.props['data-module'])
  assert.deepEqual(choices.map(el => el.props['data-module']), [qq.id])
  await choices[0].props.onClick()
  assert.deepEqual(added, { group: 'top', row: created })
  assert.deepEqual(groups.requests.at(-1).body.change, { type: 'instance', moduleId: qq.id, groupId: 'top' })
  assert.match(toast.at(-1), /暂未刷新/)
})

test('实时消息区分仅沙盒、平台离线与在线，两个添加入口都预填适配器', async () => {
  const feed = mount('MessageFeed', { '/panel/messages': { ok: true, rows: [], seq: 0, epoch: 'a' } })
  const terms = []
  const sandbox = { id: 'sandbox', instanceId: 'adapter-sandbox', platform: 'sandbox', status: 'online' }
  const account = { id: qq.id, instanceId: qq.id, platform: 'qq', selfId: '123', status: 'offline' }
  const render = (...connections) => feed.render({ st: { connections }, onAddBot: term => terms.push(term) }).tree
  render(sandbox)
  await flush()
  assert.match(text(render(sandbox)), /还没有接入平台机器人/)
  const offline = render(sandbox, account)
  assert.match(text(offline), /暂无在线的平台机器人/)
  assert.doesNotMatch(text(offline), /还没有接入/)
  await button(offline, '添加机器人').props.onClick()
  const online = render(sandbox, { ...account, status: 'online' })
  assert.match(text(online), /消息列表/)
  await button(online, '添加机器人').props.onClick()
  assert.deepEqual(terms, ['适配器', '适配器'])
})

test('接入参数页取消与 Esc 只提交一次撤销，且不进入配置页', async () => {
  const guide = mount('AdapterGuide', {
    '/panel/adapters': { ok: true, adapters: [qq] }, '/panel/connect/remove': { ok: true },
    '/panel/qq-official/scan': { ok: true, phase: 'waiting', ticket: 'test' },
  })
  const closed = []
  const props = { reserved: created, st: {}, toast: () => {}, close: (...args) => closed.push(args), reloadAccounts: async () => {} }
  guide.render(props)
  await flush()
  const { tree } = guide.render(props)
  assert.match(text(tree), /QQ 官方开放平台/)
  const progress = find(tree, el => el.props.role === 'progressbar')
  assert.equal(progress.props['aria-valuenow'], 1)
  assert.equal(progress.props['aria-valuemax'], 2)
  const click = button(tree, '取消').props.onClick()
  tree.props.onCancel({ preventDefault() {} })
  await click
  const cancellations = guide.requests.filter(call => call.path === '/panel/connect/remove')
  assert.equal(cancellations.length, 1)
  const { body } = cancellations[0]
  assert.equal(body.instance, qq.id)
  assert.deepEqual(body.reserved, { id: created.id, groupId: 'top' })
  assert.match(body.requestId, /^[0-9a-f]{32}$/)
  assert.deepEqual(closed, [[false, false]])
})

test('接入向导点内部留白不撤销，点遮罩只撤销当前副本', async () => {
  const guide = mount('AdapterGuide', {
    '/panel/adapters': { ok: true, adapters: [qq] }, '/panel/connect/remove': { ok: true },
    '/panel/qq-official/scan': { ok: true, phase: 'waiting', ticket: 'test' },
  })
  const closed = []
  const props = { reserved: { ...created, instance: 'second' }, st: {}, toast() {},
    close: done => closed.push(done), reloadAccounts: async () => {} }
  guide.render(props)
  await flush()
  const { tree } = guide.render(props)
  const target = tree.props.ref.current
  target.getBoundingClientRect = () => ({ left: 24, right: 320, top: 16, bottom: 430 })
  const click = clientX => tree.props.onClick({ target, clientX, clientY: 50 })
  click(79)
  await flush()
  assert.equal(guide.requests.some(r => r.path.endsWith('/remove')), false)
  click(2)
  await flush()
  assert.deepEqual(closed, [false])
  assert.deepEqual(guide.requests.filter(r => r.path.endsWith('/remove')).map(r => r.body.instance), [qq.id + '@second'])
})

test('取消失败时仅显示撤销选项，重试不会启动新的扫码或重复添加', async () => {
  const replies = {
    '/panel/adapters': { ok: true, adapters: [qq] },
    '/panel/connect/remove': { ok: false, message: '请求中断' },
    '/panel/qq-official/scan': { ok: true, phase: 'waiting', ticket: 'test' },
  }
  const guide = mount('AdapterGuide', replies)
  const closed = []
  const render = () => guide.render({
    reserved: created, st: {}, toast() {}, close: keep => closed.push(keep), reloadAccounts: async () => {},
  }).tree
  render()
  await flush()
  await button(render(), '取消').props.onClick()
  const count = () => guide.requests.filter(r => r.path.endsWith('/scan') && r.body.action === 'start').length
  const attempts = count()
  const failed = render()
  assert.deepEqual(closed, [])
  assert.match(text(failed), /请求中断/)
  assert.ok(button(failed, '保留配置并退出'))
  assert.equal(count(), attempts)
  replies['/panel/connect/remove'] = { ok: true }
  await button(failed, '重试撤销').props.onClick()
  const removals = guide.requests.filter(r => r.path.endsWith('/remove'))
  assert.equal(removals.length, 2)
  assert.deepEqual(removals[0].body, removals[1].body)
  assert.deepEqual(closed, [false])
})
