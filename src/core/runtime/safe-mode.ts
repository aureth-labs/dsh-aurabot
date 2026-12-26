// 启动选项只限制本次进程，绝不改动用户的分组、实例开关或配置快照。
export function safeLaunch(args: readonly string[], env = process.env) {
  return env.AURABOT_SAFE_MODE === '1' || args.some(arg => ['save', 'safe', '--safe'].includes(arg))
}

export function safeMode(cfg: { safeMode?: boolean }) {
  return cfg.safeMode === true || process.env.AURABOT_SAFE_MODE === '1'
}
