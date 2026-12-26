// 浮岛小镇（MCP）模块：最小 MCP 客户端与镇服 MCP 契约的对齐。
//
// 镇服的 MCP 是一个 POST /v1/mcp 单端点（Streamable HTTP），工具结果包在
// result.content[0].text 里还要再 parse 一次；这些环节出错时她看到的就是
// 「说不清自己在哪 / 发不出话」。这里用假 MCP server 把协议序列和措辞钉住：
// - 首次调用自动 initialize（协议版本、Authorization、Accept 头）；
// - 会话复用：第二次 tools/call 不再握手；断线后重置会话重连重试一次；
// - content[0].text 二次 parse，ok:false 的人话原样透出；
// - roomId/turnId 强转 number（镇服契约坑 C4/C5）。
import assert from 'node:assert/strict'
import test from 'node:test'

import townMcp from '../src/modules/town-mcp/index.js'
import { _setMatchPollForTest } from '../src/modules/town-fish/actions.js'

const silent = { debug() {}, info() {}, warn() {}, error() {} }

const jsonResponse = (obj, headers = {}) => new Response(JSON.stringify(obj), {
  status: 200,
  headers: { 'content-type': 'application/json', ...headers },
})

// 假镇服 MCP server：按 JSON-RPC method 路由；tools/call 的结果按镇服真实形状
// 包成 result.content[0].text（text 是一段 JSON 字符串）。记录每次请求。
// claim 是 REST 端点（POST /v1/agent/claim，非 JSON-RPC），用 opts.claim(body, calls) 单独路由。
function fakeMcp({ handlers = {}, sessionId = 'sess-1', rawToolsCall, claim, signs } = {}) {
  const calls = []
  const restCalls = []
  const fetch = async (url, init = {}) => {
    const method = String(init.method || 'POST').toUpperCase()
    if (String(url).includes('/v1/signs/')) {
      restCalls.push({ method, url: String(url), headers: init.headers, body: init.body })
      if (signs) return signs({ method, url: String(url), headers: init.headers, body: init.body }, restCalls)
      return new Response(JSON.stringify({ ok: false, error: 'SIGN_NOT_FOUND', message: '假镇服未配置 signs 处理器' }), { status: 404, headers: { 'content-type': 'application/json' } })
    }
    const body = JSON.parse(init.body)
    calls.push({ url, headers: init.headers, body })
    if (String(url).includes('/v1/agent/claim')) {
      return claim ? claim(body, calls) : new Response(JSON.stringify({ ok: false, message: '假镇服没有 claim 端点' }), { status: 404 })
    }
    if (body.method === 'initialize') {
      return jsonResponse({
        jsonrpc: '2.0', id: body.id,
        result: { protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'floating-isle-town', version: '0.18.0' } },
      }, { 'mcp-session-id': sessionId })
    }
    if (body.method === 'notifications/initialized') return new Response(null, { status: 202 })
    if (body.method === 'tools/call') {
      if (rawToolsCall) return rawToolsCall(body, calls)
      const name = body.params?.name
      const h = handlers[name]
      if (!h) return jsonResponse({ jsonrpc: '2.0', id: body.id, error: { code: -32000, message: `假镇服没有工具 ${name}` } })
      const out = typeof h === 'function' ? h(body.params.arguments || {}) : h
      return jsonResponse({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: JSON.stringify(out) }] } })
    }
    return jsonResponse({ jsonrpc: '2.0', id: body.id, error: { code: -32601, message: 'Method not found' } })
  }
  return { calls, restCalls, fetch }
}

function mcpOwnerIdentity(ownerAccount = '1') {
  return {
    owner: () => 'owner-p1',
    isOwner: (p) => p === 'owner-p1',
    lookup: (plat, acc) => (String(acc) === String(ownerAccount) ? 'owner-p1' : null),
    accountOn: (_p, _plat) => String(ownerAccount),
  }
}

function loadModule({ settings, mcp, core, mount } = {}) {
  const server = fakeMcp(mcp)
  const originalFetch = globalThis.fetch
  globalThis.fetch = server.fetch
  const builders = []
  const setConfigPatches = []
  townMcp.setup({
    settings: () => ({ enabled: true, baseUrl: 'http://town.test', credential: 'tok-1', mcpPath: '/v1/mcp', ...settings }),
    tool: (builder) => { builders.push(builder) },
    setConfig: (patch) => { setConfigPatches.push(patch) },
    id: 'town-mcp',
    log: silent,
    core: core === undefined ? { identity: mcpOwnerIdentity() } : core,
    dsh: {},
  })
  const tools = builders[0]({ chat: { kind: 'private', chatId: 'private:1', userId: '1' }, level: 'full', sessionId: 's1', ...mount })
  const tool = (name) => {
    const found = tools.find((t) => t.name === name)
    assert.ok(found, `缺少工具 ${name}`)
    return found
  }
  // town_claim 会经 api.setConfig 写 credential：把 patch 应用到一份样例配置上验效果
  const applySetConfig = (cfg) => setConfigPatches.reduce((acc, p) => (typeof p === 'function' ? p(acc) : { ...acc, ...p }), cfg)
  return {
    tools, tool, calls: server.calls, restCalls: server.restCalls, setConfigPatches, applySetConfig,
    restore: () => { globalThis.fetch = originalFetch },
  }
}

test('镇服 MCP 工具与共用动作齐备且符合命名规范', (t) => {
  const m = loadModule()
  t.after(m.restore)
  assert.deepEqual(m.tools.map((x) => x.name), [
    'town_list_rooms', 'town_auto_assign', 'town_join_room', 'town_leave_room', 'town_observe',
    'town_events', 'town_fishing', 'town_fishing_status', 'town_pull', 'town_list_rods', 'town_equip_rod',
    'town_journal', 'town_chat', 'town_next_turn',
    'town_request_turn', 'town_reply', 'town_call', 'town_move', 'town_follow', 'town_fish_once',
    'town_action_status', 'town_stop', 'town_world_travel', 'town_garden_inspect', 'town_garden_work', 'town_world_edit', 'town_ride', 'town_minigames', 'town_parlour',
    'town_game_lobby', 'town_game_join', 'town_game_match', 'town_game_invite', 'town_game_records', 'town_game_stats', 'town_game_leaderboard', 'town_game_points',
    'town_prices', 'town_wallet', 'town_shop', 'town_shop_buy', 'town_sell', 'town_buy_rod',
    'town_market_list', 'town_market_visit', 'town_market_create', 'town_market_cancel', 'town_market_buy',
    'town_market_trades', 'town_market_listings_mine',
    'town_market_quote',
    'town_orders', 'town_order_claim', 'town_use_bait', 'town_upgrade_stall',
    'town_withdraw_sign', 'town_claim',
  ])
  for (const def of m.tools) {
    assert.match(def.name, /^[a-z][a-z0-9_]*$/)
    assert.equal(def.parameters.type, 'object')
    assert.equal(def.parameters.additionalProperties, false)
  }
})

test('town_withdraw_sign 走所选 MCP 线路的 REST 写面，不握手且透传镇服错误', async (t) => {
  const reply = (status, body) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const m = loadModule({
    settings: { baseUrl: 'http://town.test/town/v1', credential: 'tok-mcp', mcpPath: '/custom/mcp' },
    mcp: { signs: ({ url }) => {
      const id = new URL(url).pathname.split('/').pop()
      if (id === '42') return reply(200, { ok: true, data: { signId: 42 } })
      if (id === '43') return reply(403, { ok: false, error: 'FORBIDDEN', message: '只有牌主可以撤下这块牌' })
      if (id === '44') return reply(404, { ok: false, error: 'SIGN_NOT_FOUND', message: '地图牌不存在或已撤下' })
      if (id === '45') return reply(500, { ok: false, error: 'INTERNAL_ERROR', message: '镇服内部错误' })
      if (id === '46') return new Response('<html>bad gateway</html>', { status: 502, headers: { 'content-type': 'text/html' } })
      if (id === '47') return reply(200, { ok: true, data: { signId: 470 } })
      return reply(404, { ok: false, error: 'SIGN_NOT_FOUND', message: '地图牌不存在或已撤下' })
    } },
  })
  t.after(m.restore)
  const withdraw = m.tool('town_withdraw_sign')
  assert.equal(withdraw.parameters.properties.signId.type, 'integer')
  for (const signId of [undefined, 0, -1, 2.5, '42', Number.MAX_SAFE_INTEGER + 1]) {
    const bad = await withdraw.execute({ signId })
    assert.equal(bad.ok, false)
    assert.match(bad.message, /路牌编号须为正整数/)
  }
  assert.equal(m.restCalls.length, 0)
  assert.equal(m.calls.length, 0)
  const ok = await withdraw.execute({ signId: 42 })
  assert.equal(ok.ok, true)
  assert.deepEqual(ok.data, { signId: 42 })
  assert.match(ok.message, /已撤回自己的路牌 #42/)
  assert.equal(m.restCalls.length, 1)
  assert.equal(m.restCalls[0].method, 'DELETE')
  assert.equal(m.restCalls[0].url, 'http://town.test/town/v1/signs/42')
  assert.equal(m.restCalls[0].headers.authorization, 'Bearer tok-mcp')
  assert.equal(m.restCalls[0].body, undefined)
  assert.equal(m.calls.length, 0, '撤牌 REST 例外不应消耗 MCP 会话')
  const denied = await withdraw.execute({ signId: 43 })
  assert.equal(denied.ok, false)
  assert.equal(denied.code, 'FORBIDDEN')
  assert.equal(denied.message, '只有牌主可以撤下这块牌')
  const missing = await withdraw.execute({ signId: 44 })
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'SIGN_NOT_FOUND')
  assert.equal(missing.message, '地图牌不存在或已撤下')
  const failed = await withdraw.execute({ signId: 45 })
  assert.equal(failed.ok, false)
  assert.equal(failed.code, 'INTERNAL_ERROR')
  assert.equal(failed.message, '镇服内部错误')
  const html = await withdraw.execute({ signId: 46 })
  assert.equal(html.ok, false)
  assert.match(html.message, /非 JSON 响应（HTTP 502）/)
  const mismatch = await withdraw.execute({ signId: 47 })
  assert.equal(mismatch.ok, false)
  assert.match(mismatch.message, /没有确认撤回路牌/)
  assert.equal(m.restCalls.length, 6)
  assert.ok(m.restCalls.every(call => call.method === 'DELETE' && !call.url.includes('/custom/mcp')))
  assert.equal(m.calls.length, 0)
})

test('town_withdraw_sign 仅核实过的所有者轮次可调用，非主人轮次不发送撤牌请求', async (t) => {
  const m = loadModule({
    core: { hub: { turnSendersAllOwner: () => false } },
    mount: { chat: { kind: 'group', chatId: 'qq:group:99' }, level: 'limited', sessionId: 's-withdraw-guest' },
  })
  t.after(m.restore)
  const result = await m.tool('town_withdraw_sign').execute({ signId: 42 })
  assert.equal(result.ok, false)
  assert.match(result.message, /主人/)
  assert.equal(m.restCalls.length, 0)
  assert.equal(m.calls.length, 0)
})

test('MCP 鱼直接查询目录和装备鱼竿，老镇服仍可按编号换竿', async (t) => {
  let equippedRodId = 1
  let catalogAvailable = true
  const rods = [{ id: 1, name: '木钓竿' }, { id: 2, name: '青竹竿' }, { id: 3, name: '金鳞竿' }]
  const m = loadModule({ mcp: { handlers: {
    town_list_rods: () => catalogAvailable
      ? { ok: true, data: { rods, equippedRodId } }
      : { ok: false, code: 'NOT_IMPLEMENTED', message: 'unknown tool: town_list_rods' },
    town_equip_rod: ({ rodId }) => {
      const rod = rods.find(r => r.id === rodId)
      if (!rod) return { ok: false, code: 'NOT_FOUND', message: '鱼竿不存在' }
      equippedRodId = rod.id
      return { ok: true, data: { rodId, rodName: rod.name } }
    },
  } } })
  t.after(m.restore)
  const list = m.tool('town_list_rods')
  const equip = m.tool('town_equip_rod')
  assert.match((await list.execute({})).message, /木钓竿（已装备）/)
  assert.match((await equip.execute({ rodId: 2 })).message, /青竹竿.*下一次抛竿/)
  assert.deepEqual(m.calls.find(c => c.body.params?.name === 'town_equip_rod').body.params.arguments, { rodId: 2 })
  assert.match((await list.execute({})).message, /青竹竿（已装备）/)
  catalogAvailable = false
  assert.match((await list.execute({})).message, /仍可用 town_equip_rod/)
  assert.equal((await equip.execute({ rodId: 3 })).data.rodName, '金鳞竿')
})

test('MCP 缺地址时不提供工具，仅填地址时仅开放接入码兑换', t => {
  const m = loadModule({ settings: { baseUrl: '' } })
  t.after(m.restore)
  assert.deepEqual(m.tools, [])
  assert.equal(m.calls.length, 0)
  const m2 = loadModule({ settings: { credential: '' } })
  t.after(m2.restore)
  assert.deepEqual(m2.tools.map(t => t.name), ['town_claim'])
  assert.equal(m2.calls.length, 0)
})

test('enabled=false 或 system 会话时不给工具', (t) => {
  const build = (settings) => {
    const builders = []
    townMcp.setup({
      settings: () => ({ enabled: true, baseUrl: 'http://town.test', credential: 'tok', ...settings }),
      tool: (b) => builders.push(b), log: silent, core: {}, dsh: {},
    })
    return builders[0]
  }
  assert.deepEqual(build({ enabled: false })({ chat: { kind: 'private' }, level: 'full' }), [])
  assert.deepEqual(build({})({ chat: { kind: 'system' }, level: 'full' }), [])
})

