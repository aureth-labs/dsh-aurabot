import { compareVersions, sameFrameworkChannel } from './release-policy.ts'

export const frameworkRepo = 'aureth-labs/dsh-aurabot'
export type PackageRelease = { version: string; url: string; sha256: string; size: number }

export async function githubRows(repo: string, read: (url: string) => Promise<unknown>) {
  const rows: any[] = []
  for (let page = 1; page <= 10; page++) {
    const data = await read('https://api.github.com/repos/' + repo + '/releases?per_page=100&page=' + page)
    if (!Array.isArray(data)) throw Error('发行清单无效')
    rows.push(...data)
    if (data.length < 100) break
  }
  return rows
}

export function packagesOf(
  rows: any[],
  repo: string,
  prefix: string,
  framework = false,
): PackageRelease[] {
  const result: PackageRelease[] = []
  for (const row of rows) {
    if (row.draft || !row.tag_name?.startsWith(prefix)) continue
    const version = row.tag_name.slice(prefix.length)
    if (
      !/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(version) ||
      (framework && !version.startsWith('2.'))
    )
      continue
    const file = framework ? 'aurabot-' + version + '.tgz' : row.tag_name + '.zip'
    const url = 'https://github.com/' + repo + '/releases/download/' + row.tag_name + '/' + file
    const asset = row.assets?.find(
      (a) => a.name === file && a.browser_download_url === url && a.state === 'uploaded',
    )
    if (
      !asset ||
      !/^sha256:[0-9a-f]{64}$/.test(asset.digest) ||
      !Number.isSafeInteger(asset.size) ||
      asset.size < 1 ||
      asset.size > (framework ? 128 : 25) * 1024 * 1024
    )
      continue
    result.push({ version, url, size: asset.size, sha256: asset.digest.slice(7) })
  }
  return result.sort((a, b) => compareVersions(b.version, a.version))
}

export function frameworkPackages(rows: any[], current: string) {
  const versions = packagesOf(rows, frameworkRepo, 'v', true)
    .filter(({ version }) => sameFrameworkChannel(current, version))
  if (!versions.length) throw Error('当前通道没有可校验的 V2 发行包')
  return versions
}
