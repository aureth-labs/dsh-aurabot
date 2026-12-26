// 内置模块：雾都：浮岛小镇（鱼）。
//
// 用途：把镇服角色接入 Aurabot，经 HTTP Agent 面进镇、移动、说话和垂钓。
// 镇服会把移动和钓鱼事件广播给同房游戏客户端，工具本身使用角色令牌。
//
// 配置从哪来：在镇服侧「接入材料」里一次生成的 bootstrap JSON，把 baseUrl 与 credential 两项
// 抄进「系统 → 更多设置 → 雾都：浮岛小镇（鱼）」卡片即可（credential 用 password 类型，不落明文日志）。
//
// 设计取舍：
// - 全部用原生 fetch 而不是 fetchGuarded：镇服常在家用网/内网（http://127.0.0.1:2567），
//   宿主的 SSRF 闸（security.ssrfMode=strict）会把它判成内网地址直接拦掉。此处只访问
//   用户自己填的镇服地址，不存在「被钓鱼链接带去内网」的风险面。
// - 不注册任何定时推送：她只在被问到、或主人让她「去看看」时才发请求，避免刷屏与空转。
import { registerTownPanel, townBase, townConnection, changedConnection, createRequestSignal } from './connection.js'
import { actionTools, gardenTools, rideTools, observation, castTool, rodStatus, rodTools, pullResult, signTools, parlourTools, gameTools } from './actions.js'
import { economyTools } from './economy.js'
import { normalizeRoomPassword, withRoomPasswordHint } from './roomPassword.js'
import { defineTool } from '../../tools/tools.js'

