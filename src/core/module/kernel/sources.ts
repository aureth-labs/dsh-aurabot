import { frameworkDefaults } from '../../config/plugin-sections.ts'
import { sandboxAdapterId } from '../../bot/sandbox.ts'
import { sep } from 'node:path'
import { packageName, type ReusablePolicy } from '../../config/canvas/tree.ts'
import { developmentPlugins, linkedRepository } from '../dev-repositories.ts'
import { scanUser, userDir, type ModuleDef, type UserModule } from '../loader.ts'
import { panelMetadata } from './panel-metadata.ts'

// 恢复与日常加载共享来源选择。切换开发模式只替换入口，配置仍用原来的 ID。
export function pluginSources(builtins: ReadonlyMap<string, ModuleDef>) {
  const devDir = process.env.AURABOT_DEV === '1' && process.env.AURABOT_DEV_PLUGINS
  const roots = devDir ? [userDir(), devDir] : [userDir()]
  const linked = devDir ? linkedRepository(process.env.AURABOT_DEV_REPOSITORY || '') : undefined
  if (linked && !linked.modules.startsWith(devDir + sep)) roots.push(linked.modules)
  function scanSources() {
    const selected = new Map<string, UserModule>(scanUser().map(source => [source.id, source]))
    if (!devDir) return selected
    for (const source of developmentPlugins(devDir, linked)) {
      const previous = selected.get(source.id)
      if (builtins.has(source.id) || previous?.localDevelopment) continue
      selected.set(source.id, { ...source, localDevelopment: true, hasInstalledCopy: !!previous })
    }
    return selected
  }
  return { devDir, roots, scanSources }
}

// 只读取本机静态声明。缺包时保留离线配置，实际运行仍受加载器限制。
export function restorePolicy(builtins: ModuleDef[]): ReusablePolicy {
  const flags = new Map(builtins.map(def => [packageName(def.id), def.reusable === true]))
  let sources: Map<string, UserModule> | undefined
  return id => {
    const key = packageName(id)
    if (flags.has(key)) return flags.get(key)
    sources ??= pluginSources(new Map(builtins.map(def => [def.id, def]))).scanSources()
    const matches = [...sources.values()].filter(source => packageName(source.id) === key)
    if (!matches.length) return undefined
    const allowsCopies = matches.every(source => panelMetadata(source).reusable === true)
    flags.set(key, allowsCopies)
    return allowsCopies
  }
}

// 发现包不等于添加配置。只有框架负责在空档案中安装这一组初始能力。
//
// 这份清单只包含启动控制台和默认陪伴态确实需要的能力。模型、人格、
// 聊天、记忆、表情包等作用域覆盖能力必须由用户在插件配置中主动添加，
// 否则空档案会被悄悄填满一批用户从未选择过的配置。
const initialPlugins = new Set([
  'hook', 'logger', 'database-sqlite', 'database', 'subscriptions', 'http', 'browser', 'ffmpeg',
  'voice', 'imagegen', 'asr', 'outbound-filter', sandboxAdapterId,
])

export function frameworkDefault(id: string, builtin?: ModuleDef) {
  return !!builtin && frameworkDefaults.has(id)
}

export function defaultSwitch(id: string, builtin?: ModuleDef) {
  return !!builtin && (builtin.kind !== 'adapter' || id === sandboxAdapterId) &&
    !['filter', 'server-satori', 'imagegen', 'video', 'song'].includes(id)
}

export function initialSwitches(definitions: ModuleDef[]) {
  return new Map(definitions.filter(def => initialPlugins.has(def.id)).map(def => [def.id, def.id !== 'imagegen']))
}
