import { AsyncLocalStorage } from 'node:async_hooks'
import type { Target } from '../../types/core/target.ts'
import type { BotRef } from './ref.ts'
import { targetOfRoom } from './room.ts'

// 机器人事件、定时任务和延迟回调共用同一个栈，最后进入的目标生效。
const active = new AsyncLocalStorage<BotRef>()

export function currentBotRef() {
  return active.getStore()
}

export function withBotRef<T>(ref: BotRef, fn: () => T) {
  return active.run(ref, fn)
}

// 只保留路由字段，不持有 Session 或调用方可修改的对象。空目标显式清除上层账号。
export function captureTarget(room: Target | string | null) {
  const source = typeof room === 'string' ? targetOfRoom(room) : room
  const target = source ? Object.freeze({
    platform: source.platform, botId: source.botId, type: source.type, id: source.id,
  }) : undefined
  return { target, run: <T>(fn: () => T): T => withBotRef(target, fn) }
}