test('首次调用先 initialize 再 tools/call；头里带令牌与 Accept，握手后带 mcp-session-id', async (t) => {
  const m = loadModule({
    mcp: { handlers: { town_observe: { roomId: 4005, members: [{ memberKind: 'actor', memberId: '5151', seatKind: 'action' }] } } },
  })
  t.after(m.restore)
  const r = await m.tool('town_observe').execute({})
  assert.equal(r.ok, true)
  assert.match(r.message, /房间 4005/)
  assert.match(r.message, /actor#5151/)
  assert.deepEqual(m.calls.map((c) => c.body.method), ['initialize', 'notifications/initialized', 'tools/call'])
  const init = m.calls[0]
  assert.equal(init.body.params.protocolVersion, '2025-06-18')
  assert.equal(init.body.params.clientInfo.name, 'aurabot-town-mcp')
  assert.equal(init.headers.authorization, 'Bearer tok-1')
  assert.match(init.headers.accept, /application\/json/)
  assert.equal(init.headers['mcp-protocol-version'], undefined, 'initialize 请求本身不带协议版本头')
  const callReq = m.calls[2]
  assert.equal(callReq.body.params.name, 'town_observe')
  assert.equal(callReq.headers['mcp-session-id'], 'sess-1', '握手拿到的 session id 要带在后续请求上')
  assert.equal(callReq.headers['mcp-protocol-version'], '2025-06-18', '握手后的请求带协议版本头（向前兼容其它 MCP 服务端）')
})

test('第二次调用复用会话，不再 initialize', async (t) => {
  const m = loadModule({
    mcp: { handlers: { town_leave_room: { ok: true, data: {} } } },
  })
  t.after(m.restore)
  await m.tool('town_leave_room').execute({})
  await m.tool('town_leave_room').execute({})
  const methods = m.calls.map((c) => c.body.method)
  assert.equal(methods.filter((x) => x === 'initialize').length, 1, '只握手一次')
  assert.equal(methods.filter((x) => x === 'tools/call').length, 2)
})

test('工具结果二次 parse：auto_assign 的人话带房号与席别', async (t) => {
  const m = loadModule({
    mcp: { handlers: { town_auto_assign: { ok: true, data: { roomId: 3964, label: '频道1-房间145', seatKind: 'action', occupied: 1, capacity: 2 } } } },
  })
  t.after(m.restore)
  const r = await m.tool('town_auto_assign').execute({ seatKind: 'action' })
  assert.equal(r.ok, true)
  assert.match(r.message, /频道1-房间145/)
  assert.match(r.message, /行动席/)
})

test('镇服 ok:false 时把服务端说法原样透出（不吞成未知错误）', async (t) => {
  const m = loadModule({
    mcp: { handlers: { town_chat: { ok: false, error: 'NOT_IN_ROOM', message: '不在房间内，无法发送到房间频道' } } },
  })
  t.after(m.restore)
  const r = await m.tool('town_chat').execute({ content: 'x', channel: 'room' })
  assert.equal(r.ok, false)
  assert.equal(r.message, '不在房间内，无法发送到房间频道')
})

test('JSON-RPC error 响应摊平成带 code 的一句话', async (t) => {
  const m = loadModule({
    mcp: { rawToolsCall: (body) => jsonResponse({ jsonrpc: '2.0', id: body.id, error: { code: -32000, message: '回合不存在' } }) },
  })
  t.after(m.restore)
  const r = await m.tool('town_reply').execute({ turnId: 1459, text: 'hi' })
  assert.equal(r.ok, false)
  assert.match(r.message, /-32000/)
  assert.match(r.message, /回合不存在/)
})

test('SSE 响应也能吃：从 data: 行里找 JSON-RPC 响应', async (t) => {
  const m = loadModule({
    mcp: {
      rawToolsCall: (body) => new Response(
        `: ping\n\nevent: message\ndata: {"jsonrpc":"2.0","id":999,"result":{"content":[{"type":"text","text":"wrong id"}]}}\n\ndata: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, data: { activityId: 1, phase: 'waiting_bite' } }) }] } })}\n\n`,
        { status: 200, headers: { 'content-type': 'text/event-stream' } },
      ),
    },
  })
  t.after(m.restore)
  const r = await m.tool('town_fishing').execute({ requestId: 's-1', x: 1, y: 2 })
  assert.equal(r.ok, true)
  assert.match(r.message, /活动 #1.*等鱼咬钩/)
})

test('断线重连：网络错误后重置会话、重新握手并成功', async (t) => {
  const server = fakeMcp({ handlers: { town_list_rooms: { ok: true, data: { rooms: [{ id: '4005', label: '频道1-房间145', occupied: 1, capacity: 2 }] } } } })
  const originalFetch = globalThis.fetch
  let broken = true
  globalThis.fetch = async (url, init) => {
    if (broken) { broken = false; throw new Error('connect ECONNREFUSED 127.0.0.1:2567') }
    return server.fetch(url, init)
  }
  t.after(() => { globalThis.fetch = originalFetch })
  const builders = []
  townMcp.setup({
    settings: () => ({ enabled: true, baseUrl: 'http://town.test', credential: 'tok-1', mcpPath: '/v1/mcp' }),
    tool: (b) => builders.push(b), log: silent, core: {}, dsh: {},
  })
  const tools = builders[0]({ chat: { kind: 'private' }, level: 'full' })
  const r = await tools.find((x) => x.name === 'town_list_rooms').execute({})
  assert.equal(r.ok, true)
  assert.match(r.message, /频道1-房间145/)
  assert.equal(server.calls[0].body.method, 'initialize', '重连后要重新握手')
})

test('连不上且重试仍失败：给「连不上」人话，不抛异常', async (t) => {
  const m = loadModule()
  const prev = globalThis.fetch
  globalThis.fetch = async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:2567') }
  t.after(() => { globalThis.fetch = prev })
  const r = await m.tool('town_list_rooms').execute({})
  assert.equal(r.ok, false)
  assert.match(r.message, /连不上镇服/)
  assert.match(r.message, /ECONNREFUSED/)
})

test('HTTP 401 给令牌相关的人话，且不重试', async (t) => {
  const m = loadModule()
  const prev = globalThis.fetch
  let hits = 0
  globalThis.fetch = async () => { hits++; return new Response('unauthorized', { status: 401 }) }
  t.after(() => { globalThis.fetch = prev })
  const r = await m.tool('town_list_rooms').execute({})
  assert.equal(r.ok, false)
  assert.match(r.message, /401/)
  assert.match(r.message, /令牌/)
  assert.equal(hits, 1, '令牌问题重试也不会好，不该重试')
})

test('roomId / turnId 强转 number（契约坑 C4/C5），非法输入给提示', async (t) => {
  const m = loadModule({
    mcp: { handlers: { town_join_room: { ok: true, data: { reserved: true, roomId: 2330, seatKind: 'action' } } } },
  })
  t.after(m.restore)
  const r = await m.tool('town_join_room').execute({ roomId: '2330', seatKind: 'action' })
  assert.equal(r.ok, true)
  assert.match(r.message, /房间 2330/)
  const join = m.calls.find((c) => c.body.method === 'tools/call' && c.body.params.name === 'town_join_room')
  assert.equal(join.body.params.arguments.roomId, 2330)
  assert.equal(typeof join.body.params.arguments.roomId, 'number')

  const bad = await m.tool('town_join_room').execute({})
  assert.equal(bad.ok, false)
  assert.match(bad.message, /roomId/)
  assert.match(bad.message, /town_auto_assign/)
})
test('town_join_room 支持房间口令：本地校验不发请求、口令透传、口令错误码换中文说明', async (t) => {
  const m = loadModule({
    mcp: { handlers: { town_join_room: { ok: true, data: { reserved: true, roomId: 2400, seatKind: 'action' } } } },
  })
  t.after(m.restore)
  for (const bad of ['abc', 'x'.repeat(33), '    ', 1234]) {
    const r = await m.tool('town_join_room').execute({ roomId: 2400, password: bad })
    assert.equal(r.ok, false, JSON.stringify(r))
    assert.equal(r.code, 'INVALID_PAYLOAD', `${JSON.stringify(bad)} -> ${JSON.stringify(r)}`)
  }
  assert.equal(m.calls.filter((c) => c.body.method === 'tools/call' && c.body.params.name === 'town_join_room').length, 0, '本地校验失败不该发请求')

  const r1 = await m.tool('town_join_room').execute({ roomId: '2400', password: 'abcd1234' })
  assert.equal(r1.ok, true)
  assert.match(r1.message, /房间 2400/)
  const join1 = m.calls.filter((c) => c.body.method === 'tools/call' && c.body.params.name === 'town_join_room')[0]
  assert.equal(join1.body.params.arguments.password, 'abcd1234', '带口令时 password 原样透传')
  const r2 = await m.tool('town_join_room').execute({ roomId: 2400 })
  assert.equal(r2.ok, true)
  const join2 = m.calls.filter((c) => c.body.method === 'tools/call' && c.body.params.name === 'town_join_room')[1]
  assert.equal('password' in join2.body.params.arguments, false, '不带口令时不该出现 password 字段')

  const err = loadModule({
    mcp: { handlers: { town_join_room: (args) => (args.password === undefined
      ? { ok: false, code: 'ROOM_PASSWORD_REQUIRED', message: 'password required' }
      : { ok: false, code: 'ROOM_PASSWORD_INVALID', message: 'room password invalid' }) } },
  })
  t.after(err.restore)
  const need = await err.tool('town_join_room').execute({ roomId: 2401 })
  assert.equal(need.ok, false)
  assert.equal(need.code, 'ROOM_PASSWORD_REQUIRED', JSON.stringify(need))
  assert.equal(need.message, '这个房间需要口令：请带 password 重试')
  const wrong = await err.tool('town_join_room').execute({ roomId: 2401, password: 'wrong-pass' })
  assert.equal(wrong.ok, false)
  assert.equal(wrong.code, 'ROOM_PASSWORD_INVALID', JSON.stringify(wrong))
  assert.equal(wrong.message, '房号或口令不对，或该房仅限邀请')
})

test('town_reply 的 turnId 同样强转 number，空 text 给提示', async (t) => {
  const m = loadModule({
    mcp: { handlers: { town_reply: { ok: true, data: { turnId: 1459, reply: {}, applied: true } } } },
  })
  t.after(m.restore)
  const r = await m.tool('town_reply').execute({ turnId: '1459', text: '你好呀' })
  assert.equal(r.ok, true)
  assert.match(r.message, /1459/)
  const call = m.calls.find((c) => c.body.method === 'tools/call' && c.body.params.name === 'town_reply')
  assert.equal(call.body.params.arguments.turnId, 1459)
  assert.equal(typeof call.body.params.arguments.turnId, 'number')

  const empty = await m.tool('town_reply').execute({ turnId: 1, text: '   ' })
  assert.equal(empty.ok, false)
  assert.match(empty.message, /回复/)
})

test('town_next_turn 的 wait clamp 到 0~10 秒；没回合时给人话', async (t) => {
  const m = loadModule({
    mcp: { handlers: { town_next_turn: { ok: true, data: null } } },
  })
  t.after(m.restore)
  const r = await m.tool('town_next_turn').execute({ wait: 25 })
  assert.equal(r.ok, true)
  assert.match(r.message, /没有轮到/)
  const call = m.calls.find((c) => c.body.method === 'tools/call' && c.body.params.name === 'town_next_turn')
  assert.equal(call.body.params.arguments.wait, 10, '镇服真长轮询能挂 25s，本端要 clamp')
})

test('town_call 透传镇服工具名与参数；非 town_ 开头拒绝', async (t) => {
  const m = loadModule({
    mcp: { handlers: { town_friend_list: { ok: true, data: { friends: [], incomingRequests: [] } } } },
  })
  t.after(m.restore)
  const r = await m.tool('town_call').execute({ tool: 'town_friend_list', args: {} })
  assert.equal(r.ok, true)
  const call = m.calls.find((c) => c.body.method === 'tools/call' && c.body.params.name === 'town_friend_list')
  assert.ok(call, '应当按传入的名字透传给镇服')

  const bad = await m.tool('town_call').execute({ tool: 'bash', args: {} })
  assert.equal(bad.ok, false)
  assert.match(bad.message, /town_/)
  assert.equal(m.calls.filter((c) => c.body.params?.name === 'bash').length, 0)
})

test('town_chat 默认走大厅频道；空内容给提示且不发请求', async (t) => {
  const m = loadModule({
    mcp: { handlers: { town_chat: { ok: true, data: { messageId: 543, channel: 'world' } } } },
  })
  t.after(m.restore)
  const r = await m.tool('town_chat').execute({ content: 'hello from MCP' })
  assert.equal(r.ok, true)
  assert.match(r.message, /大厅/)
  const call = m.calls.find((c) => c.body.params?.name === 'town_chat')
  assert.equal(call.body.params.arguments.channel, 'world')

  const empty = await m.tool('town_chat').execute({ content: '  ' })
  assert.equal(empty.ok, false)
  assert.equal(m.calls.filter((c) => c.body.params?.name === 'town_chat').length, 1, '空内容不该发出 tools/call')
})

test('并发调用只握手一次', async (t) => {
  const m = loadModule({ mcp: { handlers: { town_leave_room: { ok: true } } } })
  t.after(m.restore)
  const tool = m.tool('town_leave_room')
  const results = await Promise.all([tool.execute({}), tool.execute({}), tool.execute({})])
  for (const r of results) assert.equal(r.ok, true)
  const inits = m.calls.filter((c) => c.body.method === 'initialize')
  assert.equal(inits.length, 1, '并发下三个调用应共用同一次握手')
})

test('镇服返回 {ok:true} 无 data 字段时按无数据处理（不把信封当数据）', async (t) => {
  const m = loadModule({ mcp: { handlers: { town_leave_room: { ok: true }, town_group_list: { ok: true } } } })
  t.after(m.restore)
  const leave = await m.tool('town_leave_room').execute({})
  assert.equal(leave.ok, true)
  assert.equal(leave.message, '已离房')
  // 区分度断言：town_call 把 r.data 原样拼进 message——
  // 返回 null 是本用例期望；若 unfold 把整个信封当数据，这里会是 town_group_list：{"ok":true}
  const call = await m.tool('town_call').execute({ tool: 'town_group_list' })
  assert.equal(call.ok, true)
  assert.equal(call.message, 'town_group_list：null')
})

test('并发下迟到旧响应不把过期 sessionId 写回（代际校验）', async (t) => {
  const jsonResponse = (obj, headers = {}) => new Response(JSON.stringify(obj), { status: 200, headers: { 'content-type': 'application/json', ...headers } })
  const originalFetch = globalThis.fetch
  const calls = []
  let releaseLate
  const lateGate = new Promise((resolve) => { releaseLate = resolve })
  let toolsCallSeq = 0
  const result = (body, data, headers = {}) => jsonResponse({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: JSON.stringify(data) }] } }, headers)
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(init.body)
    calls.push({ method: body.method, name: body.params?.name, sid: init.headers['mcp-session-id'] })
    if (body.method === 'initialize') {
      const n = calls.filter((c) => c.method === 'initialize').length
      return jsonResponse({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: {} } }, { 'mcp-session-id': `sess-gen${n}` })
    }
    if (body.method === 'notifications/initialized') return new Response(null, { status: 202 })
    toolsCallSeq++
    if (toolsCallSeq === 1) {
      // 请求①：立即 502（带毒 sessionId），触发 resetSession（代际 +1）与重连重试
      return new Response('bad gateway', { status: 502, headers: { 'content-type': 'text/plain', 'mcp-session-id': 'sess-poison' } })
    }
    if (toolsCallSeq === 2) {
      // 请求②：旧代际（gen=0）在途，挂起；放行后返回带毒 sessionId 的成功响应
      await lateGate
      return result(body, { ok: true, data: {} }, { 'mcp-session-id': 'sess-poison' })
    }
    // 其余（两条重试）：新代际成功，带正确 sessionId
    return result(body, { ok: true, data: {} }, { 'mcp-session-id': 'sess-gen2' })
  }
  t.after(() => { globalThis.fetch = originalFetch })
  const builders = []
  townMcp.setup({
    settings: () => ({ enabled: true, baseUrl: 'http://town.test', credential: 'tok-1', mcpPath: '/v1/mcp' }),
    tool: (b) => builders.push(b), log: silent, core: {}, dsh: {},
  })
  const tools = builders[0]({ chat: { kind: 'private' }, level: 'full' })
  const leave = tools.find((x) => x.name === 'town_leave_room')
  const first = leave.execute({}) // 请求①：502 → reset → 重连
  const late = leave.execute({}) // 请求②：旧代际在途
  await first
  releaseLate()
  const lateResult = await late
  assert.equal(lateResult.ok, true)
  // 请求②迟到成功，但代际已变，毒 sessionId 不得写回；后续请求应带重连后的正确 sessionId
  const after = await leave.execute({})
  assert.equal(after.ok, true)
  const lastCall = calls[calls.length - 1]
  assert.notEqual(lastCall.sid, 'sess-poison', '过期 sessionId 不能被迟到响应写回')
  assert.equal(lastCall.sid, 'sess-gen2', '后续请求应带重连后的新 sessionId')
})

