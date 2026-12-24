import { defineTool } from '../../tools/tools.js'

// 两种线路共用权限边界。其余涉及账户资产的交易工具也不能用 town_call 绕过。
// 主人私聊闸：账户资产、交易写操作与既有的 town_orders（账号私有委托数据，沿用原闸）。
// 新增只读看板/逛摊不加闸；只读不加闸仅针对新增封装，不得放宽既有行为。
export const privateEconomy = new Set([
  'town_wallet', 'town_shop', 'town_shop_buy', 'town_sell', 'town_buy_rod', 'town_list_rods',
  'town_orders', 'town_order_claim', 'town_use_bait', 'town_upgrade_stall',
  'town_market_create', 'town_market_cancel', 'town_market_buy',
])
// 已有专用封装的经济工具一律禁止通过 town_call 透传（含只读查询与 town_prices）。
// E03 交易账本查询同样只读：走专用封装，town_call 透传仍拒绝。
export const economyCallDenied = new Set([
  ...privateEconomy, 'town_prices', 'town_market_list', 'town_market_visit',
  'town_market_trades', 'town_market_listings_mine',
  'town_market_quote',
])
const crops = ['radish', 'carrot', 'wheat', 'rice']
const itemKeys = ['bait', 'fertilizer', ...crops]
const requestId = { type: 'string', minLength: 1, maxLength: 128, description: '每笔交易唯一编号，核对原单须原样复用' }
const count = maximum => ({ type: 'integer', minimum: 1, maximum })
const inRange = (value, max) => Number.isSafeInteger(value) && value >= 1 && value <= max
const positive = value => Number.isSafeInteger(value) && value >= 1
const catchId = { type: 'string', pattern: '^[1-9][0-9]{0,18}$', description: '渔获实例编号，不能用鱼种编号' }
const validCatch = id => typeof id === 'string' && /^[1-9][0-9]{0,18}$/.test(id) && BigInt(id) <= 9223372036854775807n
const listingId = { type: 'string', pattern: '^[1-9][0-9]{0,18}$', description: '挂单编号，取自 town_market_list 返回的 id' }
const validListingId = id => typeof id === 'string' && /^[1-9][0-9]{0,18}$/.test(id) && BigInt(id) <= 9223372036854775807n
const sortOptions = ['newest', 'price_asc', 'price_desc']

function validSale(args) {
  const { itemKind, crop, qty, catchId, catchIds } = args
  if (itemKind === 'crop') {
    return crops.includes(crop) && inRange(qty, 99) && catchId === undefined && catchIds === undefined
  }
  if (itemKind !== 'fish' || crop !== undefined || qty !== undefined) return false
  if (catchIds === undefined) return validCatch(catchId)
  return catchId === undefined && Array.isArray(catchIds) && inRange(catchIds.length, 50)
    && catchIds.every(validCatch) && new Set(catchIds).size === catchIds.length
}

function validMarketQuery(args) {
  const { itemKind, ownerId, stallItemId, q, sort, page, pageSize } = args
  if (itemKind !== undefined && !['fish', 'crop'].includes(itemKind)) return false
  if (ownerId !== undefined && !validListingId(ownerId)) return false
  if (stallItemId !== undefined && !positive(stallItemId)) return false
  if (q !== undefined && (typeof q !== 'string' || q.length > 32)) return false
  if (sort !== undefined && !sortOptions.includes(sort)) return false
  if (page !== undefined && !positive(page)) return false
  if (pageSize !== undefined && !inRange(pageSize, 50)) return false
  return true
}

function validMarketCreate(args) {
  const { stallItemId, itemKind, catchId, crop, price, note } = args
  if (!positive(stallItemId) || !positive(price)) return false
  if (note !== undefined && (typeof note !== 'string' || note.length > 60)) return false
  if (itemKind === 'fish') return crop === undefined && validCatch(catchId)
  if (itemKind === 'crop') return catchId === undefined && crops.includes(crop)
  return false
}

// E03：交易账本查询的本地校验（与服务端 economy_market_trades /
// economy_market_listings_mine 的 parseEconomyTimeRange / parseEconomyPaging 对齐）。
// 时间须为可解析的 ISO 8601 且 from 不晚于 to；价格区间沿用镇服契约的数字
// string|number（允许小数），minPrice 不得大于 maxPrice；pageSize 上限与
// 服务端钳位一致（>100 放行，发请求前钳到 100）。
const tradeRoles = ['buyer', 'seller', 'all']
const listingStatuses = ['active', 'sold', 'cancelled', 'all']
const moneyText = value =>
  (typeof value === 'number' && Number.isFinite(value) && value >= 0) ||
  (typeof value === 'string' && /^\d+(?:\.\d+)?$/.test(value))
