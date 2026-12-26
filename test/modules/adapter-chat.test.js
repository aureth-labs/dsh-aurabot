import assert from 'node:assert/strict'
import test from 'node:test'
import { adapterChatPolicy, adapterChatSettings, normalizeAdapterChats } from '../../src/core/config/adapter-chat.ts'
import { mergeFromPanel, publicConfig } from '../../src/core/config/panel.ts'
import { normalize } from '../../src/core/config/state/normalize.ts'
import { migrateOneBot } from '../../src/core/config/state/migrate-onebot.ts'

const first = 'adapter-onebot'
const second = 'adapter-onebot@another'
const model = { provider: 'provider', model: 'model-id', reasoningEffort: 'high' }
const selection = { personaId: 'a', model, timeContext: false, waitMode: 'off' }

test('适配器对话设置只保存明确的选项，沙盒始终使用内置配置', () => {
  const rows = normalizeAdapterChats({
    [first]: { ...selection, unrelated: true },
    [second]: { personaId: ' ', waitMode: 'wrong', timeContext: 'false', model: { model: 'no-provider' } },
    'adapter-sandbox': selection,
    constructor: selection,
  })
  assert.deepEqual(rows, { [first]: selection })
  assert.notEqual(rows[first].model, model)
})

test('同一平台两份独立适配器设置可保存、恢复继承，不增加三份插件配置', () => {
  const base = normalize({ canvasInitialized: true, modules: { [first]: { enabled: true } },
    ext: { [first]: { instances: [{ id: 'another', enabled: false }] } } })
  const saved = mergeFromPanel(base, { adapterChat: { [first]: selection, [second]: { personaId: 'b' } } })
  assert.deepEqual(publicConfig(saved).adapterChat, { [first]: selection, [second]: { personaId: 'b' } })
  assert.deepEqual(saved.modules, base.modules)
  const changed = mergeFromPanel(saved, { adapterChat: { [second]: { personaId: 'b' } } })
  assert.deepEqual(changed.adapterChat, { [second]: { personaId: 'b' } })
  assert.deepEqual(mergeFromPanel(changed, { adapterChat: {} }).adapterChat, {})
  assert.deepEqual(saved.adapterChat[first], selection)
})

test('覆盖沿用服务的运行代次，显式会话选择优先，也不绕过已停用或被过滤的服务', () => {
  const old = { modelInstance: 'llm', personaInstance: 'persona', model: { model: 'old' },
    personaId: 'old', personaGeneration: Symbol(), modelGeneration: Symbol(), signature: 'base' }
  const next = adapterChatPolicy(old, selection)
  assert.equal(next.model, model)
  assert.equal(next.personaId, 'a')
  assert.equal(next.modelGeneration, old.modelGeneration)
  assert.equal(next.personaGeneration, old.personaGeneration)
  assert.notEqual(next.signature, old.signature)
  assert.equal(adapterChatPolicy(old, selection, true).model, old.model)
  assert.equal(adapterChatPolicy(old), old)
  const off = adapterChatPolicy({ modelInstance: null, personaInstance: null, signature: 'off' }, selection)
  assert.equal(off.model, undefined)
  assert.equal(off.personaId, undefined)
})

test('私聊等待方式和时间提示不改变其他实例或覆盖同级配置项', () => {
  const cfg = { ext: { chat: { timeContext: true, other: 'keep' } }, chat: { inputWait: { mode: 'fixed', quietSec: 6 } } }
  const own = adapterChatSettings(cfg, selection)
  assert.deepEqual(own.ext.chat, { timeContext: false, other: 'keep' })
  assert.deepEqual(own.chat.inputWait, { mode: 'off', quietSec: 6 })
  assert.equal(cfg.chat.inputWait.mode, 'fixed')
  assert.equal(cfg.ext.chat.timeContext, true)
  assert.equal(adapterChatSettings(cfg, { personaId: 'b' }), cfg)
})

test('旧版 OneBot 实例迁移保留对话设置，遇到冲突不覆盖目标值', () => {
  const old = 'adapter-qq-onebot-v11'
  const cfg = () => ({ modules: { [old]: { enabled: true } }, adapterChat: { [old + '@another']: selection } })
  const ok = cfg()
  migrateOneBot(ok)
  assert.deepEqual(ok.adapterChat, { [second]: selection })
  const clash = cfg()
  clash.adapterChat[second] = { personaId: 'b' }
  assert.throws(() => migrateOneBot(clash), /对话设置冲突/)
  assert.equal(clash.adapterChat[second].personaId, 'b')
})
