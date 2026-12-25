// 按聊天选模型：主人在面板 / 配置里指定「哪个私聊、哪个群、所有私聊、所有群」各用哪个模型。纯函数。
//
// 配置 cfg.chatModels：
//   privateDefault / groupDefault：{ provider, model, reasoningEffort? }，空 = 不单独指定
//   privates：{ QQ号: 选择 }   groups：{ 群号: 选择 }
// 查找顺序（前一级没写或不可用就退到下一级）：
//   这个私聊（QQ 号）> 这个群（群号）> 所有私聊 / 所有群默认 > 全局模型（面板「聊天用的模型」或 DSH 默认）
// 只有主人能改这份配置（面板 / config.json）；聊天里的人说什么都不会换模型。

export const CHAT_MODEL_EFFORTS = ['', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v)
const str = (v) => (typeof v === 'string' ? v.trim() : '')

/** 一条选择：provider 和 model 都有才算数，否则 null（= 没指定）。 */
export function normalizeSelection(v) {
  if (!isObj(v)) return null
  const provider = str(v.provider)
  const model = str(v.model)
  if (!provider || !model) return null
  const effort = CHAT_MODEL_EFFORTS.includes(v.reasoningEffort) ? v.reasoningEffort : ''
  return { provider, model, reasoningEffort: effort }
}

function normalizeMap(v) {
  const out = {}
  if (!isObj(v)) return out
  for (const [k, sel] of Object.entries(v)) {
    const raw = String(k).trim()
    const id = /^[a-z][a-z0-9-]*:(private|group):/.test(raw) ? raw : raw.replace(/\D/g, '')
    const s = normalizeSelection(sel)
    if (id && s) out[id] = s
  }
  return out
}

const EMPTY = () => ({ provider: '', model: '', reasoningEffort: '' })

/** 配置归一化：坏数据一律当没写。 */
export function normalizeChatModels(raw) {
  const r = isObj(raw) ? raw : {}
  return {
    privateDefault: normalizeSelection(r.privateDefault) || EMPTY(),
    groupDefault: normalizeSelection(r.groupDefault) || EMPTY(),
    privates: normalizeMap(r.privates),
    groups: normalizeMap(r.groups),
  }
}

/**
 * 这个聊天该用哪个模型。
 * @param {object} cfg 插件配置
 * @param {{kind:string, userId?:string, groupId?:string}} chat
 * @param {{provider:string, model:string}[]|null} [available] DSH 里现有的模型；给了（且非空）就跳过已经不存在的
 * @returns {{provider:string, model:string, reasoningEffort:string, source:'private'|'group'|'privateDefault'|'groupDefault'}|null} null = 没有专门设置，用全局模型
 */
export function resolveChatModel(cfg, chat, available = null) {
  if (!chat) return null
  const c = normalizeChatModels(cfg?.chatModels)
  const ok = (s) => Boolean(s) && (!Array.isArray(available) || available.length === 0 || available.some((m) => m.provider === s.provider && m.model === s.model))
  let order = []
  if (chat.kind === 'private') {
    const keys = [String(chat.chatId || ''), String(chat.userId ?? '')].filter(Boolean)
    order = [['private', keys.map((k) => c.privates[k]).find(Boolean)], ['privateDefault', normalizeSelection(c.privateDefault)]]
  } else if (chat.kind === 'group') {
    const keys = [String(chat.chatId || ''), String(chat.groupId ?? '')].filter(Boolean)
    order = [['group', keys.map((k) => c.groups[k]).find(Boolean)], ['groupDefault', normalizeSelection(c.groupDefault)]]
  }
  for (const [source, sel] of order) if (ok(sel)) return { ...sel, source }
  return null
}

const QQ_CHAT_KEY = /^(private|group):(\d+)$/

/** 从会话的 model/selection 事件中提取模型与思考强度。 */
export function extractModelSelectionEvent(event) {
  if (!isObj(event) || event.type !== 'model/selection' || !isObj(event.data)) return null
  const provider = str(event.data.provider)
  const model = str(event.data.model)
  if (!provider || !model) return null
  const reasoningEffort = typeof event.data.reasoningEffort === 'string' ? event.data.reasoningEffort.trim() : ''
  return { provider, model, reasoningEffort }
}

/** 判定 QQ 会话网页端发出的 model/selection 事件是否需要反向同步到按聊天配置。 */
export function syncChatModelFromSessionEvent({ cfg, chatId, event, lastApplied = null, isApplying = false }) {
  if (isApplying) return null
  const match = QQ_CHAT_KEY.exec(String(chatId || ''))
  if (!match) return null
  const sel = extractModelSelectionEvent(event)
  if (!sel) return null
  if (
    lastApplied
    && lastApplied.provider === sel.provider
    && lastApplied.model === sel.model
    && (lastApplied.reasoningEffort || '') === sel.reasoningEffort
  ) {
    return null
  }
  const [, kind, id] = match
  const nextChatModels = normalizeChatModels(cfg?.chatModels)
  const bucket = kind === 'private' ? 'privates' : 'groups'
  const effortForModel = CHAT_MODEL_EFFORTS.includes(sel.reasoningEffort) ? sel.reasoningEffort : ''
  const nextEntry = { provider: sel.provider, model: sel.model, reasoningEffort: effortForModel }
  const prevEntry = nextChatModels[bucket][id]
  const modelChanged = !prevEntry
    || prevEntry.provider !== nextEntry.provider
    || prevEntry.model !== nextEntry.model
    || (prevEntry.reasoningEffort || '') !== nextEntry.reasoningEffort

  const mKey = JSON.stringify([sel.provider, sel.model])
  const prevEfforts = isObj(cfg?.chatEfforts) ? cfg.chatEfforts : {}
  const prevChatEfforts = isObj(prevEfforts[chatId]) ? prevEfforts[chatId] : {}
  const prevEffortVal = prevChatEfforts[mKey]
  let effortChanged = false
  let nextChatEfforts = prevEfforts

  if (sel.reasoningEffort && !effortForModel) {
    if (prevEffortVal !== sel.reasoningEffort) {
      nextChatEfforts = {
        ...prevEfforts,
        [chatId]: { ...prevChatEfforts, [mKey]: sel.reasoningEffort },
      }
      effortChanged = true
    }
  } else if (prevEffortVal !== undefined) {
    const rest = { ...prevChatEfforts }
    delete rest[mKey]
    nextChatEfforts = { ...prevEfforts }
    if (Object.keys(rest).length) nextChatEfforts[chatId] = rest
    else delete nextChatEfforts[chatId]
    effortChanged = true
  }

  if (!modelChanged && !effortChanged) return null
  nextChatModels[bucket] = { ...nextChatModels[bucket], [id]: nextEntry }
  return {
    next: { ...cfg, chatModels: nextChatModels, chatEfforts: nextChatEfforts },
    selection: sel,
    bucket,
    id,
  }
}
