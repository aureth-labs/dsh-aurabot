import { readJson, writeJson } from '../../../src/core/store/index.ts'
import { normalizeSelection } from '../../../src/core/config/chat-model.ts'
import { effortId, modelKey } from '../../../src/core/config/chat-effort.ts'
import { assertTarget } from '../../../src/core/pipeline/target.ts'
import type { Target } from '../../../src/types/core/target.ts'
import type { ChatModelConfig, ChatModelChoice } from '../../../src/types/plugin/ctx.ts'

function key(target: Target, selfId: string) {
  assertTarget(target)
  if (!selfId?.trim()) throw new Error('选择会话模型需要已登录的机器人身份')
  return JSON.stringify([target.platform, target.botId, selfId, target.type, target.id])
}

export function modelPreferences(
  file: string,
  list: ChatModelConfig['list'],
  active = () => true,
): ChatModelConfig {
  const raw = readJson(file, {})
  let choices: Record<string, ChatModelChoice> = {}
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    for (const [id, value] of Object.entries(raw)) {
      const choice = normalizeSelection(value, true)
      if (!id.startsWith('[') || !choice) continue
      const { provider, model, reasoningEffort } = choice
      choices[id] = { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) }
    }
  }
  let available: Set<string> | undefined
  function save(id: string, choice: ChatModelChoice | null) {
    if (!active()) throw Error('模型服务已卸载')
    const next = { ...choices }
    if (choice) next[id] = choice
    else delete next[id]
    writeJson(file, next)
    choices = next
  }
  return {
    async list() {
      if (!active()) return []
      const rows = await list()
      if (!active()) return []
      available = new Set(rows.map(modelKey))
      return rows
    },
    get(target, selfId) {
      if (!active()) return null
      const choice = choices[key(target, selfId)]
      return choice && (!available || available.has(modelKey(choice))) ? { ...choice } : null
    },
    setEffort(target, selfId, choice, effort) {
      const id = key(target, selfId)
      const selected = choices[id]
      if (!selected || modelKey(selected) !== modelKey(choice)) throw Error('会话模型已更改')
      if (!effortId(effort)) throw Error('思考强度无效')
      save(id, { ...selected, reasoningEffort: effort })
    },
    set(target, selfId, choice) {
      const id = key(target, selfId)
      if (!choice) return save(id, null)
      const normalized = normalizeSelection(choice, true)
      if (!normalized) throw Error('需要指定供应商和模型')
      const { provider, model, reasoningEffort } = normalized
      if (choice.reasoningEffort && !reasoningEffort) throw Error('思考强度无效')
      save(id, { provider, model, ...(reasoningEffort ? { reasoningEffort } : {}) })
    },
  }
}
