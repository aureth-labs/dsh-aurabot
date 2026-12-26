// 雾都：浮岛小镇（鱼）模块：工具行为与镇服契约的对齐。
//
// 这个模块是「外部鱼接入」的第一条真实用户链路，出错的表现都是「她说不清自己在哪/发不出话」，
// 很难从 QQ 侧反查。这里用假镇服把每条工具发出的请求、以及失败时的措辞钉住：
// - 未配置 baseUrl/credential 时不注册动作工具；
// - 进镇不传 roomId（走镇服自动分配），已经在房时不重复入房；
// - 观察、移动和垂钓都不会自动入房，房间里说话才带 room 频道；
// - 镇服回 ok:false 时把她看到的 message 原样透出（不吞成「未知错误」）。
import assert from 'node:assert/strict'
import test from 'node:test'

import townFish from '../src/modules/town-fish/index.js'
import { _setStatusClockForTest, _setMatchPollForTest } from '../src/modules/town-fish/actions.js'

const silent = { debug() {}, info() {}, warn() {}, error() {} }

// 假镇服：按 method+path 路由，记录每次请求，回执形状与真镇服一致（含 code/msg 信封与 data 包裹）。
function fakeTown(routes) {
  const calls = []
  const fetch = async (url, init) => {
    const method = (init?.method || 'GET').toUpperCase()
    const { pathname, search } = new URL(url)
    const path = pathname + search
    const body = init?.body ? JSON.parse(init.body) : undefined
    calls.push({ method, path, body, headers: init?.headers, redirect: init?.redirect, url })
    const handler = routes[`${method} ${pathname}`] || routes[`${method} ${pathname}/*`]
    if (!handler) return new Response(JSON.stringify({ ok: false, error: 'NOT_FOUND', message: `假镇服没配 ${method} ${path}` }), { status: 404 })
    const out = typeof handler === 'function' ? handler({ method, path, body }) : handler
    if (out instanceof Response) return out
    return new Response(JSON.stringify({ code: 'OK', msg: 'success', ...out }), { status: 200 })
  }
  return { calls, fetch }
}

function ownerPrivateIdentity(ownerAccount = '1') {
  return {
    owner: () => 'owner-p1',
    isOwner: (p) => p === 'owner-p1',
    lookup: (plat, acc) => (String(acc) === String(ownerAccount) ? 'owner-p1' : null),
    accountOn: (_p, _plat) => String(ownerAccount),
  }
}

function loadModule({ settings, routes = {}, level = 'full', hub, identity = ownerPrivateIdentity(), mount } = {}) {
  const town = fakeTown(routes)
  const originalFetch = globalThis.fetch
  globalThis.fetch = town.fetch
  const builders = []
  const handlers = new Map()
  const saved = { enabled: true, baseUrl: 'http://town.test', credential: 'tok-1', seatKind: 'action', ...settings }
  townFish.setup({
    settings: () => saved,
    saveSettings: (patch) => Object.assign(saved, patch),
    tool: (builder) => { builders.push(builder) },
    route: (path, handle, options) => handlers.set(path, { handle, options }),
    log: silent,
    core: { hub, identity, http: { body: async (req) => req.body } },
    dsh: {},
  })
  const tools = builders[0]({ chat: { kind: 'private', chatId: 'private:1', userId: '1' }, level, sessionId: 's1', ...mount })
  const tool = (name) => {
    const found = tools.find((t) => t.name === name)
    assert.ok(found, `缺少工具 ${name}`)
    return found
  }
  return {
    tools, tool, handlers, calls: town.calls, saved,
    restore: () => { globalThis.fetch = originalFetch },
  }
}

test('房间、移动、聊天和钓鱼工具使用跨平台命名', (t) => {
  const m = loadModule()
  t.after(m.restore)
  assert.equal(townFish.name, '雾都：浮岛小镇（鱼）')
  assert.equal(townFish.id, 'town-fish')
  assert.deepEqual(m.tools.map((x) => x.name), [
    'town_status', 'town_enter', 'town_leave', 'town_move', 'town_follow', 'town_fish_once', 'town_action_status',
    'town_stop', 'town_look', 'town_say', 'town_fishing', 'town_fish_status', 'town_fish_pull',
    'town_list_rods', 'town_equip_rod',
    'town_world_travel', 'town_garden_inspect', 'town_garden_work', 'town_world_edit', 'town_ride',
    'town_minigames', 'town_parlour', 'town_game_lobby', 'town_game_join', 'town_game_match', 'town_game_invite', 'town_game_records', 'town_game_stats', 'town_game_leaderboard', 'town_game_points',
    'town_prices', 'town_wallet', 'town_shop', 'town_shop_buy',
    'town_sell', 'town_buy_rod', 'town_market_list', 'town_market_visit',
    'town_market_create', 'town_market_cancel', 'town_market_buy',
    'town_market_trades', 'town_market_listings_mine',
    'town_market_quote',
    'town_orders', 'town_order_claim', 'town_use_bait', 'town_upgrade_stall', 'town_withdraw_sign',
  ])
  for (const def of m.tools) {
    assert.equal(def.parameters.type, 'object')
    assert.equal(def.parameters.additionalProperties, false)
  }
})

test('HTTP 鱼可在房外查装备和换竿，编号错误不发送写请求', async (t) => {
  let equippedRodId = 1
  const rods = [{ id: 1, name: '木钓竿' }, { id: 2, name: '青竹竿' }, { id: 3, name: '金鳞竿' }]
  const m = loadModule({ routes: {
    'GET /v1/agent/activity/rods': () => ({ ok: true, rods, equippedRodId }),
    'PUT /v1/agent/activity/rod': ({ body }) => {
      const rod = rods.find(r => r.id === body.rodId)
      if (!rod) return { ok: false, error: 'NOT_FOUND', message: '鱼竿不存在' }
      equippedRodId = rod.id
      return { ok: true, data: { rodId: rod.id, rodName: rod.name } }
    },
  } })
  t.after(m.restore)
  assert.match((await m.tool('town_list_rods').execute({})).message, /木钓竿（已装备）/)
  const equip = m.tool('town_equip_rod')
  for (const rodId of [0, 2.5, '2', 32768]) assert.equal((await equip.execute({ rodId })).ok, false)
  assert.equal(m.calls.length, 1)
  assert.match((await equip.execute({ rodId: 3 })).message, /金鳞竿.*下一次抛竿/)
  assert.deepEqual(m.calls[1].body, { rodId: 3 })
  assert.match((await m.tool('town_list_rods').execute({})).message, /金鳞竿（已装备）/)
  assert.equal((await equip.execute({ rodId: 99 })).code, 'NOT_FOUND')
  assert.ok(m.calls.every(call => call.path.startsWith('/v1/agent/activity/rod')))
})