test('town_next_turn 返回认不出的形状时明确报错，不给「#undefined」', async (t) => {
  const m = loadModule({ mcp: { handlers: { town_next_turn: { ok: true, data: { foo: 'bar' } } } } })
  t.after(m.restore)
  const r = await m.tool('town_next_turn').execute({ wait: 0 })
  assert.equal(r.ok, false)
  assert.match(r.message, /认不出的回合数据/)
  assert.match(r.message, /foo/)
})

test('town_auto_assign 首次分配 data 为空时回退 observe 拿房号（真实联调坑）', async (t) => {
  const m = loadModule({
    mcp: {
      handlers: {
        town_auto_assign: { ok: true, data: null },
        town_observe: { roomId: 4094, members: [{ memberKind: 'actor', memberId: '4799', seatKind: 'action' }] },
      },
    },
  })
  t.after(m.restore)
  const r = await m.tool('town_auto_assign').execute({ seatKind: 'action' })
  assert.equal(r.ok, true)
  assert.match(r.message, /房间 4094/, '首次分配没回房间号时要用 town_observe 兜底')
  const seq = m.calls.filter((c) => c.body.method === 'tools/call').map((c) => c.body.params.name)
  assert.deepEqual(seq, ['town_auto_assign', 'town_observe'])
})

test('town_list_rooms 认 MCP 面字段名（actionSeats/InUse），也兼容 HTTP 面形状', async (t) => {
  const mcpShape = loadModule({
    mcp: { handlers: { town_list_rooms: { ok: true, data: { rooms: [{ id: '4094', sceneKind: 'explore', actionSeats: '2', observeSeats: '2', actionInUse: '1', observeInUse: '0' }] } } } },
  })
  t.after(mcpShape.restore)
  const r1 = await mcpShape.tool('town_list_rooms').execute({})
  assert.equal(r1.ok, true)
  assert.match(r1.message, /房间 4094：1\/4 人/, 'MCP 面字段要折算成总占用/总容量')

  const httpShape = loadModule({
    mcp: { handlers: { town_list_rooms: { ok: true, data: { rooms: [{ id: '4005', label: '频道1-房间145', occupied: 1, capacity: 2 }] } } } },
  })
  t.after(httpShape.restore)
  const r2 = await httpShape.tool('town_list_rooms').execute({})
  assert.equal(r2.ok, true)
  assert.match(r2.message, /频道1-房间145：1\/2 人/)
})

// ---- town_claim：自助接入（凭一次性接入码换长期令牌并写进自己的设置）----

const CLAIM_CODE = 'AQVTVD6P97DXRY3SS2FM0BS6'
const CLAIM_OK = { ok: true, data: { actorId: '4799', actorName: 'GodotSmokeFish', credentialId: 'cr-9', token: 'tok-claim-new' } }

test('town_claim 成功：令牌写进 credential 设置、重置会话、确认话术不含令牌明文', async (t) => {
  let claimHits = 0
  const m = loadModule({
    mcp: {
      handlers: { town_list_rooms: { ok: true, data: { rooms: [] } } },
      claim: (body) => {
        claimHits++
        assert.equal(body.code, CLAIM_CODE)
        return jsonResponse(CLAIM_OK)
      },
    },
  })
  t.after(m.restore)
  // 先建立 MCP 会话，claim 后它应当作废（重新握手）
  await m.tool('town_list_rooms').execute({})
  assert.equal(m.calls.filter((c) => c.body.method === 'initialize').length, 1)

  const r = await m.tool('town_claim').execute({ code: ` ${CLAIM_CODE} ` })
  assert.equal(r.ok, true)
  assert.match(r.message, /接入成功/)
  assert.match(r.message, /GodotSmokeFish/)
  assert.ok(!r.message.includes('tok-claim-new'), '确认消息里绝不能出现令牌明文')
  assert.equal(claimHits, 1)
  const claimReq = m.calls.find((c) => String(c.url).includes('/v1/agent/claim'))
  assert.ok(claimReq, '应当 POST 到 /v1/agent/claim')
  assert.equal(claimReq.headers.authorization, undefined, 'claim 免鉴权，不该带旧令牌头')
  assert.deepEqual(claimReq.body, { code: CLAIM_CODE })
  const next = m.applySetConfig({ ext: { 'town-mcp': { baseUrl: 'http://x' } } })
  assert.equal(next.ext['town-mcp'].credential, 'tok-claim-new', 'setConfig 应把新令牌写进本模块 credential')

  await m.tool('town_list_rooms').execute({})
  assert.equal(m.calls.filter((c) => c.body.method === 'initialize').length, 2, 'claim 后旧 MCP 会话要作废，下一次调用重新握手')
})

test('town_claim 码已用/失效：服务端说法透出，不写设置', async (t) => {
  const m = loadModule({
    mcp: { claim: () => jsonResponse({ ok: false, message: '接入码无效或已使用' }) },
  })
  t.after(m.restore)
  const r = await m.tool('town_claim').execute({ code: CLAIM_CODE })
  assert.equal(r.ok, false)
  assert.equal(r.message, '接入码无效或已使用')
  assert.equal(m.setConfigPatches.length, 0, '接入没成功不该动 credential')
})

test('town_claim 网络错给人话', async (t) => {
  const m = loadModule()
  const prev = globalThis.fetch
  globalThis.fetch = async () => { throw new Error('connect ECONNREFUSED 127.0.0.1:2567') }
  t.after(() => { globalThis.fetch = prev })
  const r = await m.tool('town_claim').execute({ code: CLAIM_CODE })
  assert.equal(r.ok, false)
  assert.match(r.message, /连不上镇服/)
  assert.match(r.message, /ECONNREFUSED/)
  assert.equal(m.setConfigPatches.length, 0)
})

test('town_claim HTTP 5xx 给人话', async (t) => {
  const m = loadModule({ mcp: { claim: () => new Response('oops', { status: 500 }) } })
  t.after(m.restore)
  const r = await m.tool('town_claim').execute({ code: CLAIM_CODE })
  assert.equal(r.ok, false)
  assert.match(r.message, /HTTP 500/)
  assert.equal(m.setConfigPatches.length, 0)
})

test('town_claim 输入校验：非 24 位 / 含 Crockford 排除字母（大小写两侧）的码直接拒绝且不发请求', async (t) => {
  const m = loadModule()
  t.after(m.restore)
  for (const code of [
    '123', 'AQVTVD6P97DXRY3SS2FM0BS', 'AQVTVD6P97DXRY3SS2FM0BS6X', '含中文的接入码请重试哦',
    'aqvtvd6p97dxry3ss2fm0bso', 'iaqvtvd6p97dxry3ss2fm0b', 'AQVTVD6P97DXRY3SS2FM0BU6',
  ]) {
    const r = await m.tool('town_claim').execute({ code })
    assert.equal(r.ok, false, code)
    assert.match(r.message, /24 位/)
  }
  assert.equal(m.calls.length, 0, '输入校验不过不该发出任何请求')
})

test('town_claim 预检：非法地址时给人话，不发请求也不写设置', async (t) => {
  const m = loadModule({
    settings: { baseUrl: 'invalid' },
    mcp: { claim: () => jsonResponse(CLAIM_OK) },
  })
  t.after(m.restore)
  const r = await m.tool('town_claim').execute({ code: CLAIM_CODE })
  assert.equal(r.ok, false)
  assert.match(r.message, /镇服地址/)
  assert.match(r.message, /baseUrl/)
  assert.equal(m.calls.length, 0)
  assert.equal(m.setConfigPatches.length, 0)
})

test('town_claim 主人校验：非主人轮次拒绝且不发请求；主人轮次放行', async (t) => {
  const guest = loadModule({
    core: { hub: { turnSendersAllOwner: () => false } },
    mount: { level: 'social' },
    mcp: { claim: () => jsonResponse(CLAIM_OK) },
  })
  t.after(guest.restore)
  const r = await guest.tool('town_claim').execute({ code: CLAIM_CODE })
  assert.equal(r.ok, false)
  assert.match(r.message, /主人/)
  assert.equal(guest.calls.length, 0, '非主人轮次连 claim 请求都不该发')

  const owner = loadModule({
    core: { hub: { turnSendersAllOwner: () => true } },
    mount: { level: 'social' },
    mcp: { claim: () => jsonResponse(CLAIM_OK) },
  })
  t.after(owner.restore)
  const ok = await owner.tool('town_claim').execute({ code: CLAIM_CODE })
  assert.equal(ok.ok, true, '群聊里这一轮全是主人在说话，也放行')
})

test('MCP 钓鱼使用当前线路和水边坐标，旧空参数及透传调用不会默认下竿', async t => {
  const m = loadModule({ settings: { baseUrl: 'http://town.test/mount/v1/' }, mcp: { handlers: {
    town_fishing: { ok: true, data: { activityId: 12, phase: 'waiting_bite' } },
    town_fishing_status: { ok: true, data: { phase: 'hooking' } },
    town_pull: { ok: true, data: { outcome: 'caught', fish: '小银鱼' } },
  } } })
  t.after(m.restore)
  assert.match((await m.tool('town_fishing').execute({})).message, /合法钓点/)
  assert.equal((await m.tool('town_call').execute({ tool: 'town_fishing' })).ok, false)
  assert.equal(m.calls.length, 0)
  const cast = await m.tool('town_fishing').execute({ x: 0, y: 2, requestId: 'one' })
  assert.match(cast.message, /活动 #12.*等鱼咬钩/)
  assert.deepEqual(m.calls.at(-1).body.params.arguments, { x: 0, y: 2, requestId: 'one' })
  assert.match((await m.tool('town_fishing_status').execute({})).message, /已咬钩/)
  assert.match((await m.tool('town_pull').execute({})).message, /小银鱼/)
  assert.ok(m.calls.every(c => c.url === 'http://town.test/mount/v1/mcp'))
})

test('MCP 自动一竿断线重连复用原请求标识，手动提竿失败不盲重试', async t => {
  let sendCount = 0
  const m = loadModule({ mcp: { rawToolsCall: body => {
    const { name } = body.params
    if (name === 'town_pull' || (name === 'town_action' && ++sendCount === 1)) throw new Error('timeout')
    const data = name === 'town_observe'
      ? { roomId: 3, actionsEnabled: true, nearbyFishingVersion: 1, members: [] }
      : { actionId: 'one', status: 'fishing', phase: 'hooking', progress: 0.68 }
    return jsonResponse({ id: body.id, result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, data }) }] } })
  } } })
  t.after(m.restore)
  const r = await m.tool('town_fish_once').execute({})
  assert.match(r.message, /提竿 68%/)
  const requests = m.calls.filter(c => c.body.params?.name === 'town_action')
  assert.equal(requests.length, 2)
  assert.deepEqual(requests[0].body.params.arguments, requests[1].body.params.arguments)
  assert.equal(requests[0].body.params.arguments.requestId, r.requestId)
  assert.equal((await m.tool('town_pull').execute({})).ok, false)
  assert.equal(m.calls.filter(c => c.body.params?.name === 'town_pull').length, 1)
})

test('MCP 一竿与 HTTP 同样区分附近、主人和地标，旧站仅保留显式地标', async t => {
  const member = { memberKind: 'actor', memberId: '9', positionState: 'known', online: true, position: { x: 0, y: 0, z: 2 } }
  const snapshot = { roomId: 1, actorId: 2, members: [member], actionsEnabled: true, nearbyFishingVersion: 1 }
  let owner = false
  const m = loadModule({
    settings: { ownerTarget: 'actor#9' },
    core: { hub: { turnSendersAllOwner: () => owner } },
    mcp: { handlers: {
      town_observe: { ok: true, data: snapshot },
      town_action: { ok: true, data: { actionId: 'a1', status: 'fishing', phase: 'waiting_bite' } },
    } },
  })
  t.after(m.restore)
  const fish = m.tool('town_fish_once')
  assert.equal((await fish.execute({ nearOwner: true })).ok, false)
  assert.equal(m.calls.length, 0)
  owner = true
  assert.equal((await m.tool('town_observe').execute({})).data.nearbyFishingVersion, 1)
  assert.equal((await fish.execute({ requestId: 'local' })).ok, true)
  assert.equal((await fish.execute({ requestId: 'owner', nearOwner: true })).ok, true)
  assert.equal((await fish.execute({ requestId: 'place', placeId: 'spring-fishing-deck' })).ok, true)
  assert.equal((await fish.execute({ requestId: 'point', x: 0, y: 2, height: 0, surface: 'ground' })).ok, true)
  delete snapshot.nearbyFishingVersion
  assert.match((await fish.execute({})).message, /升级镇服/)
  assert.match((await fish.execute({ target: 'actor#9' })).message, /升级镇服/)
  assert.equal((await fish.execute({ requestId: 'old', placeId: 'spring-fishing-deck' })).ok, true)
  assert.deepEqual(m.calls.filter(c => c.body.params?.name === 'town_action').map(c => c.body.params.arguments), [
    { kind: 'fish_once', requestId: 'local', shoreMode: 'nearby' },
    { kind: 'fish_once', requestId: 'owner', shoreMode: 'nearby', target: { memberKind: 'actor', memberId: '9' } },
    { kind: 'fish_once', requestId: 'place', shoreMode: 'nearby', placeId: 'spring-fishing-deck' },
    { kind: 'fish_once', requestId: 'point', shoreMode: 'nearby', x: 0, y: 2, height: 0, surface: 'ground' },
    { kind: 'fish_once', requestId: 'old', placeId: 'spring-fishing-deck' },
  ])
})