// 镇服把无时区的时间串按 UTC 解释，而裸 Date.parse 会把无时区的日期时间按本地
// 时区解释（UTC+8 差 8 小时）。本地校验/比较一律归一化：无时区按 UTC 解析，
// 带 Z 或 ±HH[:MM] 的串按其自身时区解析；请求参数仍原样透传给镇服。
function parseTimeUtc(value) {
  let s = value.trim().replace(' ', 'T')
  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(s)) return Date.parse(s)
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) s += 'T00:00:00.000Z'
  else if (/^\d{4}-\d{2}-\d{2}T\d{2}$/.test(s)) s += ':00:00.000Z'
  else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(s)) s += ':00.000Z'
  else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?$/.test(s)) s += 'Z'
  else return NaN
  return Date.parse(s)
}
const isoTime = value => typeof value === 'string' && !Number.isNaN(parseTimeUtc(value))

function validTimeAndPaging(args) {
  if (args.from !== undefined && !isoTime(args.from)) return false
  if (args.to !== undefined && !isoTime(args.to)) return false
  if (args.from !== undefined && args.to !== undefined && parseTimeUtc(args.from) > parseTimeUtc(args.to)) return false
  if (args.page !== undefined && !positive(args.page)) return false
  if (args.pageSize !== undefined && !positive(args.pageSize)) return false
  return true
}

function validMarketTrades(args) {
  const { role, itemKind, crop, species, minPrice, maxPrice } = args
  if (role !== undefined && !tradeRoles.includes(role)) return false
  if (itemKind !== undefined && !['fish', 'crop'].includes(itemKind)) return false
  if (crop !== undefined && !crops.includes(crop)) return false
  if (species !== undefined && (typeof species !== 'string' || species.length > 64)) return false
  if (minPrice !== undefined && !moneyText(minPrice)) return false
  if (maxPrice !== undefined && !moneyText(maxPrice)) return false
  if (minPrice !== undefined && maxPrice !== undefined && Number(minPrice) > Number(maxPrice)) return false
  return validTimeAndPaging(args)
}

function validMineListings(args) {
  if (args.status !== undefined && !listingStatuses.includes(args.status)) return false
  return validTimeAndPaging(args)
}

// E04：行情查询的本地校验（与镇服契约 E04 对齐）：itemKind 必填 fish|crop；species 仅鱼、
// crop 仅作物可选（省略=该大类全部合计）；bucket=hour|day（缺省按 day）；from/to 须可解析
// 且 from ≤ to；两侧都给全才本地算跨度：按小时 ≤7 天、按日 ≤90 天，超出为 INVALID_PAYLOAD。
// 时间解释与镇服同口径：无时区串按 UTC，带 Z 或 ±HH[:MM] 按自身时区（复用 parseTimeUtc，
const quoteBuckets = ['hour', 'day']
const quoteSpanMs = { hour: 7 * 86400000, day: 90 * 86400000 }

function validMarketQuote(args) {
  const { itemKind, species, crop, bucket, from, to } = args
  if (itemKind !== 'fish' && itemKind !== 'crop') return false
  if (itemKind === 'fish') {
    if (crop !== undefined) return false
    if (species !== undefined && (typeof species !== 'string' || species.length > 64)) return false
  } else {
    if (species !== undefined) return false
    if (crop !== undefined && !crops.includes(crop)) return false
  }
  if (bucket !== undefined && !quoteBuckets.includes(bucket)) return false
  if (from !== undefined && !isoTime(from)) return false
  if (to !== undefined && !isoTime(to)) return false
  if (from !== undefined && to !== undefined) {
    const t0 = parseTimeUtc(from)
    const t1 = parseTimeUtc(to)
    if (t0 > t1) return false
    if (t1 - t0 > quoteSpanMs[bucket === 'hour' ? 'hour' : 'day']) return false
  }
  return true
}