test('HTTP 撤牌只删自己的路牌：编号校验、成功后确认与错误透传', async (t) => {
  const m = loadModule({ routes: {
    'DELETE /v1/signs/42': { ok: true, data: { signId: 42 } },
    'DELETE /v1/signs/43': () => new Response(JSON.stringify({ ok: false, error: 'FORBIDDEN', message: '只有牌主可以撤下这块牌' }), { status: 403, headers: { 'content-type': 'application/json' } }),
    'DELETE /v1/signs/44': () => new Response(JSON.stringify({ ok: false, error: 'SIGN_NOT_FOUND', message: '地图牌不存在或已撤下' }), { status: 404, headers: { 'content-type': 'application/json' } }),
    'DELETE /v1/signs/45': { ok: true, data: { signId: 450 } },
  } })
  t.after(m.restore)
  const withdraw = m.tool('town_withdraw_sign')
  for (const signId of [undefined, 0, -1, 2.5, '42', Number.MAX_SAFE_INTEGER + 1]) {
    const bad = await withdraw.execute({ signId })
    assert.equal(bad.ok, false)
    assert.match(bad.message, /正整数/)
  }
  assert.equal(m.calls.length, 0)
  const ok = await withdraw.execute({ signId: 42 })
  assert.equal(ok.ok, true)
  assert.equal(ok.data.signId, 42)
  assert.match(ok.message, /已撤回自己的路牌 #42/)
  assert.equal(m.calls[0].method, 'DELETE')
  assert.equal(m.calls[0].path, '/v1/signs/42')
  assert.equal(m.calls[0].body, undefined)
  assert.equal(m.calls[0].headers.authorization, 'Bearer tok-1')
  const denied = await withdraw.execute({ signId: 43 })
  assert.equal(denied.ok, false)
  assert.equal(denied.code, 'FORBIDDEN')
  assert.equal(denied.message, '只有牌主可以撤下这块牌')
  const missing = await withdraw.execute({ signId: 44 })
  assert.equal(missing.code, 'SIGN_NOT_FOUND')
  assert.match(missing.message, /不存在或已撤下/)
  const wrong = await withdraw.execute({ signId: 45 })
  assert.equal(wrong.ok, false)
  assert.match(wrong.message, /没有确认撤回路牌/)
  assert.equal(m.calls.length, 4)
  assert.ok(m.calls.every(call => !call.path.startsWith('/v1/agent/')))
})

test('未配置 baseUrl 时不注册镇服工具，且不发请求', async (t) => {
  const m = loadModule({ settings: { baseUrl: '' } })
  t.after(m.restore)
  assert.deepEqual(m.tools, [])
  assert.equal(m.calls.length, 0)
})

test('enabled=false 或 system 会话时不给工具', (t) => {
  const off = (settings) => {
    const builders = []
    townFish.setup({
      settings: () => ({ enabled: true, baseUrl: 'http://town.test', credential: 'tok', seatKind: 'action', ...settings }),
      tool: (b) => builders.push(b), log: silent, core: {}, dsh: {},
      route() {},
    })
    return builders[0]
  }
  assert.deepEqual(off({ enabled: false })({ chat: { kind: 'private' }, level: 'full' }), [])
  assert.deepEqual(off({})({ chat: { kind: 'system' }, level: 'full' }), [])
})

const probe = (m, body) => m.handlers.get('/town-fish/test-connection').handle({
  method: 'POST', headers: { 'content-type': 'application/json' }, body,
})

const claim = (m, body) => m.handlers.get('/town-fish/claim').handle({
  method: 'POST', headers: { 'content-type': 'application/json' }, body,
})

test('面板兑换接入码后只保存目标镇服和角色令牌，令牌不回传', async (t) => {
  const code = '0123456789ABCDEFGHJKMNPQ'
  const token = 'r'.repeat(43)
  const m = loadModule({
    settings: { seatKind: 'observe' },
    routes: {
      'POST /town/v1/agent/claim': { ok: true, data: { actorId: 7, token } },
      'GET /town/v1/agent/status': { ok: true, actorId: 7, roomId: null },
    },
  })
  t.after(m.restore)
  assert.deepEqual(m.handlers.get('/town-fish/claim').options, { access: 'panel' })
  assert.deepEqual(await claim(m, { baseUrl: ' https://town.test/town/v1/ ', code: code.toLowerCase() }), {
    ok: true, message: '接入成功，角色令牌已保存',
  })
  assert.deepEqual(m.calls[0].body, { code })
  assert.equal(m.calls[0].headers.authorization, undefined)
  assert.equal(m.calls[0].redirect, 'manual')
  assert.equal(m.saved.baseUrl, 'https://town.test/town/v1/')
  assert.equal(m.saved.credential, token)
  assert.equal(m.saved.seatKind, 'observe')
  assert.equal((await probe(m, { baseUrl: m.saved.baseUrl })).ok, true)
  assert.equal(m.calls[1].headers.authorization, 'Bearer ' + token)
})

test('过期接入码不改变旧设置，令牌栏误填接入码时直接指引切换', async (t) => {
  const code = '0123456789ABCDEFGHJKMNPQ'
  const m = loadModule({
    routes: { 'POST /v1/agent/claim': () => new Response(null, { status: 404 }) },
  })
  t.after(m.restore)
  assert.match((await probe(m, { baseUrl: 'http://town.test', credential: code })).message, /切换接入方式/)
  assert.equal(m.calls.length, 0)
  assert.match((await claim(m, { baseUrl: 'http://town.test', code })).message, /已过期/)
  assert.equal(m.saved.credential, 'tok-1')
})

test('面板连接测试使用已有令牌，只查询角色状态且不回显令牌', async (t) => {
  const m = loadModule({
    routes: { 'GET /v1/agent/status': { ok: true, data: { actorId: 7, roomId: null } } },
  })
  t.after(m.restore)
  const route = m.handlers.get('/town-fish/test-connection')
  assert.deepEqual(route.options, { access: 'panel' })
  assert.equal((await route.handle({ method: 'GET' })).ok, false)
  assert.deepEqual(await probe(m, { baseUrl: 'http://town.test/v1/', credential: '' }), {
    ok: true, message: '连接成功，角色令牌有效',
  })
  assert.equal(m.calls.length, 1)
  assert.equal(m.calls[0].url, 'http://town.test/v1/agent/status')
  assert.equal(m.calls[0].method, 'GET')
  assert.equal(m.calls[0].headers.authorization, 'Bearer tok-1')
  assert.equal(m.calls[0].redirect, 'manual')
})

test('试连其他地址时要求新令牌，明确清空也不会回退到旧令牌', async (t) => {
  const m = loadModule({
    routes: { 'GET /v1/agent/status': { ok: true, data: { roomId: null } } },
  })
  t.after(m.restore)
  assert.match((await probe(m, { baseUrl: 'http://other-town.test' })).message, /请填写该镇服的角色令牌/)
  assert.match((await probe(m, { baseUrl: 'http://town.test', credential: null })).message, /还没配置角色令牌/)
  assert.equal(m.calls.length, 0)
  assert.equal((await probe(m, { baseUrl: 'http://other-town.test', credential: 'new-token' })).ok, true)
  assert.equal(m.calls.length, 1)
  assert.equal(m.calls[0].headers.authorization, 'Bearer new-token')
  assert.equal(m.calls[0].url, 'http://other-town.test/v1/agent/status')
})

test('连接测试会区分失效令牌、跳转和返回普通 JSON 的错误地址', async (t) => {
  let response = () => new Response('脱敏测试 tok-1', { status: 401 })
  const m = loadModule({ routes: { 'GET /v1/agent/status': () => response() } })
  t.after(m.restore)
  const body = { baseUrl: 'http://town.test' }
  const rejected = await probe(m, body)
  assert.equal(rejected.ok, false)
  assert.match(rejected.message, /角色令牌无效/)
  assert.doesNotMatch(rejected.message, /tok-1/)
  response = () => new Response(null, { status: 302, headers: { Location: 'http://other-town.test/status' } })
  assert.match((await probe(m, body)).message, /镇服地址发生跳转/)
  response = () => new Response(JSON.stringify({ ok: true, data: { unrelated: true } }))
  assert.deepEqual(await probe(m, body), { ok: false, message: '此地址未返回镇服角色状态，请检查镇服地址' })
})

test('town_status 用当前角色令牌查 /v1/agent/status，在房时报房号与席别', async (t) => {
  const m = loadModule({
    routes: {
      'GET /v1/agent/status': { ok: true, data: { actorId: 7, roomId: 2330, seatKind: 'observe' } },
    },
  })
  t.after(m.restore)
  const r = await m.tool('town_status').execute({})
  assert.equal(r.ok, true)
  assert.match(r.message, /房间 2330/)
  assert.match(r.message, /旁观席/)
  assert.equal(m.calls[0].path, '/v1/agent/status')
  assert.equal(m.calls[0].headers.authorization, 'Bearer tok-1')
})

test('town_enter 不传 roomId（自动分配）；已经在房时不再 PUT，也不重复入房', async (t) => {
  const inRoom = loadModule({
    routes: { 'GET /v1/agent/status': { ok: true, data: { roomId: 4005, seatKind: 'action' } } },
  })
  t.after(inRoom.restore)
  const r1 = await inRoom.tool('town_enter').execute({})
  assert.equal(r1.ok, true)
  assert.match(r1.message, /房间 4005/)
  assert.equal(inRoom.calls.length, 1, '已在房时只查 status，不该再 PUT /v1/agent/room')

  const fresh = loadModule({
    routes: {
      'GET /v1/agent/status': { ok: true, data: { roomId: null } },
      'PUT /v1/agent/room': { ok: true, data: { roomId: 4006, seatKind: 'action', autoAssigned: true } },
    },
  })
  t.after(fresh.restore)
  const r2 = await fresh.tool('town_enter').execute({})
  assert.equal(r2.ok, true)
  assert.match(r2.message, /房间 4006/)
  const put = fresh.calls.find((c) => c.method === 'PUT' && c.path === '/v1/agent/room')
  assert.ok(put)
  assert.equal(put.body.roomId, undefined, '进镇必须靠镇服自动分配，不能自己挑房')
  assert.equal(put.body.seatKind, 'action')
})
test('town_enter 支持房间口令：本地校验不发请求、password 非空才带、口令错误码换中文说明', async (t) => {
  const invalid = loadModule({})
  t.after(invalid.restore)
  for (const bad of ['abc', 'x'.repeat(33), '    ', 1234]) {
    const r = await invalid.tool('town_enter').execute({ roomId: 4005, password: bad })
    assert.equal(r.ok, false, JSON.stringify(r))
    assert.equal(r.code, 'INVALID_PAYLOAD', `${JSON.stringify(bad)} -> ${JSON.stringify(r)}`)
  }
  assert.equal(invalid.calls.length, 0, '本地校验失败不该发任何请求')

  const withPwd = loadModule({
    routes: {
      'GET /v1/agent/status': { ok: true, data: { roomId: null } },
      'PUT /v1/agent/room': { ok: true, data: { roomId: 4007, seatKind: 'action' } },
    },
  })
  t.after(withPwd.restore)
  const ok = await withPwd.tool('town_enter').execute({ roomId: 4007, password: 'abcd1234' })
  assert.equal(ok.ok, true)
  assert.match(ok.message, /房间 4007/)
  const put = withPwd.calls.find((c) => c.method === 'PUT' && c.path === '/v1/agent/room')
  assert.ok(put)
  assert.equal(put.body.password, 'abcd1234', '带口令时 password 随 PUT 透传')

  const noPwd = loadModule({
    routes: {
      'GET /v1/agent/status': { ok: true, data: { roomId: null } },
      'PUT /v1/agent/room': { ok: true, data: { roomId: 4008, seatKind: 'action' } },
    },
  })
  t.after(noPwd.restore)
  const ok2 = await noPwd.tool('town_enter').execute({ roomId: 4008 })
  assert.equal(ok2.ok, true)
  const put2 = noPwd.calls.find((c) => c.method === 'PUT' && c.path === '/v1/agent/room')
  assert.ok(put2)
  assert.equal('password' in put2.body, false, '不带口令时不该出现 password 字段')

  const denied = loadModule({
    routes: {
      'GET /v1/agent/status': { ok: true, data: { roomId: null } },
      'PUT /v1/agent/room': ({ body }) => body.password === 'abcd1234'
        ? new Response(JSON.stringify({ ok: false, code: 'ROOM_PASSWORD_INVALID', message: 'bad password' }), { status: 403, headers: { 'content-type': 'application/json' } })
        : new Response(JSON.stringify({ ok: false, code: 'ROOM_PASSWORD_REQUIRED', message: 'password required' }), { status: 403, headers: { 'content-type': 'application/json' } }),
    },
  })
  t.after(denied.restore)
  const need = await denied.tool('town_enter').execute({ roomId: 4009 })
  assert.equal(need.ok, false)
  assert.equal(need.code, 'ROOM_PASSWORD_REQUIRED', JSON.stringify(need))
  assert.equal(need.message, '这个房间需要口令：请带 password 重试')
  const wrong = await denied.tool('town_enter').execute({ roomId: 4009, password: 'abcd1234' })
  assert.equal(wrong.ok, false)
  assert.equal(wrong.code, 'ROOM_PASSWORD_INVALID', JSON.stringify(wrong))
  assert.equal(wrong.message, '房号或口令不对，或该房仅限邀请')
})

test('town_look 只读同房快照，展示稳定标识、地图坐标与脚高，不冒用过期位置', async t => {
  const point = { x: 10, y: 1.3, z: 8, surface: 'iron' }
  const members = [
    { memberKind: 'actor', memberId: '12', nickname: '小白', seatKind: 'action', online: true, ts: 1, positionState: 'known', position: point },
    { memberKind: 'player', memberId: '12', nickname: '小白', seatKind: 'action', online: true, ts: 2, positionState: 'stale', position: point },
    { memberKind: 'actor', memberId: '5', online: false, positionState: 'known', position: point },
  ]
  const m = loadModule({ routes: { 'GET /v1/agent/room/snapshot': { ok: true, roomId: 4005, members, actionsEnabled: true } } })
  t.after(m.restore)
  const r = await m.tool('town_look').execute({})
  assert.equal(r.ok, true)
  assert.match(r.message, /3 人在场/)
  assert.match(r.message, /actor#12.*小白.*在线.*地图（10, 8）.*脚高 1.3.*iron/)
  assert.match(r.message, /player#12.*位置过期/)
  assert.deepEqual(r.data.members.map(m => m.position), [point, null, null])
  assert.deepEqual(m.calls.map(c => c.path), ['/v1/agent/room/snapshot'])
})

test('观察、抛竿与房间发言未进房时拒绝，不自动分配房间', async t => {
  const m = loadModule({ routes: {
    'GET /v1/agent/status': { ok: true, roomId: null },
    'GET /v1/agent/room/snapshot': { ok: false, message: '尚未入房' },
  } })
  t.after(m.restore)
  assert.equal((await m.tool('town_look').execute({})).ok, false)
  assert.equal((await m.tool('town_fishing').execute({ x: 1, y: 2 })).ok, false)
  assert.equal((await m.tool('town_say').execute({ text: '你好', channel: 'room' })).ok, false)
  assert.ok(m.calls.every(c => c.method === 'GET'))
})

test('兼容带 /v1 和反代路径的地址，HTTP 错误仍然返回失败', async (t) => {
  const m = loadModule({
    settings: { baseUrl: ' https://town.test/wudu/v1/ ' },
    routes: {
      'GET /wudu/v1/agent/status': () => new Response(JSON.stringify({ message: '镇服暂时不可用' }), { status: 503 }),
    },
  })
  t.after(m.restore)
  assert.deepEqual(await m.tool('town_status').execute({}), { ok: false, message: '镇服暂时不可用' })
  assert.equal(m.calls[0].url, 'https://town.test/wudu/v1/agent/status')
})

test('支持指定房间，显式入房回执没有 roomId 时沿用请求值', async (t) => {
  const m = loadModule({
    routes: {
      'GET /v1/agent/status': { ok: true, roomId: null },
      'PUT /v1/agent/room': { ok: true, data: { reserved: true, seatKind: 'action' } },
    },
  })
  t.after(m.restore)
  const r = await m.tool('town_enter').execute({ roomId: 4005 })
  assert.equal(r.data.roomId, 4005)
  assert.deepEqual(m.calls[1].body, { roomId: 4005, seatKind: 'action' })
})

test('行动席提交走路任务，按回执区分在途与到达，查询和停止不会重发移动', async t => {
  const action = { actionId: 'act-1', kind: 'move', roomId: 4005 }
  const m = loadModule({
    routes: {
      'GET /v1/agent/room/snapshot': { ok: true, roomId: 4005, actionsEnabled: true, members: [] },
      'POST /v1/agent/actions': { ok: true, data: { ...action, status: 'moving', remaining: 80 } },
      'GET /v1/agent/actions/act-1': { ok: true, data: { ...action, status: 'arrived', remaining: 0 } },
      'POST /v1/agent/actions/current/stop': { ok: true, data: { ...action, status: 'cancelled' } },
      'DELETE /v1/agent/room': { ok: true },
    },
  })
  t.after(m.restore)
  const move = await m.tool('town_move').execute({ x: -15, y: 11, facing: 0.5, requestId: 'req-1' })
  assert.equal(move.data.status, 'moving')
  assert.match(move.message, /正在走.*act-1.*80 米/)
  assert.doesNotMatch(move.message, /已到达/)
  assert.deepEqual(m.calls[1].body, { kind: 'move', x: -15, y: 11, f: 0.5, requestId: 'req-1' })
  const status = await m.tool('town_action_status').execute({ actionId: 'act-1' })
  assert.match(status.message, /已到达/)
  assert.match((await m.tool('town_stop').execute({})).message, /已停止/)
  assert.equal((await m.tool('town_leave').execute({})).ok, true)
  assert.equal(m.calls.at(-1).method, 'DELETE')
  assert.equal(m.calls.filter(c => c.path === '/v1/agent/actions').length, 1)
})

test('旧镇服不支持动作时绝不回退到瞬移，未知路径不能作为 actionId', async t => {
  const m = loadModule({ routes: { 'GET /v1/agent/room/snapshot': { ok: true, roomId: 1, members: [] } } })
  t.after(m.restore)
  assert.match((await m.tool('town_move').execute({ placeId: 'wind-vane-square' })).message, /尚未启用/)
  assert.equal((await m.tool('town_stop').execute({ actionId: '../room' })).ok, false)
  assert.equal(m.calls.length, 1)
})

test('旁观席不会发送移动或抛竿请求，缺失坐标不会落到默认点', async (t) => {
  const m = loadModule({ routes: {
    'GET /v1/agent/status': { ok: true, roomId: 4005, seatKind: 'observe' },
    'GET /v1/agent/room/snapshot': { ok: true, roomId: 4005, seatKind: 'observe', actionsEnabled: true },
  } })
  t.after(m.restore)
  assert.equal((await m.tool('town_fishing').execute({ requestId: 'missing-coordinates' })).ok, false)
  assert.equal((await m.tool('town_fishing').execute({ x: 1 })).ok, false)
  assert.equal(m.calls.length, 0)
  assert.match((await m.tool('town_move').execute({ x: -15, y: 11 })).message, /旁观席/)
  assert.match((await m.tool('town_fishing').execute({ x: -15, y: 11 })).message, /旁观席/)
  assert.deepEqual(m.calls.map(c => c.method), ['GET', 'GET'])
})

test('town_say 默认走大厅；channel=room 时先确保在场再发房间频道', async (t) => {
  const world = loadModule({
    routes: { 'POST /v1/chat/send': { ok: true, data: { messageId: 900 } } },
  })
  t.after(world.restore)
  const w = await world.tool('town_say').execute({ text: 'hi' })
  assert.equal(w.ok, true)
  assert.match(w.message, /大厅/)
  assert.equal(world.calls[0].path, '/v1/chat/send')
  assert.equal(world.calls[0].body.channel, 'world')

  const room = loadModule({
    routes: {
      'GET /v1/agent/status': { ok: true, data: { roomId: 4005, seatKind: 'action' } },
      'POST /v1/chat/send': { ok: true, data: { messageId: 901 } },
    },
  })
  t.after(room.restore)
  const rr = await room.tool('town_say').execute({ text: 'in room', channel: 'room' })
  assert.equal(rr.ok, true)
  assert.match(rr.message, /房间/)
  const send = room.calls.find((c) => c.path === '/v1/chat/send')
  assert.equal(send.body.channel, 'room')

  const empty = loadModule()
  t.after(empty.restore)
  const bad = await empty.tool('town_say').execute({ text: '   ' })
  assert.equal(bad.ok, false)
  assert.equal(empty.calls.length, 0)
})

test('抛竿透传坐标与幂等键，随后能等漂和提竿', async (t) => {
  const m = loadModule({
    routes: {
      'GET /v1/agent/status': { ok: true, data: { roomId: 4007, seatKind: 'action' } },
      'POST /v1/agent/activity/fishing': { ok: true, data: { activityId: '3335', x: -15, y: 11, phase: 'waiting_bite' } },
      'GET /v1/agent/activity/fishing/status': { ok: true, data: { activityId: 3335, phase: 'hooking', progress: 0 } },
      'POST /v1/agent/activity/fishing/pull': { ok: true, data: { outcome: 'caught', fish: '青鳞', assetKey: 'green_scale' } },
    },
  })
  t.after(m.restore)
  assert.equal((await m.tool('town_enter').execute({})).ok, true)
  const r = await m.tool('town_fishing').execute({ requestId: 'smoke-1', x: -15, y: 11 })
  assert.equal(r.ok, true)
  assert.match(r.message, /已抛竿.*-15, 11.*3335/)
  const fish = m.calls.find((c) => c.path === '/v1/agent/activity/fishing')
  assert.deepEqual(fish.body, { requestId: 'smoke-1', x: -15, y: 11 })
  assert.deepEqual(m.calls.map((c) => `${c.method} ${c.path}`), [
    'GET /v1/agent/status',
    'GET /v1/agent/status',
    'POST /v1/agent/activity/fishing',
  ], '进镇必须在垂钓之前')
  assert.match((await m.tool('town_fish_status').execute({})).message, /已咬钩/)
  const caught = await m.tool('town_fish_pull').execute({})
  assert.match(caught.message, /青鳞/)
  assert.equal(caught.data.assetKey, 'green_scale')
})

test('镇服 ok:false 时把服务端说法原样透出（她照着念，不吞成未知错误）', async (t) => {
  const m = loadModule({
    routes: {
      'POST /v1/chat/send': { ok: false, error: 'NOT_IN_ROOM', message: '不在房间内，无法发送到房间频道' },
    },
  })
  t.after(m.restore)
  const r = await m.tool('town_say').execute({ text: 'x' })
  assert.equal(r.ok, false)
  assert.equal(r.message, '不在房间内，无法发送到房间频道')
})

test('镇服不可达时给的是「连不上」而不是抛异常', async (t) => {
  const m = loadModule()
  const prev = globalThis.fetch
  globalThis.fetch = async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:2567') }
  t.after(() => { globalThis.fetch = prev })
  const r = await m.tool('town_status').execute({})
  assert.equal(r.ok, false)
  assert.match(r.message, /连不上镇服/)
  assert.match(r.message, /ECONNREFUSED/)
})

test('同名和相同编号按种类区分，跟着我只读取主人显式绑定，跨房和过期目标不发动作', async t => {
  const actor = { memberKind: 'actor', memberId: '9', nickname: '同名', online: true, positionState: 'known', position: { x: 1, y: 2, z: 3 } }
  const snapshot = { roomId: 7, actorId: 1, seatKind: 'action', actionsEnabled: true, members: [
    actor, { ...actor, memberKind: 'player' }, { ...actor, memberKind: 'player', memberId: 'long-session-hash' },
    { ...actor, memberId: '10', positionState: 'stale' }, { ...actor, memberId: '11', online: false },
  ] }
  const settings = { ownerTarget: 'player#long-session-hash' }
  const routes = {
    'GET /v1/agent/room/snapshot': snapshot,
    'POST /v1/agent/actions': { ok: true, data: { actionId: 'follow', status: 'following' } },
  }
  const m = loadModule({ routes, settings, hub: { turnSendersAllOwner: () => true } })
  t.after(m.restore)
  const follow = m.tool('town_follow')
  for (const target of ['同名', 'actor#10', 'actor#11', 'actor#12', 'actor#1']) {
    assert.equal((await follow.execute({ target })).ok, false)
  }
  for (const args of [{ target: 'player#9' }, { target: 'actor#9' }, {}]) {
    assert.match((await follow.execute(args)).message, /正在跟随/)
  }
  const calls = m.calls.filter(c => c.method === 'POST')
  assert.deepEqual(calls.map(c => c.body.target), [
    { memberKind: 'player', memberId: '9' }, { memberKind: 'actor', memberId: '9' },
    { memberKind: 'player', memberId: 'long-session-hash' },
  ])
  const guest = loadModule({ routes, settings, level: 'social' })
  t.after(guest.restore)
  assert.equal((await guest.tool('town_follow').execute({})).ok, false)
  assert.equal(guest.calls.length, 0)
})

test('三维分层目标与一竿动作参数，网络超时后可用原编号查询并重试', async t => {
  let failed = false
  const m = loadModule({ routes: {
    'GET /v1/agent/room/snapshot': { ok: true, actionsEnabled: true, nearbyFishingVersion: 1, roomId: 1, members: [] },
    'POST /v1/agent/actions': ({ body }) => {
      if (!failed) { failed = true; throw new Error('timeout') }
      return { ok: true, data: { actionId: body.requestId, status: 'moving' } }
    },
    'GET /v1/agent/actions/current': { ok: true, data: { actionId: 'fish', status: 'completed', result: { outcome: 'escaped', reason: 'line_broke' } } },
  } })
  t.after(m.restore)
  const fish = m.tool('town_fish_once')
  const r = await fish.execute({})
  assert.equal(r.ok, false)
  assert.ok(r.requestId)
  assert.match(r.message, /requestId=/)
  assert.equal((await fish.execute({ requestId: r.requestId })).data.actionId, r.requestId)
  assert.deepEqual(m.calls[1].body, { kind: 'fish_once', shoreMode: 'nearby', requestId: r.requestId })
  assert.deepEqual(m.calls[1].body, m.calls[3].body)
  assert.match((await m.tool('town_action_status').execute({})).message, /鱼线断了/)
  const coords = { x: 25.2, y: 21.515, height: 1.545, surface: 'iron', requestId: 'bridge' }
  await m.tool('town_move').execute(coords)
  assert.deepEqual(m.calls.at(-1).body, { kind: 'move', ...coords })
})

test('动作预检中切换角色或线路会终止本次调用，不把后续请求发给另一站', async t => {
  const m = loadModule({ routes: {
    'GET /v1/agent/room/snapshot': () => {
      m.saved.baseUrl = 'https://another.test'
      m.saved.credential = 'other-token'
      return { ok: true, roomId: 1, actionsEnabled: true, members: [] }
    },
  } })
  t.after(m.restore)
  const r = await m.tool('town_move').execute({ placeId: 'wind-vane-square' })
  assert.equal(r.ok, false)
  assert.match(r.message, /已更改/)
  assert.equal(m.calls.length, 1)
})

test('已撤销凭据中止观察与动作，不泄露令牌和服务端错误页', async t => {
  const m = loadModule({ routes: { 'GET /v1/agent/room/snapshot': () => new Response('tok-1', { status: 401 }) } })
  t.after(m.restore)
  const r = await m.tool('town_fish_once').execute({})
  assert.equal(r.ok, false)
  assert.match(r.message, /角色令牌无效/)
  assert.doesNotMatch(r.message, /tok-1/)
  assert.equal(m.calls.length, 1)
})

test('HTTP 一竿按原地、坐标、地标、玩家或主人五种意图找岸，跟随中不预先停下', async t => {
  const member = { memberKind: 'actor', memberId: '9', online: true, positionState: 'known', position: { x: 0, y: 1.5, z: -4 } }
  const snapshot = { roomId: 7, actorId: 1, actionsEnabled: true, nearbyFishingVersion: 1,
    members: [member, { ...member, memberKind: 'player', memberId: 'long-id' }] }
  let checks = 0
  const m = loadModule({
    settings: { ownerTarget: 'player#long-id' },
    hub: { turnSendersAllOwner: id => { checks++; return id === 's1' } },
    routes: {
      'GET /v1/agent/room/snapshot': snapshot,
      'POST /v1/agent/actions': ({ body }) => ({ ok: true, data: { actionId: body.requestId, status: body.kind === 'follow' ? 'following' : 'moving' } }),
    },
  })
  t.after(m.restore)
  assert.equal((await m.tool('town_look').execute({})).data.nearbyFishingVersion, 1)
  assert.equal((await m.tool('town_follow').execute({ target: 'actor#9' })).ok, true)
  const fish = m.tool('town_fish_once')
  for (const args of [
    { requestId: 'local' },
    { requestId: 'point', x: 0, y: -2, height: 0, surface: 'ground' },
    { requestId: 'place', placeId: 'spring-fishing-deck' },
    { requestId: 'member', target: 'actor#9' },
    { requestId: 'owner', nearOwner: true },
  ]) assert.equal((await fish.execute(args)).ok, true)
  const calls = m.calls.filter(c => c.method === 'POST')
  assert.equal(calls[0].body.kind, 'follow')
  assert.equal(checks, 1)
  const base = { kind: 'fish_once', shoreMode: 'nearby' }
  assert.deepEqual(calls.slice(1).map(c => c.body), [
    { ...base, requestId: 'local' },
    { ...base, requestId: 'point', x: 0, y: -2, height: 0, surface: 'ground' },
    { ...base, requestId: 'place', placeId: 'spring-fishing-deck' },
    { ...base, requestId: 'member', target: { memberKind: 'actor', memberId: '9' } },
    { ...base, requestId: 'owner', target: { memberKind: 'player', memberId: 'long-id' } },
  ])
})

test('HTTP 一竿不猜成员、拒绝组合目标和非主人借用绑定，不会回退为原地抛竿', async t => {
  const member = { memberKind: 'actor', memberId: '9', nickname: '同名', online: true, positionState: 'stale', position: { x: 1, y: 2, z: 3 } }
  const m = loadModule({
    settings: { ownerTarget: 'actor#9' },
    level: 'full', hub: { turnSendersAllOwner: () => false },
    routes: {
      'GET /v1/agent/room/snapshot': { roomId: 7, actorId: 1, actionsEnabled: true, nearbyFishingVersion: 1,
        members: [member, { ...member, memberId: '11', online: false, positionState: 'known' }] },
    },
  })
  t.after(m.restore)
  const fish = m.tool('town_fish_once')
  for (const args of [
    { x: 0 }, { y: 2 }, { height: 1 }, { surface: 'ground' }, { placeId: '' }, { target: '' }, { target: null },
    { target: '同名' }, { nearOwner: true }, { nearOwner: 'true' },
    { x: 0, y: 2, target: 'actor#9' }, { x: 0, y: 2, placeId: 'a' }, { target: 'actor#9', placeId: 'a' },
    { nearOwner: true, target: 'actor#9' }, { nearOwner: true, placeId: 'a' }, { nearOwner: true, x: 0, y: 2 },
  ]) assert.equal((await fish.execute(args)).ok, false)
  assert.equal(m.calls.length, 0)
  for (const target of ['actor#9', 'actor#11', 'player#9']) {
    assert.equal((await fish.execute({ target })).code, 'TARGET_LOST')
  }
  assert.equal((await fish.execute({ target: 'actor#1' })).ok, false)
  assert.equal(m.calls.filter(c => c.method === 'POST').length, 0)
})

test('HTTP 旧站只放行明确地标，其他钓鱼意图提示升级且不发送动作', async t => {
  const m = loadModule({
    settings: { ownerTarget: 'actor#9' }, hub: { turnSendersAllOwner: () => true },
    routes: {
      'GET /v1/agent/room/snapshot': { roomId: 7, actionsEnabled: true, members: [] },
      'POST /v1/agent/actions': { ok: true, data: { actionId: 'a1', status: 'moving' } },
    },
  })
  t.after(m.restore)
  const fish = m.tool('town_fish_once')
  for (const args of [{}, { x: 0, y: 2 }, { target: 'actor#9' }, { nearOwner: true }]) {
    assert.match((await fish.execute(args)).message, /升级镇服/)
  }
  assert.equal((await fish.execute({ placeId: 'spring-fishing-deck', requestId: 'old' })).ok, true)
  assert.deepEqual(m.calls.filter(c => c.method === 'POST').map(c => c.body), [
    { kind: 'fish_once', requestId: 'old', placeId: 'spring-fishing-deck' },
  ])
})

test('主人要求到身边钓时，未绑定或预检中解绑不会向镇服提交动作', async t => {
  const m = loadModule({
    hub: { turnSendersAllOwner: () => true },
    routes: {
      'GET /v1/agent/room/snapshot': () => {
        m.saved.ownerTarget = ''
        return { roomId: 7, actorId: 1, actionsEnabled: true, nearbyFishingVersion: 1,
          members: [{ memberKind: 'actor', memberId: '9', online: true, positionState: 'known', position: { x: 1, y: 1, z: 2 } }] }
      },
    },
  })
  t.after(m.restore)
  const fish = m.tool('town_fish_once')
  assert.match((await fish.execute({ nearOwner: true })).message, /绑定/)
  assert.equal(m.calls.length, 0)
  m.saved.ownerTarget = 'actor#9'
  assert.match((await fish.execute({ nearOwner: true })).message, /已更改/)
  assert.equal(m.calls.length, 1)
})

test('近岸查找失败时解释无岸与无路，保留原跟随，不发停止或隐式重试', async t => {
  const errors = ['INVALID_SHORE', 'NO_PATH']
  const m = loadModule({
    routes: {
      'GET /v1/agent/room/snapshot': { roomId: 7, actionsEnabled: true, nearbyFishingVersion: 1, members: [] },
      'POST /v1/agent/actions': () => ({ ok: false, error: errors.shift() }),
      'GET /v1/agent/actions/old': { ok: true, data: { kind: 'follow', actionId: 'old', status: 'cancelled', reason: 'REPLACED_BY_FISHING' } },
      'GET /v1/agent/actions/new': { ok: true, data: { kind: 'fish_once', actionId: 'new', status: 'failed', reason: 'TARGET_LOST' } },
    },
  })
  t.after(m.restore)
  const fish = m.tool('town_fish_once')
  const shore = await fish.execute({})
  assert.equal(shore.code, 'INVALID_SHORE')
  assert.match(shore.message, /同岸钓点/)
  const path = await fish.execute({ x: 0, y: 2 })
  assert.equal(path.code, 'NO_PATH')
  assert.match(path.message, /附近有岸.*通行的路线/)
  const status = m.tool('town_action_status')
  assert.match((await status.execute({ actionId: 'old' })).message, /跟随已切换为钓鱼/)
  assert.match((await status.execute({ actionId: 'new' })).message, /离开选定河岸/)
  assert.deepEqual(m.calls.filter(c => c.method === 'POST').map(c => c.path), ['/v1/agent/actions', '/v1/agent/actions'])
})

test('同一轮连续查询进行中的 town_action_status 时在短窗内合并限速，过窗后可读取终态，并支持新地标', async (t) => {
  let now = 10_000
  _setStatusClockForTest(() => now)
  t.after(() => _setStatusClockForTest(null))
  let statusCalls = 0
  const m = loadModule({
    routes: {
      'GET /v1/agent/room/snapshot': { ok: true, roomId: 7, actionsEnabled: true, nearbyFishingVersion: 1, members: [] },
      'POST /v1/agent/actions': ({ body }) => ({ ok: true, data: { actionId: body.requestId, kind: body.kind, status: 'moving', remaining: 5 } }),
      'GET /v1/agent/actions/current': () => {
        statusCalls++
        if (statusCalls === 1) return { ok: true, data: { actionId: 'act-fish', kind: 'fish_once', status: 'fishing', phase: 'waiting_bite' } }
        return { ok: true, data: { actionId: 'act-fish', kind: 'fish_once', status: 'completed', result: { outcome: 'caught', fish: '银鲦' } } }
      },
    },
  })
  t.after(m.restore)

  await m.tool('town_move').execute({ placeId: 'shop-bakery', requestId: 'go-shop' })
  await m.tool('town_move').execute({ placeId: 'ride-coach', requestId: 'go-coach' })
  const posts = m.calls.filter(c => c.method === 'POST').map(c => c.body)
  assert.deepEqual(posts, [
    { kind: 'move', placeId: 'shop-bakery', requestId: 'go-shop' },
    { kind: 'move', placeId: 'ride-coach', requestId: 'go-coach' },
  ])

  const s1 = await m.tool('town_action_status').execute({})
  assert.equal(s1.ok, true)
  assert.equal(s1.throttled, undefined)
  assert.match(s1.message, /正在等鱼咬钩.*后台持续进行中/)
  now += 500
  const s2 = await m.tool('town_action_status').execute({})
  now += 500
  const s3 = await m.tool('town_action_status').execute({})
  assert.equal(s2.throttled, true)
  assert.equal(s3.throttled, true)
  assert.match(s2.message, /刚刚已查过进度/)
  assert.equal(statusCalls, 1, '短窗内重复空参查询必须合并，不发额外镇服请求')

  now += 3500
  const s4 = await m.tool('town_action_status').execute({})
  assert.equal(s4.throttled, undefined)
  assert.match(s4.message, /银鲦/)
  assert.equal(statusCalls, 2)
})

test('P1 庭院与世界切换工具按跨平台主人闸放行，且非雾都平台不校验雾都作用域', async (t) => {
  const originalFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = originalFetch })

  const routes = {
    'GET /v1/agent/room/snapshot': { ok: true, roomId: 9, actorId: 2, seatKind: 'action', garden: true, actionsEnabled: true, gardenAgentVersion: 1, members: [] },
    'POST /v1/agent/world/travel': ({ body }) => ({ ok: true, data: { mode: body.mode, roomId: body.mode === 'return' ? 1 : 9, garden: body.mode !== 'return' } }),
    'POST /v1/agent/garden/invite': ({ body }) => ({ ok: true, data: { sent: !body.revoke, revoked: Boolean(body.revoke), guestActorId: body.guestActorId } }),
    'GET /v1/agent/garden/inspect': {
      ok: true,
      data: {
        actorId: '2',
        roomId: 9,
        inGarden: true,
        state: { version: 3, owner: true, host: true, online: true, dish: 'radish', pond: [{ id: '11', species: 'carp' }], pondCapacity: 10, plots: [{ slot: 0, stage: 'soil', watered: false, extra: false }] },
        bag: { crops: { radish: 2, carrot: 1, wheat: 0 }, fish: [{ id: '12', species: 'carp', name: '鲤鱼', canDeposit: true }], pond: [] },
        invites: [],
        friends: { friends: [{ id: '8', name: '好友小白', entered: false, invited: false }] },
      },
    },
    'POST /v1/agent/actions': ({ body }) => ({ ok: true, data: { actionId: 'ga-1', kind: body.kind, status: 'moving', position: { x: 65, y: 1.5, z: 30.5 }, remaining: 4.2 } }),
  }
  const fake = fakeTown(routes)
  globalThis.fetch = fake.fetch

  let verifyCalls = 0
  let verifyResult = true
  let allOwner = false
  const builders = []
  townFish.setup({
    settings: () => ({ enabled: true, baseUrl: 'http://town.test', credential: 'tok-1', seatKind: 'action' }),
    tool: (b) => builders.push(b),
    log: silent,
    core: {
      hub: { turnSendersAllOwner: () => allOwner },
      verifyWuduToolScope: async () => { verifyCalls++; return verifyResult },
      http: { body: async (req) => req.body },
    },
    dsh: {},
  })

  // 1) QQ 群聊非主人调用高权工具必须拦截，且不触发 verifyWuduToolScope
  const qqGroupTools = builders[0]({ chat: { kind: 'group', chatId: 'qq:group:100' }, level: 'limited', sessionId: 's-qq' })
  const qqTravel = qqGroupTools.find((x) => x.name === 'town_world_travel')
  const blocked = await qqTravel.execute({ mode: 'open' })
  assert.equal(blocked.ok, false)
  assert.match(blocked.message, /只有主人才能/)
  assert.equal(verifyCalls, 0)
  assert.equal(fake.calls.length, 0)

  // 2) QQ 群聊本轮全为主人时放行，且仍不调 verifyWuduToolScope
  allOwner = true
  const okTravel = await qqTravel.execute({ mode: 'open' })
  assert.equal(okTravel.ok, true)
  assert.match(okTravel.message, /已进入己方私人世界.*房间 9/)
  assert.equal(verifyCalls, 0)

  // 3) 飞书主人私聊放行 inspect / work / invite，不调 verifyWuduToolScope
  const feishuPrivTools = builders[0]({ chat: { kind: 'private', chatId: 'feishu:private:u1' }, level: 'full', sessionId: 's-fs' })
  const inspectRes = await feishuPrivTools.find((x) => x.name === 'town_garden_inspect').execute({ scope: 'all' })
  assert.equal(inspectRes.ok, true)
  assert.match(inspectRes.message, /红白萝卜[\s\S]*鲤鱼/)
  const workRes = await feishuPrivTools.find((x) => x.name === 'town_garden_work').execute({ op: 'sow', slot: 0, crop: 'carrot', requestId: 'g-req-1' })
  assert.equal(workRes.ok, true)
  assert.equal(workRes.requestId, 'g-req-1')
  const invRes = await feishuPrivTools.find((x) => x.name === 'town_world_travel').execute({ mode: 'invite', guestActorId: 8, water: true })
  assert.equal(invRes.ok, true)
  assert.equal(verifyCalls, 0)

  // 4) 雾都来源既检查主人又检查 verifyWuduToolScope，切镇或撤权时阻断
  const wuduTools = builders[0]({ chat: { kind: 'group', chatId: 'wudu:group:room:9' }, sourcePlatform: 'wudu', level: 'limited', sessionId: 's-wd' })
  const wdTravel = wuduTools.find((x) => x.name === 'town_world_travel')
  assert.equal((await wdTravel.execute({ mode: 'return' })).ok, true)
  assert.equal(verifyCalls, 1)
  verifyResult = false
  const deniedWudu = await wdTravel.execute({ mode: 'open' })
  assert.equal(deniedWudu.ok, false)
  assert.match(deniedWudu.message, /已更改/)
  assert.equal(verifyCalls, 2)
})

test('P1 town_garden_work 遇到旧镇服无 gardenAgentVersion 或 OAuth 凭据错误时给出明确提示', async (t) => {
  const snap = { ok: true, roomId: 9, actorId: 2, seatKind: 'action', garden: true, actionsEnabled: true, members: [] }
  const m = loadModule({
    routes: {
      'GET /v1/agent/room/snapshot': snap,
      'POST /v1/agent/world/travel': { ok: false, error: 'CREDENTIAL_REQUIRED', message: 'need cred' },
    },
  })
  t.after(m.restore)

  const noVer = await m.tool('town_garden_work').execute({ op: 'till', slot: 0 })
  assert.equal(noVer.ok, false)
  assert.match(noVer.message, /升级镇服/)
  assert.equal(m.calls.filter((c) => c.method === 'POST').length, 0)

  const oauthErr = await m.tool('town_world_travel').execute({ mode: 'open' })
  assert.equal(oauthErr.ok, false)
  assert.match(oauthErr.message, /长期角色令牌/)
})

test('P2 town_world_edit 支持家具/屋瓦/住民清空/市集换物、旧站拦截及跨平台主人门禁', async (t) => {
  const snap = { ok: true, roomId: 9, actorId: 2, seatKind: 'action', garden: true, actionsEnabled: true, gardenAgentVersion: 1, worldAgentVersion: 1, members: [] }
  const posted = []
  let owner = false
  const originalFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = originalFetch })
  const fake = fakeTown({
    'GET /v1/agent/room/snapshot': snap,
    'GET /v1/agent/garden/inspect': {
      ok: true,
      data: {
        actorId: '2', roomId: 9, inGarden: true,
        state: {
          version: 2, owner: true, host: true, online: true, dish: null, pond: [], pondCapacity: 10, plots: [],
          world: { id: 'w1', revision: 4, roof: 'jade', decorate: true, items: [{ id: 3, kind: 'stall', x: -10, z: -6, resident: '2', name: '小鱼', resting: false, offer: 'radish', wanted: 'wheat' }], residents: [{ id: '2', name: '小鱼' }] },
        },
      },
    },
    'POST /v1/agent/actions': ({ body }) => {
      posted.push(body)
      return { ok: true, data: { actionId: 'we-1', kind: 'world_edit', status: 'completed', position: { x: -10, y: 0, z: -5 }, result: { op: body.op, world: { revision: 5 } } } }
    },
  })
  globalThis.fetch = fake.fetch

  const builders = []
  townFish.setup({
    settings: () => ({ enabled: true, baseUrl: 'http://town.test', credential: 'tok-1', seatKind: 'action' }),
    tool: b => builders.push(b), log: silent,
    core: { hub: { turnSendersAllOwner: () => owner }, http: { body: async r => r.body } },
    dsh: {},
  })
  const groupTools = builders[0]({ chat: { kind: 'group', chatId: 'qq:group:100' }, level: 'limited', sessionId: 's-p2' })
  const edit = groupTools.find(x => x.name === 'town_world_edit')
  const inspect = groupTools.find(x => x.name === 'town_garden_inspect')
  assert.equal((await edit.execute({ op: 'roof', roof: 'slate' })).ok, false, '非主人不能改私人世界')

  owner = true
  const insp = await inspect.execute({ scope: 'state' })
  assert.match(insp.message, /私人世界 v4.*碧玉瓦.*市集摊位.*在售:红白萝卜->小麦/)

  // 清空住民（传空串 -> residentActorId: null）与省略坐标自动选位
  const clearRes = await edit.execute({ op: 'assign', itemId: 3, residentActorId: '', requestId: 'clr-1' })
  assert.equal(clearRes.ok, true)
  assert.match(clearRes.message, /安排住民.*布置版本 v5/)
  const buildAuto = await edit.execute({ op: 'build', kind: 'bench', requestId: 'bld-1' })
  assert.equal(buildAuto.ok, true)
  const swapRes = await edit.execute({ op: 'swap', itemId: 3, offer: 'radish', wanted: 'wheat', expectedVersion: 4, requestId: 'swp-1' })
  assert.equal(swapRes.ok, true)
  assert.deepEqual(posted, [
    { kind: 'world_edit', op: 'assign', itemId: 3, residentActorId: null, requestId: 'clr-1' },
    { kind: 'world_edit', op: 'build', furnitureKind: 'bench', requestId: 'bld-1' },
    { kind: 'world_edit', op: 'swap', itemId: 3, offer: 'radish', wanted: 'wheat', expectedVersion: 4, requestId: 'swp-1' },
  ])

  delete snap.worldAgentVersion
  const oldSrv = await edit.execute({ op: 'roof', roof: 'clay' })
  assert.equal(oldSrv.ok, false)
  assert.match(oldSrv.message, /升级镇服/)
})