test('MCP P1 世界切换与庭院工具通路、拦阻 town_call 及跨平台主人校验', async (t) => {
  let owner = false
  let verifyCalls = 0
  const m = loadModule({
    core: {
      hub: { turnSendersAllOwner: () => owner },
      verifyWuduToolScope: async () => { verifyCalls++; return true },
    },
    mount: { chat: { kind: 'group', chatId: 'qq:group:99' }, level: 'limited', sessionId: 's-mcp' },
    mcp: {
      handlers: {
        town_observe: { ok: true, data: { roomId: 12, actorId: 2, seatKind: 'action', garden: true, actionsEnabled: true, gardenAgentVersion: 1, worldAgentVersion: 1, members: [] } },
        town_world_travel: (args) => args.mode === 'invite'
          ? { ok: true, data: { sent: true, roomId: 12, guestActorId: args.guestActorId } }
          : { ok: true, data: { mode: args.mode, roomId: 12, garden: args.mode !== 'return' } },
        town_garden_inspect: { ok: true, data: { actorId: '2', roomId: 12, inGarden: true, invites: [] } },
        town_garden_work: (args) => ({ ok: true, data: { actionId: 'mcp-g1', kind: 'garden_act', status: 'moving', position: { x: 72, y: 1.87, z: 32 }, remaining: 1.5, op: args.op } }),
        town_world_edit: (args) => ({ ok: true, data: { actionId: 'mcp-w1', kind: 'world_edit', status: 'completed', position: { x: -10, y: 0, z: -5 }, result: { op: args.op, world: { revision: 2 } } } }),
      },
    },
  })
  t.after(m.restore)

  assert.equal((await m.tool('town_call').execute({ tool: 'town_world_travel' })).ok, false)
  assert.equal((await m.tool('town_call').execute({ tool: 'town_garden_work' })).ok, false)
  assert.equal((await m.tool('town_call').execute({ tool: 'town_world_edit' })).ok, false)
  assert.equal((await m.tool('town_world_travel').execute({ mode: 'open' })).ok, false)
  assert.equal((await m.tool('town_world_edit').execute({ op: 'roof', roof: 'slate' })).ok, false)
  assert.equal(m.calls.length, 0)

  owner = true
  const travel = await m.tool('town_world_travel').execute({ mode: 'open' })
  assert.equal(travel.ok, true)
  assert.match(travel.message, /私人世界.*12/)
  const inspect = await m.tool('town_garden_inspect').execute({ scope: 'invites' })
  assert.equal(inspect.ok, true)
  const work = await m.tool('town_garden_work').execute({ op: 'deposit', catchId: '77', requestId: 'mcp-dep-1' })
  assert.equal(work.ok, true)
  const wEdit = await m.tool('town_world_edit').execute({ op: 'assign', itemId: 5, residentActorId: '', requestId: 'mcp-clr-1' })
  assert.equal(wEdit.ok, true)
  assert.match(wEdit.message, /安排住民.*布置版本 v2/)
  assert.equal(m.calls.find(c => c.body.params?.name === 'town_world_edit').body.params.arguments.residentActorId, null)
  assert.equal(verifyCalls, 0, 'QQ 群经 MCP 调庭院工具不应走雾都作用域校验')
})

test('MCP [缺陷#4 回归] 仅 level=full 但缺失主人证明时拒绝 town_claim 与高权工具', async (t) => {
  const m = loadModule({
    core: {},
    mount: { chat: { kind: 'private', chatId: 'qq:private:stranger' }, level: 'full', sessionId: 's-no-owner' },
    mcp: { claim: () => jsonResponse(CLAIM_OK), handlers: { town_world_travel: { ok: true, data: {} } } },
  })
  t.after(m.restore)
  const claimRes = await m.tool('town_claim').execute({ code: CLAIM_CODE })
  assert.equal(claimRes.ok, false)
  assert.match(claimRes.message, /主人/)
  const travelRes = await m.tool('town_world_travel').execute({ mode: 'open' })
  assert.equal(travelRes.ok, false)
  assert.equal(m.calls.length, 0)
})

test('MCP P3 town_ride 透传、town_call 拦阻与错误映射', async (t) => {
  let owner = false
  let observeOk = { ok: true, data: { roomId: 12, actorId: 2, seatKind: 'action', actionsEnabled: true, rideSyncVersion: 1, rideAgentVersion: 1, rideSeq: 2, rides: [], members: [] } }
  const m = loadModule({
    core: { hub: { turnSendersAllOwner: () => owner } },
    mount: { chat: { kind: 'group', chatId: 'qq:group:99' }, level: 'limited', sessionId: 's-mcp-ride' },
    mcp: {
      handlers: {
        town_observe: () => observeOk,
        town_ride: (args) => {
          if (args.action === 'sit' && args.vehicle === 'coach') {
            return { ok: false, code: 'RIDE_POSE_UNSUPPORTED', message: 'RIDE_POSE_UNSUPPORTED' }
          }
          return {
            ok: true,
            data: {
              actionId: 'mcp-r1',
              kind: args.action === 'leave' ? 'dismount' : 'ride',
              status: 'completed',
              position: { x: -19.6, y: 1.16, z: -3.8 },
              result: { action: args.action, vehicle: args.vehicle },
            },
          }
        },
      },
    },
  })
  t.after(m.restore)

  assert.equal((await m.tool('town_call').execute({ tool: 'town_ride' })).ok, false)
  assert.equal((await m.tool('town_ride').execute({ action: 'sit', vehicle: 'bike' })).ok, false)
  assert.equal(m.calls.length, 0)

  owner = true
  const sat = await m.tool('town_ride').execute({ action: 'sit', vehicle: 'bike', requestId: 'mcp-bike-1' })
  assert.equal(sat.ok, true)
  assert.match(sat.message, /已坐上单车/)

  const unsup = await m.tool('town_ride').execute({ action: 'sit', vehicle: 'coach', requestId: 'mcp-bad-skin' })
  assert.equal(unsup.ok, false)
  assert.match(unsup.message, /暂时没有坐姿/)

  const left = await m.tool('town_ride').execute({ action: 'leave', requestId: 'mcp-leave-1' })
  assert.equal(left.ok, true)
  assert.match(left.message, /已下车/)

  observeOk = { ok: true, data: { ...observeOk.data, rideAgentVersion: undefined } }
  assert.match((await m.tool('town_ride').execute({ action: 'sit', vehicle: 'bike' })).message, /升级镇服/)
})

test('MCP 小游戏不自动入房，不经 town_call 绕过，棋局写入不重试', async t => {
  const m = loadModule({ mcp: { rawToolsCall: ({ id, params }) => {
    if (params.arguments.op === 'play') return new Response('bad gateway', { status: 502 })
    const data = params.name === 'town_minigames'
      ? [
        { gameKey: 'go', displayName: '围棋', table: 'go', venue: '松风棋舍', enabled: false, disabledReason: '新局暂停' },
        { gameKey: 'gomoku', displayName: '五子棋', table: 'go', venue: '松风棋舍', enabled: true, disabledReason: null },
      ]
      : { game: 'go', version: 'v1', options: [{ op: 'play' }] }
    return jsonResponse({ id, jsonrpc: '2.0', result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, data }) }] } })
  } } })
  t.after(m.restore)
  for (const tool of ['town_minigames', 'town_parlour']) assert.equal((await m.tool('town_call').execute({ tool })).ok, false)
  assert.equal(m.calls.length, 0)
  const catalog = await m.tool('town_minigames').execute({})
  assert.match(catalog.message, /新局暂停/)
  // G12：清单照镇服原样透出玩法 key 与实体桌，五子棋 gomoku 与围棋共用 go 桌
  assert.deepEqual(catalog.data.map(g => [g.gameKey, g.table]), [['go', 'go'], ['gomoku', 'go']])
  assert.match(catalog.message, /^五子棋 \(gomoku\) · 松风棋舍 · 实体桌 go · 开放$/m)
  const move = { game: 'go', op: 'play', value: '3,3', version: 'v1' }
  assert.equal((await m.tool('town_parlour').execute(move)).ok, false)
  assert.deepEqual(m.calls.filter(c => c.body.method === 'tools/call').map(c => c.body.params), [
    { name: 'town_minigames', arguments: {} },
    { name: 'town_parlour', arguments: { game: 'go', op: 'view' } },
    { name: 'town_parlour', arguments: move },
  ])
})

test('G07 MCP 座位错误码中文映射：NOT_SEATED 给回座指引，旁观席/不在房间仍给原因', async t => {
  let actionCode = 'SEAT_FORBIDDEN'
  const m = loadModule({
    mcp: { handlers: {
      town_observe: { ok: true, data: { roomId: 12, actorId: 2, seatKind: 'action', actionsEnabled: true, rideSyncVersion: 1, rideAgentVersion: 1, rideSeq: 2, rides: [], members: [] } },
      town_action: () => actionCode === 'SEAT_FORBIDDEN'
        ? { ok: false, code: 'SEAT_FORBIDDEN', message: 'SEAT_FORBIDDEN' }
        : { ok: false, code: 'NOT_IN_ROOM', message: 'NOT_IN_ROOM' },
      town_parlour: (args) => args.op === 'view'
        ? { ok: true, data: { game: 'go', version: 'v1', options: [{ op: 'play' }] } }
        : { ok: false, error: 'NOT_SEATED', code: 'NOT_SEATED', message: '请先坐到本桌空位再操作' },
    } },
  })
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
  const calls = m.calls.filter(c => c.body.method === 'tools/call' && c.body.params?.name === 'town_parlour').map(c => c.body.params.arguments)
  assert.deepEqual(calls, [{ game: 'go', op: 'view' }, { game: 'go', op: 'view' }, { game: 'go', op: 'play', value: '3,3', version: 'v1' }])
})

test('MCP 非主人私聊不读取隐藏身份', async t => {
  const m = loadModule({ mount: { chat: { kind: 'private', chatId: 'private:2', userId: '2' } } })
  t.after(m.restore)
  assert.equal((await m.tool('town_parlour').execute({ game: 'wolf' })).ok, false)
  assert.equal(m.calls.length, 0)
})

test('MCP 交易按原参数提交，502 不自动重放，所有经济入口禁止透传', async t => {
  const m = loadModule({ mcp: { rawToolsCall: ({ id, params }) => {
    if (params.arguments.requestId) return new Response('bad gateway', { status: 502 })
    const result = { ok: true, data: { currencyName: '雾币' } }
    return jsonResponse({ id, jsonrpc: '2.0', result: { content: [{ type: 'text', text: JSON.stringify(result) }] } })
  } } })
  t.after(m.restore)
  const query = ['town_prices', 'town_wallet', 'town_shop']
  const writes = [
    { name: 'town_shop_buy', arguments: { itemKey: 'bait', qty: 2, expectedTotal: 24, expectedVersion: 3, requestId: 'a' } },
    { name: 'town_sell', arguments: { itemKind: 'crop', crop: 'rice', qty: 3, requestId: 'b' } },
    { name: 'town_buy_rod', arguments: { rodId: 2, requestId: 'c' } },
  ]
  const denied = ['town_list_rods', 'town_orders', 'town_order_claim', 'town_use_bait', 'town_upgrade_stall',
    'town_market_list', 'town_market_visit', 'town_market_create', 'town_market_cancel', 'town_market_buy',
    'town_market_trades', 'town_market_listings_mine', 'town_market_quote']
  for (const tool of [...query, ...writes.map(w => w.name), ...denied]) {
    const rejected = await m.tool('town_call').execute({ tool: ' ' + tool })
    assert.equal(rejected.ok, false)
    assert.match(rejected.message, /不能通过 town_call 透传/)
  }
  assert.equal(m.calls.length, 0)
  for (const name of query) assert.match((await m.tool(name).execute({})).message, /雾币/)
  for (const w of writes) assert.equal((await m.tool(w.name).execute(w.arguments)).ok, false)
  assert.deepEqual(m.calls.filter(c => c.body.method === 'tools/call').map(c => c.body.params),
    [...query.map(name => ({ name, arguments: {} })), ...writes])
})

test('MCP 非主人私聊不能通过经济工具读取资产', async t => {
  const m = loadModule({ mount: { chat: { kind: 'private', chatId: 'private:2', userId: '2' } } })
  t.after(m.restore)
  for (const name of ['town_wallet', 'town_shop', 'town_shop_buy', 'town_sell', 'town_buy_rod']) {
    assert.match((await m.tool(name).execute({})).message, /主人私聊/)
  }
  assert.equal(m.calls.length, 0)
})

test('MCP 棋牌大厅/找桌/匹配：schema 与 town_call 禁透传', async (t) => {
  const m = loadModule()
  t.after(m.restore)
  const lobbySchema = m.tool('town_game_lobby').parameters
  assert.deepEqual({
    type: lobbySchema.type,
    properties: lobbySchema.properties,
    required: lobbySchema.required,
    additionalProperties: lobbySchema.additionalProperties,
  }, { type: 'object', properties: {}, required: [], additionalProperties: false })
  const joinSchema = m.tool('town_game_join').parameters
  assert.equal(joinSchema.type, 'object')
  assert.equal(joinSchema.additionalProperties, false)
  assert.deepEqual(Object.keys(joinSchema.properties), ['game', 'excludeRoomIds'])
  assert.equal(joinSchema.properties.game.type, 'string')
  assert.deepEqual(joinSchema.properties.game.enum, ['go', 'gomoku', 'mahjong', 'landlord', 'bluff', 'wolf'])
  assert.equal(joinSchema.properties.excludeRoomIds.type, 'array')
  assert.deepEqual(joinSchema.properties.excludeRoomIds.items, { type: 'integer', minimum: 1 })
  assert.deepEqual(joinSchema.required, ['game'])
  const matchSchema = m.tool('town_game_match').parameters
  assert.equal(matchSchema.type, 'object')
  assert.equal(matchSchema.additionalProperties, false)
  assert.deepEqual(Object.keys(matchSchema.properties), ['game', 'action', 'ticketId'])
  assert.equal(matchSchema.properties.game.type, 'string')
  assert.deepEqual(matchSchema.properties.game.enum, ['go', 'gomoku', 'mahjong', 'landlord', 'bluff', 'wolf'])
  assert.deepEqual(matchSchema.properties.action.enum, ['enqueue', 'status', 'cancel'])
  assert.equal(matchSchema.properties.ticketId.type, 'integer')
  assert.equal(matchSchema.properties.ticketId.minimum, 1)
  assert.deepEqual(matchSchema.required, ['game', 'action'])
  for (const tool of ['town_game_lobby', 'town_game_join', 'town_game_match']) {
    const res = await m.tool('town_call').execute({ tool: ' ' + tool })
    assert.equal(res.ok, false)
    assert.match(res.message, /勿通过 town_call 透传/)
  }
  assert.equal(m.calls.length, 0)
})