// E04：把行情返回拼成一句话摘要（QQ 侧可读），完整 points 仍原样保留在 result.data。
// 区间均价按各桶 volume 加权（avgPrice 已四舍五入，故称「约」）；走势取首末桶均价比较，
// 变化超过 ±5% 记为上涨/下跌，否则视为平稳。
function quoteSummary(data) {
  if (!data || typeof data !== 'object' || Array.isArray(data)) return JSON.stringify(data)
  const points = Array.isArray(data.points) ? data.points : []
  const kind = data.itemKind === 'fish' ? '鱼' : '作物'
  const target = data.itemKind === 'fish'
    ? (data.species ? `「${data.species}」` : '全部鱼种')
    : (data.crop ? `「${data.crop}」` : '全部作物')
  const head = `${kind}${target}·${data.bucket === 'hour' ? '按小时' : '按日'} ${data.from ?? '?'}~${data.to ?? '?'}`
  if (!points.length) return `${head}：区间内暂无成交记录。`
  const trades = points.reduce((s, p) => s + (Number(p.trades) || 0), 0)
  const volume = points.reduce((s, p) => s + (Number(p.volume) || 0), 0)
  const lows = points.map(p => Number(p.minPrice)).filter(Number.isFinite)
  const highs = points.map(p => Number(p.maxPrice)).filter(Number.isFinite)
  const weighted = points.reduce((s, p) => s + (Number(p.avgPrice) || 0) * (Number(p.volume) || 0), 0)
  const avg = volume > 0 ? Math.round(weighted / volume) : '?'
  const first = Number(points[0]?.avgPrice)
  const last = Number(points[points.length - 1]?.avgPrice)
  let trend = '走势平稳'
  if (Number.isFinite(first) && Number.isFinite(last) && first > 0) {
    const change = (last - first) / first
    trend = change > 0.05 ? '走势上涨' : change < -0.05 ? '走势下跌' : '走势平稳'
  }
  const latest = data.latestPrice != null
    ? `最近成交价 ${data.latestPrice} 金币${data.latestTradeAt ? `（${data.latestTradeAt}）` : ''}`
    : '最近也无成交'
  const low = lows.length ? Math.min(...lows) : '?'
  const high = highs.length ? Math.max(...highs) : '?'
  return `${head}：${latest}；区间 ${trades} 笔成交 / ${volume} 件，均价约 ${avg} 金币，价格 ${low}~${high}，${trend}（首桶均价 ${first} → 末桶均价 ${last}）。`
}

