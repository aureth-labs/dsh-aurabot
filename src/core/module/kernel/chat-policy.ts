import { CHAT_MODEL_EFFORTS, normalizeSelection } from '../../config/chat-model.ts'
import { readPersona, safeId } from '../../../persona/personas.ts'
import type { ChatPolicyDefaults } from '../../../types/plugin/ctx.ts'
import type { ChatPolicy } from '../context/chat-policy.ts'
import type { ModuleRecord } from '../loader.ts'
import type { groupState } from './groups.ts'
import type { createGroupAccess } from './group-access.ts'

type State = ReturnType<typeof groupState>
type Access = Pick<ReturnType<typeof createGroupAccess>, 'allows' | 'filtered'>
type Policy = Omit<ChatPolicy, 'signature'>

// 主配置被放入子组时，根服务继续使用框架默认值，不占用任何配置 UUID。
export const rootPolicies = new Map([
  ['aurabot-default-persona', 'persona'],
  ['aurabot-default-llm', 'llm'],
])

// 只保留启动时校验过的值。每条消息查询时不执行插件代码，也不持有插件传入的对象。
export function provideChatPolicy(rec: ModuleRecord | undefined, defaults: ChatPolicyDefaults,
  accepts?: (input: any) => boolean) {
  if (!rec?.def.scoped) throw Error('提供聊天策略需要声明 scoped = true')
  if (rec.stopped || rec.exports !== null) throw Error('请在插件启动时注册聊天策略')
  if (rec.chatDefaults) throw Error('同一实例只能注册一次聊天策略')
  if (!defaults || typeof defaults !== 'object' || Array.isArray(defaults) ||
      Object.keys(defaults).some(k => k !== 'personaId' && k !== 'model') ||
      (defaults.personaId === undefined && defaults.model === undefined))
    throw Error('聊天策略需要提供 personaId 或 model')
  const values: ChatPolicyDefaults = {}
  if (defaults.personaId !== undefined) {
    const id = defaults.personaId
    if (id !== null && (!id || safeId(id) !== id || !readPersona(id)))
      throw Error('所选人格卡不存在，请重新选择人格')
    values.personaId = id
  }
  if (defaults.model !== undefined) {
    const model = normalizeSelection(defaults.model)
    if (defaults.model !== null && (!model || !CHAT_MODEL_EFFORTS.includes(defaults.model.reasoningEffort ?? '')))
      throw Error('请检查聊天策略的模型提供方、模型名称和思考强度')
    values.model = model && Object.freeze(model)
  }
  rec.chatDefaults = { values: Object.freeze(values), accepts, generation: Symbol(rec.key) }
}

// 只有当轮选中的策略实例可以贡献相应工具和提示词。旧回合不能引用热重载后的同名实例。
export function policyContributor(rec: ModuleRecord, where: any) {
  if (rec.moduleId === 'chat') return rec.key === (where?.chatInstance ?? 'chat')
  // 人格编辑和工具由主实现统一提供，分组实例只贡献选择，不重复注册。
  if ((rootPolicies.get(rec.moduleId) ?? rec.moduleId) === 'persona' && rec.source === 'builtin' && !rec.instance)
    return where?.personaInstance !== null
  const policy = rec.chatDefaults
  if (!policy) return true
  if (where?.personaInstance === undefined && where?.modelInstance === undefined)
    return rec.source === 'builtin' && !rec.instance && (rec.moduleId === 'persona' || rec.moduleId === 'llm')
  return (where?.personaInstance === rec.key && where.personaGeneration === policy.generation) ||
    (where?.modelInstance === rec.key && where.modelGeneration === policy.generation)
}

// 结构变化时重建索引。运行中的策略声明随实例一起注册和回收。
export function indexChatPolicies(tree: State, isAdapter: (id: string) => boolean,
  live: ReadonlyMap<string, ModuleRecord>) {
  const boundaries = new Set<string>()
  const providers = new Map<string, string[]>()
  for (const [key, row] of tree.placement) {
    const group = row.ancestors.at(-1) ?? ''
    if (row.id === 'chat' || isAdapter(row.id)) boundaries.add(group)
    if (!live.get(key)?.chatDefaults) continue
    if (!providers.has(group)) providers.set(group, [])
    providers.get(group)!.push(key)
  }

  for (const keys of providers.values())
    keys.sort((a, b) => tree.placement.get(a)!.order - tree.placement.get(b)!.order)
  const defaults = ['llm', 'persona', ...rootPolicies.keys()].filter(id =>
    !tree.placement.has(id) && live.get(id)?.source === 'builtin' && live.get(id)?.chatDefaults)
  if (defaults.length) providers.set('', [...providers.get('') ?? [], ...defaults])

  return function select(chat: string, input: unknown, access: Access,
    preference?: (key: string) => unknown): ChatPolicy {
    function extend(base: Policy, group: string) {
      let result = base
      for (const key of providers.get(group) ?? []) {
        const rec = live.get(key)
        const entry = rec?.chatDefaults
        if (!entry || !rec.exports || rec.stopped || !access.allows(key, input) ||
            (entry.accepts && !entry.accepts(input))) continue
        const { personaId, model: configured } = entry.values
        // 留空的模型服务也可以为当前账号和房间保存独立选择。
        const override = configured !== undefined && preference ? normalizeSelection(preference(key), true) : null
        const model = override ?? configured
        // 同组按树序取第一份明确的值。留空的主配置仅在没有上级来源时提供默认行为。
        if (personaId ? (!result.personaId || result.personaInstance === base.personaInstance)
            : personaId === null && !rec.instance && !result.personaInstance)
          result = { ...result, personaInstance: key, personaGeneration: entry.generation, personaId: personaId ?? undefined }
        if (model ? (!result.model || result.modelInstance === base.modelInstance)
            : model === null && !result.modelInstance && (!rec.instance ||
              (!group && rec.source === 'builtin' && rec.moduleId === 'llm')))
          result = { ...result, modelInstance: key, modelGeneration: entry.generation, model: model ?? undefined }
      }
      return result
    }

    const path = tree.placement.get(chat)?.ancestors ?? []
    let chosen = extend({ personaInstance: null, modelInstance: null }, '')
    for (const group of path) chosen = extend(chosen, group)
    if (!path.length) {
      // 根聊天按树序选一条明确受过滤器限定的配置路径。分支缺项继承祖先，
      // 不从另一个分支拼装。存在独立聊天或适配器的分支即使暂时关闭也不借用。
      const stack = [{ group: '', parent: chosen, scoped: false }]
      while (stack.length) {
        const { group, parent, scoped } = stack.pop()!
        const policy = group ? extend(parent, group) : parent
        if (scoped && policy !== parent) {
          chosen = policy
          stack.length = 0
        }
        const children = tree.branches.get(group) ?? []
        for (let i = children.length - 1; i >= 0; i--) {
          const child = children[i]
          if (!boundaries.has(child))
            stack.push({ group: child, parent: policy, scoped: scoped || access.filtered(child) })
        }
      }
    }
    return { ...chosen, signature: JSON.stringify(chosen) }
  }
}