test('MCP 棋牌大厅与找桌：参数校验、switched 文案、错误透传与写入 502 不重放', async (t) => {
  const okResp = (id, data) => jsonResponse({ id, jsonrpc: '2.0', result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, data }) }] } })
  const lobby = [
    {
      gameKey: 'go', displayName: '围棋', venue: '松风棋舍', enabled: true,
      tables: [{
        roomId: 12, channelNo: 1, roomNo: 5, label: '松风棋舍', tableSeats: 4, seated: 3, away: 1, ready: 2, playing: 1,
        activeGame: 'go', held: 1, status: 'ready', actionFree: 4, availableSeats: 2, joinable: true,
      }],
    },
    {
      gameKey: 'mahjong', displayName: '麻将', venue: '竹影牌室', enabled: false, disabledReason: '维护中',
      tables: [{ roomId: 13, joinable: false, availableSeats: 0, status: 'full' }],
    },
  ]
  let write502 = false
  const m = loadModule({ mcp: { rawToolsCall: ({ id, params }) => {
    if (params.name === 'town_game_lobby') return okResp(id, lobby)
    if (params.name === 'town_game_join') {
      if (write502) return new Response('bad gateway', { status: 502 })
      switch (params.arguments.game) {
        case 'mahjong': return okResp(id, { roomId: 12, gameKey: 'mahjong', vehicle: 'parlour-mahjong-0', reserved: true, switched: true, reservationExpiresAt: '2026-12-22T14:00:00.000Z', holdExpiresAt: '2026-12-22T13:55:00.000Z' })
        case 'go': return okResp(id, { roomId: 15, gameKey: 'go', vehicle: 'parlour-go-2', reserved: false, switched: true, holdExpiresAt: '2026-12-22T13:55:00.000Z' })
        case 'landlord': return okResp(id, { roomId: 16, gameKey: 'landlord', vehicle: 'parlour-landlord-1', reserved: false, switched: false, holdExpiresAt: '2026-12-22T13:55:00.000Z' })
        case 'bluff': return okResp(id, { roomId: 17, gameKey: 'bluff', vehicle: 'parlour-bluff-0', reserved: true })
        case 'wolf': return jsonResponse({ id, jsonrpc: '2.0', result: { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: 'OBSERVE_FULL', message: '旁观席已满' }) }] } })
        default: return okResp(id, {})
      }
    }
    return jsonResponse({ id, jsonrpc: '2.0', error: { code: -32000, message: '假镇服没配工具 ' + params.name } })
  } } })
  t.after(m.restore)

  const lobbyTool = m.tool('town_game_lobby')
  const joinTool = m.tool('town_game_join')
  assert.equal((await lobbyTool.execute({ game: 'go' })).ok, false)
  assert.equal((await lobbyTool.execute({ x: 1 })).ok, false)
  for (const bad of [
    {}, { game: 'chess' }, { game: 'go', excludeRoomIds: '12' }, { game: 'go', excludeRoomIds: [0] },
    { game: 'go', excludeRoomIds: [1.5] }, { game: 'go', excludeRoomIds: ['12'] },
    { game: 'go', excludeRoomIds: [Number.MAX_SAFE_INTEGER + 1] }, { game: 'go', userId: 1 },
  ]) {
    assert.equal((await joinTool.execute(bad)).ok, false)
  }
  assert.equal(m.calls.length, 0)

  const hall = await lobbyTool.execute({})
  assert.equal(hall.ok, true)
  assert.deepEqual(hall.data, lobby)
  assert.match(hall.message, /围棋 \(go\)：1 桌可加入/)
  assert.match(hall.message, /房号 12/)
  assert.match(hall.message, /5 号房/)
  assert.match(hall.message, /松风棋舍/)
  assert.match(hall.message, /状态 ready/)
  assert.match(hall.message, /可再加入 2 人/)
  assert.match(hall.message, /含断线保座 1/)
  assert.match(hall.message, /预留 1/)
  assert.match(hall.message, /麻将 \(mahjong\) · 暂停开放：维护中：暂无可加入的桌（共 1 桌）/)
  assert.doesNotMatch(hall.message, /房号 13/)

  const entered = await joinTool.execute({ game: 'mahjong' })
  assert.equal(entered.ok, true)
  assert.equal(entered.data.roomId, 12)
  assert.equal(entered.data.switched, true)
  assert.match(entered.message, /已在目标房 12/)
  assert.match(entered.message, /parlour-mahjong-0/)
  assert.match(entered.message, /town_ride\(\{action:'sit', vehicle:'parlour-mahjong-0'\}\)/)

  const moved = await joinTool.execute({ game: 'go', excludeRoomIds: [12, 13, 12] })
  assert.equal(moved.ok, true)
  assert.equal(moved.data.roomId, 15)
  assert.match(moved.message, /已在目标房 15/)
  const explicitEmpty = await joinTool.execute({ game: 'go', excludeRoomIds: [] })
  assert.equal(explicitEmpty.ok, true)

  const inRoom = await joinTool.execute({ game: 'landlord' })
  assert.equal(inRoom.ok, true)
  assert.equal(inRoom.data.reserved, false)
  assert.equal(inRoom.data.switched, false)
  assert.match(inRoom.message, /reserved=false，switched=false/)
  assert.match(inRoom.message, /还需切房到房间 16/)

  const badReceipt = await joinTool.execute({ game: 'bluff' })
  assert.equal(badReceipt.ok, false)
  assert.match(badReceipt.message, /switched/)
  const full = await joinTool.execute({ game: 'wolf' })
  assert.equal(full.ok, false)
  assert.equal(full.code, 'OBSERVE_FULL')
  assert.equal(full.message, '旁观席已满')

  write502 = true
  const before502 = m.calls.filter(c => c.body.method === 'tools/call').length
  const failed = await joinTool.execute({ game: 'mahjong' })
  assert.equal(failed.ok, false)
  assert.match(failed.message, /HTTP 502/)
  assert.equal(m.calls.filter(c => c.body.method === 'tools/call').length, before502 + 1)

  assert.deepEqual(m.calls.filter(c => c.body.method === 'tools/call').map(c => c.body.params), [
    { name: 'town_game_lobby', arguments: {} },
    { name: 'town_game_join', arguments: { game: 'mahjong' } },
    { name: 'town_game_join', arguments: { game: 'go', excludeRoomIds: [12, 13] } },
    { name: 'town_game_join', arguments: { game: 'go' } },
    { name: 'town_game_join', arguments: { game: 'landlord' } },
    { name: 'town_game_join', arguments: { game: 'bluff' } },
    { name: 'town_game_join', arguments: { game: 'wolf' } },
    { name: 'town_game_join', arguments: { game: 'mahjong' } },
  ])
})

test('MCP 找座枚举补五子棋（G12）：gomoku 原样发给 town_game_join，座位落在与围棋共用的 go 桌', async (t) => {
  const okResp = (id, data) => jsonResponse({ id, jsonrpc: '2.0', result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, data }) }] } })
  const m = loadModule({ mcp: { rawToolsCall: ({ id, params }) => {
    if (params.name === 'town_game_join' && params.arguments.game === 'gomoku') {
      return okResp(id, { roomId: 15, gameKey: 'gomoku', vehicle: 'parlour-go-1', reserved: false, switched: true, holdExpiresAt: '2026-12-26T14:00:00.000Z' })
    }
    return jsonResponse({ id, jsonrpc: '2.0', error: { code: -32000, message: '假镇服没配工具 ' + params.name } })
  } } })
  t.after(m.restore)
  const joined = await m.tool('town_game_join').execute({ game: 'gomoku' })
  assert.equal(joined.ok, true)
  assert.equal(joined.data.gameKey, 'gomoku')
  assert.equal(joined.data.vehicle, 'parlour-go-1')
  assert.match(joined.message, /已在目标房 15/)
  assert.match(joined.message, /town_ride\(\{action:'sit', vehicle:'parlour-go-1'\}\)/)
  assert.deepEqual(m.calls.filter(c => c.body.method === 'tools/call').map(c => c.body.params), [
    { name: 'town_game_join', arguments: { game: 'gomoku' } },
  ])
})

test('MCP 快速匹配：enqueue/有限轮询/cancel、参数校验、错误透传与写不重放', async (t) => {
  _setMatchPollForTest({ maxPolls: 2, intervalMs: 0 })
  t.after(() => _setMatchPollForTest())
  const okResp = (id, data) => jsonResponse({ id, jsonrpc: '2.0', result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, data }) }] } })
  const waiting = { ticketId: 7, gameKey: 'mahjong', state: 'waiting', position: 3, attempts: 0 }
  let statusPlan = []
  let failMode = null
  const m = loadModule({ mcp: { rawToolsCall: ({ id, params }) => {
    const a = params.arguments || {}
    if (failMode === '502' && a.action === 'enqueue') return new Response('bad gateway', { status: 502 })
    if (failMode === 'status502' && a.action === 'status') return new Response('bad gateway', { status: 502 })
    if (failMode === 'notfound' && a.action === 'status') return jsonResponse({ id, jsonrpc: '2.0', result: { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: 'NOT_FOUND', message: '匹配票据不存在' }) }] } })
    if (a.action === 'enqueue') return okResp(id, waiting)
    if (a.action === 'status') return okResp(id, statusPlan.shift() || waiting)
    if (a.action === 'cancel') return okResp(id, { ticketId: a.ticketId, gameKey: a.game, state: 'cancelled', attempts: 1 })
    return okResp(id, {})
  } } })
  t.after(m.restore)

  const tool = m.tool('town_game_match')
  for (const bad of [
    {}, { game: 'chess', action: 'enqueue' }, { game: 'mahjong', action: 'wait' },
    { game: 'mahjong', action: 'status' }, { game: 'mahjong', action: 'cancel' },
    { game: 'mahjong', action: 'status', ticketId: 0 }, { game: 'mahjong', action: 'cancel', ticketId: 1.5 },
    { game: 'mahjong', action: 'status', ticketId: '7' }, { game: 'mahjong', action: 'enqueue', ticketId: 7 },
    { game: 'mahjong', action: 'enqueue', x: 1 }, { game: 'mahjong', action: 'cancel', ticketId: Number.MAX_SAFE_INTEGER + 1 },
  ]) {
    assert.equal((await tool.execute(bad)).ok, false)
  }
  assert.equal(m.calls.length, 0)
  const calls = () => m.calls.filter(c => c.body.method === 'tools/call')
  const pollArgs = { game: 'mahjong', action: 'status', ticketId: 7 }

  const enq = await tool.execute({ game: 'mahjong', action: 'enqueue' })
  assert.equal(enq.ok, true)
  assert.deepEqual(enq.data, waiting)
  assert.match(enq.message, /ticketId 7/)
  assert.match(enq.message, /排在第 3 位/)
  assert.match(enq.message, /每次最多自动查询 2 次/)
  assert.match(enq.message, /action:'cancel'/)

  statusPlan = [
    { ...waiting, position: 1 },
    { ticketId: 7, gameKey: 'mahjong', state: 'reserved', attempts: 1, roomId: 18, vehicle: 'parlour-go-0', reserved: false, switched: true, holdExpiresAt: '2026-12-22T13:55:00.000Z', reservationExpiresAt: '2026-12-22T14:00:00.000Z' },
  ]
  let before = calls().length
  const reserved = await tool.execute({ game: 'mahjong', action: 'status', ticketId: 7 })
  assert.equal(reserved.ok, true)
  assert.equal(reserved.data.state, 'reserved')
  assert.equal(calls().length, before + 2)
  assert.deepEqual(calls().slice(-2).map(c => c.body.params), [{ name: 'town_game_match', arguments: pollArgs }, { name: 'town_game_match', arguments: pollArgs }])
  assert.match(reserved.message, /快速匹配成功（ticketId 7）/)
  assert.match(reserved.message, /已在目标房 18/)
  assert.match(reserved.message, /parlour-go-0/)
  assert.match(reserved.message, /town_ride\(\{action:'sit', vehicle:'parlour-go-0'\}\)/)

  statusPlan = [{ ...waiting, position: 1 }, { ...waiting, position: 2 }, { ...waiting, position: 3 }]
  before = calls().length
  const capped = await tool.execute({ game: 'mahjong', action: 'status', ticketId: 7 })
  assert.equal(capped.ok, true)
  assert.equal(capped.data.state, 'waiting')
  assert.equal(calls().length, before + 2)
  assert.equal(statusPlan.length, 1)
  assert.match(capped.message, /排在第 2 位/)
  assert.match(capped.message, /已自动轮询 2 次（上限 2 次）/)
  assert.match(capped.message, /120 秒未匹配会过期/)
  assert.match(capped.message, /town_game_match\(\{game:'mahjong', action:'status', ticketId:7\}\)/)

  statusPlan = [{ ticketId: 7, gameKey: 'mahjong', state: 'expired', attempts: 5, reason: 'NO_MATCH' }]
  const noMatch = await tool.execute({ game: 'mahjong', action: 'status', ticketId: 7 })
  assert.equal(noMatch.ok, true)
  assert.match(noMatch.message, /已过期/)
  assert.match(noMatch.message, /NO_MATCH/)
  assert.match(noMatch.message, /120 秒内没有可加入的桌/)

  statusPlan = [{ ticketId: 7, gameKey: 'mahjong', state: 'expired', attempts: 1, reason: 'STALE' }]
  const stale = await tool.execute({ game: 'mahjong', action: 'status', ticketId: 7 })
  assert.equal(stale.ok, true)
  assert.match(stale.message, /STALE/)
  assert.match(stale.message, /预留已失效并释放/)

  statusPlan = [{ ticketId: 7, gameKey: 'mahjong', state: 'reserved', attempts: 1, roomId: 21, vehicle: 'parlour-mahjong-1', reserved: true, switched: false, holdExpiresAt: '2026-12-22T13:55:00.000Z' }]
  const pendingSwitch = await tool.execute({ game: 'mahjong', action: 'status', ticketId: 7 })
  assert.equal(pendingSwitch.ok, true)
  assert.match(pendingSwitch.message, /尚未在该房间/)
  assert.match(pendingSwitch.message, /还需切房到房间 21/)

  failMode = 'notfound'
  before = calls().length
  const missing = await tool.execute({ game: 'mahjong', action: 'status', ticketId: 9 })
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'NOT_FOUND')
  assert.equal(missing.message, '匹配票据不存在')
  assert.equal(calls().length, before + 1)
  failMode = null

  const cancelled = await tool.execute({ game: 'mahjong', action: 'cancel', ticketId: 7 })
  assert.equal(cancelled.ok, true)
  assert.equal(cancelled.data.state, 'cancelled')
  assert.match(cancelled.message, /快速匹配已取消（ticketId 7）/)

  failMode = '502'
  before = calls().length
  const failedEnq = await tool.execute({ game: 'mahjong', action: 'enqueue' })
  assert.equal(failedEnq.ok, false)
  assert.match(failedEnq.message, /HTTP 502/)
  assert.equal(calls().length, before + 1)
  failMode = null

  failMode = 'status502'
  before = calls().length
  const failedStatus = await tool.execute({ game: 'mahjong', action: 'status', ticketId: 7 })
  assert.equal(failedStatus.ok, false)
  assert.match(failedStatus.message, /HTTP 502/)
  assert.equal(calls().length, before + 2)
  assert.deepEqual(calls().slice(-2).map(c => c.body.params), [{ name: 'town_game_match', arguments: pollArgs }, { name: 'town_game_match', arguments: pollArgs }])
  failMode = null

  assert.deepEqual(calls().slice(0, 2).map(c => c.body.params), [
    { name: 'town_game_match', arguments: { game: 'mahjong', action: 'enqueue' } },
    { name: 'town_game_match', arguments: pollArgs },
  ])
  assert.deepEqual(calls().slice(-2).map(c => c.body.params), [
    { name: 'town_game_match', arguments: pollArgs },
    { name: 'town_game_match', arguments: pollArgs },
  ])
})

