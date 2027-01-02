import type { DownloadFetch } from '../net/github-download.ts'
import { compareVersions, isStableV2Tag, sameFrameworkChannel, v2ReleaseKind } from './release-policy.ts'

export const frameworkName = 'dsh-aurabot-qq'
export const npmRegistry = 'https://registry.npmjs.org'
export const frameworkMetadata = npmRegistry + '/' + frameworkName
export const npmVersionPage = (version: string) => 'https://www.npmjs.com/package/' + frameworkName + '/v/' + version

// Only exact, supported versions of this package may reach the DSH package manager.
export function frameworkVersion(version: unknown): version is string {
  return typeof version === 'string' && version.length <= 80 &&
    /^2\.(?:0|[1-9]\d{0,8})\.(?:0|[1-9]\d{0,8})(?:-[a-z]+(?:\.(?:0|[1-9]\d{0,8}))?)?$/.test(version) &&
    v2ReleaseKind('v' + version) !== 'preview'
}

export function npmArchive(version: string) {
  if (!frameworkVersion(version)) throw Error('无效的 npm 框架版本')
  return frameworkMetadata + '/-/' + frameworkName + '-' + version + '.tgz'
}

type Manifest = {
  name?: string
  version?: string
  deprecated?: unknown
  dsh?: { bundle?: { patch?: string } }
  dist?: { tarball?: string; integrity?: string }
}
type Packument = {
  name?: string
  versions?: Record<string, Manifest>
  'dist-tags'?: Record<string, unknown>
}
export type NpmRelease = { version: string; url: string; integrity: string; tags: string[] }

// The compact npm install-v1 document omits dsh.bundle. Read the public manifest
// once for both dist-tags and history, including downgrades omitted by listVersions.
export function publishedFrameworks(data: unknown, current: string): NpmRelease[] {
  const pkg = data as Packument
  const tags = pkg?.['dist-tags']
  if (pkg?.name !== frameworkName || !pkg.versions || typeof pkg.versions !== 'object' ||
      !tags || typeof tags !== 'object' || Array.isArray(tags)) throw Error('npm 返回的框架版本信息无效')
  const rows: NpmRelease[] = []
  for (const [version, manifest] of Object.entries(pkg.versions)) {
    if (!frameworkVersion(version) || !sameFrameworkChannel(current, version) ||
        manifest?.name !== frameworkName || manifest.version !== version || manifest.deprecated ||
        manifest.dsh?.bundle?.patch !== './cordis.patch.yml') continue
    const { tarball, integrity } = manifest.dist || {}
    if (tarball !== npmArchive(version) || typeof integrity !== 'string' ||
        !/^sha512-[A-Za-z0-9+/]{86}==$/.test(integrity)) continue
    const kind = v2ReleaseKind('v' + version)
    const stable = isStableV2Tag('v' + version)
    const channels = Object.keys(tags).filter(tag => tags[tag] === version &&
      (tag === kind || (stable ? tag === 'latest' || tag === 'stable' : tag === 'preview' || tag === 'next')))
    rows.push({ version, url: tarball, integrity, tags: channels })
  }
  if (!rows.length) throw Error('npm 中没有可校验的 V2 框架包')
  return rows.sort((a, b) => compareVersions(b.version, a.version))
}

export async function frameworkVersions(current: string, signal?: AbortSignal, fetcher: DownloadFetch = fetch) {
  signal?.throwIfAborted()
  const limit = AbortSignal.timeout(15_000)
  const request = signal ? AbortSignal.any([limit, signal]) : limit
  const response = await fetcher(frameworkMetadata, {
    signal: request, redirect: 'error',
    headers: { Accept: 'application/json', 'Cache-Control': 'no-cache', 'User-Agent': 'AuraBot-Update' },
  })
  if (!response.ok) throw Error('npm HTTP ' + response.status)
  const data = await response.json()
  request.throwIfAborted()
  return publishedFrameworks(data, current)
}