export function economyTools({ invoke, recheck }) {
  function tool(name, description, properties, validate, required = [], write = false) {
    return defineTool({
      name, description, properties, required,
      execute: async (args, exec) => {
        if (Object.keys(args).some(key => !Object.hasOwn(properties, key))
          || required.some(key => !Object.hasOwn(args, key))) {
          return { ok: false, code: 'INVALID_PAYLOAD', message: '请按工具说明提供完整参数，不要指定账号或角色' }
        }
        if (write && Object.hasOwn(properties, 'requestId') && (typeof args.requestId !== 'string' || !args.requestId.trim()
          || args.requestId.trim() !== args.requestId || args.requestId.length > 128 || args.requestId.includes('\0'))) {
          return { ok: false, code: 'INVALID_PAYLOAD', message: '请提供 1 至 128 字的唯一 requestId，首尾不留空格' }
        }
        if (!validate(args)) return { ok: false, code: 'INVALID_PAYLOAD', message: '参数不合法，请核对商品、数量、报价或渔获编号' }
        const result = await invoke(name, args, { signal: exec?.signal, noRetry: write })
        const denied = await recheck()
        if (denied) return denied
        if (!result.ok) return result
        if (!result.data || typeof result.data !== 'object' || Array.isArray(result.data)) {
          return { ok: false, message: write ? '未收到有效交易回执，请先核对钱包，不要重复下单' : '镇服没有返回有效数据' }
        }
        // E04 行情查询改给一句话摘要（QQ 侧可读），其余工具维持原 JSON 文案；data 均原样保留。
        const text = name === 'town_market_quote' ? quoteSummary(result.data) : JSON.stringify(result.data)
        return { ...result, message: (write ? '镇服交易回执：' : '镇服查询结果：') + text }
      },
    })
  }
  return [
    tool('town_prices', '查询镇服收购行情、当日加成和开关。buyEnabled 为 false 时不能出售。', {}, () => true),
    tool('town_wallet', '仅主人私聊。查询账号余额、全价收购剩余额度和最近流水。', { limit: count(100) },
      ({ limit }) => limit === undefined || inRange(limit, 100)),
    tool('town_shop', '仅主人私聊。查看消耗品 items 和作物 crops 的 key、price、version、限购余量和持有量。仅总开关与 sellEnabled 都开启时可买。', {}, () => true),
    tool('town_shop_buy', '仅主人私聊确认购买后使用。先查 town_shop，按商品 key、数量、版本和整单总价提交。变价须重新征求确认，超时先查钱包，禁止自动重试。', {
      itemKind: { type: 'string', enum: ['item', 'crop'] },
      itemKey: { type: 'string', enum: itemKeys }, qty: count(20),
      expectedVersion: { ...count(2147483647), description: '商品 version' },
      expectedTotal: { ...count(2000000), description: '商品 price × qty' }, requestId,
    }, a => itemKeys.includes(a.itemKey) && inRange(a.qty, 20) && inRange(a.expectedVersion, 2147483647)
      && inRange(a.expectedTotal, 2000000) && a.expectedTotal % a.qty === 0 && a.expectedTotal / a.qty <= 100000
      && (a.itemKind === undefined || a.itemKind === (crops.includes(a.itemKey) ? 'crop' : 'item')),
    ['itemKey', 'qty', 'expectedVersion', 'expectedTotal', 'requestId'], true),
    tool('town_sell', '仅主人私聊确认后向镇服出售。作物指定 crop 和 qty，鱼传 catchId 或 catchIds。全价额度用完可能折价。禁止自动重试。', {
      itemKind: { type: 'string', enum: ['crop', 'fish'] }, crop: { type: 'string', enum: crops }, qty: count(99),
      catchId, catchIds: { type: 'array', items: catchId, minItems: 1, maxItems: 50, uniqueItems: true }, requestId,
    }, validSale, ['itemKind', 'requestId'], true),
    tool('town_buy_rod', '仅主人私聊确认后购买鱼竿。先用 town_list_rods 查编号、售价与拥有状态，按成交时价格扣款。禁止自动重试。', {
      rodId: count(32767), requestId,
    }, a => inRange(a.rodId, 32767), ['rodId', 'requestId'], true),
    tool('town_market_list', '查询全镇小摊公开挂单看板（只读，可在群聊查看）。可按鱼/作物、卖家账号、摊位、关键词、排序与分页筛选；返回挂单 id、卖家小摊坐标、参考价与成交数等，入参细节见镇服开发者文档。', {
      itemKind: { type: 'string', enum: ['fish', 'crop'] },
      ownerId: { type: 'string', description: '卖家账号编号（数字串）' },
      stallItemId: { type: 'integer', minimum: 1 },
      q: { type: 'string', maxLength: 32 },
      sort: { type: 'string', enum: sortOptions },
      page: { type: 'integer', minimum: 1 }, pageSize: count(50),
    }, validMarketQuery),
    tool('town_market_visit', '先用 town_market_list 找到挂单 id，再看摊。向镇服申请逛摊通行证（shop_only）并返回卖家小摊所在 roomId 与坐标 (x,y,z)；非好友或卖家离线也可前往。更多语义见镇服开发者文档。', {
      listingId,
    }, ({ listingId }) => validListingId(listingId), ['listingId']),
    tool('town_market_create', '仅主人私聊确认后挂单。把自己小摊上的鱼（传 catchId）或作物（传 crop）按正整数价格挂出；不需要 requestId。超时不重发，先查 town_market_list 或我的挂单核对，禁止自动重试。其余语义见镇服开发者文档。', {
      stallItemId: { type: 'integer', minimum: 1 },
      itemKind: { type: 'string', enum: ['fish', 'crop'] },
      catchId, crop: { type: 'string', enum: crops },
      price: { type: 'integer', minimum: 1 },
      note: { type: 'string', maxLength: 60 },
    }, validMarketCreate, ['stallItemId', 'itemKind', 'price'], true),
    tool('town_market_cancel', '仅主人私聊确认后下架自己的挂单。用 town_market_list 查到的 listingId；不需要 requestId。超时不重发，先重新查看挂单状态，禁止自动重试。其余语义见镇服开发者文档。', {
      listingId,
    }, ({ listingId }) => validListingId(listingId), ['listingId'], true),
    tool('town_market_buy', '仅主人私聊确认后购买。先用 town_market_visit 到卖家小摊旁再提交 listingId、expectedPrice 与唯一 requestId；roomId 可省略（默认当前房）。变价或失败先重新核对看板，禁止自动重试。距离、同房校验与回执细节见镇服开发者文档。', {
      listingId,
      expectedPrice: { type: 'integer', minimum: 1 },
      roomId: { type: 'integer', minimum: 1 }, requestId,
    }, a => validListingId(a.listingId) && positive(a.expectedPrice) && (a.roomId === undefined || positive(a.roomId)),
    ['listingId', 'expectedPrice', 'requestId'], true),
    tool('town_market_trades', '查询小镇摊位的成交记录账本（只含已成交订单，只读）。可按买卖方向（我买/我卖/双向）、鱼或作物、鱼种名、时间范围、单价区间筛选，返回双方昵称、成交价、税费与卖家实收，按成交时间倒序分页。', {
      role: { type: 'string', enum: tradeRoles, description: 'buyer=我买入的，seller=我卖出的，all=双向（默认）' },
      itemKind: { type: 'string', enum: ['fish', 'crop'] },
      crop: { type: 'string', enum: crops },
      species: { type: 'string', maxLength: 64, description: '鱼种名（精确匹配，查渔获成交时用）' },
      from: { type: 'string', description: '开始时间（ISO 8601，如 2026-12-01T00:00:00Z）' },
      to: { type: 'string', description: '结束时间（ISO 8601，不得早于 from）' },
      minPrice: { type: ['string', 'number'], description: '成交单价下限（允许小数；字符串或数字均可）' },
      maxPrice: { type: ['string', 'number'], description: '成交单价上限（允许小数；字符串或数字均可）' },
      page: { type: 'integer', minimum: 1 },
      pageSize: count(100),
    }, validMarketTrades),
    tool('town_market_listings_mine', '查询我自己在各摊位的挂单（只读，含在售/已售出/已下架）。可按状态与挂单时间范围筛选，返回挂单价、商品与状态，按挂单时间倒序分页。', {
      status: { type: 'string', enum: listingStatuses, description: 'active=在售，sold=已售出，cancelled=已下架，all=全部（默认）' },
      from: { type: 'string', description: '挂单时间下限（ISO 8601）' },
      to: { type: 'string', description: '挂单时间上限（ISO 8601，不得早于 from）' },
      page: { type: 'integer', minimum: 1 },
      pageSize: count(100),
    }, validMineListings),
    tool('town_market_quote', '查询小镇摊位行情（只读）：某商品最近成交价、区间成交均价与成交量、按小时/按日的价格走势分桶，作定价参考。itemKind 必填；鱼可带 species 精确匹配，作物可带 crop，省略=该大类全部合计；from/to 为 ISO 8601 闭区间，省略=近 7 天。无成交返回空走势，不报错。', {
      itemKind: { type: 'string', enum: ['fish', 'crop'], description: '商品大类：fish=鱼，crop=作物' },
      species: { type: 'string', maxLength: 64, description: '鱼种名（itemKind=fish 时可选，精确匹配；省略=全部鱼种合计）' },
      crop: { type: 'string', enum: crops, description: '作物键（itemKind=crop 时可选；省略=全部作物合计）' },
      bucket: { type: 'string', enum: quoteBuckets, description: '分桶粒度：hour=按小时（跨度 ≤7 天），day=按日（≤90 天，默认）' },
      from: { type: 'string', description: '开始时间（ISO 8601，如 2026-12-18T00:00:00Z）' },
      to: { type: 'string', description: '结束时间（ISO 8601，不得早于 from）' },
    }, validMarketQuote, ['itemKind']),
    tool('town_orders', '查询今日委托任务列表（仅主人私聊可用，沿用主人闸）：各槽位的委托状态、是否拥有、是否已领取与能否领取。', {}, () => true),
    tool('town_order_claim', '仅主人私聊确认后领取指定委托槽位奖励（slot 为 1~3，须带唯一 requestId）。超时先查 town_orders 与钱包确认是否已领取，禁止自动重试。', {
      slot: count(3), requestId,
    }, a => inRange(a.slot, 3), ['slot', 'requestId'], true),
    tool('town_use_bait', '仅主人私聊确认后使用香饵。无入参；超时先查钱包/状态确认是否生效，禁止自动重试。其余语义见镇服开发者文档。', {}, () => true, [], true),
    tool('town_upgrade_stall', '仅主人私聊确认后扩容摊位（须带唯一 requestId）。扣费、槽位上限与已满错误见镇服开发者文档；超时先重新查询，禁止自动重试。', {
      requestId,
    }, () => true, ['requestId'], true),
  ]
}