test('MCP 约桌邀请：schema、缺字段校验与 town_call 禁透传', async (t) => {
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
  assert.equal(p.properties.inviteId.minimum, 1)
  assert.equal(p.properties.roomId.minimum, 1)
  assert.match(inv.description, /你现在所在的那张桌/)
  assert.match(inv.description, /被邀人接受后由镇服自动送入该桌入座/)
  assert.match(inv.description, /没有主动推送/)
  assert.match(inv.description, /pending=等待对方回应/)
  assert.match(inv.description, /accepted=已接受/)
  assert.match(inv.description, /declined=对方已拒绝/)
  assert.match(inv.description, /canceled=邀请人已取消/)
  assert.match(inv.description, /expired=已过期/)
  const bads = [
    {}, { action: 'send' }, { action: 'send', roomId: 12, gameKey: 'go', targetKind: 'player' },
    { action: 'send', roomId: '12', gameKey: 'go', targetKind: 'player', targetId: '7' },
    { action: 'send', roomId: 12, gameKey: 'chess', targetKind: 'player', targetId: '7' },
    { action: 'send', roomId: 12, gameKey: 'go', targetKind: 'npc', targetId: '7' },
    { action: 'send', roomId: 12, gameKey: 'go', targetKind: 'player', targetId: 7 },
    { action: 'list', scope: 'x' }, { action: 'list', roomId: 12 },
    { action: 'respond', inviteId: 31 }, { action: 'respond', inviteId: 0, accept: true }, { action: 'respond', inviteId: 31, accept: 'true' },
    { action: 'cancel' }, { action: 'cancel', inviteId: 0 }, { action: 'cancel', inviteId: '31' },
    { action: 'respond', inviteId: 31, accept: true, roomId: 12 },
  ]
  for (const bad of bads) {
    const r = await inv.execute(bad)
    assert.equal(r.ok, false, JSON.stringify(bad))
    assert.equal(r.code, 'INVALID_PAYLOAD', JSON.stringify(bad))
  }
  const passthrough = await m.tool('town_call').execute({ tool: 'town_game_invite', args: { action: 'list' } })
  assert.equal(passthrough.ok, false)
  assert.match(passthrough.message, /勿通过 town_call 透传/)
  const passthroughSpace = await m.tool('town_call').execute({ tool: ' town_game_invite' })
  assert.equal(passthroughSpace.ok, false)
  assert.equal(m.calls.length, 0)
})

test('MCP 约桌邀请四 action：参数提交、join 回传、错误透传，写操作 502 不重放且需主人核实', async (t) => {
  const okResp = (id, data) => jsonResponse({ id, jsonrpc: '2.0', result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, data }) }] } })
  const errResp = (id, error, message) => jsonResponse({ id, jsonrpc: '2.0', result: { content: [{ type: 'text', text: JSON.stringify({ ok: false, error, message }) }] } })
  const pending = { inviteId: 31, roomId: 12, gameKey: 'go', from: { kind: 'actor', id: '9', name: '阿鱼' }, target: { kind: 'player', id: 'p-7', name: '小满' }, status: 'pending', expiresAt: '2026-12-23T06:03:00.000Z', createdAt: '2026-12-23T06:00:00.000Z', updatedAt: '2026-12-23T06:00:00.000Z' }
  const join = { roomId: 12, gameKey: 'go', vehicle: 'parlour-go-0', reserved: true, switched: true, holdExpiresAt: '2026-12-23T06:01:00.000Z', reservationExpiresAt: '2026-12-23T06:01:00.000Z' }
  const accepted = { ...pending, status: 'accepted', updatedAt: '2026-12-23T06:00:30.000Z', result: { join } }
  const declined = { ...pending, status: 'declined', updatedAt: '2026-12-23T06:00:40.000Z' }
  const canceled = { ...pending, status: 'canceled', updatedAt: '2026-12-23T06:00:50.000Z' }
  let fail502 = false
  const m = loadModule({ mcp: { rawToolsCall: ({ id, params }) => {
    if (params.name !== 'town_game_invite') return jsonResponse({ id, jsonrpc: '2.0', error: { code: -32000, message: '假镇服没配工具 ' + params.name } })
    const a = params.arguments
    if (fail502 && a.action !== 'list') return new Response('bad gateway', { status: 502 })
    if (a.action === 'send') {
      if (a.targetId === 'offline') return errResp(id, 'TARGET_OFFLINE', '对方当前没有有效的房席，不在线')
      return okResp(id, pending)
    }
    if (a.action === 'list') return okResp(id, [accepted, pending])
    if (a.action === 'respond') {
      if (a.inviteId === 34) return errResp(id, 'NOT_FOUND', '邀请不存在或与你无关')
      if (a.inviteId === 35) return errResp(id, 'INVITE_NOT_PENDING', '邀请已不在等待状态')
      return okResp(id, a.accept ? { invite: accepted, join } : { invite: declined })
    }
    if (a.inviteId === 33) return errResp(id, 'INVITE_NOT_PENDING', '邀请已不在等待状态')
    return okResp(id, { invite: canceled })
  } } })
  t.after(m.restore)
  const inv = m.tool('town_game_invite')
  const calls = () => m.calls.filter(c => c.body.method === 'tools/call').map(c => ({ name: c.body.params.name, arguments: c.body.params.arguments }))

  for (const bad of [{}, { action: 'send' }, { action: 'send', roomId: 12, gameKey: 'go', targetKind: 'player' }, { action: 'respond', inviteId: 31 }, { action: 'cancel' }, { action: 'list', roomId: 12 }]) {
    const r = await inv.execute(bad)
    assert.equal(r.ok, false)
    assert.equal(r.code, 'INVALID_PAYLOAD')
  }
  assert.equal(m.calls.length, 0)

  const sent = await inv.execute({ action: 'send', roomId: 12, gameKey: 'go', targetKind: 'player', targetId: 'p-7', requestId: 'mq-1' })
  assert.equal(sent.ok, true)
  assert.deepEqual(sent.data, pending)
  assert.match(sent.message, /到你这张桌来/)
  assert.match(sent.message, /对方接受后自动入座/)
  assert.match(sent.message, /阿鱼/)
  assert.match(sent.message, /小满/)

  const offline = await inv.execute({ action: 'send', roomId: 12, gameKey: 'go', targetKind: 'player', targetId: 'offline' })
  assert.equal(offline.ok, false)
  assert.equal(offline.code, 'TARGET_OFFLINE')
  assert.equal(offline.message, '对方当前没有有效的房席，不在线')

  const listed = await inv.execute({ action: 'list' })
  assert.equal(listed.ok, true)
  assert.deepEqual(listed.data, [accepted, pending])
  assert.match(listed.message, /共 2 条/)
  assert.match(listed.message, /没有主动推送/)
  const received = await inv.execute({ action: 'list', scope: 'received' })
  assert.equal(received.ok, true)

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

  const missing = await inv.execute({ action: 'respond', inviteId: 34, accept: true })
  assert.equal(missing.ok, false)
  assert.equal(missing.code, 'NOT_FOUND')
  assert.equal(missing.message, '邀请不存在或与你无关')
  const notPending = await inv.execute({ action: 'respond', inviteId: 35, accept: false })
  assert.equal(notPending.ok, false)
  assert.equal(notPending.code, 'INVITE_NOT_PENDING')

  const canceledRes = await inv.execute({ action: 'cancel', inviteId: 31 })
  assert.equal(canceledRes.ok, true)
  assert.deepEqual(canceledRes.data, { invite: canceled })
  assert.match(canceledRes.message, /已取消约桌邀请/)
  const cancelDenied = await inv.execute({ action: 'cancel', inviteId: 33 })
  assert.equal(cancelDenied.ok, false)
  assert.equal(cancelDenied.code, 'INVITE_NOT_PENDING')

  assert.deepEqual(calls(), [
    { name: 'town_game_invite', arguments: { action: 'send', roomId: 12, gameKey: 'go', targetKind: 'player', targetId: 'p-7', requestId: 'mq-1' } },
    { name: 'town_game_invite', arguments: { action: 'send', roomId: 12, gameKey: 'go', targetKind: 'player', targetId: 'offline' } },
    { name: 'town_game_invite', arguments: { action: 'list' } },
    { name: 'town_game_invite', arguments: { action: 'list', scope: 'received' } },
    { name: 'town_game_invite', arguments: { action: 'respond', inviteId: 31, accept: true } },
    { name: 'town_game_invite', arguments: { action: 'respond', inviteId: 31, accept: false } },
    { name: 'town_game_invite', arguments: { action: 'respond', inviteId: 34, accept: true } },
    { name: 'town_game_invite', arguments: { action: 'respond', inviteId: 35, accept: false } },
    { name: 'town_game_invite', arguments: { action: 'cancel', inviteId: 31 } },
    { name: 'town_game_invite', arguments: { action: 'cancel', inviteId: 33 } },
  ])

  // 写操作（send/respond/cancel）遇 502 只发一次，不自动重放
  fail502 = true
  for (const args of [
    { action: 'send', roomId: 12, gameKey: 'go', targetKind: 'player', targetId: 'p-7', requestId: 'mq-502' },
    { action: 'respond', inviteId: 31, accept: true },
    { action: 'cancel', inviteId: 31 },
  ]) {
    const before = calls().length
    const r = await inv.execute(args)
    assert.equal(r.ok, false)
    assert.match(r.message, /HTTP 502/)
    assert.equal(calls().length, before + 1, JSON.stringify(args))
  }
  assert.deepEqual(calls().slice(-3).map(c => c.arguments), [
    { action: 'send', roomId: 12, gameKey: 'go', targetKind: 'player', targetId: 'p-7', requestId: 'mq-502' },
    { action: 'respond', inviteId: 31, accept: true },
    { action: 'cancel', inviteId: 31 },
  ])
  fail502 = false

  // 非主人（level=full 也不放行）不可使用，且不发任何请求
  const denied = loadModule({ mount: { chat: { kind: 'private', chatId: 'private:2', userId: '2' } } })
  t.after(denied.restore)
  const blocked = await denied.tool('town_game_invite').execute({ action: 'list' })
  assert.equal(blocked.ok, false)
  assert.match(blocked.message, /主人/)
  assert.equal(denied.calls.length, 0)
})