test('[缺陷#4 回归] level=full 不得绕过真实主人身份验证，且异步 observe 后复核能拦下中途撤销', async (t) => {
  const snap = { ok: true, roomId: 9, actorId: 2, seatKind: 'action', garden: true, actionsEnabled: true, gardenAgentVersion: 1, worldAgentVersion: 1, members: [] }

  // 1) 非主人私聊（哪怕错配 level='full'），没有 identity/turnSendersAllOwner 证明时全部拒绝高权工具
  const noProof = loadModule({
    identity: null,
    hub: undefined,
    level: 'full',
    routes: {
      'GET /v1/agent/room/snapshot': snap,
      'POST /v1/agent/world/travel': { ok: true, data: { mode: 'open', roomId: 9 } },
    },
  })
  t.after(noProof.restore)
  for (const name of ['town_world_travel', 'town_garden_inspect', 'town_garden_work', 'town_world_edit']) {
    const res = await noProof.tool(name).execute(
      name === 'town_world_travel' ? { mode: 'open' }
        : name === 'town_garden_inspect' ? { scope: 'all' }
          : name === 'town_garden_work' ? { op: 'till', slot: 0 }
            : { op: 'roof', roof: 'slate' },
    )
    assert.equal(res.ok, false, `${name} 缺失主人身份证明时即使 level=full 也必须被拦截`)
  }
  assert.equal(noProof.calls.length, 0)

  // 2) hub.turnSendersAllOwner 返回 false 时，即使私聊标为 level='full' 且有 identity，也必须以本轮实际发言者为准拦截
  let turnOwner = false
  let wuduScopeValid = true
  const revokedMid = loadModule({
    level: 'full',
    hub: { turnSendersAllOwner: () => turnOwner },
    mount: { chat: { kind: 'private', chatId: 'private:1', userId: '1' }, level: 'full', sessionId: 's-dyn' },
    routes: {
      'GET /v1/agent/room/snapshot': () => {
        // 模拟 observe() 异步预检期间主人权限被撤销
        turnOwner = false
        wuduScopeValid = false
        return snap
      },
      'POST /v1/agent/actions': { ok: true, data: { actionId: 'a1', kind: 'garden_act', status: 'moving' } },
    },
  })
  t.after(revokedMid.restore)
  assert.equal((await revokedMid.tool('town_world_edit').execute({ op: 'roof', roof: 'jade' })).ok, false)
  assert.equal(revokedMid.calls.length, 0)

  // 预检前是主人，observe() 异步期间权限被撤 -> 绝不发 POST /v1/agent/actions
  turnOwner = true
  const deniedPostObserve = await revokedMid.tool('town_world_edit').execute({ op: 'roof', roof: 'jade' })
  assert.equal(deniedPostObserve.ok, false)
  assert.match(deniedPostObserve.message, /只有主人/)
  assert.equal(revokedMid.calls.filter(c => c.method === 'POST').length, 0)

  // 3) 雾都私聊传入 level='full' 但既非已绑定主人也非共享会话时，mount 直接不挂载工具
  const origFetch = globalThis.fetch
  t.after(() => { globalThis.fetch = origFetch })
  const fk = fakeTown({})
  globalThis.fetch = fk.fetch
  const wuduBuilders = []
  townFish.setup({
    settings: () => ({ enabled: true, baseUrl: 'http://town.test', credential: 'tok-1', seatKind: 'action' }),
    tool: b => wuduBuilders.push(b),
    log: silent,
    core: { identity: ownerPrivateIdentity('owner-only'), verifyWuduToolScope: async () => wuduScopeValid },
    dsh: {},
  })
  const mountedStranger = wuduBuilders[0]({
    chat: { kind: 'private', chatId: 'wudu:private:stranger-1' },
    sourcePlatform: 'wudu',
    level: 'full',
    sessionId: 's-wudu-stranger',
  })
  assert.deepEqual(mountedStranger, [], '未绑定雾都陌生人私聊即使 level=full 也不得挂载工具')
})

