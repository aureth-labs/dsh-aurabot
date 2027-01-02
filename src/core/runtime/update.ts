import type { DownloadFetch } from '../net/github-download.ts'
import { frameworkName, frameworkVersions, npmVersionPage, type NpmRelease } from './npm-framework.ts'
import { compareVersions, isStableV2Tag } from './release-policy.ts'
export { compareVersions } from './release-policy.ts'

export const validCommit = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{40}$/.test(v)
type Channel = 'development' | 'stable' | 'source'
interface Options {
  pkg: { name: string; version: string }
  log?: { debug(...args: unknown[]): void }
  fetchImpl?: DownloadFetch
  channel?: () => Channel
  commit?: string
}
type Lookup = { force?: boolean; signal?: AbortSignal }

export function createUpdateChecker({
  pkg, log, fetchImpl = fetch, channel = () => 'development', commit = '',
}: Options) {
  const currentCommit = validCommit(commit) ? commit : ''
  let cache: { until: number; rows: Promise<NpmRelease[]> } | undefined
  async function versions({ force = false, signal }: Lookup = {}) {
    if (pkg.name !== frameworkName) throw Error('框架包名与 npm 不匹配')
    // A cancellable install always gets a fresh snapshot of its own. Page checks
    // share one request even when the user switches between Overview and About.
    if (signal) return frameworkVersions(pkg.version, signal, fetchImpl)
    if (cache && (cache.until === Infinity || (!force && cache.until > Date.now()))) return cache.rows
    const entry = { until: Infinity, rows: frameworkVersions(pkg.version, undefined, fetchImpl) }
    cache = entry
    try {
      const rows = await entry.rows
      entry.until = Date.now() + 5 * 60_000
      return rows
    } catch (error) {
      entry.until = Date.now() + 15_000
      throw error
    }
  }
  async function check(options: Lookup = {}) {
    const mode = channel()
    const result = {
      current: pkg.version, currentCommit, latest: '', newer: false, channel: mode, provider: 'npm', ok: true,
    }
    try {
      const rows = await versions(options)
      const target = rows.find(row => row.tags.length && (mode !== 'stable' || isStableV2Tag('v' + row.version)))
      if (!target && mode === 'stable') return { ...result, message: 'npm 暂无 V2 稳定版' }
      if (!target) throw Error('npm 没有可用的 V2 发布标签')
      const diff = compareVersions(target.version, pkg.version)
      return {
        ...result, latest: target.version, newer: diff > 0, tag: target.tags[0],
        releases: npmVersionPage(target.version), integrity: target.integrity,
        ...(diff < 0 && { message: '当前版本高于 npm 渠道版本 v' + target.version }),
      }
    } catch (error) {
      options.signal?.throwIfAborted()
      log?.debug('npm 更新检查失败', String(error))
      return { ...result, ok: false, message: '暂时无法从 npm 获取 V2 版本，请检查网络后重试。' }
    }
  }
  return Object.assign(check, { versions })
}

export function changelogSection(text: string, version: string) {
  const lines = text.split(/\r?\n/)
  const start = lines.findIndex((line) => line.match(/^##\s+v?([^\s]+)(?:\s|$)/)?.[1] === version)
  if (start < 0) return ''
  const end = lines.findIndex((line, i) => i > start && /^##\s/.test(line))
  return lines
    .slice(start + 1, end < 0 ? undefined : end)
    .join('\n')
    .trim()
}