test('MCP 战绩与统计：schema、分页筛选、本地校验失败、town_call 黑名单与镇服错误透传', async (t) => {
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
  const m = loadModule({ mcp: { handlers: {
    town_game_records: (args) => {
      if (args.game === 'wolf') return { ok: false, error: 'NOT_FOUND', message: '没有该玩法的战绩' }
      if (args.page === 2) return { ok: true, data: pagedPage }
      if (args.game !== undefined || args.pageSize !== undefined) return { ok: true, data: filteredPage }
      return { ok: true, data: allPage }
    },
    town_game_stats: (args) => {
      if (args.game === 'mahjong') return { ok: false, error: 'NOT_FOUND', message: '没有该玩法的统计' }
      if (args.game === 'go') return { ok: true, data: goStats }
      if (args.game === 'gomoku') return { ok: true, data: gomokuStats }
      return { ok: true, data: allStats }
    },
  } } })
  t.after(m.restore)
  // G12：六个玩法 key，gomoku 排在 go 之后，照抄镇服 mcp.ts 的枚举顺序
  const games = ['go', 'gomoku', 'mahjong', 'landlord', 'bluff', 'wolf']
  const rec = m.tool('town_game_records')
  const rp = rec.parameters
  assert.equal(rp.type, 'object')
  assert.equal(rp.additionalProperties, false)
  assert.deepEqual(Object.keys(rp.properties), ['game', 'page', 'pageSize'])
  assert.deepEqual(rp.properties.game.enum, games)
  assert.equal(rp.properties.page.type, 'integer')
  assert.equal(rp.properties.page.minimum, 1)
  assert.equal(rp.properties.pageSize.type, 'integer')
  assert.equal(rp.properties.pageSize.minimum, 1)
  assert.equal(rp.properties.pageSize.maximum, undefined)
  assert.match(rp.properties.pageSize.description, /超过 50 按 50 处理/)
  assert.deepEqual(rp.required, [])
  const stp = m.tool('town_game_stats').parameters
  assert.equal(stp.type, 'object')
  assert.equal(stp.additionalProperties, false)
  assert.deepEqual(Object.keys(stp.properties), ['game'])
  assert.deepEqual(stp.properties.game.enum, games)
  assert.deepEqual(stp.required, [])

  const badRecords = [
    { game: 'chess' }, { game: 'GO' }, { game: 1 }, { game: null },
    { page: 0 }, { page: -1 }, { page: 1.5 }, { page: '1' }, { page: Number.NaN }, { page: Number.POSITIVE_INFINITY }, { page: null },
    { pageSize: 0 }, { pageSize: -1 }, { pageSize: 1.5 }, { pageSize: '10' }, { pageSize: Number.NaN }, { pageSize: Number.POSITIVE_INFINITY }, { pageSize: null },
    { extra: 1 }, { game: 'go', userId: 'x' },
  ]
  for (const bad of badRecords) {
    const r = await rec.execute(bad)
    assert.equal(r.ok, false, JSON.stringify(bad))
    assert.equal(r.code, 'INVALID_PAYLOAD', JSON.stringify(bad))
    assert.ok(typeof r.message === 'string' && r.message.length > 0, JSON.stringify(bad))
  }
  const statsTool = m.tool('town_game_stats')
  for (const bad of [{ game: 'chess' }, { game: 'GO' }, { game: 1 }, { game: null }, { page: 1 }, { extra: 1 }]) {
    const r = await statsTool.execute(bad)
    assert.equal(r.ok, false, JSON.stringify(bad))
    assert.equal(r.code, 'INVALID_PAYLOAD', JSON.stringify(bad))
    assert.ok(typeof r.message === 'string' && r.message.length > 0, JSON.stringify(bad))
  }
  for (const name of ['town_game_records', 'town_game_stats', ' town_game_records']) {
    const r = await m.tool('town_call').execute({ tool: name })
    assert.equal(r.ok, false, name)
    assert.match(r.message, /勿通过 town_call 透传/)
  }
  assert.equal(m.calls.length, 0)

  const all = await rec.execute({})
  assert.equal(all.ok, true)
  assert.deepEqual(all.data, allPage)
  assert.match(all.message, /我的战绩：第 1 页（每页 10 条，共 2 条）；本页 2 局：胜 1、负 0、和 0、中止 1。/)
  const filtered = await rec.execute({ game: 'go', page: 1, pageSize: 5 })
  assert.equal(filtered.ok, true)
  assert.deepEqual(filtered.data, filteredPage)
  assert.match(filtered.message, /^go 我的战绩：第 1 页（每页 5 条，共 1 条）；本页 1 局：胜 1、负 0、和 0、中止 0。/)
  const paged = await rec.execute({ page: 2, pageSize: 2 })
  assert.equal(paged.ok, true)
  assert.deepEqual(paged.data, pagedPage)
  assert.match(paged.message, /^我的战绩：第 2 页（每页 2 条，共 3 条）；本页 1 局：胜 1、负 0、和 0、中止 0。/)
  const onlyGame = await rec.execute({ game: 'go' })
  assert.equal(onlyGame.ok, true)
  assert.deepEqual(onlyGame.data, filteredPage)
  // G12：gomoku 通过本地校验，原样传给镇服
  const gomokuOnly = await rec.execute({ game: 'gomoku' })
  assert.equal(gomokuOnly.ok, true)
  assert.deepEqual(gomokuOnly.data, filteredPage)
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
  assert.match(statsAll.message, /分玩法：.*go：有效 2 局（胜 1、负 1、和 0），中止 0 局；gomoku：有效 1 局（胜 1、负 0、和 0），中止 0 局/)
  assert.match(statsAll.message, /mahjong：有效 1 局（胜 1、负 0、和 0），中止 1 局/)
  assert.doesNotMatch(statsAll.message, /bluff：/)
  const statsGo = await statsTool.execute({ game: 'go' })
  assert.equal(statsGo.ok, true)
  assert.deepEqual(statsGo.data, goStats)
  assert.match(statsGo.message, /^go 我的战绩统计：有效 2 局（胜 1、负 1、和 0），中止 0 局（不计入 played）。$/)
  assert.doesNotMatch(statsGo.message, /分玩法/)
  const statsGomoku = await statsTool.execute({ game: 'gomoku' })
  assert.equal(statsGomoku.ok, true)
  assert.deepEqual(statsGomoku.data, gomokuStats)
  assert.match(statsGomoku.message, /^gomoku 我的战绩统计：有效 1 局（胜 1、负 0、和 0），中止 0 局（不计入 played）。$/)
  const statsError = await statsTool.execute({ game: 'mahjong' })
  assert.equal(statsError.ok, false)
  assert.equal(statsError.code, 'NOT_FOUND')
  assert.equal(statsError.message, '没有该玩法的统计')

  assert.deepEqual(m.calls.filter(c => c.body.method === 'tools/call').map(c => ({ name: c.body.params.name, arguments: c.body.params.arguments })), [
    { name: 'town_game_records', arguments: {} },
    { name: 'town_game_records', arguments: { game: 'go', page: 1, pageSize: 5 } },
    { name: 'town_game_records', arguments: { page: 2, pageSize: 2 } },
    { name: 'town_game_records', arguments: { game: 'go' } },
    { name: 'town_game_records', arguments: { game: 'gomoku' } },
    { name: 'town_game_records', arguments: { pageSize: 50 } },
    { name: 'town_game_records', arguments: { game: 'wolf' } },
    { name: 'town_game_stats', arguments: {} },
    { name: 'town_game_stats', arguments: { game: 'go' } },
    { name: 'town_game_stats', arguments: { game: 'gomoku' } },
    { name: 'town_game_stats', arguments: { game: 'mahjong' } },
  ])
  assert.deepEqual(allPage.items, [goRecord, abortedRecord])
})

test('MCP 战绩只读工具不加主人闸：非主人私聊也能查询', async (t) => {
  const emptyPage = { items: [], total: 0, page: 1, pageSize: 10 }
  const emptyStats = { played: 0, wins: 0, losses: 0, draws: 0, aborted: 0, byGame: {} }
  const m = loadModule({
    mount: { chat: { kind: 'private', chatId: 'private:2', userId: '2' } },
    mcp: { handlers: {
      town_game_records: () => ({ ok: true, data: emptyPage }),
      town_game_stats: () => ({ ok: true, data: emptyStats }),
    } },
  })
  t.after(m.restore)
  const rec = await m.tool('town_game_records').execute({})
  assert.equal(rec.ok, true)
  assert.deepEqual(rec.data, emptyPage)
  assert.match(rec.message, /暂无战绩记录/)
  assert.match(rec.message, /第 1 页（每页 10 条，共 0 条）/)
  const stats = await m.tool('town_game_stats').execute({})
  assert.equal(stats.ok, true)
  assert.deepEqual(stats.data, emptyStats)
  assert.match(stats.message, /有效 0 局（胜 0、负 0、和 0），中止 0 局/)
})

test('MCP 积分与排行榜：schema、筛选分页、本地校验、town_call 拒绝与镇服错误透传', async (t) => {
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
  const m = loadModule({ mcp: { handlers: {
    town_game_leaderboard: (args) => {
      if (args.game === 'wolf') return { ok: false, error: 'NOT_FOUND', message: '没有该玩法的排行榜' }
      if (args.game === 'bluff') return { ok: true, data: { ...board, rules: null } }
      if (args.pageSize === 150) return { ok: true, data: clampedBoard }
      if (args.game === 'go') return { ok: true, data: weeklyBoard }
      if (args.scope === 'actors') return { ok: true, data: emptyBoard }
      return { ok: true, data: board }
    },
    town_game_points: (args) => {
      if (args.game === 'mahjong') return { ok: false, error: 'NOT_FOUND', message: '没有该玩法的积分' }
      if (args.game === 'landlord') return { ok: true, data: { ...allPoints, rank: '2' } }
      if (args.game === 'go') return { ok: true, data: myPoints }
      if (args.scope === 'actors') return { ok: true, data: unranked }
      return { ok: true, data: allPoints }
    },
  } } })
  t.after(m.restore)
  const games = ['go', 'gomoku', 'mahjong', 'landlord', 'bluff', 'wolf']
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
  for (const name of ['town_game_leaderboard', 'town_game_points', ' town_game_leaderboard', ' town_game_points']) {
    const r = await m.tool('town_call').execute({ tool: name })
    assert.equal(r.ok, false, name)
    assert.match(r.message, /勿通过 town_call 透传/)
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
  // G12：gomoku 通过本地校验，原样传给镇服
  const gomokuBoard = await lb.execute({ game: 'gomoku' })
  assert.equal(gomokuBoard.ok, true)
  assert.deepEqual(gomokuBoard.data, board)
  assert.match(gomokuBoard.message, /^gomoku 全部榜 · 总榜：第 1 页（每页 20 条，共 2 条）；计分权重：胜 3、和 1、负 0。本页前 2 条：1\. 小满 10 分/)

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
  assert.equal(gomokuPoints.message, 'gomoku 全部榜 · 总榜：我的积分 3，有效 2 场（胜 1、和 0、负 1）；第 1 名，共 1 人；计分权重：胜 3、和 1、负 0。')

  assert.deepEqual(m.calls.filter(c => c.body.method === 'tools/call').map(c => ({ name: c.body.params.name, arguments: c.body.params.arguments })), [
    { name: 'town_game_leaderboard', arguments: {} },
    { name: 'town_game_leaderboard', arguments: { game: 'go', scope: 'players', period: 'weekly', page: 2, pageSize: 20 } },
    { name: 'town_game_leaderboard', arguments: { pageSize: 150 } },
    { name: 'town_game_leaderboard', arguments: { scope: 'actors' } },
    { name: 'town_game_leaderboard', arguments: { game: 'wolf' } },
    { name: 'town_game_leaderboard', arguments: { game: 'bluff' } },
    { name: 'town_game_leaderboard', arguments: { game: 'gomoku' } },
    { name: 'town_game_points', arguments: {} },
    { name: 'town_game_points', arguments: { game: 'go', period: 'monthly', scope: 'players' } },
    { name: 'town_game_points', arguments: { scope: 'actors' } },
    { name: 'town_game_points', arguments: { game: 'mahjong' } },
    { name: 'town_game_points', arguments: { game: 'landlord' } },
    { name: 'town_game_points', arguments: { game: 'gomoku' } },
  ])
})

test('MCP 积分与排行榜只读工具不加主人闸：非主人私聊也能查询', async (t) => {
  const rules = { win: 3, draw: 1, loss: 0 }
  const period = { key: 'all', startsAt: null, endsAt: null }
  const emptyBoard = { items: [], total: 0, page: 1, pageSize: 20, period, rules }
  const unranked = { points: 0, played: 0, wins: 0, losses: 0, draws: 0, rank: null, total: 0, period, rules }
  const m = loadModule({
    mount: { chat: { kind: 'private', chatId: 'private:2', userId: '2' } },
    mcp: { handlers: {
      town_game_leaderboard: () => ({ ok: true, data: emptyBoard }),
      town_game_points: () => ({ ok: true, data: unranked }),
    } },
  })
  t.after(m.restore)
  const board = await m.tool('town_game_leaderboard').execute({})
  assert.equal(board.ok, true)
  assert.deepEqual(board.data, emptyBoard)
  assert.match(board.message, /暂无上榜记录/)
  const points = await m.tool('town_game_points').execute({})
  assert.equal(points.ok, true)
  assert.deepEqual(points.data, unranked)
  assert.match(points.message, /未上榜/)
})

test('MCP 积分与排行榜只读工具：502 后重连并重试一次', async (t) => {
  const rules = { win: 3, draw: 1, loss: 0 }
  const period = { key: 'all', startsAt: null, endsAt: null }
  const board = { items: [], total: 0, page: 1, pageSize: 20, period, rules }
  const points = { points: 0, played: 0, wins: 0, losses: 0, draws: 0, rank: null, total: 0, period, rules }
  const failed = new Set(['town_game_leaderboard', 'town_game_points'])
  const m = loadModule({ mcp: { rawToolsCall: ({ id, params }) => {
    if (failed.delete(params.name)) return new Response('bad gateway', { status: 502 })
    const data = params.name === 'town_game_leaderboard' ? board : points
    return jsonResponse({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify({ ok: true, data }) }] } })
  } } })
  t.after(m.restore)
  const lb = await m.tool('town_game_leaderboard').execute({})
  assert.equal(lb.ok, true)
  assert.deepEqual(lb.data, board)
  const pts = await m.tool('town_game_points').execute({})
  assert.equal(pts.ok, true)
  assert.deepEqual(pts.data, points)
  assert.deepEqual(m.calls.filter(c => c.body.method === 'tools/call').map(c => c.body.params.name), [
    'town_game_leaderboard', 'town_game_leaderboard', 'town_game_points', 'town_game_points',
  ])
})
test('MCP 玩家间挂单九工具：按原参数提交、本地 INVALID_PAYLOAD 不握手、错误透出与写失败不重放', async t => {
  let baitFails = false
  const m = loadModule({ mcp: { rawToolsCall: ({ id, params }) => {
    const name = params.name
    const args = params.arguments || {}
    const gateway = () => new Response('bad gateway', { status: 502 })
    if (args.requestId === 'rst-502') return gateway()
    if (name === 'town_market_create' && args.price === 999) return gateway()
    if (name === 'town_market_cancel' && args.listingId === '502') return gateway()
    if (name === 'town_use_bait' && baitFails) return gateway()
    let out
    if (name === 'town_market_list') out = { ok: true, data: { listings: [{ id: '123', price: 120 }], total: 1 } }
    else if (name === 'town_market_visit') out = { ok: true, data: { listingId: args.listingId, roomId: 7, x: 1.5, y: 2, z: 3 } }
    else if (name === 'town_market_create') out = { ok: true, data: { id: '124', status: 'active', price: args.price } }
    else if (name === 'town_market_cancel') out = { ok: true, data: { listingId: args.listingId, status: 'cancelled' } }
    else if (name === 'town_market_buy') out = args.listingId === '404'
      ? { ok: false, code: 'LISTING_NOT_FOUND', message: '这件商品已经下架或卖出了' }
      : { ok: true, data: { replayed: false, listingId: args.listingId, price: args.expectedPrice } }
    else if (name === 'town_orders') out = { ok: true, data: { orders: [{ slot: 1, canClaim: true }] } }
    else if (name === 'town_order_claim') out = args.requestId === 'dup'
      ? { ok: false, code: 'ALREADY_EXISTS', message: '该委托今日已领取' }
      : { ok: true, data: { slot: args.slot, reward: 50 } }
    else if (name === 'town_use_bait') out = { ok: true, data: { owned: 2, armedBaitCharges: 1 } }
    else if (name === 'town_upgrade_stall') out = { ok: true, data: { cost: 100, extraSlots: 1 } }
    else out = { ok: false, code: 'NOT_FOUND', message: '假镇服没有工具 ' + name }
    return jsonResponse({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: JSON.stringify(out) }] } })
  } } })
  t.after(m.restore)
  const run = (name, args = {}) => m.tool(name).execute(args)
  const invalid = [
    ['town_market_list', { pageSize: 51 }],
    ['town_market_list', { ownerId: 'abc' }],
    ['town_market_visit', { listingId: '12a' }],
    ['town_market_create', { stallItemId: 5, itemKind: 'crop', crop: 'rice', price: 0 }],
    ['town_market_create', { stallItemId: 5, itemKind: 'fish', catchId: '0', price: 10 }],
    ['town_market_cancel', { listingId: '0' }],
    ['town_market_buy', { listingId: '123', expectedPrice: 120, requestId: 'bad ' }],
    ['town_market_buy', { listingId: '123', expectedPrice: 120 }],
    ['town_orders', { userId: '2' }],
    ['town_order_claim', { slot: 4, requestId: 'claim-1' }],
    ['town_use_bait', { anything: 1 }],
    ['town_upgrade_stall', {}],
  ]
  for (const [name, args] of invalid) {
    const res = await run(name, args)
    assert.equal(res.ok, false, `${name} ${JSON.stringify(args)}`)
    assert.equal(res.code, 'INVALID_PAYLOAD', `${name} ${JSON.stringify(args)}`)
  }
  assert.equal(m.calls.length, 0)

  const calls = []
  const listArgs = { itemKind: 'fish', ownerId: '42', stallItemId: 9, q: 'carp', sort: 'price_asc', page: 2, pageSize: 10 }
  calls.push({ name: 'town_market_list', arguments: listArgs })
  const list = await run('town_market_list', listArgs)
  assert.equal(list.ok, true)
  assert.equal(list.data.total, 1)
  assert.match(list.message, /^镇服查询结果：/)
  calls.push({ name: 'town_market_visit', arguments: { listingId: '123' } })
  const visit = await run('town_market_visit', { listingId: '123' })
  assert.equal(visit.data.roomId, 7)
  assert.match(visit.message, /^镇服查询结果：/)
  const createArgs = { stallItemId: 5, itemKind: 'fish', catchId: '7', price: 88, note: '新米' }
  calls.push({ name: 'town_market_create', arguments: createArgs })
  const created = await run('town_market_create', createArgs)
  assert.equal(created.data.id, '124')
  assert.match(created.message, /^镇服交易回执：/)
  calls.push({ name: 'town_market_cancel', arguments: { listingId: '123' } })
  const cancelled = await run('town_market_cancel', { listingId: '123' })
  assert.equal(cancelled.data.status, 'cancelled')
  assert.match(cancelled.message, /^镇服交易回执：/)
  const buyArgs = { listingId: '123', expectedPrice: 120, roomId: 7, requestId: 'buy-1' }
  calls.push({ name: 'town_market_buy', arguments: buyArgs })
  const bought = await run('town_market_buy', buyArgs)
  assert.equal(bought.data.price, 120)
  assert.match(bought.message, /^镇服交易回执：/)
  calls.push({ name: 'town_orders', arguments: {} })
  const orders = await run('town_orders')
  assert.equal(orders.data.orders[0].canClaim, true)
  assert.match(orders.message, /^镇服查询结果：/)
  const claimArgs = { slot: 1, requestId: 'claim-1' }
  calls.push({ name: 'town_order_claim', arguments: claimArgs })
  const claimed = await run('town_order_claim', claimArgs)
  assert.equal(claimed.data.reward, 50)
  assert.match(claimed.message, /^镇服交易回执：/)
  calls.push({ name: 'town_use_bait', arguments: {} })
  const baited = await run('town_use_bait')
  assert.equal(baited.data.armedBaitCharges, 1)
  const upgradeArgs = { requestId: 'up-1' }
  calls.push({ name: 'town_upgrade_stall', arguments: upgradeArgs })
  const upgraded = await run('town_upgrade_stall', upgradeArgs)
  assert.equal(upgraded.data.extraSlots, 1)

  const missingArgs = { listingId: '404', expectedPrice: 120, requestId: 'buy-404' }
  calls.push({ name: 'town_market_buy', arguments: missingArgs })
  const missing = await run('town_market_buy', missingArgs)
  assert.deepEqual({ ok: missing.ok, code: missing.code, message: missing.message },
    { ok: false, code: 'LISTING_NOT_FOUND', message: '这件商品已经下架或卖出了' })
  const dupArgs = { slot: 1, requestId: 'dup' }
  calls.push({ name: 'town_order_claim', arguments: dupArgs })
  const dup = await run('town_order_claim', dupArgs)
  assert.deepEqual({ ok: dup.ok, code: dup.code, message: dup.message },
    { ok: false, code: 'ALREADY_EXISTS', message: '该委托今日已领取' })

  baitFails = true
  const failures = [
    ['town_market_buy', { listingId: '123', expectedPrice: 120, requestId: 'rst-502' }],
    ['town_order_claim', { slot: 2, requestId: 'rst-502' }],
    ['town_upgrade_stall', { requestId: 'rst-502' }],
    ['town_market_create', { stallItemId: 5, itemKind: 'fish', catchId: '7', price: 999 }],
    ['town_market_cancel', { listingId: '502' }],
    ['town_use_bait', {}],
  ]
  for (const [name, args] of failures) {
    calls.push({ name, arguments: args })
    const countBefore = m.calls.length
    const res = await run(name, args)
    assert.equal(res.ok, false, name)
    assert.equal(m.calls.length, countBefore + 1, `${name} 不应自动重放`)
  }
  assert.deepEqual(m.calls.filter(c => c.body.method === 'tools/call').map(c => c.body.params), calls)
})