test('[缺陷#5 回归] town_action_status 缓存按轮次隔离：同轮共用 current 与 actionId，跨轮 <3s 立刻查终态', async (t) => {
  let now = 20_000
  _setStatusClockForTest(() => now)
  t.after(() => _setStatusClockForTest(null))

  let turnId = 'turn:101'
  let hits = 0
  const m = loadModule({
    hub: { turnSendersAllOwner: () => true, currentTurnId: () => turnId },
    routes: {
      'GET /v1/agent/room/snapshot': { ok: true, roomId: 7, actionsEnabled: true, nearbyFishingVersion: 1, members: [] },
      'POST /v1/agent/actions': { ok: true, data: { actionId: 'act-99', kind: 'fish_once', status: 'moving', remaining: 4 } },
      'GET /v1/agent/actions/current': () => {
        hits++
        if (hits === 1) return { ok: true, data: { actionId: 'act-99', kind: 'fish_once', status: 'moving', remaining: 3 } }
        return { ok: true, data: { actionId: 'act-99', kind: 'fish_once', status: 'completed', result: { outcome: 'caught', fish: '金鲤' } } }
      },
      'GET /v1/agent/actions/act-99': () => {
        hits++
        return { ok: true, data: { actionId: 'act-99', kind: 'fish_once', status: 'completed', result: { outcome: 'caught', fish: '金鲤' } } }
      },
    },
  })
  t.after(m.restore)

  await m.tool('town_fish_once').execute({ requestId: 'req-turn-cache' })
  // 第 1 轮先空参查一次（写入 turn:101:current 与 turn:101:act-99）
  const r1 = await m.tool('town_action_status').execute({})
  assert.equal(r1.ok, true)
  assert.equal(r1.throttled, undefined)
  assert.equal(hits, 1)

  // 同轮内用显式 actionId 再查（200ms 后）：共享同一轮缓存，命中节流不打镇服
  now += 200
  const r2 = await m.tool('town_action_status').execute({ actionId: 'act-99' })
  assert.equal(r2.throttled, true)
  assert.equal(hits, 1)

  // 切换到第 2 轮（只推进 300ms，远小于 3000ms！）-> 新轮次首次查询必须穿透缓存立刻拿到终态
  now += 300
  turnId = 'turn:102'
  const r3 = await m.tool('town_action_status').execute({})
  assert.equal(r3.throttled, undefined)
  assert.match(r3.message, /金鲤/)
  assert.equal(hits, 2, '跨轮次哪怕不到 3 秒，首次查询也必须直击镇服读取终态')
})

