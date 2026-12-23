import { AsyncLocalStorage } from 'node:async_hooks'
import type { Target } from '../../../types/core/target.ts'
import type { ModuleRecord } from '../loader.ts'

// 持有这一代的记录。移动后同名实例即使已启动，原任务也不能借用它的上下文。
const execution = new AsyncLocalStorage<{ owner: ModuleRecord; caller?: ModuleRecord } | undefined>()
const rendering = new AsyncLocalStorage<boolean>()
const target = new AsyncLocalStorage<Record<string, unknown>>()

// 纯渲染仅继承当前事件的目标和发起者，不携带 Session 方法、连接或历史。
export function withRenderTarget<T>(session: any, fn: () => T): T {
  if (!session?.target || !session.bot) return fn()
  const { platform, botId, type, id } = session.target
  if (platform !== session.bot.platform || botId !== session.bot.id) return fn()
  return target.run({
    target: { platform, botId, type, id }, platform, botId, type,
    channelId: session.channelId, guildId: session.guildId, isPrivate: type === 'private',
    selfId: session.bot.selfId, userId: session.userId, authority: session.authority,
  }, fn)
}

export const renderTarget = () => target.getStore()

// 合并回复的每位发言人都必须符合过滤条件。外发给其他会话时不能借用原会话的身份。
const replies = new AsyncLocalStorage<{
  target: Target
  guildId?: string
  users: string[]
  rank: (user: string) => number | undefined
}>()
export function withReplyActors<T>(target: Target, users: string[],
  rank: (user: string) => number | undefined, fn: () => T, guildId?: string): T {
  return replies.run({ target, guildId, users: [...users], rank }, fn)
}
export function replyActors(target?: Target) {
  const reply = replies.getStore()
  const room = reply?.target
  if (room && target && room.platform === target.platform && room.botId === target.botId &&
      room.type === target.type && room.id === target.id) return reply
}

// 清理逻辑也要识别已失效的代次，防止迟到的异步回调被当作宿主任意创建资源。
export const pluginExecution = () => execution.getStore()?.owner

export function executingPlugin() {
  const record = execution.getStore()?.owner
  if (record?.stopped) throw Error('插件已停止：' + record.key)
  return record
}

export function runPlugin<T>(record: ModuleRecord | undefined, fn: () => T): T {
  if (record?.stopped) throw Error('插件已停止：' + record.key)
  return execution.run(record ? { owner: record } : undefined, fn)
}

// 网络与资源归提供者管理。纯渲染仍以最初请求生成内容的插件为准。
export function runService<T>(owner: ModuleRecord, fn: () => T): T {
  const caller = renderingCaller()
  return execution.run({ owner, caller }, fn)
}

export function renderingCaller() {
  const owner = executingPlugin()
  const caller = execution.getStore()?.caller
  if (caller?.stopped) throw Error('插件已停止：' + caller.key)
  return caller ?? owner
}

export function renderContent<T>(fn: () => T) {
  if (rendering.getStore()) throw Error('渲染器不能递归发起渲染')
  return rendering.run(true, fn)
}

export function assertSendable() {
  if (rendering.getStore()) throw Error('渲染器只能返回消息内容，不能发送消息')
  executingPlugin()
}