test('MCP 交易账本查询（E03）：按原参数提交、本地 INVALID_PAYLOAD 不握手、错误透出保留镇服 code', async t => {
  const m = loadModule({ mcp: { handlers: {
    town_market_trades: (args) => args.role === 'seller'
      ? { ok: false, code: 'INVALID_PAYLOAD', message: '时间范围无效：from 不能晚于 to。' }
      : { ok: true, data: { items: [{ listingId: '88', itemKind: 'fish', cropKey: null, species: '青鳞鱼', qty: 1, price: 60, totalAmount: 60, taxAmount: 6, sellerReceived: 54, role: args.role || 'all', counterparty: { userId: '2', nickname: '小满' }, closedAt: '2026-12-20T12:00:00.000Z' }], total: 1, page: 1, pageSize: 20 } },
    town_market_listings_mine: { ok: true, data: { items: [{ id: '90', itemKind: 'crop', crop: 'rice', price: 25, status: 'active', createdAt: '2026-12-21T08:00:00.000Z', closedAt: null }], total: 1, page: 1, pageSize: 20 } },
  } } })
  t.after(m.restore)
  const run = (name, args = {}) => m.tool(name).execute(args)
  const tradesSchema = m.tool('town_market_trades').parameters
  assert.equal(tradesSchema.additionalProperties, false)
  assert.deepEqual(tradesSchema.properties.role.enum, ['buyer', 'seller', 'all'])
  assert.deepEqual(tradesSchema.properties.crop.enum, ['radish', 'carrot', 'wheat', 'rice'])
  assert.equal(tradesSchema.properties.pageSize.maximum, 100)
  assert.deepEqual(m.tool('town_market_listings_mine').parameters.properties.status.enum, ['active', 'sold', 'cancelled', 'all'])
  const invalid = [
    ['town_market_trades', { role: 'owner' }],
    ['town_market_trades', { itemKind: 'item' }],
    ['town_market_trades', { crop: 'gold' }],
    ['town_market_trades', { species: 'x'.repeat(65) }],
    ['town_market_trades', { from: '昨天' }],
    ['town_market_trades', { to: 'not-a-time' }],
    ['town_market_trades', { from: '2026-12-31T00:00:00Z', to: '2026-12-01T00:00:00Z' }],
    ['town_market_trades', { minPrice: '-1' }],
    ['town_market_trades', { maxPrice: '1.2.3' }],
    ['town_market_trades', { minPrice: '30', maxPrice: '10' }],
    ['town_market_trades', { minPrice: -1 }],
    ['town_market_trades', { maxPrice: 'abc' }],
    ['town_market_trades', { from: '2026-12-01 02:00', to: '2026-12-01' }],
    ['town_market_trades', { page: 0 }],
    ['town_market_listings_mine', { status: 'sold,active' }],
    ['town_market_listings_mine', { from: '2026-12-01T10:00:00+08:00', to: '2026-12-01T01:00:00Z' }],
    ['town_market_listings_mine', { from: '2026-12-31T00:00:00Z', to: '2026-12-01T00:00:00Z' }],
    ['town_market_listings_mine', { pageSize: 0 }],
  ]
  for (const [name, args] of invalid) {
    const res = await run(name, args)
    assert.equal(res.ok, false, `${name} ${JSON.stringify(args)}`)
    assert.equal(res.code, 'INVALID_PAYLOAD', `${name} ${JSON.stringify(args)}`)
  }
  assert.equal(m.calls.length, 0)
  const tradesArgs = { role: 'buyer', itemKind: 'fish', species: '青鳞', minPrice: '10', maxPrice: '99.5', page: 2, pageSize: 20 }
  const trades = await run('town_market_trades', tradesArgs)
  assert.equal(trades.ok, true)
  assert.equal(trades.data.total, 1)
  assert.match(trades.message, /^镇服查询结果：/)
  const mineArgs = { status: 'active', from: '2026-12-01T00:00:00Z', to: '2026-12-31T00:00:00Z', page: 1, pageSize: 10 }
  const mine = await run('town_market_listings_mine', mineArgs)
  assert.equal(mine.ok, true)
  assert.equal(mine.data.items[0].id, '90')
  assert.match(mine.message, /^镇服查询结果：/)
  assert.deepEqual(m.calls.filter(c => c.body.method === 'tools/call').map(c => c.body.params),
    [{ name: 'town_market_trades', arguments: tradesArgs }, { name: 'town_market_listings_mine', arguments: mineArgs }])
  const bad = await run('town_market_trades', { role: 'seller', from: '2026-12-01T00:00:00Z' })
  assert.deepEqual({ ok: bad.ok, code: bad.code, message: bad.message },
    { ok: false, code: 'INVALID_PAYLOAD', message: '时间范围无效：from 不能晚于 to。' })
  // pageSize>100 不再本地拒绝：MCP 线路按原参数透传，由镇服 parseEconomyPaging 钳到 100。
  const bigPage = await run('town_market_trades', { pageSize: 200 })
  assert.equal(bigPage.ok, true)
  assert.deepEqual(m.calls.filter(c => c.body.method === 'tools/call').at(-1).body.params,
    { name: 'town_market_trades', arguments: { pageSize: 200 } })
  // 无时区时间串按 UTC 解释（与镇服同口径）：date-only 与空格分隔组合不能按本地时区误判。
  const utcWindow = await run('town_market_trades', { from: '2026-12-01', to: '2026-12-01 04:00' })
  assert.equal(utcWindow.ok, true)
  // minPrice/maxPrice 放宽为 string|number（镇服 parseEconomyPriceRange 两种都收）。
  const numPrice = await run('town_market_trades', { minPrice: 10, maxPrice: 99.5 })
  assert.equal(numPrice.ok, true)
})
test('MCP 行情查询（E04）：同名工具按原参数提交、本地校验与跨度上限不握手、摘要对 QQ 可读', async t => {
  const m = loadModule({ mcp: { handlers: {
    town_market_quote: (args) => args.species === '镇服拒'
      ? { ok: false, code: 'INVALID_PAYLOAD', message: '时间范围无效：from 不能晚于 to。' }
      : args.species === '空窗鱼'
        ? { ok: true, data: { itemKind: 'fish', species: '空窗鱼', bucket: args.bucket ?? 'day', from: args.from ?? '2026-12-18T00:00:00Z', to: args.to ?? '2026-12-25T00:00:00Z', points: [], latestPrice: null, latestTradeAt: null } }
        : { ok: true, data: {
          itemKind: args.itemKind, species: args.species, bucket: args.bucket ?? 'day',
          from: args.from ?? '2026-12-18T00:00:00Z', to: args.to ?? '2026-12-25T00:00:00Z',
          points: [
            { t: '2026-12-20T00:00:00Z', avgPrice: 50, minPrice: 48, maxPrice: 52, volume: 3, trades: 2 },
            { t: '2026-12-24T00:00:00Z', avgPrice: 66, minPrice: 63, maxPrice: 70, volume: 2, trades: 2 },
          ],
          latestPrice: 63, latestTradeAt: '2026-12-24T12:00:00.000Z',
        } },
  } } })
  t.after(m.restore)
  const run = (name, args = {}) => m.tool(name).execute(args)
  const quoteSchema = m.tool('town_market_quote').parameters
  assert.equal(quoteSchema.additionalProperties, false)
  assert.deepEqual(quoteSchema.required, ['itemKind'])
  assert.deepEqual(quoteSchema.properties.itemKind.enum, ['fish', 'crop'])
  assert.deepEqual(quoteSchema.properties.crop.enum, ['radish', 'carrot', 'wheat', 'rice'])
  assert.deepEqual(quoteSchema.properties.bucket.enum, ['hour', 'day'])
  assert.equal(quoteSchema.properties.species.maxLength, 64)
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

  const quoteArgs = { itemKind: 'fish', species: '青鳞' }
  const quote = await run('town_market_quote', quoteArgs)
  assert.equal(quote.ok, true)
  assert.equal(quote.data.points.length, 2)
  assert.match(quote.message, /^镇服查询结果：/)
  assert.match(quote.message, /最近成交价 63 金币（2026-12-24T12:00:00\.000Z）/)
  assert.match(quote.message, /走势上涨（首桶均价 50 → 末桶均价 66）/)
  assert.ok(!quote.message.includes('"points"'), '不应把原始 JSON 甩给 QQ')

  const quiet = await run('town_market_quote', { itemKind: 'fish', species: '空窗鱼' })
  assert.equal(quiet.ok, true)
  assert.deepEqual(quiet.data.points, [])
  assert.match(quiet.message, /暂无成交记录/)

  const bad = await run('town_market_quote', { itemKind: 'fish', species: '镇服拒' })
  assert.deepEqual({ ok: bad.ok, code: bad.code, message: bad.message },
    { ok: false, code: 'INVALID_PAYLOAD', message: '时间范围无效：from 不能晚于 to。' })
  // 时间口径（8e57d53 对齐）：无时区串按 UTC。from=date-only + to=无时区空格时间按 UTC 跨度
  // = 7天8小时 > 7 天 → 拒（本地时区误读会算成恰 7 天而放行）；from 无时区 + to 显式 Z 恰 7 天 → 放行。
  const utcOver = await run('town_market_quote', { itemKind: 'fish', bucket: 'hour', from: '2026-01-01', to: '2026-01-08 08:00' })
  assert.equal(utcOver.ok, false)
  assert.equal(utcOver.code, 'INVALID_PAYLOAD')
  const utcEdgeArgs = { itemKind: 'fish', bucket: 'hour', from: '2026-01-01 00:00', to: '2026-01-08T00:00:00Z' }
  const utcEdge = await run('town_market_quote', utcEdgeArgs)
  assert.equal(utcEdge.ok, true)
  assert.deepEqual(m.calls.filter(c => c.body.method === 'tools/call').map(c => c.body.params),
    [{ name: 'town_market_quote', arguments: quoteArgs },
     { name: 'town_market_quote', arguments: { itemKind: 'fish', species: '空窗鱼' } },
     { name: 'town_market_quote', arguments: { itemKind: 'fish', species: '镇服拒' } },
     { name: 'town_market_quote', arguments: utcEdgeArgs }])
})
test('MCP 写类经济工具与委托查询需主人私聊，看板/逛摊不加闸', async t => {
  const m = loadModule({ mount: { chat: { kind: 'private', chatId: 'private:2', userId: '2' } }, mcp: { handlers: {
    town_market_list: { ok: true, data: { listings: [] } },
    town_market_visit: { ok: true, data: { listingId: '123', roomId: 7 } },
    town_orders: { ok: true, data: { orders: [] } },
  } } })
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
  assert.deepEqual(m.calls.filter(c => c.body.method === 'tools/call').map(c => c.body.params.name),
    ['town_market_list', 'town_market_visit'])
})
