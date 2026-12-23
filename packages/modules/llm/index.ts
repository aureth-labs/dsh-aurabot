import { Schema } from '../../../src/core/config/shape/schema.ts'
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import { createLlmFacade } from '../../../src/core/llm/facade.ts'
import { askModel } from '../../../src/core/llm/index.ts'
import { listHostModels } from '../../../src/core/llm/catalog.ts'
import { modelPreferences } from './selection.ts'

export const scoped = true
export const reusable = true
export const Config = Schema.object({
  provider: Schema.string().title('模型提供方'),
  model: Schema.string().title('模型名称').description('与提供方一起填写，留空时沿用上级模型'),
  reasoningEffort: Schema.string().title('思考强度'),
})
export const name = '模型服务'
export const usage =
  '选择当前作用域的模型和思考档位。停用后仍可编辑，若当前作用域没有其他可用模型，机器人将不回复。生成、润色、改写和摘要会使用宿主提供的模型服务。'
export const description = '通过 DeepSeek Harness 提供生成、润色、改写和摘要'

export function apply(ctx: PluginContext) {
  if (Boolean(ctx.config?.provider?.trim()) !== Boolean(ctx.config?.model?.trim()))
    throw Error('请同时填写模型提供方和模型名称，或同时留空以继承上级设置')
  ctx.chat.providePolicy({
    model: ctx.config.provider?.trim()
      ? { provider: ctx.config.provider, model: ctx.config.model, reasoningEffort: ctx.config.reasoningEffort }
      : null,
  })
  ctx.provide(
    'llm',
    createLlmFacade({
      config: {
        model: modelPreferences(
          ctx.dataDir('chat-models.json'),
          () => ctx.signal.aborted ? Promise.resolve([]) : listHostModels(ctx.harness),
          () => ctx.scope.isActive,
        ),
      },
      ask: async (options) => askModel(ctx.harness, {
        cfg: ctx.root.config,
        ...options,
        signal: options.signal ? AbortSignal.any([ctx.signal, options.signal]) : ctx.signal,
      }),
      log: ctx.logger,
    }),
  )
}