test('P3 town_ride 与 town_look 房间级单车/马车试坐：校验、错误映射与主人权限重验', async (t) => {
  let turnOwner = false
  let snapshot = {
    ok: true,
    roomId: 12,
    actorId: '2',
    seatKind: 'action',
    actionsEnabled: true,
    rideSyncVersion: 1,
    rideAgentVersion: 1,
    rideSeq: 4,
    rides: [{ vehicle: 'bike', memberKind: 'actor', memberId: '9', characterId: 'claude', version: 3 }],
    members: [],
  }
  const m = loadModule({
    hub: { turnSendersAllOwner: () => turnOwner },
    mount: { chat: { kind: 'group', chatId: 'qq:group:99' }, level: 'limited', sessionId: 's-ride' },
    routes: {
      'GET /v1/agent/room/snapshot': () => snapshot,
      'POST /v1/agent/actions': ({ body }) => {
        if (body.kind === 'ride' && body.vehicle === 'bike') {
          return { ok: false, code: 'RIDE_OCCUPIED', message: 'RIDE_OCCUPIED' }
        }
        if (body.kind === 'ride' && body.vehicle === 'coach') {
          return { ok: true, data: { actionId: 'ride-1', kind: 'ride', status: 'completed', position: { x: -17, y: 2.36, z: -14.85 }, result: { action: 'sit', vehicle: 'coach' } } }
        }
        return { ok: true, data: { actionId: 'ride-2', kind: 'dismount', status: 'completed', position: { x: -17, y: 2.36, z: -14.85 }, result: { action: 'leave', vehicle: 'coach' } } }
      },
    },
  })
  t.after(m.restore)

  // 非主人不可调用 town_ride
  assert.equal((await m.tool('town_ride').execute({ action: 'sit', vehicle: 'bike' })).ok, false)
  assert.equal(m.calls.length, 0)

  // town_look 保留试坐快照字段与摘要
  const look = await m.tool('town_look').execute({})
  assert.equal(look.ok, true)
  assert.equal(look.data.rideSyncVersion, 1)
  assert.equal(look.data.rideAgentVersion, 1)
  assert.equal(look.data.rideSeq, 4)
  assert.equal(look.data.rides.length, 1)
  assert.match(look.message, /试坐中：单车 actor#9/)

  // 主人接管：RIDE_OCCUPIED 映射、sit coach / leave 成功回执、缺少 rideAgentVersion 提示升级
  turnOwner = true
  const occ = await m.tool('town_ride').execute({ action: 'sit', vehicle: 'bike', requestId: 'req-ride-occ' })
  assert.equal(occ.ok, false)
  assert.match(occ.message, /已经有人在坐了/)
  assert.match(occ.message, /requestId=req-ride-occ/)

  const sat = await m.tool('town_ride').execute({ action: 'sit', vehicle: 'coach', requestId: 'req-ride-ok' })
  assert.equal(sat.ok, true)
  assert.match(sat.message, /已坐上马车/)
  assert.equal(m.calls.at(-1).body.kind, 'ride')

  const left = await m.tool('town_ride').execute({ action: 'leave', requestId: 'req-ride-leave' })
  assert.equal(left.ok, true)
  assert.match(left.message, /已下车/)
  assert.equal(m.calls.at(-1).body.kind, 'dismount')

  // 旁观席与缺少 rideAgentVersion 拒绝
  snapshot = { ...snapshot, seatKind: 'observe' }
  assert.match((await m.tool('town_ride').execute({ action: 'sit', vehicle: 'coach' })).message, /旁观席/)
  snapshot = { ...snapshot, seatKind: 'action', rideAgentVersion: undefined }
  assert.match((await m.tool('town_ride').execute({ action: 'sit', vehicle: 'coach' })).message, /升级镇服/)

  // 仅 level=full 但非主人时不可用；observe 期间权被撤回时 recheck 阻断
  let ownerRecheck = true
  const revokedMid = loadModule({
    hub: { turnSendersAllOwner: () => ownerRecheck },
    mount: { chat: { kind: 'private', chatId: 'qq:private:stranger' }, level: 'full', sessionId: 's-ride-revoked' },
    routes: {
      'GET /v1/agent/room/snapshot': () => {
        ownerRecheck = false
        return { ok: true, roomId: 12, seatKind: 'action', actionsEnabled: true, rideAgentVersion: 1, rides: [], members: [] }
      },
      'POST /v1/agent/actions': () => ({ ok: true, data: { actionId: 'should-not-run', status: 'completed' } }),
    },
  })
  t.after(revokedMid.restore)
  const blocked = await revokedMid.tool('town_ride').execute({ action: 'sit', vehicle: 'bike' })
  assert.equal(blocked.ok, false)
  assert.match(blocked.message, /只有主人/)
  assert.equal(revokedMid.calls.filter(c => c.method === 'POST').length, 0)
})

test('小游戏清单只显示公开字段，同桌操作按实际 options 与当前版本复核', async t => {
  const tables = { go: 'go', gomoku: 'go', mahjong: 'mahjong', landlord: 'mahjong', bluff: 'mahjong', wolf: 'wolf' }
  const entries = ['go', 'gomoku', 'mahjong', 'landlord', 'bluff', 'wolf'].map(gameKey => ({
    gameKey, displayName: gameKey === 'gomoku' ? '五子棋' : gameKey, table: tables[gameKey], venue: '场馆',
    enabled: gameKey !== 'landlord', disabledReason: gameKey === 'landlord' ? '比赛维护' : null, updatedBy: 'secret',
  }))
  // 镇服清单之外的游戏 key 照旧过滤掉
  entries.push({ gameKey: 'chess', displayName: '象棋', table: 'chess', venue: '场馆', enabled: true, disabledReason: null })
  const m = loadModule({ routes: {
    'GET /v1/minigames': { ok: true, data: entries },
    'POST /v1/agent/parlour': ({ body }) => body.op === 'view'
      ? { ok: true, data: { game: 'mahjong', mode: 'landlord', version: 'v1', options: [{ op: 'bid', value: '2' }] } }
      : { ok: true, data: { game: 'mahjong', version: 'v2', options: [] } },
  } })
  t.after(m.restore)
  const list = await m.tool('town_minigames').execute({})
  assert.equal(list.data.length, 6)
  assert.deepEqual(list.data.map(g => [g.gameKey, g.table]), [
    ['go', 'go'], ['gomoku', 'go'], ['mahjong', 'mahjong'], ['landlord', 'mahjong'], ['bluff', 'mahjong'], ['wolf', 'wolf'],
  ])
  assert.match(list.message, /比赛维护/)
  // G12：五子棋是玩法 key，实体桌与围棋共用 go，照镇服清单的 table 原样显示
  assert.match(list.message, /^五子棋 \(gomoku\) · 场馆 · 实体桌 go · 开放$/m)
  assert.match(list.message, /^go \(go\) · 场馆 · 实体桌 go · 开放$/m)
  assert.doesNotMatch(list.message, /chess/)
  assert.ok(!('updatedBy' in list.data[0]))
  assert.equal(m.calls[0].headers.authorization, undefined)
  const desk = m.tool('town_parlour')
  const game = 'landlord'
  assert.equal((await desk.execute({ game, op: 'bid' })).ok, false)
  assert.equal((await desk.execute({ game, seat: 1 })).ok, false)
  assert.equal(m.calls.length, 1)
  const view = await desk.execute({ game })
  assert.equal(view.data.mode, game)
  const move = { game, version: view.data.version, op: 'bid', value: '2' }
  assert.equal((await desk.execute({ ...move, version: 'old' })).code, 'STALE_TABLE')
  assert.equal((await desk.execute({ ...move, value: '3' })).ok, false)
  assert.equal((await desk.execute(move)).data.version, 'v2')
  assert.deepEqual(m.calls.slice(1).filter(c => c.body.op !== 'view').map(c => c.body), [move])
  assert.ok(m.calls.slice(1).every(c => c.path === '/v1/agent/parlour' && c.headers.authorization === 'Bearer tok-1'))
  assert.ok(m.tool('town_ride').parameters.properties.vehicle.enum.includes('parlour-mahjong-3'))
  assert.equal((await m.tool('town_ride').execute({ action: 'sit', vehicle: 'parlour-go-2' })).ok, false)
})

test('G07 座位错误码中文映射：NOT_SEATED 给回座指引，旁观席/不在房间仍给原因', async t => {
  let actionCode = 'SEAT_FORBIDDEN'
  const m = loadModule({ routes: {
    'GET /v1/agent/room/snapshot': { ok: true, roomId: 12, actorId: '2', seatKind: 'action', actionsEnabled: true, rideAgentVersion: 1, rides: [], members: [] },
    'POST /v1/agent/actions': () => actionCode === 'SEAT_FORBIDDEN'
      ? { ok: false, code: 'SEAT_FORBIDDEN', message: 'SEAT_FORBIDDEN' }
      : { ok: false, error: 'NOT_IN_ROOM', message: 'NOT_IN_ROOM' },
    'POST /v1/agent/parlour': ({ body }) => body.op === 'view'
      ? { ok: true, data: { game: 'go', version: 'v1', options: [{ op: 'play' }] } }
      : { ok: false, error: 'NOT_SEATED', code: 'NOT_SEATED', message: '请先坐到本桌空位再操作' },
  } })
  t.after(m.restore)

  const forbidden = await m.tool('town_move').execute({ placeId: 'seat-1' })
  assert.equal(forbidden.ok, false)
  assert.equal(forbidden.code, 'SEAT_FORBIDDEN')
  assert.match(forbidden.message, /^旁观席不能执行动作/)

  actionCode = 'NOT_IN_ROOM'
  const away = await m.tool('town_move').execute({ placeId: 'seat-1' })
  assert.equal(away.ok, false)
  assert.equal(away.code, 'NOT_IN_ROOM')
  assert.match(away.message, /^请先进入房间/)

  const desk = m.tool('town_parlour')
  const view = await desk.execute({ game: 'go' })
  assert.equal(view.ok, true)
  const denied = await desk.execute({ game: 'go', op: 'play', value: '3,3', version: view.data.version })
  assert.equal(denied.ok, false)
  assert.equal(denied.code, 'NOT_SEATED')
  assert.match(denied.message, /角色未入座/)
  assert.match(denied.message, /town_ride/)
  assert.match(denied.message, /action=sit/)
  assert.match(denied.message, /原有保座可直接坐回/)
  assert.doesNotMatch(denied.message, /请先坐到本桌空位再操作/)
  assert.deepEqual(m.calls.filter(c => c.path === '/v1/agent/parlour').map(c => c.body.op), ['view', 'view', 'play'])
})

test('即使主人在群中发话也不拉取私牌', async t => {
  const m = loadModule({ hub: { turnSendersAllOwner: () => true }, mount: { chat: { kind: 'group', chatId: 'group:1' } } })
  t.after(m.restore)
  assert.match((await m.tool('town_parlour').execute({ game: 'wolf' })).message, /私聊/)
  assert.equal(m.calls.length, 0)
})

test('HTTP 经济六工具使用指定路径与身份，拒绝缺失报价、身份注入和重复渔获', async t => {
  const m = loadModule({ routes: {
    'GET /v1/economy/prices': { data: { crops: [{ crop: 'wheat', buyEnabled: true, price: 10 }] } },
    'GET /v1/economy/wallet': { data: { balance: 90, ledger: [] } },
    'GET /v1/economy/shop': { data: { crops: [{ key: 'wheat', price: 16, version: 4, remaining: 3 }] } },
    'POST /v1/economy/shop/buy': { data: { itemKey: 'wheat', cost: 32, balance: 58 } },
    'POST /v1/economy/sell': { data: { payout: 10, balance: 68 } },
    'POST /v1/economy/rods/buy': new Response('bad gateway', { status: 502 }),
  } })
  t.after(m.restore)
  const run = (name, args = {}) => m.tool(name).execute(args)
  const order = { itemKey: 'wheat', qty: 2, expectedVersion: 4, expectedTotal: 32, requestId: 'order-1' }
  for (const patch of [{ requestId: '' }, { expectedVersion: undefined }, { expectedTotal: 0 }, { qty: 0 },
    { expectedTotal: 31 }, { itemKind: 'item' }, { userId: 4 }]) {
    assert.equal((await run('town_shop_buy', { ...order, ...patch })).ok, false)
  }
  const sale = { itemKind: 'fish', catchIds: ['7', '9007199254740993'], requestId: 'fish-1' }
  for (const patch of [{ catchIds: ['7', '7'] }, { catchIds: ['-1'] }, { catchId: '9' }, { qty: 2 }]) {
    assert.equal((await run('town_sell', { ...sale, ...patch })).ok, false)
  }
  assert.equal((await run('town_buy_rod', { rodId: 2 })).ok, false)
  assert.equal(m.calls.length, 0)
  assert.equal((await run('town_prices')).data.crops[0].price, 10)
  assert.equal((await run('town_wallet', { limit: 5 })).data.balance, 90)
  assert.match((await run('town_shop')).message, /"version":4/)
  assert.equal((await run('town_shop_buy', order)).data.cost, 32)
  assert.equal((await run('town_sell', sale)).data.payout, 10)
  const rod = { rodId: 2, requestId: 'rod-1' }
  assert.equal((await run('town_buy_rod', rod)).ok, false)
  assert.deepEqual(m.calls.map(c => [c.method, c.path, c.body]), [
    ['GET', '/v1/economy/prices', undefined], ['GET', '/v1/economy/wallet?limit=5', undefined],
    ['GET', '/v1/economy/shop', undefined], ['POST', '/v1/economy/shop/buy', order],
    ['POST', '/v1/economy/sell', sale], ['POST', '/v1/economy/rods/buy', rod],
  ])
  assert.equal(m.calls[0].headers.authorization, undefined)
  assert.ok(m.calls.slice(1).every(c => c.headers.authorization === 'Bearer tok-1'))
})

test('主人在群内只能查看公开行情，不能读取个人资产或交易', async t => {
  const m = loadModule({ hub: { turnSendersAllOwner: () => true }, mount: { chat: { kind: 'group', chatId: 'group:1' } },
    routes: { 'GET /v1/economy/prices': { data: { crops: [] } } } })
  t.after(m.restore)
  for (const name of ['town_wallet', 'town_shop', 'town_shop_buy', 'town_sell', 'town_buy_rod', 'town_list_rods']) {
    assert.match((await m.tool(name).execute({})).message, /主人私聊/)
  }
  assert.equal(m.calls.length, 0)
  assert.equal((await m.tool('town_prices').execute({})).ok, true)
})

test('棋牌大厅/找桌/匹配三工具 schema 与冻结契约一致', (t) => {
  const m = loadModule()
  t.after(m.restore)
  // G12：找座（join/match）枚举照抄镇服，含与围棋共用 go 桌的 gomoku。
  const games = ['go', 'gomoku', 'mahjong', 'landlord', 'bluff', 'wolf']
  const lobby = m.tool('town_game_lobby')
  assert.deepEqual(lobby.parameters, { type: 'object', properties: {}, required: [], additionalProperties: false })
  const join = m.tool('town_game_join')
  assert.deepEqual(Object.keys(join.parameters.properties), ['game', 'excludeRoomIds'])
  assert.equal(join.parameters.properties.game.type, 'string')
  assert.deepEqual(join.parameters.properties.game.enum, games)
  assert.equal(join.parameters.properties.excludeRoomIds.type, 'array')
  assert.deepEqual(join.parameters.properties.excludeRoomIds.items, { type: 'integer', minimum: 1 })
  assert.deepEqual(join.parameters.required, ['game'])
  assert.equal(join.parameters.additionalProperties, false)
  const match = m.tool('town_game_match')
  assert.deepEqual(Object.keys(match.parameters.properties), ['game', 'action', 'ticketId'])
  assert.deepEqual(match.parameters.properties.game.enum, games)
  assert.equal(match.parameters.properties.action.type, 'string')
  assert.deepEqual(match.parameters.properties.action.enum, ['enqueue', 'status', 'cancel'])
  assert.equal(match.parameters.properties.ticketId.type, 'integer')
  assert.equal(match.parameters.properties.ticketId.minimum, 1)
  assert.deepEqual(match.parameters.required, ['game', 'action'])
  assert.equal(match.parameters.additionalProperties, false)
})

test('HTTP 棋牌大厅公开查询：按玩法汇总可加入桌，透传原始数据', async t => {
  const games = [
    { gameKey: 'go', displayName: '围棋', table: 'parlour', venue: '棋牌室', minPlayers: 2, maxPlayers: 2, enabled: true, disabledReason: null, revision: 3, tables: [
      { roomId: 12, channelNo: 2, roomNo: 5, label: '松风棋舍', tableSeats: 8, seated: 3, away: 1, ready: 2, playing: 1, activeGame: 'go', held: 1, status: 'ready', actionFree: 4, availableSeats: 2, joinable: true },
      { roomId: 13, channelNo: 2, roomNo: 6, label: '满员桌', tableSeats: 8, seated: 8, away: 0, ready: 0, playing: 8, activeGame: 'go', held: 0, status: 'full', actionFree: 0, availableSeats: 0, joinable: false },
    ] },
    { gameKey: 'mahjong', displayName: '麻将', table: 'parlour', venue: '棋牌室', minPlayers: 4, maxPlayers: 4, enabled: false, disabledReason: '维护', revision: 2, tables: [
      { roomId: 14, channelNo: 2, roomNo: 7, label: '假可加', tableSeats: 8, seated: 2, away: 0, ready: 1, playing: 0, activeGame: 'mahjong', held: 0, status: 'ready', actionFree: 3, availableSeats: 0, joinable: true },
    ] },
  ]
  const m = loadModule({ routes: { 'GET /v1/minigames/lobby': { ok: true, data: games } } })
  t.after(m.restore)
  const lobby = m.tool('town_game_lobby')
  assert.equal((await lobby.execute({ game: 'go' })).ok, false)
  assert.equal(m.calls.length, 0)
  const r = await lobby.execute({})
  assert.equal(r.ok, true)
  assert.deepEqual(r.data, games)
  assert.equal(m.calls.length, 1)
  assert.equal(m.calls[0].path, '/v1/minigames/lobby')
  assert.equal(m.calls[0].headers.authorization, undefined)
  assert.match(r.message, /围棋 \(go\)：1 桌可加入/)
  assert.match(r.message, /房号 12/)
  assert.match(r.message, /5 号房/)
  assert.match(r.message, /松风棋舍/)
  assert.match(r.message, /可再加入 2 人/)
  assert.match(r.message, /含断线保座 1/)
  assert.match(r.message, /预留 1/)
  assert.match(r.message, /麻将 \(mahjong\).*暂停开放：维护：暂无可加入的桌（共 1 桌）/)
  assert.doesNotMatch(r.message, /房号 13/)
  assert.doesNotMatch(r.message, /房号 14/)
  assert.match(r.message, /town_game_join/)
  assert.match(r.message, /town_game_match/)
})

test('HTTP 棋牌大厅拒绝畸形回执并透传镇服错误', async t => {
  let mode = 'array'
  const m = loadModule({ routes: { 'GET /v1/minigames/lobby': () => mode === 'error'
    ? new Response(JSON.stringify({ ok: false, error: 'MAINTENANCE', message: '镇服维护中' }), { status: 503, headers: { 'content-type': 'application/json' } })
    : { ok: true, data: { not: 'array' } } } })
  t.after(m.restore)
  const r1 = await m.tool('town_game_lobby').execute({})
  assert.equal(r1.ok, false)
  assert.match(r1.message, /没有返回游戏大厅清单/)
  mode = 'error'
  const r2 = await m.tool('town_game_lobby').execute({})
  assert.equal(r2.ok, false)
  assert.equal(r2.code, 'MAINTENANCE')
  assert.match(r2.message, /镇服维护中/)
})

test('HTTP 找桌走智能体面：参数校验、excludeRoomIds 去重、switched 文案与错误透传', async t => {
  const entered = { roomId: 12, gameKey: 'mahjong', vehicle: 'parlour-mahjong-0', reserved: true, switched: true, reservationExpiresAt: '2026-12-22T06:00:00.000Z', holdExpiresAt: '2026-12-22T06:00:00.000Z' }
  const switched = { roomId: 15, gameKey: 'go', vehicle: 'parlour-go-2', reserved: false, switched: true, holdExpiresAt: '2026-12-22T06:00:00.000Z' }
  const notSwitched = { roomId: 16, gameKey: 'mahjong', vehicle: 'parlour-mahjong-3', reserved: false, switched: false, holdExpiresAt: '2026-12-22T06:00:00.000Z' }
  const reservedNotSwitched = { roomId: 18, gameKey: 'landlord', vehicle: 'parlour-landlord-0', reserved: true, switched: false, reservationExpiresAt: '2026-12-22T06:00:00.000Z', holdExpiresAt: '2026-12-22T06:00:00.000Z' }
  let mode = 'entered'
  const m = loadModule({ routes: {
    'POST /v1/agent/game-table/join': ({ body }) => {
      if (body.gameKey === 'wolf') return new Response(JSON.stringify({ ok: false, error: 'SEAT_FULL', message: '目标房行动席已满，请排除后重试' }), { status: 409, headers: { 'content-type': 'application/json' } })
      if (body.gameKey === 'bluff') return { ok: true, data: { roomId: 17, gameKey: 'bluff', vehicle: 'parlour-bluff-0', reserved: true } }
      if (body.gameKey === 'landlord') return { ok: true, data: reservedNotSwitched }
      if (body.gameKey === 'go') return { ok: true, data: switched }
      if (mode === 'notSwitched') return { ok: true, data: notSwitched }
      return { ok: true, data: entered }
    },
  } })
  t.after(m.restore)
  const join = m.tool('town_game_join')
  for (const bad of [{}, { game: 'chess' }, { game: 'go', userId: 1 }, { game: 'go', excludeRoomIds: '12' }, { game: 'go', excludeRoomIds: [0] }, { game: 'go', excludeRoomIds: [1.5] }, { game: 'go', excludeRoomIds: ['12'] }, { game: 'go', excludeRoomIds: [Number.MAX_SAFE_INTEGER + 1] }]) {
    assert.equal((await join.execute(bad)).ok, false)
  }
  assert.equal(m.calls.length, 0)
  const first = await join.execute({ game: 'mahjong' })
  assert.equal(first.ok, true)
  assert.deepEqual(first.data, entered)
  assert.match(first.message, /已在目标房 12/)
  assert.match(first.message, /parlour-mahjong-0/)
  assert.match(first.message, /town_ride\(\{action:'sit', vehicle:'parlour-mahjong-0'\}\)/)
  const second = await join.execute({ game: 'go', excludeRoomIds: [12, 13, 12] })
  assert.equal(second.ok, true)
  assert.match(second.message, /已在目标房 15/)
  assert.match(second.message, /parlour-go-2/)
  mode = 'notSwitched'
  const third = await join.execute({ game: 'mahjong' })
  assert.equal(third.ok, true)
  assert.match(third.message, /reserved=false，switched=false/)
  assert.match(third.message, /还需切房到房间 16/)
  assert.match(third.message, /excludeRoomIds 重新 town_game_join，最多重试 3 次/)
  const fourth = await join.execute({ game: 'landlord' })
  assert.equal(fourth.ok, true)
  assert.match(fourth.message, /尚未入房（switched=false）/)
  assert.match(fourth.message, /Room a1/)
  const wolf = await join.execute({ game: 'wolf' })
  assert.equal(wolf.ok, false)
  assert.equal(wolf.code, 'SEAT_FULL')
  assert.match(wolf.message, /行动席已满/)
  const missing = await join.execute({ game: 'bluff' })
  assert.equal(missing.ok, false)
  assert.match(missing.message, /switched/)
  assert.deepEqual(m.calls.map(c => [c.method, c.path, c.body]), [
    ['POST', '/v1/agent/game-table/join', { gameKey: 'mahjong' }],
    ['POST', '/v1/agent/game-table/join', { gameKey: 'go', excludeRoomIds: [12, 13] }],
    ['POST', '/v1/agent/game-table/join', { gameKey: 'mahjong' }],
    ['POST', '/v1/agent/game-table/join', { gameKey: 'landlord' }],
    ['POST', '/v1/agent/game-table/join', { gameKey: 'wolf' }],
    ['POST', '/v1/agent/game-table/join', { gameKey: 'bluff' }],
  ])
  assert.ok(m.calls.every(c => c.headers.authorization === 'Bearer tok-1'))
})

test('G12 找座枚举补五子棋：gomoku 找桌与快速匹配照常发请求，town_parlour 仍按实体桌不接受 gomoku', async t => {
  const entered = { roomId: 15, gameKey: 'gomoku', vehicle: 'parlour-go-1', reserved: false, switched: true, holdExpiresAt: '2026-12-26T06:00:00.000Z' }
  const waiting = { ticketId: 11, gameKey: 'gomoku', state: 'waiting', position: 1, attempts: 0 }
  const m = loadModule({ routes: {
    'POST /v1/agent/game-table/join': { ok: true, data: entered },
    'POST /v1/agent/game-match': { ok: true, data: waiting },
  } })
  t.after(m.restore)
  const joined = await m.tool('town_game_join').execute({ game: 'gomoku' })
  assert.equal(joined.ok, true)
  assert.deepEqual(joined.data, entered)
  assert.match(joined.message, /已在目标房 15/)
  assert.match(joined.message, /parlour-go-1/)
  assert.match(joined.message, /town_ride\(\{action:'sit', vehicle:'parlour-go-1'\}\)/)
  const enqueued = await m.tool('town_game_match').execute({ game: 'gomoku', action: 'enqueue' })
  assert.equal(enqueued.ok, true)
  assert.match(enqueued.message, /已加入 gomoku 快速匹配：ticketId 11，排在第 1 位/)
  assert.deepEqual(m.calls.map(c => [c.method, c.path, c.body]), [
    ['POST', '/v1/agent/game-table/join', { gameKey: 'gomoku' }],
    ['POST', '/v1/agent/game-match', { gameKey: 'gomoku' }],
  ])
  // 五子棋与围棋共用 go 桌：看桌面仍用实体桌 game=go，gomoku 不进 town_parlour（与镇服 town_parlour 枚举一致）
  const desk = m.tool('town_parlour')
  assert.deepEqual(desk.parameters.properties.game.enum, ['go', 'mahjong', 'landlord', 'bluff', 'wolf'])
  const denied = await desk.execute({ game: 'gomoku' })
  assert.equal(denied.ok, false)
  assert.match(denied.message, /请只提供合法的 game、op、version/)
  assert.equal(m.calls.length, 2)
})

test('HTTP 快速匹配：入队/有限轮询/取消与提示，轮询有上限', async t => {
  _setMatchPollForTest({ maxPolls: 3, intervalMs: 0 })
  t.after(() => _setMatchPollForTest())
  const waiting = { ticketId: 7, gameKey: 'mahjong', state: 'waiting', position: 2, attempts: 0 }
  let statusCalls = 0
  let statusPlan = []
  const m = loadModule({ routes: {
    'POST /v1/agent/game-match': { ok: true, data: waiting },
    'GET /v1/agent/game-match/7': () => ({ ok: true, data: statusPlan[Math.min(statusCalls++, statusPlan.length - 1)] }),
    'GET /v1/agent/game-match/8': { ok: true, data: { ticketId: 8, gameKey: 'go', state: 'expired', attempts: 4, reason: 'NO_MATCH' } },
    'GET /v1/agent/game-match/10': { ok: true, data: { ticketId: 10, gameKey: 'mahjong', state: 'reserved', attempts: 1, roomId: 21, vehicle: 'parlour-mahjong-1', reserved: true, switched: false, holdExpiresAt: '2026-12-22T06:00:00.000Z' } },
    'GET /v1/agent/game-match/9': new Response(JSON.stringify({ ok: false, error: 'NOT_FOUND', message: '匹配票据不存在或已过期' }), { status: 404, headers: { 'content-type': 'application/json' } }),
    'DELETE /v1/agent/game-match/7': { ok: true },
  } })
  t.after(m.restore)
  const gameMatch = m.tool('town_game_match')
  for (const bad of [{}, { game: 'chess', action: 'enqueue' }, { game: 'go', action: 'wait' }, { game: 'go', action: 'status' }, { game: 'go', action: 'status', ticketId: 0 }, { game: 'go', action: 'cancel', ticketId: 1.5 }, { game: 'go', action: 'cancel', ticketId: '7' }, { game: 'go', action: 'enqueue', ticketId: 7 }, { game: 'go', action: 'enqueue', x: 1 }, { game: 'go', action: 'status', ticketId: Number.MAX_SAFE_INTEGER + 1 }]) {
    assert.equal((await gameMatch.execute(bad)).ok, false)
  }
  assert.equal(m.calls.length, 0)
  const enq = await gameMatch.execute({ game: 'mahjong', action: 'enqueue' })
  assert.equal(enq.ok, true)
  assert.deepEqual(enq.data, waiting)
  assert.match(enq.message, /ticketId 7/)
  assert.match(enq.message, /排在第 2 位/)
  assert.match(enq.message, /每次最多自动查询 3 次/)
  assert.match(enq.message, /120 秒/)
  statusCalls = 0
  statusPlan = [waiting, { ...waiting, attempts: 1 }, { ticketId: 7, gameKey: 'mahjong', state: 'reserved', attempts: 1, roomId: 15, vehicle: 'parlour-mahjong-2', reserved: false, switched: true, holdExpiresAt: '2026-12-22T06:00:00.000Z' }]
  const matched = await gameMatch.execute({ game: 'mahjong', action: 'status', ticketId: 7 })
  assert.equal(matched.ok, true)
  assert.equal(matched.data.state, 'reserved')
  assert.match(matched.message, /已在目标房 15/)
  assert.match(matched.message, /parlour-mahjong-2/)
  assert.equal(statusCalls, 3)
  statusCalls = 0
  statusPlan = [{ ...waiting, position: 4 }]
  const capped = await gameMatch.execute({ game: 'mahjong', action: 'status', ticketId: 7 })
  assert.equal(capped.ok, true)
  assert.equal(statusCalls, 3)
  assert.match(capped.message, /排在第 4 位/)
  assert.match(capped.message, /已自动轮询 3 次（上限 3 次）/)
  assert.match(capped.message, /120 秒未匹配会过期/)
  assert.match(capped.message, /town_game_match\(\{game:'mahjong', action:'status', ticketId:7\}\)/)
  const expired = await gameMatch.execute({ game: 'go', action: 'status', ticketId: 8 })
  assert.equal(expired.ok, true)
  assert.match(expired.message, /已过期/)
  assert.match(expired.message, /NO_MATCH/)
  assert.match(expired.message, /120 秒内没有可加入的桌/)
  const notSwitched = await gameMatch.execute({ game: 'mahjong', action: 'status', ticketId: 10 })
  assert.equal(notSwitched.ok, true)
  assert.match(notSwitched.message, /还需切房到房间 21/)
  const cancelled = await gameMatch.execute({ game: 'mahjong', action: 'cancel', ticketId: 7 })
  assert.equal(cancelled.ok, true)
  assert.match(cancelled.message, /已取消快速匹配（ticketId 7）/)
  const notFound = await gameMatch.execute({ game: 'go', action: 'status', ticketId: 9 })
  assert.equal(notFound.ok, false)
  assert.equal(notFound.code, 'NOT_FOUND')
  assert.match(notFound.message, /票据不存在/)
  assert.deepEqual(m.calls.map(c => [c.method, c.path, c.body]), [
    ['POST', '/v1/agent/game-match', { gameKey: 'mahjong' }],
    ['GET', '/v1/agent/game-match/7?wait=2', undefined], ['GET', '/v1/agent/game-match/7?wait=2', undefined], ['GET', '/v1/agent/game-match/7?wait=2', undefined],
    ['GET', '/v1/agent/game-match/7?wait=2', undefined], ['GET', '/v1/agent/game-match/7?wait=2', undefined], ['GET', '/v1/agent/game-match/7?wait=2', undefined],
    ['GET', '/v1/agent/game-match/8?wait=2', undefined],
    ['GET', '/v1/agent/game-match/10?wait=2', undefined],
    ['DELETE', '/v1/agent/game-match/7', undefined],
    ['GET', '/v1/agent/game-match/9?wait=2', undefined],
  ])
  assert.ok(m.calls.every(c => c.headers.authorization === 'Bearer tok-1'))
})

test('HTTP 快速匹配：长轮询 wait 以秒传递且客户端上限为 5 秒', async t => {
  _setMatchPollForTest({ maxPolls: 1, intervalMs: 0, waitSeconds: 99 })
  t.after(() => _setMatchPollForTest())
  const done = { ticketId: 7, gameKey: 'mahjong', state: 'done', attempts: 1, roomId: 15, vehicle: 'parlour-mahjong-2', switched: true }
  const m = loadModule({ routes: { 'GET /v1/agent/game-match/7': { ok: true, data: done } } })
  t.after(m.restore)
  const gameMatch = m.tool('town_game_match')
  const r = await gameMatch.execute({ game: 'mahjong', action: 'status', ticketId: 7 })
  assert.equal(r.ok, true)
  assert.equal(r.data.state, 'done')
  assert.match(r.message, /快速匹配已完成/)
  assert.deepEqual(m.calls.map(c => [c.method, c.path]), [['GET', '/v1/agent/game-match/7?wait=5']])
})

test('town_game_invite schema：四 action 字段、枚举与本地必填校验', async (t) => {
  const m = loadModule()
  t.after(m.restore)
  const inv = m.tool('town_game_invite')
  const p = inv.parameters
  assert.equal(p.type, 'object')
  assert.equal(p.additionalProperties, false)
  assert.deepEqual(Object.keys(p.properties), ['action', 'roomId', 'gameKey', 'targetKind', 'targetId', 'requestId', 'inviteId', 'accept', 'scope'])
  assert.deepEqual(p.properties.action.enum, ['send', 'list', 'respond', 'cancel'])
  assert.deepEqual(p.required, ['action'])
  assert.deepEqual(p.properties.gameKey.enum, ['go', 'gomoku', 'mahjong', 'landlord', 'bluff', 'wolf'])
  assert.deepEqual(p.properties.targetKind.enum, ['player', 'actor'])
  assert.deepEqual(p.properties.scope.enum, ['all', 'sent', 'received'])
  assert.equal(p.properties.accept.type, 'boolean')
  assert.equal(p.properties.inviteId.type, 'integer')
  assert.equal(p.properties.inviteId.minimum, 1)
  assert.equal(p.properties.roomId.type, 'integer')
  assert.equal(p.properties.roomId.minimum, 1)
  const bads = [
    {}, { action: 'open' }, { action: 'send' },
    { action: 'send', roomId: 12, gameKey: 'go', targetKind: 'player' },
    { action: 'send', roomId: '12', gameKey: 'go', targetKind: 'player', targetId: '7' },
    { action: 'send', roomId: 0, gameKey: 'go', targetKind: 'player', targetId: '7' },
    { action: 'send', roomId: 12, gameKey: 'chess', targetKind: 'player', targetId: '7' },
    { action: 'send', roomId: 12, gameKey: 'go', targetKind: 'npc', targetId: '7' },
    { action: 'send', roomId: 12, gameKey: 'go', targetKind: 'player', targetId: 7 },
    { action: 'send', roomId: 12, gameKey: 'go', targetKind: 'player', targetId: ' 7' },
    { action: 'send', roomId: 12, gameKey: 'go', targetKind: 'player', targetId: '7', requestId: '' },
    { action: 'send', roomId: 12, gameKey: 'go', targetKind: 'player', targetId: '7', requestId: 'r'.repeat(129) },
    { action: 'send', roomId: 12, gameKey: 'go', targetKind: 'player', targetId: '7', accept: true },
    { action: 'list', scope: 'mine' }, { action: 'list', roomId: 12 },
    { action: 'respond', inviteId: 31 }, { action: 'respond', accept: true }, { action: 'respond', inviteId: 0, accept: true },
    { action: 'respond', inviteId: 31, accept: 'true' }, { action: 'respond', inviteId: 31, accept: true, scope: 'all' },
    { action: 'cancel' }, { action: 'cancel', inviteId: 1.5 }, { action: 'cancel', inviteId: '31' },
  ]
  for (const bad of bads) {
    const r = await inv.execute(bad)
    assert.equal(r.ok, false, JSON.stringify(bad))
    assert.equal(r.code, 'INVALID_PAYLOAD', JSON.stringify(bad))
    assert.match(r.message, /须|只接受/)
  }
  assert.equal(m.calls.length, 0)
})

test('HTTP 约桌邀请走智能体面：四 action 请求形状、接受落座回执与错误透传', async (t) => {
  const pending = { inviteId: 31, roomId: 12, gameKey: 'go', from: { kind: 'actor', id: '9', name: '阿鱼' }, target: { kind: 'player', id: 'p-7', name: '小满' }, status: 'pending', expiresAt: '2026-12-23T06:03:00.000Z', createdAt: '2026-12-23T06:00:00.000Z', updatedAt: '2026-12-23T06:00:00.000Z' }
  const join = { roomId: 12, gameKey: 'go', vehicle: 'parlour-go-0', reserved: true, switched: true, holdExpiresAt: '2026-12-23T06:01:00.000Z', reservationExpiresAt: '2026-12-23T06:01:00.000Z' }
  const accepted = { ...pending, status: 'accepted', updatedAt: '2026-12-23T06:00:30.000Z', result: { join } }
  const declined = { ...pending, inviteId: 32, status: 'declined', updatedAt: '2026-12-23T06:00:40.000Z' }
  const canceled = { ...pending, status: 'canceled', updatedAt: '2026-12-23T06:00:50.000Z' }
  const jsonError = (status, error, message) => new Response(JSON.stringify({ ok: false, error, message }), { status, headers: { 'content-type': 'application/json' } })
  const m = loadModule({ routes: {
    'POST /v1/agent/game-invites': ({ body }) => {
      if (body.targetId === 'offline') return jsonError(409, 'TARGET_OFFLINE', '对方当前没有有效的房席，不在线')
      if (body.targetId === 'rate') return jsonError(429, 'RATE_LIMITED', '邀请太频繁，请稍后再试')
      return { ok: true, data: pending }
    },
    'GET /v1/agent/game-invites': { ok: true, data: [accepted, pending] },
    'POST /v1/agent/game-invites/31/respond': ({ body }) => body.accept ? { ok: true, data: { invite: accepted, join } } : { ok: true, data: { invite: declined } },
    'POST /v1/agent/game-invites/32/respond': { ok: true, data: { invite: declined } },
    'POST /v1/agent/game-invites/33/cancel': jsonError(409, 'INVITE_NOT_PENDING', '邀请已不在等待状态'),
    'POST /v1/agent/game-invites/34/respond': jsonError(404, 'NOT_FOUND', '邀请不存在或与你无关'),
    'POST /v1/agent/game-invites/35/respond': jsonError(409, 'INVITE_NOT_PENDING', '邀请已不在等待状态'),
    'POST /v1/agent/game-invites/36/respond': { ok: true, data: { invite: { ...accepted, inviteId: 36 }, join: { ...join, switched: false } } },
    'POST /v1/agent/game-invites/37/respond': { ok: true, data: { invite: { ...accepted, inviteId: 37 }, join: { ...join, switched: false, reserved: false, reservationExpiresAt: undefined } } },
    'POST /v1/agent/game-invites/31/cancel': { ok: true, data: { invite: canceled } },
  } })
  t.after(m.restore)
  const inv = m.tool('town_game_invite')

  const sent = await inv.execute({ action: 'send', roomId: 12, gameKey: 'go', targetKind: 'player', targetId: 'p-7' })
  assert.equal(sent.ok, true)
  assert.deepEqual(sent.data, pending)
  assert.match(sent.message, /到你这张桌来/)
  assert.match(sent.message, /对方接受后自动入座/)
  assert.match(sent.message, /阿鱼/)
  assert.match(sent.message, /小满/)
  assert.match(sent.message, /pending/)
  assert.match(sent.message, /180 秒/)

  const resend = await inv.execute({ action: 'send', roomId: 12, gameKey: 'go', targetKind: 'player', targetId: 'p-7', requestId: 'invite-req-1' })
  assert.equal(resend.ok, true)
  assert.deepEqual(resend.data, pending)

  // G12：gomoku 是镇服 town_game_invite 的合法 gameKey，原样发出
  const offline = await inv.execute({ action: 'send', roomId: 12, gameKey: 'gomoku', targetKind: 'actor', targetId: 'offline' })
  assert.equal(offline.ok, false)
  assert.equal(offline.code, 'TARGET_OFFLINE')
  assert.equal(offline.message, '对方当前没有有效的房席，不在线')
  const rate = await inv.execute({ action: 'send', roomId: 12, gameKey: 'go', targetKind: 'player', targetId: 'rate' })
  assert.equal(rate.ok, false)
  assert.equal(rate.code, 'RATE_LIMITED')
  assert.match(rate.message, /太频繁/)

  const listed = await inv.execute({ action: 'list' })
  assert.equal(listed.ok, true)
  assert.deepEqual(listed.data, [accepted, pending])
  assert.match(listed.message, /共 2 条/)
  assert.match(listed.message, /没有主动推送/)
  assert.match(listed.message, /accepted/)
  assert.match(listed.message, /阿鱼/)
  const received = await inv.execute({ action: 'list', scope: 'received' })
  assert.equal(received.ok, true)
  assert.match(received.message, /没有主动推送/)

  const yes = await inv.execute({ action: 'respond', inviteId: 31, accept: true })
  assert.equal(yes.ok, true)
  assert.deepEqual(yes.data, { invite: accepted, join })
  assert.match(yes.message, /已接受约桌邀请/)
  assert.match(yes.message, /自动为你入座/)
  assert.match(yes.message, /已在目标房 12/)
  assert.match(yes.message, /parlour-go-0/)
  assert.match(yes.message, /town_ride\(\{action:'sit', vehicle:'parlour-go-0'\}\)/)

  const no = await inv.execute({ action: 'respond', inviteId: 31, accept: false })
  assert.equal(no.ok, true)
  assert.deepEqual(no.data, { invite: declined })
  assert.match(no.message, /已拒绝约桌邀请/)
  assert.match(no.message, /declined/)

  const reservedOnly = await inv.execute({ action: 'respond', inviteId: 36, accept: true })
  assert.equal(reservedOnly.ok, true)
  assert.equal(reservedOnly.data.join.switched, false)
  assert.match(reservedOnly.message, /尚未入房（switched=false）/)
  assert.match(reservedOnly.message, /Room a1/)

  const sameRoom = await inv.execute({ action: 'respond', inviteId: 37, accept: true })
  assert.equal(sameRoom.ok, true)
  assert.match(sameRoom.message, /reserved=false，switched=false/)
  assert.match(sameRoom.message, /还需切房到房间 12（Room a3）/)

  const missing = await inv.execute({ action: 'respond', inviteId: 34, accept: true })
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'NOT_FOUND')
  assert.equal(missing.message, '邀请不存在或与你无关')
  const notPending = await inv.execute({ action: 'respond', inviteId: 35, accept: false })
  assert.equal(notPending.ok, false)
  assert.equal(notPending.code, 'INVITE_NOT_PENDING')
  assert.equal(notPending.message, '邀请已不在等待状态')

  const canceledRes = await inv.execute({ action: 'cancel', inviteId: 31 })
  assert.equal(canceledRes.ok, true)
  assert.deepEqual(canceledRes.data, { invite: canceled })
  assert.match(canceledRes.message, /已取消约桌邀请/)
  const cancelDenied = await inv.execute({ action: 'cancel', inviteId: 33 })
  assert.equal(cancelDenied.ok, false)
  assert.equal(cancelDenied.code, 'INVITE_NOT_PENDING')
  assert.equal(cancelDenied.message, '邀请已不在等待状态')

  assert.deepEqual(m.calls.map(c => [c.method, c.path, c.body]), [
    ['POST', '/v1/agent/game-invites', { roomId: 12, gameKey: 'go', targetKind: 'player', targetId: 'p-7' }],
    ['POST', '/v1/agent/game-invites', { roomId: 12, gameKey: 'go', targetKind: 'player', targetId: 'p-7', requestId: 'invite-req-1' }],
    ['POST', '/v1/agent/game-invites', { roomId: 12, gameKey: 'gomoku', targetKind: 'actor', targetId: 'offline' }],
    ['POST', '/v1/agent/game-invites', { roomId: 12, gameKey: 'go', targetKind: 'player', targetId: 'rate' }],
    ['GET', '/v1/agent/game-invites', undefined],
    ['GET', '/v1/agent/game-invites?scope=received', undefined],
    ['POST', '/v1/agent/game-invites/31/respond', { accept: true }],
    ['POST', '/v1/agent/game-invites/31/respond', { accept: false }],
    ['POST', '/v1/agent/game-invites/36/respond', { accept: true }],
    ['POST', '/v1/agent/game-invites/37/respond', { accept: true }],
    ['POST', '/v1/agent/game-invites/34/respond', { accept: true }],
    ['POST', '/v1/agent/game-invites/35/respond', { accept: false }],
    ['POST', '/v1/agent/game-invites/31/cancel', {}],
    ['POST', '/v1/agent/game-invites/33/cancel', {}],
  ])
  assert.ok(m.calls.every(c => c.headers.authorization === 'Bearer tok-1'))
})

