import { defineTool } from '../../tools/tools.js'

// 两种线路共用权限边界。其余涉及账户资产的交易工具也不能用 town_call 绕过。
export const privateEconomy = new Set([
  'town_wallet', 'town_shop', 'town_shop_buy', 'town_sell', 'town_buy_rod', 'town_list_rods',
  'town_orders', 'town_order_claim', 'town_use_bait', 'town_upgrade_stall',
  'town_market_create', 'town_market_cancel', 'town_market_buy',
])
const crops = ['radish', 'carrot', 'wheat', 'rice']
const itemKeys = ['bait', 'fertilizer', ...crops]
const requestId = { type: 'string', minLength: 1, maxLength: 128, description: '每笔交易唯一编号，核对原单须原样复用' }
const count = maximum => ({ type: 'integer', minimum: 1, maximum })
const inRange = (value, max) => Number.isSafeInteger(value) && value >= 1 && value <= max
const catchId = { type: 'string', pattern: '^[1-9][0-9]{0,18}$', description: '渔获实例编号，不能用鱼种编号' }
const validCatch = id => typeof id === 'string' && /^[1-9][0-9]{0,18}$/.test(id) && BigInt(id) <= 9223372036854775807n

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

export function economyTools({ invoke, recheck }) {
  function tool(name, description, properties, validate, required = [], write = false) {
    return defineTool({
      name, description, properties, required,
      execute: async (args, exec) => {
        if (Object.keys(args).some(key => !Object.hasOwn(properties, key))
          || required.some(key => !Object.hasOwn(args, key))) {
          return { ok: false, message: '请按工具说明提供完整参数，不要指定账号或角色' }
        }
        if (write && (typeof args.requestId !== 'string' || !args.requestId.trim()
          || args.requestId.trim() !== args.requestId || args.requestId.length > 128 || args.requestId.includes('\0'))) {
          return { ok: false, message: '请提供 1 至 128 字的唯一 requestId，首尾不留空格' }
        }
        if (!validate(args)) return { ok: false, message: '参数不合法，请核对商品、数量、报价或渔获编号' }
        const result = await invoke(name, args, { signal: exec?.signal, noRetry: write })
        const denied = await recheck()
        if (denied) return denied
        if (!result.ok) return result
        if (!result.data || typeof result.data !== 'object' || Array.isArray(result.data)) {
          return { ok: false, message: write ? '未收到有效交易回执，请先核对钱包，不要重复下单' : '镇服没有返回有效数据' }
        }
        return { ...result, message: (write ? '镇服交易回执：' : '镇服查询结果：') + JSON.stringify(result.data) }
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
  ]
}
