import type { PluginContext } from '../../../src/types/plugin/ctx.ts'
import { executingPlugin } from '../../../src/core/module/context/execution.ts'
import { installTimerHook } from '../../../src/core/module/context/timer-hook.ts'
import { installNetworkHook } from '../../../src/core/module/context/network-hook.ts'

export const name = 'Hook'
export const usage = '固定在根分组。仅对正在运行的 AuraBot 插件接管 Node.js 全局 fetch、WebSocket、setTimeout 和 setInterval。网络请求使用执行分组的 Clash 策略，停用实例时取消请求、关闭连接并清理定时器。宿主调用、独立的 Axios 和 ws 包、浏览器及 Python 不受影响。'
export const description = '在插件所在分组接管 Node 原生 fetch、WebSocket 和定时器，关闭插件时回收对应资源。'
export const reusable = false
export const scoped = true

export function apply(ctx: PluginContext) {
  const resolve = executingPlugin()?.network
  if (!resolve) throw Error('Hook 需要框架运行上下文')
  ctx.effect(() => installTimerHook(resolve))
  ctx.effect(() => installNetworkHook(resolve))
}