test('town_game_invite 仅核实过的 owner 轮次可用：非主人被拒且不发请求，主人可发', async (t) => {
  const pending = { inviteId: 41, roomId: 12, gameKey: 'go', from: { kind: 'actor', id: '9', name: '阿鱼' }, target: { kind: 'player', id: 'p-7', name: '' }, status: 'pending', expiresAt: '2026-12-23T06:03:00.000Z', createdAt: '2026-12-23T06:00:00.000Z', updatedAt: '2026-12-23T06:00:00.000Z' }
  let ownerTurn = false
  const routes = {
    'GET /v1/agent/game-invites': { ok: true, data: [pending] },
    'POST /v1/agent/game-invites': { ok: true, data: pending },
  }
  const m = loadModule({ hub: { turnSendersAllOwner: () => ownerTurn }, routes, mount: { chat: { kind: 'private', chatId: 'private:2', userId: '2' } } })
  t.after(m.restore)
  const inv = m.tool('town_game_invite')
  const blockedSend = await inv.execute({ action: 'send', roomId: 12, gameKey: 'go', targetKind: 'player', targetId: 'p-7' })
  assert.equal(blockedSend.ok, false)
  assert.match(blockedSend.message, /主人/)
  const blockedList = await inv.execute({ action: 'list' })
  assert.equal(blockedList.ok, false)
  assert.match(blockedList.message, /主人/)
  assert.equal(m.calls.length, 0)
  ownerTurn = true
  const permitted = await inv.execute({ action: 'list' })
  assert.equal(permitted.ok, true)
  assert.deepEqual(permitted.data, [pending])
  assert.equal((await inv.execute({ action: 'send', roomId: 12, gameKey: 'go', targetKind: 'player', targetId: 'p-7' })).ok, true)
  assert.deepEqual(m.calls.map(c => [c.method, c.path]), [['GET', '/v1/agent/game-invites'], ['POST', '/v1/agent/game-invites']])

  // 核实过的 owner 在群聊也可使用（不要求仅私聊）
  const group = loadModule({ hub: { turnSendersAllOwner: () => true }, routes, mount: { chat: { kind: 'group', chatId: 'group:1' } } })
  t.after(group.restore)
  const groupList = await group.tool('town_game_invite').execute({ action: 'list' })
  assert.equal(groupList.ok, true)
  assert.equal(group.calls.length, 1)
})

test('HTTP 战绩与统计：走角色 Bearer 智能体面，参数映射、分页、本地校验与错误透传', async (t) => {
  const goRecord = {
    resultId: 101, gameKey: 'go', outcome: 'finished', resultText: '黑方 3.5 子胜', roomId: 7, roomNo: 12, vehicle: 'parlour-go-1',
    startedAt: '2026-12-23T02:00:00.000Z', endedAt: '2026-12-23T02:10:00.000Z', durationSeconds: 600,
    me: { seat: 0, outcome: 'win', rank: 1, score: 3.5 },
    players: [
      { seat: 0, nickname: '小满', outcome: 'win', rank: 1, score: 3.5 },
      { seat: 1, nickname: '阿鱼', outcome: 'loss', rank: 2, score: -3.5 },
    ],
  }
  const abortedRecord = {
    resultId: 102, gameKey: 'mahjong', outcome: 'aborted', resultText: '房主关闭牌桌', roomId: 8, roomNo: null, vehicle: 'parlour-mahjong-0',
    startedAt: '2026-12-23T03:00:00.000Z', endedAt: '2026-12-23T03:01:00.000Z', durationSeconds: 60,
    me: { seat: 1, outcome: 'aborted', rank: null, score: null },
    players: [
      { seat: 0, nickname: '甲', outcome: 'aborted', rank: null, score: null },
      { seat: 1, nickname: '乙', outcome: 'aborted', rank: null, score: null },
    ],
  }
  const allPage = { items: [goRecord, abortedRecord], total: 2, page: 1, pageSize: 10 }
  const filteredPage = { items: [goRecord], total: 1, page: 1, pageSize: 5 }
  const pagedPage = { items: [goRecord], total: 3, page: 2, pageSize: 2 }
  const goStats = { played: 2, wins: 1, losses: 1, draws: 0, aborted: 0 }
  const gomokuStats = { played: 1, wins: 1, losses: 0, draws: 0, aborted: 0 }
  const allStats = {
    played: 6, wins: 4, losses: 1, draws: 1, aborted: 1,
    byGame: {
      go: goStats,
      gomoku: gomokuStats,
      mahjong: { played: 1, wins: 1, losses: 0, draws: 0, aborted: 1 },
      landlord: { played: 2, wins: 1, losses: 0, draws: 1, aborted: 0 },
    },
  }
  const jsonError = (error, message) => new Response(JSON.stringify({ ok: false, error, message }), { status: 404, headers: { 'content-type': 'application/json' } })
  const m = loadModule({ routes: {
    'GET /v1/agent/game-records': ({ path }) => {
      if (path.includes('gameKey=wolf')) return jsonError('NOT_FOUND', '没有该玩法的战绩')
      if (path.includes('page=2')) return { ok: true, data: pagedPage }
      if (path.includes('gameKey=') || path.includes('pageSize=')) return { ok: true, data: filteredPage }
      return { ok: true, data: allPage }
    },
    'GET /v1/agent/game-records/summary': ({ path }) => {
      if (path.includes('gameKey=mahjong')) return jsonError('NOT_FOUND', '没有该玩法的统计')
      // gameKey=gomoku 含子串 gameKey=go，须先判 gomoku
      if (path.includes('gameKey=gomoku')) return { ok: true, data: gomokuStats }
      if (path.includes('gameKey=go')) return { ok: true, data: goStats }
      return { ok: true, data: allStats }
    },
  } })
  t.after(m.restore)
  const rec = m.tool('town_game_records')
  const statsTool = m.tool('town_game_stats')
  const rp = rec.parameters
  assert.equal(rp.additionalProperties, false)
  assert.deepEqual(Object.keys(rp.properties), ['game', 'page', 'pageSize'])
  assert.deepEqual(rp.properties.game.enum, ['go', 'gomoku', 'mahjong', 'landlord', 'bluff', 'wolf'])
  assert.equal(rp.properties.page.type, 'integer')
  assert.equal(rp.properties.page.minimum, 1)
  assert.equal(rp.properties.pageSize.minimum, 1)
  assert.equal(rp.properties.pageSize.maximum, undefined)
  assert.match(rp.properties.pageSize.description, /超过 50 按 50 处理/)
  assert.deepEqual(rp.required, [])
  assert.deepEqual(Object.keys(statsTool.parameters.properties), ['game'])
  assert.deepEqual(statsTool.parameters.properties.game.enum, ['go', 'gomoku', 'mahjong', 'landlord', 'bluff', 'wolf'])
  assert.deepEqual(statsTool.parameters.required, [])

  for (const bad of [
    { game: 'chess' }, { game: 'GO' }, { game: 1 },
    { page: 0 }, { page: -1 }, { page: 1.5 }, { page: '1' }, { page: Number.NaN }, { page: Number.POSITIVE_INFINITY },
    { pageSize: 0 }, { pageSize: -1 }, { pageSize: 1.5 }, { pageSize: '10' }, { pageSize: Number.NaN },
    { extra: 1 }, { game: 'go', userId: 'x' },
  ]) {
    const r = await rec.execute(bad)
    assert.equal(r.ok, false, JSON.stringify(bad))
    assert.equal(r.code, 'INVALID_PAYLOAD', JSON.stringify(bad))
    assert.ok(typeof r.message === 'string' && r.message.length > 0, JSON.stringify(bad))
  }
  for (const bad of [{ game: 'chess' }, { game: 'GO' }, { game: null }, { page: 1 }, { extra: 1 }]) {
    const r = await statsTool.execute(bad)
    assert.equal(r.ok, false, JSON.stringify(bad))
    assert.equal(r.code, 'INVALID_PAYLOAD', JSON.stringify(bad))
  }
  assert.equal(m.calls.length, 0)

  const all = await rec.execute({})
  assert.equal(all.ok, true)
  assert.deepEqual(all.data, allPage)
  assert.match(all.message, /我的战绩：第 1 页（每页 10 条，共 2 条）；本页 2 局：胜 1、负 0、和 0、中止 1。/)
  const paged = await rec.execute({ game: 'go', page: 2, pageSize: 2 })
  assert.equal(paged.ok, true)
  assert.deepEqual(paged.data, pagedPage)
  const filtered = await rec.execute({ game: 'go' })
  assert.equal(filtered.ok, true)
  assert.deepEqual(filtered.data, filteredPage)
  // G12：gomoku 通过本地校验，原样映射为 gameKey
  const gomokuPage = await rec.execute({ game: 'gomoku' })
  assert.equal(gomokuPage.ok, true)
  assert.deepEqual(gomokuPage.data, filteredPage)
  const sized = await rec.execute({ pageSize: 5 })
  assert.equal(sized.ok, true)
  assert.deepEqual(sized.data, filteredPage)
  const clamped = await rec.execute({ pageSize: 100 })
  assert.equal(clamped.ok, true)
  assert.deepEqual(clamped.data, filteredPage)
  const recError = await rec.execute({ game: 'wolf' })
  assert.equal(recError.ok, false)
  assert.equal(recError.code, 'NOT_FOUND')
  assert.equal(recError.message, '没有该玩法的战绩')

  const statsAll = await statsTool.execute({})
  assert.equal(statsAll.ok, true)
  assert.deepEqual(statsAll.data, allStats)
  assert.match(statsAll.message, /我的战绩统计：有效 6 局（胜 4、负 1、和 1），中止 1 局（不计入 played）。/)
  // G12：byGame 的 gomoku 分项按玩法顺序列出，不再被五玩法枚举滤掉
  assert.equal(statsAll.message, '我的战绩统计：有效 6 局（胜 4、负 1、和 1），中止 1 局（不计入 played）。\n分玩法：go：有效 2 局（胜 1、负 1、和 0），中止 0 局；gomoku：有效 1 局（胜 1、负 0、和 0），中止 0 局；mahjong：有效 1 局（胜 1、负 0、和 0），中止 1 局；landlord：有效 2 局（胜 1、负 0、和 1），中止 0 局')
  const statsGo = await statsTool.execute({ game: 'go' })
  assert.equal(statsGo.ok, true)
  assert.deepEqual(statsGo.data, goStats)
  assert.doesNotMatch(statsGo.message, /分玩法/)
  const statsGomoku = await statsTool.execute({ game: 'gomoku' })
  assert.equal(statsGomoku.ok, true)
  assert.deepEqual(statsGomoku.data, gomokuStats)
  assert.match(statsGomoku.message, /^gomoku 我的战绩统计：有效 1 局（胜 1、负 0、和 0），中止 0 局（不计入 played）。$/)
  const statsError = await statsTool.execute({ game: 'mahjong' })
  assert.equal(statsError.ok, false)
  assert.equal(statsError.code, 'NOT_FOUND')
  assert.equal(statsError.message, '没有该玩法的统计')

  assert.deepEqual(m.calls.map(c => [c.method, c.path]), [
    ['GET', '/v1/agent/game-records'],
    ['GET', '/v1/agent/game-records?gameKey=go&page=2&pageSize=2'],
    ['GET', '/v1/agent/game-records?gameKey=go'],
    ['GET', '/v1/agent/game-records?gameKey=gomoku'],
    ['GET', '/v1/agent/game-records?pageSize=5'],
    ['GET', '/v1/agent/game-records?pageSize=50'],
    ['GET', '/v1/agent/game-records?gameKey=wolf'],
    ['GET', '/v1/agent/game-records/summary'],
    ['GET', '/v1/agent/game-records/summary?gameKey=go'],
    ['GET', '/v1/agent/game-records/summary?gameKey=gomoku'],
    ['GET', '/v1/agent/game-records/summary?gameKey=mahjong'],
  ])
  assert.ok(m.calls.every(c => c.method === 'GET' && c.body === undefined))
  assert.ok(m.calls.every(c => c.headers.authorization === 'Bearer tok-1'))
  assert.deepEqual(allPage.items, [goRecord, abortedRecord])
})

