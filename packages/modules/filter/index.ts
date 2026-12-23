import { Schema } from '../../../src/core/config/shape/schema.ts'

export const name = '过滤器'
export const version = '1.0.0'
export const scoped = true
export const reusable = true
export const config = Schema.object({ rule: Schema.any().role('filter-rule').title('过滤条件') })
export const usage = '启用后，本组与全部下级分组只接收符合条件的事件。多个过滤器需要同时通过。'

// 规则由内核在业务分发前统一求值。不能在 apply 里监听消息，
// 否则启动次序、配置错误或重载空窗都可能让同组插件收到未过滤的消息。
export function apply() {}
