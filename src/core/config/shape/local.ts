import type { AurabotConfig } from './defaults.ts'

// local.* 是兼容旧面板的运行状态。旧视频供应商 local 是默认值，也不代表用户选过脚本。
export function scriptSelected(cfg: AurabotConfig, slot: string, instance?: string) {
  switch (slot) {
    case 'tts': {
      if (!instance) return cfg.voice?.engine === 'script'
      const rows = cfg.ext?.voice?.instances
      return Array.isArray(rows) && rows.find(row => row?.id === instance)?.config?.engine === 'script'
    }
    case 'asr': return cfg.voice?.asrApi?.provider === 'script'
    case 'image': return cfg.imageGen?.provider === 'script'
    case 'video': return cfg.video?.provider === 'script'
    case 'song': return (cfg.ext?.song?.provider ?? cfg.song?.provider) === 'script'
    default: return false
  }
}