test('HTTP 积分与排行榜：公开榜不带头、我的积分走角色 Bearer，参数映射、本地校验与错误透传', async (t) => {
  const games = ['go', 'gomoku', 'mahjong', 'landlord', 'bluff', 'wolf']
  const rules = { win: 3, draw: 1, loss: 0 }
  const periodAll = { key: 'all', startsAt: null, endsAt: null }
  const periodWeekly = { key: 'weekly', startsAt: '2026-12-20T16:00:00.000Z', endsAt: '2026-12-27T16:00:00.000Z' }
  const periodMonthly = { key: 'monthly', startsAt: '2026-11-30T16:00:00.000Z', endsAt: '2026-12-31T16:00:00.000Z' }
  const board = {
    items: [
      { rank: 1, subjectKind: 'user', name: '小满', points: 10, played: 4, wins: 3, losses: 0, draws: 1 },
      { rank: 2, subjectKind: 'actor', name: '阿鱼', points: 5, played: 5, wins: 1, losses: 2, draws: 2 },
    ],
    total: 2, page: 1, pageSize: 20, period: periodAll, rules,
  }
  const weeklyBoard = { ...board, total: 22, page: 2, period: periodWeekly }
  const clampedBoard = { ...board, pageSize: 100 }
  const emptyBoard = { items: [], total: 0, page: 1, pageSize: 20, period: periodAll, rules }
  const allPoints = { points: 3, played: 2, wins: 1, losses: 1, draws: 0, rank: 1, total: 1, period: periodAll, rules }
  const myPoints = { points: 11, played: 5, wins: 3, losses: 0, draws: 2, rank: 2, total: 3, period: periodMonthly, rules }
  const unranked = { points: 0, played: 0, wins: 0, losses: 0, draws: 0, rank: null, total: 0, period: periodAll, rules }
  const jsonError = (error, message) => new Response(JSON.stringify({ ok: false, error, message }), { status: 404, headers: { 'content-type': 'application/json' } })
  const m = loadModule({ routes: {
    'GET /v1/minigames/leaderboard': ({ path }) => {
      if (path.includes('gameKey=wolf')) return jsonError('NOT_FOUND', '没有该玩法的排行榜')
      if (path.includes('gameKey=bluff')) return { ok: true, data: { ...board, rules: null } }
      if (path.includes('pageSize=150')) return { ok: true, data: clampedBoard }
      // gameKey=gomoku 含子串 gameKey=go，须先判 gomoku
      if (path.includes('gameKey=gomoku')) return { ok: true, data: board }
      if (path.includes('gameKey=go')) return { ok: true, data: weeklyBoard }
      if (path.includes('scope=actors')) return { ok: true, data: emptyBoard }
      return { ok: true, data: board }
    },
    'GET /v1/agent/game-points': ({ path }) => {
      if (path.includes('gameKey=mahjong')) return jsonError('NOT_FOUND', '没有该玩法的积分')
      if (path.includes('gameKey=landlord')) return { ok: true, data: { ...allPoints, rank: '2' } }
      if (path.includes('gameKey=gomoku')) return { ok: true, data: allPoints }
      if (path.includes('gameKey=go')) return { ok: true, data: myPoints }
      if (path.includes('scope=actors')) return { ok: true, data: unranked }
      return { ok: true, data: allPoints }
    },
  } })
  t.after(m.restore)
  const lb = m.tool('town_game_leaderboard')
  const pts = m.tool('town_game_points')
  const lp = lb.parameters
  assert.equal(lp.type, 'object')
  assert.equal(lp.additionalProperties, false)
  assert.deepEqual(Object.keys(lp.properties), ['game', 'scope', 'period', 'page', 'pageSize'])
  assert.deepEqual(lp.properties.game.enum, games)
  assert.deepEqual(lp.properties.scope.enum, ['players', 'actors', 'all'])
  assert.deepEqual(lp.properties.period.enum, ['all', 'weekly', 'monthly'])
  assert.equal(lp.properties.page.type, 'integer')
  assert.equal(lp.properties.page.minimum, 1)
  assert.equal(lp.properties.pageSize.type, 'integer')
  assert.equal(lp.properties.pageSize.minimum, 1)
  assert.equal(lp.properties.pageSize.maximum, undefined)
  assert.match(lp.properties.pageSize.description, /超过 100 由镇服/)
  assert.deepEqual(lp.required, [])
  const pp = pts.parameters
  assert.equal(pp.type, 'object')
  assert.equal(pp.additionalProperties, false)
  assert.deepEqual(Object.keys(pp.properties), ['game', 'period', 'scope'])
  assert.deepEqual(pp.properties.game.enum, games)
  assert.deepEqual(pp.properties.period.enum, ['all', 'weekly', 'monthly'])
  assert.deepEqual(pp.properties.scope.enum, ['players', 'actors', 'all'])
  assert.deepEqual(pp.required, [])

  const badLeaderboard = [
    { game: 'all' }, { game: 'chess' }, { game: 'GO' }, { game: null }, { game: 1 },
    { scope: 'user' }, { scope: 'PLAYERS' }, { scope: null }, { scope: 1 },
    { period: 'week' }, { period: 'ALL' }, { period: null }, { period: 1 },
    { page: 0 }, { page: -1 }, { page: 1.5 }, { page: '1' }, { page: Number.NaN }, { page: Number.POSITIVE_INFINITY }, { page: null },
    { pageSize: 0 }, { pageSize: -1 }, { pageSize: 1.5 }, { pageSize: '10' }, { pageSize: Number.NaN }, { pageSize: Number.POSITIVE_INFINITY }, { pageSize: null },
    { extra: 1 }, { game: 'go', userId: 'x' },
  ]
  for (const bad of badLeaderboard) {
    const r = await lb.execute(bad)
    assert.equal(r.ok, false, JSON.stringify(bad))
    assert.equal(r.code, 'INVALID_PAYLOAD', JSON.stringify(bad))
    assert.ok(typeof r.message === 'string' && r.message.length > 0, JSON.stringify(bad))
  }
  const badPoints = [
    { game: 'all' }, { game: 'chess' }, { game: 'GO' }, { game: null }, { game: 1 },
    { scope: 'user' }, { scope: 'PLAYERS' }, { scope: null }, { scope: 1 },
    { period: 'week' }, { period: 'ALL' }, { period: null }, { period: 1 },
    { page: 1 }, { pageSize: 20 }, { extra: 1 }, { game: 'go', userId: 'x' },
  ]
  for (const bad of badPoints) {
    const r = await pts.execute(bad)
    assert.equal(r.ok, false, JSON.stringify(bad))
    assert.equal(r.code, 'INVALID_PAYLOAD', JSON.stringify(bad))
    assert.ok(typeof r.message === 'string' && r.message.length > 0, JSON.stringify(bad))
  }
  assert.equal(m.calls.length, 0)

  const all = await lb.execute({})
  assert.equal(all.ok, true)
  assert.deepEqual(all.data, board)
  assert.equal(all.message, '全部玩法 全部榜 · 总榜：第 1 页（每页 20 条，共 2 条）；计分权重：胜 3、和 1、负 0。本页前 2 条：1. 小满 10 分（4 场：胜 3、和 1、负 0）；2. 阿鱼 5 分（5 场：胜 1、和 2、负 2）。')
  const filtered = await lb.execute({ game: 'go', scope: 'players', period: 'weekly', page: 2, pageSize: 20 })
  assert.equal(filtered.ok, true)
  assert.deepEqual(filtered.data, weeklyBoard)
  assert.match(filtered.message, /^go 玩家榜 · 周榜：第 2 页（每页 20 条，共 22 条）；计分权重：胜 3、和 1、负 0。/)
  const clamped = await lb.execute({ pageSize: 150 })
  assert.equal(clamped.ok, true)
  assert.deepEqual(clamped.data, clampedBoard)
  assert.match(clamped.message, /第 1 页（每页 100 条，共 2 条）/)
  const empty = await lb.execute({ scope: 'actors' })
  assert.equal(empty.ok, true)
  assert.deepEqual(empty.data, emptyBoard)
  assert.equal(empty.message, '全部玩法 角色榜 · 总榜：第 1 页（每页 20 条，共 0 条）；计分权重：胜 3、和 1、负 0；暂无上榜记录。')
  const boardError = await lb.execute({ game: 'wolf' })
  assert.equal(boardError.ok, false)
  assert.equal(boardError.code, 'NOT_FOUND')
  assert.equal(boardError.message, '没有该玩法的排行榜')
  const badBoard = await lb.execute({ game: 'bluff' })
  assert.equal(badBoard.ok, false)
  assert.match(badBoard.message, /镇服没有返回有效的积分排行榜/)
  // G12：gomoku 通过本地校验并原样映射为 gameKey
  const gomokuBoard = await lb.execute({ game: 'gomoku' })
  assert.equal(gomokuBoard.ok, true)
  assert.deepEqual(gomokuBoard.data, board)
  assert.match(gomokuBoard.message, /^gomoku 全部榜 · 总榜：/)

  const pointsAll = await pts.execute({})
  assert.equal(pointsAll.ok, true)
  assert.deepEqual(pointsAll.data, allPoints)
  assert.equal(pointsAll.message, '全部玩法 全部榜 · 总榜：我的积分 3，有效 2 场（胜 1、和 0、负 1）；第 1 名，共 1 人；计分权重：胜 3、和 1、负 0。')
  const pointsFiltered = await pts.execute({ game: 'go', period: 'monthly', scope: 'players' })
  assert.equal(pointsFiltered.ok, true)
  assert.deepEqual(pointsFiltered.data, myPoints)
  assert.equal(pointsFiltered.message, 'go 玩家榜 · 月榜：我的积分 11，有效 5 场（胜 3、和 2、负 0）；第 2 名，共 3 人；计分权重：胜 3、和 1、负 0。')
  const pointsUnranked = await pts.execute({ scope: 'actors' })
  assert.equal(pointsUnranked.ok, true)
  assert.deepEqual(pointsUnranked.data, unranked)
  assert.equal(pointsUnranked.message, '全部玩法 角色榜 · 总榜：我的积分 0，有效 0 场（胜 0、和 0、负 0）；未上榜，共 0 人；计分权重：胜 3、和 1、负 0。')
  const pointsError = await pts.execute({ game: 'mahjong' })
  assert.equal(pointsError.ok, false)
  assert.equal(pointsError.code, 'NOT_FOUND')
  assert.equal(pointsError.message, '没有该玩法的积分')
  const badPointsResult = await pts.execute({ game: 'landlord' })
  assert.equal(badPointsResult.ok, false)
  assert.match(badPointsResult.message, /镇服没有返回有效的积分统计/)
  const gomokuPoints = await pts.execute({ game: 'gomoku' })
  assert.equal(gomokuPoints.ok, true)
  assert.deepEqual(gomokuPoints.data, allPoints)
  assert.match(gomokuPoints.message, /^gomoku 全部榜 · 总榜：我的积分 3，/)

  assert.deepEqual(m.calls.map(c => [c.method, c.path]), [
    ['GET', '/v1/minigames/leaderboard'],
    ['GET', '/v1/minigames/leaderboard?gameKey=go&scope=players&period=weekly&page=2&pageSize=20'],
    ['GET', '/v1/minigames/leaderboard?pageSize=150'],
    ['GET', '/v1/minigames/leaderboard?scope=actors'],
    ['GET', '/v1/minigames/leaderboard?gameKey=wolf'],
    ['GET', '/v1/minigames/leaderboard?gameKey=bluff'],
    ['GET', '/v1/minigames/leaderboard?gameKey=gomoku'],
    ['GET', '/v1/agent/game-points'],
    ['GET', '/v1/agent/game-points?gameKey=go&period=monthly&scope=players'],
    ['GET', '/v1/agent/game-points?scope=actors'],
    ['GET', '/v1/agent/game-points?gameKey=mahjong'],
    ['GET', '/v1/agent/game-points?gameKey=landlord'],
    ['GET', '/v1/agent/game-points?gameKey=gomoku'],
  ])
  const boardCalls = m.calls.filter(c => c.path.startsWith('/v1/minigames/leaderboard'))
  assert.equal(boardCalls.length, 7)
  assert.ok(boardCalls.every(c => c.method === 'GET' && c.body === undefined && c.headers.authorization === undefined))
  const pointCalls = m.calls.filter(c => c.path.startsWith('/v1/agent/game-points'))
  assert.equal(pointCalls.length, 6)
  assert.ok(pointCalls.every(c => c.method === 'GET' && c.body === undefined && c.headers.authorization === 'Bearer tok-1'))
})
test('HTTP 玩家间挂单九工具：路径与入参、本地 INVALID_PAYLOAD 不发请求、错误透出与失败不重放', async t => {
  const m = loadModule({ routes: {
    'GET /v1/economy/listings': { data: { listings: [{ id: '123', price: 120 }], total: 1 } },
    'POST /v1/economy/listings': { data: { id: '124', status: 'active', price: 88 } },
    'POST /v1/economy/listings/123/visit': { data: { listingId: '123', roomId: 7, x: 1.5, y: 2, z: 3 } },
    'POST /v1/economy/listings/123/cancel': { data: { listingId: '123', status: 'cancelled' } },
    'POST /v1/economy/listings/456/cancel': () => new Response(JSON.stringify({ ok: false, error: 'FORBIDDEN', message: '只能下架自己的商品' }), { status: 403 }),
    'POST /v1/economy/listings/123/buy': { data: { replayed: false, listingId: '123', price: 120 } },
    'POST /v1/economy/listings/999/buy': () => new Response('bad gateway', { status: 502 }),
    'GET /v1/economy/orders': { data: { orders: [{ slot: 1, canClaim: true }] } },
    'POST /v1/economy/orders/1/claim': { data: { slot: 1, reward: 50 } },
    'POST /v1/economy/items/use-bait': { data: { owned: 2, armedBaitCharges: 1 } },
    'POST /v1/economy/stall/upgrade': { data: { cost: 100, extraSlots: 1 } },
  } })
  t.after(m.restore)
  const run = (name, args = {}) => m.tool(name).execute(args)
  const invalid = [
    ['town_market_list', { account: 'other' }],
    ['town_market_list', { itemKind: 'item' }],
    ['town_market_list', { ownerId: 'abc' }],
    ['town_market_list', { stallItemId: 0 }],
    ['town_market_list', { q: 'x'.repeat(33) }],
    ['town_market_list', { sort: 'hot' }],
    ['town_market_list', { page: 0 }],
    ['town_market_list', { pageSize: 51 }],
    ['town_market_visit', {}],
    ['town_market_visit', { listingId: '12a' }],
    ['town_market_visit', { listingId: '9223372036854775808' }],
    ['town_market_create', { stallItemId: 0, itemKind: 'fish', catchId: '7', price: 10 }],
    ['town_market_create', { stallItemId: 5, itemKind: 'fish', catchId: '0', price: 10 }],
    ['town_market_create', { stallItemId: 5, itemKind: 'fish', crop: 'rice', catchId: '7', price: 10 }],
    ['town_market_create', { stallItemId: 5, itemKind: 'crop', crop: 'gold', price: 10 }],
    ['town_market_create', { stallItemId: 5, itemKind: 'crop', crop: 'rice', catchId: '7', price: 10 }],
    ['town_market_create', { stallItemId: 5, itemKind: 'crop', crop: 'rice', price: 0 }],
    ['town_market_create', { stallItemId: 5, itemKind: 'crop', crop: 'rice', price: 10, note: 'x'.repeat(61) }],
    ['town_market_create', { stallItemId: 5, itemKind: 'crop', crop: 'rice' }],
    ['town_market_cancel', {}],
    ['town_market_cancel', { listingId: '0' }],
    ['town_market_buy', { listingId: '123', expectedPrice: 120 }],
    ['town_market_buy', { listingId: '123', expectedPrice: 120, requestId: ' bad' }],
    ['town_market_buy', { listingId: '123', expectedPrice: '120', requestId: 'buy-1' }],
    ['town_market_buy', { listingId: '123', expectedPrice: 120, roomId: 0, requestId: 'buy-1' }],
    ['town_orders', { userId: 1 }],
    ['town_order_claim', { slot: 4, requestId: 'claim-1' }],
    ['town_order_claim', { slot: 1 }],
    ['town_order_claim', { slot: 1, requestId: 'claim-1 ' }],
    ['town_use_bait', { userId: 1 }],
    ['town_upgrade_stall', {}],
    ['town_upgrade_stall', { requestId: '' }],
  ]
  for (const [name, args] of invalid) {
    const res = await run(name, args)
    assert.equal(res.ok, false, `${name} ${JSON.stringify(args)}`)
    assert.equal(res.code, 'INVALID_PAYLOAD', `${name} ${JSON.stringify(args)}`)
  }
  assert.equal(m.calls.length, 0)

  const listArgs = { itemKind: 'fish', ownerId: '42', stallItemId: 9, q: 'carp', sort: 'price_asc', page: 2, pageSize: 10 }
  const list = await run('town_market_list', listArgs)
  assert.equal(list.ok, true)
  assert.equal(list.data.total, 1)
  assert.match(list.message, /^镇服查询结果：/)
  const visit = await run('town_market_visit', { listingId: '123' })
  assert.equal(visit.data.roomId, 7)
  assert.match(visit.message, /^镇服查询结果：/)
  const create = { stallItemId: 5, itemKind: 'crop', crop: 'rice', price: 88, note: '新米' }
  const created = await run('town_market_create', create)
  assert.equal(created.data.id, '124')
  assert.match(created.message, /^镇服交易回执：/)
  const cancelled = await run('town_market_cancel', { listingId: '123' })
  assert.equal(cancelled.data.status, 'cancelled')
  assert.match(cancelled.message, /^镇服交易回执：/)
  const buy = { listingId: '123', expectedPrice: 120, roomId: 7, requestId: 'buy-1' }
  const bought = await run('town_market_buy', buy)
  assert.equal(bought.data.price, 120)
  assert.match(bought.message, /^镇服交易回执：/)
  const orders = await run('town_orders')
  assert.equal(orders.data.orders[0].canClaim, true)
  assert.match(orders.message, /^镇服查询结果：/)
  const claimed = await run('town_order_claim', { slot: 1, requestId: 'claim-1' })
  assert.equal(claimed.data.reward, 50)
  const baited = await run('town_use_bait')
  assert.equal(baited.data.armedBaitCharges, 1)
  const upgraded = await run('town_upgrade_stall', { requestId: 'up-1' })
  assert.equal(upgraded.data.extraSlots, 1)
  assert.deepEqual(m.calls.map(c => [c.method, c.path, c.body]), [
    ['GET', '/v1/economy/listings?itemKind=fish&ownerId=42&stallItemId=9&q=carp&sort=price_asc&page=2&pageSize=10', undefined],
    ['POST', '/v1/economy/listings/123/visit', undefined],
    ['POST', '/v1/economy/listings', create],
    ['POST', '/v1/economy/listings/123/cancel', undefined],
    ['POST', '/v1/economy/listings/123/buy', { expectedPrice: 120, roomId: 7, requestId: 'buy-1' }],
    ['GET', '/v1/economy/orders', undefined],
    ['POST', '/v1/economy/orders/1/claim', { requestId: 'claim-1' }],
    ['POST', '/v1/economy/items/use-bait', undefined],
    ['POST', '/v1/economy/stall/upgrade', { requestId: 'up-1' }],
  ])
  assert.ok(m.calls.every(c => c.headers.authorization === 'Bearer tok-1'))

  const before = m.calls.length
  const forbidden = await run('town_market_cancel', { listingId: '456' })
  assert.deepEqual({ ok: forbidden.ok, code: forbidden.code, message: forbidden.message },
    { ok: false, code: 'FORBIDDEN', message: '只能下架自己的商品' })
  const gateway = await run('town_market_buy', { listingId: '999', expectedPrice: 120, requestId: 'buy-2' })
  assert.equal(gateway.ok, false)
  assert.equal(m.calls.length, before + 2)
})