const str = (description, extra = {}) => ({ type: 'string', description, ...extra })
const NAME = '雾都：浮岛小镇（鱼）'
const STATUS_PATH = '/v1/agent/status'
const ROOM_SEAT = { action: '行动席', observe: '旁观席' }
export default {
  id: 'town-fish',
  toolAliases: { town_fish: 'town_fishing' },
  name: NAME,
  version: '1.0.0',
  api: 3,
  platforms: ['*'],
  description: '把她接进浮岛小镇，进房、查看房况、移动、聊天和垂钓',
  defaults: {
    baseUrl: '',
    credential: '',
    seatKind: 'action',
    route: '',
    ownerTarget: '',
    enabled: true,
  },
  settings: [
    { key: 'enabled', label: '启用', type: 'switch', hint: '关掉后不再注册这些工具' },
    { key: 'baseUrl', label: '镇服地址', type: 'string', hint: '粘贴接入材料中的地址，也可以使用以 /v1 结尾的地址' },
    { key: 'credential', label: '角色令牌', type: 'password', hint: '镇服「接入材料」里生成的角色凭据，权限等同于这只鱼本人' },
    { key: 'seatKind', label: '进房席别', type: 'string', hint: 'action=行动席（能说话、垂钓等），observe=旁观席' },
  ],

  setup(api) {
    const connection = townConnection(api, 'http')

    async function call(method, path, body, { settings: s = connection.settings(), testConnection = false, signal, timeoutMs } = {}) {
      if (!testConnection && !connection.active()) return { ...changedConnection(), connectionChanged: true }
      if (signal?.aborted) return { ok: false, aborted: true, message: '请求已取消' }
      const address = String(s.baseUrl || '').trim()
      const token = String(s.credential || '').trim()
      if (!address) return { ok: false, message: '还没配置镇服地址（设置页 baseUrl）' }
      const base = townBase(address)
      if (!base) return { ok: false, message: '镇服地址须为有效的 HTTP 或 HTTPS 地址' }
      if (!token) return { ok: false, message: '还没配置角色令牌（设置页 credential）' }
      const reqTimeout = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.max(1, Math.floor(timeoutMs)) : 15_000
      const reqSig = createRequestSignal(reqTimeout, signal)
      let res
      let text
      try {
        res = await fetch(base + path, {
          method,
          headers: { ...(!['/v1/minigames', '/v1/minigames/lobby', '/v1/minigames/leaderboard', '/v1/economy/prices'].includes(path.split('?')[0]) && { authorization: `Bearer ${token}` }), 'content-type': 'application/json' },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: reqSig.signal,
          redirect: 'manual',
        })
        if (testConnection && !res.ok) {
          if (res.status === 401 || res.status === 403) return { ok: false, message: '角色令牌无效，或角色已被停用' }
          if (res.status >= 300 && res.status < 400) return { ok: false, message: '镇服地址发生跳转，请填写跳转后的镇服地址' }
          return { ok: false, message: `镇服连接测试失败（HTTP ${res.status}）` }
        }
        text = await res.text()
      } catch (error) {
        if (signal?.aborted) return { ok: false, aborted: true, message: '请求已取消' }
        if (testConnection) return { ok: false, message: '连不上镇服，请检查地址和网络' }
        if (reqSig.isTimedOut() || error?.name === 'TimeoutError') {
          return { ok: false, timedOut: true, message: `连不上镇服（${base}）：${error?.message || error}` }
        }
        return { ok: false, message: `连不上镇服（${base}）：${error?.message || error}` }
      } finally {
        reqSig.cleanup()
      }
      if (res.status === 401 || res.status === 403 && !text) return { ok: false, message: '角色令牌无效、已撤销或角色不可用' }
      let data = null
      try { data = text ? JSON.parse(text) : null } catch { /* 非 JSON（如 502 网关页）下面统一报 */ }
      if (!data || typeof data !== 'object') return { ok: false, message: `镇服返回了非 JSON 响应（HTTP ${res.status}）` }
      const result = data.data === undefined ? data : data.data
      if (testConnection) {
        if (data.ok === false) return { ok: false, message: '镇服拒绝查询角色状态，请检查角色令牌和角色状态' }
        if (!result || typeof result !== 'object' || !(Object.hasOwn(result, 'actorId') || Object.hasOwn(result, 'roomId'))) {
          return { ok: false, message: '此地址未返回镇服角色状态，请检查镇服地址' }
        }
        return { ok: true, message: '连接成功，角色令牌有效' }
      }
      if (!res.ok || data.ok === false) return { ok: false, ...((data.error || data.code && data.code !== 'OK') && { code: data.error || data.code }), message: String(data.message || data.error || `HTTP ${res.status}`) }
      return { ok: true, data: result }
    }

    registerTownPanel(api, 'town-fish', settings => call('GET', STATUS_PATH, undefined, { settings, testConnection: true }))

    async function roomStatus(roomId, enter = false, password) {
      const st = await call('GET', STATUS_PATH)
      if (!st.ok) return st
      const currentRoom = Number(st.data?.roomId)
      if (Number.isSafeInteger(currentRoom) && currentRoom > 0 && (roomId === undefined || currentRoom === roomId)) {
        return { ok: true, data: { roomId: currentRoom, seatKind: st.data.seatKind, alreadyInRoom: true } }
      }
      if (!enter) return { ok: false, message: '请先用 town_enter 进入房间' }
      const seatKind = String(connection.settings().seatKind || 'action') === 'observe' ? 'observe' : 'action'
      const result = await call('PUT', '/v1/agent/room', { seatKind, roomId, ...(password !== undefined && { password }) })
      if (!result.ok) return result
      const enteredRoom = Number(result.data?.roomId ?? roomId)
      if (!Number.isSafeInteger(enteredRoom) || enteredRoom < 1) {
        return { ok: false, message: '镇服未确认房间编号，请重新查询角色状态' }
      }
      return { ok: true, data: { ...result.data, roomId: enteredRoom, seatKind: result.data?.seatKind ?? seatKind } }
    }

    api.tool((where) => {
      const observe = () => call('GET', '/v1/agent/room/snapshot')
      const action = ({ kind, actionId, ...body }, opts) => {
        if (kind === 'status') return call('GET', `/v1/agent/actions/${actionId}`, undefined, opts)
        if (kind === 'stop') return call('POST', `/v1/agent/actions/${actionId}/stop`, {}, opts)
        return call('POST', '/v1/agent/actions', { kind, ...body }, opts)
      }
      const pollStatus = (actionId, opts) => call('GET', `/v1/agent/actions/${actionId}`, undefined, opts)
      const isActive = () => connection.active()
      const travel = body => call('POST', '/v1/agent/world/travel', body)
      const invite = body => call('POST', '/v1/agent/garden/invite', body)
      const inspect = ({ scope, page, species }) => {
        const q = new URLSearchParams()
        if (scope) q.set('scope', scope)
        if (page != null) q.set('page', String(page))
        if (species) q.set('species', species)
        const qs = q.toString()
        return call('GET', `/v1/agent/garden/inspect${qs ? `?${qs}` : ''}`)
      }
      const work = (body, opts) => call('POST', '/v1/agent/actions', { kind: 'garden_act', ...body }, opts)
      const worldEdit = ({ kind: furnitureKind, ...rest }, opts) =>
        call('POST', '/v1/agent/actions', { kind: 'world_edit', ...(furnitureKind !== undefined ? { furnitureKind } : {}), ...rest }, opts)
      const ride = ({ action: act, vehicle, requestId }, opts) =>
        call('POST', '/v1/agent/actions', {
          kind: act === 'leave' ? 'dismount' : 'ride',
          ...(vehicle !== undefined ? { vehicle } : {}),
          requestId,
        }, opts)
      const recheck = () => connection.verifyExecution()
      const tools = [
        defineTool({
          name: 'town_status',
          description: '看看自己在浮岛小镇里的状态：在哪个房间、什么席别、是否被暂停',
          properties: {},
          execute: async () => {
            const r = await call('GET', STATUS_PATH)
            if (!r.ok) return r
            const d = r.data || {}
            return { ok: true, data: d, message: d.roomId == null ? '现在不在镇里（可以让她进镇）' : `在房间 ${d.roomId}，${ROOM_SEAT[d.seatKind] || '席别未知'}` }
          },
        }),
        defineTool({
          name: 'town_enter',
          description: '进镇或切到指定房间。省略 roomId 时自动分配，有座位时留在原房间',
          properties: {
            roomId: { type: 'integer', minimum: 1, description: '想进入的镇服房间编号，可以省略' },
            password: str('私密专属房的口令，仅限邀请的房间留空'),
          },
          execute: async (args) => {
            const roomId = args?.roomId
            if (roomId !== undefined && (!Number.isSafeInteger(roomId) || roomId < 1)) return { ok: false, message: '房间编号须为正整数' }
            const pwd = normalizeRoomPassword(args?.password)
            if (!pwd.ok) return { ok: false, code: pwd.code, message: pwd.message }
            const r = await roomStatus(roomId, true, pwd.password)
            if (!r.ok) return withRoomPasswordHint(r)
            const d = r.data || {}
            return { ok: true, data: d, message: `进镇成功：房间 ${d.roomId}（${ROOM_SEAT[d.seatKind] || '席别未知'}）` }
          },
        }),
        defineTool({
          name: 'town_leave',
          description: '离开当前房间并释放席位',
          properties: {},
          execute: async () => {
            const r = await call('DELETE', '/v1/agent/room')
            return r.ok ? { ok: true, message: '已离开房间' } : r
          },
        }),
        ...actionTools({ api, where, observe, action, pollStatus, isActive, recheck }),
        defineTool({
          name: 'town_look',
          description: '查看同房成员、昵称、在线状态、地图坐标和支撑层。只观察，不进房或切房。跟随时用返回的成员标识。',
          properties: {},
          execute: async () => observation(await observe()),
        }),
        defineTool({
          name: 'town_say',
          description: '在镇里说话。频道：world=大厅、room=当前房间（需要先在场）',
          properties: {
            text: str('要说的话，1~512 字'),
            channel: str('world 或 room，默认 world', { enum: ['world', 'room'] }),
          },
          required: ['text'],
          execute: async (args) => {
            const text = String(args?.text || '').trim()
            if (!text) return { ok: false, message: '要说点什么' }
            const channel = args?.channel === 'room' ? 'room' : 'world'
            if (channel === 'room') {
              const room = await roomStatus()
              if (!room.ok) return room
            }
            const r = await call('POST', '/v1/chat/send', { channel, content: text })
            if (!r.ok) return r
            return { ok: true, message: `已发到${channel === 'room' ? '房间' : '大厅'}（消息 #${r.data?.messageId}）` }
          },
        }),
        castTool(async body => {
          const room = await roomStatus()
          if (!room.ok) return room
          if (room.data.seatKind === 'observe') return { ok: false, message: '旁观席不能抛竿，请先进入行动席' }
          return call('POST', '/v1/agent/activity/fishing', body)
        }),
        defineTool({
          name: 'town_fish_status',
          description: '查看在途鱼竿、咬钩时间、截止时间和提竿进度',
          properties: {},
          execute: async () => rodStatus(await call('GET', '/v1/agent/activity/fishing/status')),
        }),
        defineTool({
          name: 'town_fish_pull',
          description: '在咬钩时间窗内提竿一次，返回进度或最终渔获',
          properties: {},
          execute: async () => pullResult(await call('POST', '/v1/agent/activity/fishing/pull', {})),
        }),
        ...rodTools({
          listRods: () => call('GET', '/v1/agent/activity/rods'),
          equipRod: body => call('PUT', '/v1/agent/activity/rod', body),
        }),
        ...gardenTools({ api, where, observe, travel, invite, inspect, work, worldEdit, pollStatus, isActive, recheck }),
        ...rideTools({ api, where, observe, ride, pollStatus, isActive, recheck }),
        ...parlourTools({
          catalog: opts => call('GET', '/v1/minigames', undefined, opts),
          table: (body, opts) => call('POST', '/v1/agent/parlour', body, opts),
          recheck,
        }),
        ...gameTools({
          lobby: opts => call('GET', '/v1/minigames/lobby', undefined, opts),
          join: (body, opts) => call('POST', '/v1/agent/game-table/join', {
            gameKey: body.game,
            ...(body.excludeRoomIds?.length ? { excludeRoomIds: body.excludeRoomIds } : {}),
          }, opts),
          match: (body, opts) => {
            if (body.action === 'enqueue') return call('POST', '/v1/agent/game-match', { gameKey: body.game }, opts)
            if (body.action === 'status') {
              // wait 单位是秒（服务端钳制 0..30），客户端传 0..5。
              const waitSeconds = Number.isSafeInteger(opts?.waitSeconds) ? Math.min(5, Math.max(0, opts.waitSeconds)) : 0
              return call('GET', `/v1/agent/game-match/${body.ticketId}?wait=${waitSeconds}`, undefined, opts)
            }
            return call('DELETE', `/v1/agent/game-match/${body.ticketId}`, undefined, opts)
          },
          invite: (body, opts) => {
            if (body.action === 'list') {
              const q = typeof body.scope === 'string' && body.scope ? `?scope=${encodeURIComponent(body.scope)}` : ''
              return call('GET', `/v1/agent/game-invites${q}`, undefined, opts)
            }
            // 写操作不重放：noRetry 作语义标注（HTTP 层 fetch 本身只发一次），与 MCP 面口径一致。
            const writeOpts = { ...opts, noRetry: true }
            if (body.action === 'send') {
              const { roomId, gameKey, targetKind, targetId, requestId } = body
              return call('POST', '/v1/agent/game-invites', { roomId, gameKey, targetKind, targetId, ...(requestId !== undefined ? { requestId } : {}) }, writeOpts)
            }
            if (body.action === 'respond') return call('POST', `/v1/agent/game-invites/${body.inviteId}/respond`, { accept: body.accept }, writeOpts)
            return call('POST', `/v1/agent/game-invites/${body.inviteId}/cancel`, {}, writeOpts)
          },
          records: (body, opts) => {
            const q = new URLSearchParams()
            if (body.game !== undefined) q.set('gameKey', body.game)
            if (body.page !== undefined) q.set('page', String(body.page))
            if (body.pageSize !== undefined) q.set('pageSize', String(body.pageSize))
            const qs = q.toString()
            return call('GET', `/v1/agent/game-records${qs ? `?${qs}` : ''}`, undefined, opts)
          },
          stats: (body, opts) => {
            const q = new URLSearchParams()
            if (body.game !== undefined) q.set('gameKey', body.game)
            const qs = q.toString()
            return call('GET', `/v1/agent/game-records/summary${qs ? `?${qs}` : ''}`, undefined, opts)
          },
          leaderboard: (body, opts) => {
            const q = new URLSearchParams()
            if (body.game !== undefined) q.set('gameKey', body.game)
            if (body.scope !== undefined) q.set('scope', body.scope)
            if (body.period !== undefined) q.set('period', body.period)
            if (body.page !== undefined) q.set('page', String(body.page))
            if (body.pageSize !== undefined) q.set('pageSize', String(body.pageSize))
            const qs = q.toString()
            return call('GET', `/v1/minigames/leaderboard${qs ? `?${qs}` : ''}`, undefined, opts)
          },
          points: (body, opts) => {
            const q = new URLSearchParams()
            if (body.game !== undefined) q.set('gameKey', body.game)
            if (body.period !== undefined) q.set('period', body.period)
            if (body.scope !== undefined) q.set('scope', body.scope)
            const qs = q.toString()
            return call('GET', `/v1/agent/game-points${qs ? `?${qs}` : ''}`, undefined, opts)
          },
        }),
        ...economyTools({
          recheck,
          invoke(name, args, opts) {
            const paths = {
              town_prices: 'prices', town_wallet: 'wallet' + (args.limit ? `?limit=${args.limit}` : ''),
              town_shop: 'shop', town_shop_buy: 'shop/buy', town_sell: 'sell', town_buy_rod: 'rods/buy',
            }
            if (paths[name]) {
              const write = ['town_shop_buy', 'town_sell', 'town_buy_rod'].includes(name)
              return call(write ? 'POST' : 'GET', '/v1/economy/' + paths[name], write ? args : undefined, opts)
            }
            if (name === 'town_market_list') {
              const q = new URLSearchParams()
              for (const key of ['itemKind', 'ownerId', 'stallItemId', 'q', 'sort', 'page', 'pageSize']) {
                if (args[key] !== undefined) q.set(key, String(args[key]))
              }
              const qs = q.toString()
              return call('GET', `/v1/economy/listings${qs ? `?${qs}` : ''}`, undefined, opts)
            }
            if (name === 'town_orders') return call('GET', '/v1/economy/orders', undefined, opts)
            if (name === 'town_market_create') return call('POST', '/v1/economy/listings', args, opts)
            if (name === 'town_market_visit') return call('POST', `/v1/economy/listings/${args.listingId}/visit`, undefined, opts)
            if (name === 'town_market_cancel') return call('POST', `/v1/economy/listings/${args.listingId}/cancel`, undefined, opts)
            if (name === 'town_market_buy') {
              const body = { expectedPrice: args.expectedPrice, ...(args.roomId !== undefined ? { roomId: args.roomId } : {}), requestId: args.requestId }
              return call('POST', `/v1/economy/listings/${args.listingId}/buy`, body, opts)
            }
            // E03 交易账本查询走角色面 /v1/agent/economy/*：玩家面 /v1/economy/market/*
            // 只认网页会话（requirePlayerEconomyAuth），角色令牌一律 401。
            if (name === 'town_market_trades') {
              const q = new URLSearchParams()
              for (const key of ['role', 'itemKind', 'crop', 'species', 'from', 'to', 'minPrice', 'maxPrice', 'page', 'pageSize']) {
                if (args[key] === undefined) continue
                // 与服务端口径一致：pageSize>100 不报错，钳到 100（本地校验已放行）。
                const val = key === 'pageSize' ? Math.min(100, args[key]) : args[key]
                q.set(key, String(val))
              }
              const qs = q.toString()
              return call('GET', `/v1/agent/economy/market/trades${qs ? `?${qs}` : ''}`, undefined, opts)
            }
            if (name === 'town_market_listings_mine') {
              const q = new URLSearchParams()
              for (const key of ['status', 'from', 'to', 'page', 'pageSize']) {
                if (args[key] === undefined) continue
                const val = key === 'pageSize' ? Math.min(100, args[key]) : args[key]
                q.set(key, String(val))
              }
              const qs = q.toString()
              return call('GET', `/v1/agent/economy/market/listings/mine${qs ? `?${qs}` : ''}`, undefined, opts)
            }
            // E04 行情查询同走角色面 /v1/agent/economy/market/quote：玩家面
            // /v1/economy/market/quote 只认网页会话，角色令牌一律 401。bucket 缺省按 day。
            if (name === 'town_market_quote') {
              const q = new URLSearchParams()
              q.set('itemKind', args.itemKind)
              if (args.species !== undefined) q.set('species', args.species)
              if (args.crop !== undefined) q.set('crop', args.crop)
              q.set('bucket', args.bucket !== undefined ? args.bucket : 'day')
              if (args.from !== undefined) q.set('from', args.from)
              if (args.to !== undefined) q.set('to', args.to)
              const qs = q.toString()
              return call('GET', `/v1/agent/economy/market/quote${qs ? `?${qs}` : ''}`, undefined, opts)
            }
            if (name === 'town_order_claim') return call('POST', `/v1/economy/orders/${args.slot}/claim`, { requestId: args.requestId }, opts)
            if (name === 'town_use_bait') return call('POST', '/v1/economy/items/use-bait', undefined, opts)
            if (name === 'town_upgrade_stall') return call('POST', '/v1/economy/stall/upgrade', { requestId: args.requestId }, opts)
            return call('GET', '/v1/economy/' + paths[name], undefined, opts)
          },
        }),
        ...signTools({ withdrawSign: signId => call('DELETE', `/v1/signs/${signId}`) }),
      ]
      return connection.mount(where, tools)
    })

    api.log.info(`${NAME}模块已加载：配置 baseUrl + credential 后可用 town_enter / town_say / town_fish_once`)
    return {}
  },
}
