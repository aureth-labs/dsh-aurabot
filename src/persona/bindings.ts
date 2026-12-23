import type { Target, TargetType } from '../types/core/target.ts'

export interface PersonaTarget {
  platform: string
  botId?: string
  type?: TargetType | 'user'
  id?: string
}
export function bindingKey(scope: PersonaTarget): string {
  return JSON.stringify([scope.platform, scope.botId || '', scope.type || '', scope.id || ''])
}

// 未进入聊天策略的入口只使用全局默认卡。分组内的实际人格由当轮策略确定。
export function boundPersona(
  cfg: { persona?: { current?: string } },
  _target: Target,
  _senderId = '',
): string {
  return cfg.persona?.current || ''
}
