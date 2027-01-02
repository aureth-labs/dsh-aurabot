import { updateJson } from '../net/update-fetch.ts'
import type { GithubMirrorOptions } from '../config/github-mirrors.ts'
import type { DownloadTransport } from '../net/github-download.ts'
import { compareVersions } from './release-policy.ts'
import { githubRows, packagesOf } from './release-assets.ts'
export { packagesOf, type PackageRelease } from './release-assets.ts'

const cache = new Map<string, { until: number; rows: Promise<any[]> }>()
function timeout(signal?: AbortSignal) {
  const limit = AbortSignal.timeout(12000)
  return signal ? AbortSignal.any([signal, limit]) : limit
}

async function github(
  repo: string,
  signal: AbortSignal | undefined,
  mirrors: GithubMirrorOptions,
  fetcher?: DownloadTransport['fetcher'],
) {
  if (!/^[\w-]+\/[\w.-]+$/.test(repo)) throw Error('无效仓库')
  const key = JSON.stringify([repo, mirrors])
  const hit = cache.get(key)
  if (hit && hit.until > Date.now()) return hit.rows
  const load = () => githubRows(repo, url => updateJson(url, timeout(signal), mirrors, fetcher))
  if (signal) return load()
  if (cache.size >= 16) cache.delete(cache.keys().next().value!)
  const rows = load().catch((e) => {
    cache.delete(key)
    throw e
  })
  cache.set(key, { until: Date.now() + 300000, rows })
  return rows
}

export async function pluginVersions(
  entry: { version: string; artifact: { url: string } },
  transport?: DownloadTransport,
) {
  const match =
    /^https:\/\/github\.com\/([\w-]+\/[\w.-]+)\/releases\/download\/([\w.-]+-v)([^/]+)\/([^/]+)$/.exec(
      entry.artifact.url,
    )
  if (!match || match[3] !== entry.version || match[4] !== match[2] + match[3] + '.zip') return []
  const [, repo, prefix] = match
  return packagesOf(
    await github(repo, undefined, transport?.mirrors || {}, transport?.fetcher),
    repo,
    prefix,
  ).filter((p) => compareVersions(p.version, entry.version) < 0)
}