test('HTTP 交易账本查询（E03）：走角色面 agent economy、本地 INVALID_PAYLOAD 不发请求、错误透出', async t => {
  const m = loadModule({ routes: {
    'GET /v1/agent/economy/market/trades': ({ path }) => {
      const q = new URLSearchParams(path.slice(path.indexOf('?') + 1))
      if (q.get('role') === 'seller') {
        return new Response(JSON.stringify({ ok: false, error: 'INVALID_PAYLOAD', message: '时间范围无效：from 不能晚于 to。' }), { status: 400, headers: { 'content-type': 'application/json' } })
      }
      return { data: { items: [{ listingId: '88', itemKind: 'fish', species: '青鳞鱼', price: 60, totalAmount: 60, taxAmount: 6, sellerReceived: 54, role: q.get('role') || 'all' }], total: 1, page: Number(q.get('page') || 1), pageSize: Number(q.get('pageSize') || 20) } }
    },
    'GET /v1/agent/economy/market/listings/mine': ({ path }) => {
      const q = new URLSearchParams(path.slice(path.indexOf('?') + 1))
      return { data: { items: [{ id: '90', itemKind: 'crop', crop: 'rice', price: 25, status: q.get('status') || 'all' }], total: 1, page: 1, pageSize: Number(q.get('pageSize') || 20) } }
    },
  } })
  t.after(m.restore)
  const run = (name, args = {}) => m.tool(name).execute(args)
  const invalid = [
    ['town_market_trades', { role: 'owner' }],
    ['town_market_trades', { itemKind: 'item' }],
    ['town_market_trades', { crop: 'gold' }],
    ['town_market_trades', { species: 'x'.repeat(65) }],
    ['town_market_trades', { from: '昨天' }],
    ['town_market_trades', { from: '2026-12-31T00:00:00Z', to: '2026-12-01T00:00:00Z' }],
    ['town_market_trades', { from: '2026-12-01 02:00', to: '2026-12-01' }],
    ['town_market_trades', { minPrice: '-1' }],
    ['town_market_trades', { minPrice: -1 }],
    ['town_market_trades', { maxPrice: 'abc' }],
    ['town_market_trades', { minPrice: '30', maxPrice: '10' }],
    ['town_market_listings_mine', { status: 'sold,active' }],
    ['town_market_listings_mine', { from: '2026-12-01T10:00:00+08:00', to: '2026-12-01T01:00:00Z' }],
    ['town_market_listings_mine', { page: 0 }],
  ]
  for (const [name, args] of invalid) {
    const res = await run(name, args)
    assert.equal(res.ok, false, `${name} ${JSON.stringify(args)}`)
    assert.equal(res.code, 'INVALID_PAYLOAD', `${name} ${JSON.stringify(args)}`)
  }
  assert.equal(m.calls.length, 0)
  const trades = await run('town_market_trades', { role: 'buyer', itemKind: 'fish', species: '青鳞', minPrice: '10', maxPrice: '99.5', page: 2, pageSize: 20 })
  assert.equal(trades.ok, true)
  assert.equal(trades.data.items[0].role, 'buyer')
  assert.match(trades.message, /^镇服查询结果：/)
  const mine = await run('town_market_listings_mine', { status: 'active', from: '2026-12-01T00:00:00Z', to: '2026-12-31T00:00:00Z', page: 1, pageSize: 10 })
  assert.equal(mine.ok, true)
  assert.equal(mine.data.items[0].status, 'active')
  assert.deepEqual(m.calls.map(c => [c.method, c.path, c.headers.authorization]), [
    ['GET', '/v1/agent/economy/market/trades?role=buyer&itemKind=fish&species=%E9%9D%92%E9%B3%9E&minPrice=10&maxPrice=99.5&page=2&pageSize=20', 'Bearer tok-1'],
    ['GET', '/v1/agent/economy/market/listings/mine?status=active&from=2026-12-01T00%3A00%3A00Z&to=2026-12-31T00%3A00%3A00Z&page=1&pageSize=10', 'Bearer tok-1'],
  ])
  const bad = await run('town_market_trades', { role: 'seller', from: '2026-12-01T00:00:00Z' })
  assert.deepEqual({ ok: bad.ok, code: bad.code, message: bad.message },
    { ok: false, code: 'INVALID_PAYLOAD', message: '时间范围无效：from 不能晚于 to。' })
  // pageSize>100 不再本地拒绝，与镇服口径一致：QQ 线路发请求前钳到 100。
  const clamped = await run('town_market_trades', { pageSize: 200 })
  assert.equal(clamped.ok, true)
  // 无时区时间串按 UTC 解释（与镇服同口径）：date-only + 空格分隔组合此前被按本地时区误拒。
  const utcWindow = await run('town_market_trades', { from: '2026-12-01', to: '2026-12-01 04:00' })
  assert.equal(utcWindow.ok, true)
  // minPrice/maxPrice 放宽为 string|number（镇服两种都收）。
  const numPrice = await run('town_market_trades', { minPrice: 10, maxPrice: 99.5 })
  assert.equal(numPrice.ok, true)
  const mineClamped = await run('town_market_listings_mine', { pageSize: 300 })
  assert.equal(mineClamped.ok, true)
  assert.deepEqual(m.calls.slice(-4).map(c => c.path), [
    '/v1/agent/economy/market/trades?pageSize=100',
    '/v1/agent/economy/market/trades?from=2026-12-01&to=2026-12-01+04%3A00',
    '/v1/agent/economy/market/trades?minPrice=10&maxPrice=99.5',
    '/v1/agent/economy/market/listings/mine?pageSize=100',
  ])
  // 显式时区按其自身时区解析：+08:00 的 08:00 即 UTC 00:00，不晚于 to=02:00Z。
  const tzOk = await run('town_market_trades', { from: '2026-12-01T08:00:00+08:00', to: '2026-12-01T02:00:00Z' })
  assert.equal(tzOk.ok, true)
  assert.equal(m.calls.at(-1).path,
    '/v1/agent/economy/market/trades?from=2026-12-01T08%3A00%3A00%2B08%3A00&to=2026-12-01T02%3A00%3A00Z')
})
test('HTTP 行情查询（E04）：走角色面 quote、本地校验与跨度上限不发请求、摘要对 QQ 可读', async t => {
  const m = loadModule({ routes: {
    'GET /v1/agent/economy/market/quote': ({ path }) => {
      const q = new URLSearchParams(path.slice(path.indexOf('?') + 1))
      if (q.get('species') === '镇服拒') {
        return new Response(JSON.stringify({ ok: false, error: 'INVALID_PAYLOAD', message: '时间范围无效：from 不能晚于 to。' }), { status: 400, headers: { 'content-type': 'application/json' } })
      }
      if (q.get('species') === '空窗鱼') {
        return { data: { itemKind: 'fish', species: '空窗鱼', bucket: q.get('bucket'), from: q.get('from'), to: q.get('to'), points: [], latestPrice: null, latestTradeAt: null } }
      }
      return { data: {
        itemKind: q.get('itemKind'), species: q.get('species'), bucket: q.get('bucket'),
        from: '2026-12-18T00:00:00Z', to: '2026-12-25T00:00:00Z',
        points: [
          { t: '2026-12-20T00:00:00Z', avgPrice: 50, minPrice: 48, maxPrice: 52, volume: 3, trades: 2 },
          { t: '2026-12-23T00:00:00Z', avgPrice: 60, minPrice: 60, maxPrice: 60, volume: 1, trades: 1 },
          { t: '2026-12-24T00:00:00Z', avgPrice: 66, minPrice: 63, maxPrice: 70, volume: 2, trades: 2 },
        ],
        latestPrice: 63, latestTradeAt: '2026-12-24T12:00:00.000Z',
      } }
    },
  } })
  t.after(m.restore)
  const run = (name, args = {}) => m.tool(name).execute(args)
  const invalid = [
    ['town_market_quote', {}],
    ['town_market_quote', { itemKind: 'item' }],
    ['town_market_quote', { itemKind: 'fish', crop: 'rice' }],
    ['town_market_quote', { itemKind: 'crop', species: '青鳞' }],
    ['town_market_quote', { itemKind: 'crop', crop: 'gold' }],
    ['town_market_quote', { itemKind: 'fish', species: 'x'.repeat(65) }],
    ['town_market_quote', { itemKind: 'fish', bucket: 'week' }],
    ['town_market_quote', { itemKind: 'fish', from: '昨天' }],
    ['town_market_quote', { itemKind: 'fish', to: 'not-a-time' }],
    ['town_market_quote', { itemKind: 'fish', from: '2026-12-31T00:00:00Z', to: '2026-12-01T00:00:00Z' }],
    ['town_market_quote', { itemKind: 'fish', from: '2026-09-01T00:00:00Z', to: '2026-12-25T00:00:00Z' }],
    ['town_market_quote', { itemKind: 'fish', bucket: 'hour', from: '2026-12-01T00:00:00Z', to: '2026-12-09T00:00:00Z' }],
  ]
  for (const [name, args] of invalid) {
    const res = await run(name, args)
    assert.equal(res.ok, false, `${name} ${JSON.stringify(args)}`)
    assert.equal(res.code, 'INVALID_PAYLOAD', `${name} ${JSON.stringify(args)}`)
  }
  assert.equal(m.calls.length, 0)

  const quote = await run('town_market_quote', { itemKind: 'fish', species: '青鳞' })
  assert.equal(quote.ok, true)
  assert.equal(quote.data.points.length, 3)
  assert.match(quote.message, /^镇服查询结果：/)
  assert.match(quote.message, /最近成交价 63 金币（2026-12-24T12:00:00\.000Z）/)
  assert.match(quote.message, /区间 5 笔成交 \/ 6 件/)
  assert.match(quote.message, /均价约 57 金币/)
  assert.match(quote.message, /价格 48~70/)
  assert.match(quote.message, /走势上涨（首桶均价 50 → 末桶均价 66）/)
  assert.ok(!quote.message.includes('"points"'), '不应把原始 JSON 甩给 QQ')

  const quiet = await run('town_market_quote', { itemKind: 'fish', species: '空窗鱼' })
  assert.equal(quiet.ok, true)
  assert.deepEqual(quiet.data.points, [])
  assert.equal(quiet.data.latestPrice, null)
  assert.match(quiet.message, /暂无成交记录/)

  const hourSpan = await run('town_market_quote', { itemKind: 'fish', bucket: 'hour', from: '2026-12-18T00:00:00Z', to: '2026-12-25T00:00:00Z' })
  assert.equal(hourSpan.ok, true)
  const daySpan = await run('town_market_quote', { itemKind: 'crop', crop: 'rice', from: '2026-09-26T00:00:00Z', to: '2026-12-25T00:00:00Z' })
  assert.equal(daySpan.ok, true)
  const bad = await run('town_market_quote', { itemKind: 'fish', species: '镇服拒' })
  assert.deepEqual({ ok: bad.ok, code: bad.code, message: bad.message },
    { ok: false, code: 'INVALID_PAYLOAD', message: '时间范围无效：from 不能晚于 to。' })
  // 时间口径（8e57d53 对齐）：无时区串按 UTC 解释，不能按本地时区。from=date-only（UTC 零点）、
  // to=无时区空格时间：按 UTC 跨度 = 7天8小时 > 7 天 → 本地拒；若按本地时区（UTC+8）解释 to
  // 则跨度恰 7 天，会被误放行。
  const utcOver = await run('town_market_quote', { itemKind: 'fish', bucket: 'hour', from: '2026-01-01', to: '2026-01-08 08:00' })
  assert.equal(utcOver.ok, false)
  assert.equal(utcOver.code, 'INVALID_PAYLOAD')
  // from 无时区、to 显式 Z：按 UTC 跨度恰 7 天 → 放行；本地误读 from 会算成 7天8小时而误拒。
  const utcEdge = await run('town_market_quote', { itemKind: 'fish', bucket: 'hour', from: '2026-01-01 00:00', to: '2026-01-08T00:00:00Z' })
  assert.equal(utcEdge.ok, true)
  assert.deepEqual(m.calls.map(c => [c.method, c.path]), [
    ['GET', '/v1/agent/economy/market/quote?itemKind=fish&species=%E9%9D%92%E9%B3%9E&bucket=day'],
    ['GET', '/v1/agent/economy/market/quote?itemKind=fish&species=%E7%A9%BA%E7%AA%97%E9%B1%BC&bucket=day'],
    ['GET', '/v1/agent/economy/market/quote?itemKind=fish&bucket=hour&from=2026-12-18T00%3A00%3A00Z&to=2026-12-25T00%3A00%3A00Z'],
    ['GET', '/v1/agent/economy/market/quote?itemKind=crop&crop=rice&bucket=day&from=2026-09-26T00%3A00%3A00Z&to=2026-12-25T00%3A00%3A00Z'],
    ['GET', '/v1/agent/economy/market/quote?itemKind=fish&species=%E9%95%87%E6%9C%8D%E6%8B%92&bucket=day'],
    ['GET', '/v1/agent/economy/market/quote?itemKind=fish&bucket=hour&from=2026-01-01+00%3A00&to=2026-01-08T00%3A00%3A00Z'],
  ])
})
test('HTTP 主人私聊闸：挂单/撤单/购买/领取委托/香饵/扩容及委托查询仅主人私聊，看板/逛摊不加闸', async t => {
  const m = loadModule({ mount: { chat: { kind: 'private', chatId: 'private:2', userId: '2' } }, routes: {
    'GET /v1/economy/listings': { data: { listings: [] } },
    'POST /v1/economy/listings/123/visit': { data: { listingId: '123', roomId: 7 } },
    'GET /v1/economy/orders': { data: { orders: [] } },
  } })
  t.after(m.restore)
  const writes = [
    ['town_market_create', { stallItemId: 5, itemKind: 'crop', crop: 'rice', price: 88 }],
    ['town_market_cancel', { listingId: '123' }],
    ['town_market_buy', { listingId: '123', expectedPrice: 120, requestId: 'buy-1' }],
    ['town_order_claim', { slot: 1, requestId: 'claim-1' }],
    ['town_use_bait', {}],
    ['town_upgrade_stall', { requestId: 'up-1' }],
    ['town_orders', {}],
  ]
  for (const [name, args] of writes) {
    const res = await m.tool(name).execute(args)
    assert.equal(res.ok, false, name)
    assert.match(res.message, /主人私聊/, name)
  }
  assert.equal(m.calls.length, 0)
  for (const [name, args] of [['town_market_list', {}], ['town_market_visit', { listingId: '123' }]]) {
    assert.equal((await m.tool(name).execute(args)).ok, true, name)
  }
  assert.equal(m.calls.length, 2)
  assert.deepEqual(m.calls.map(c => [c.method, c.path]), [
    ['GET', '/v1/economy/listings'], ['POST', '/v1/economy/listings/123/visit'],
  ])
})
