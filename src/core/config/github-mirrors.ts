export const GITHUB_MIRRORS = [
  { id: 'edgeone', label: 'EdgeOne', base: 'https://edgeone.gh-proxy.com/' },
  { id: 'hk', label: '香港', base: 'https://hk.gh-proxy.com/' },
  { id: 'ghproxy', label: 'GH Proxy', base: 'https://gh-proxy.com/' },
  { id: 'llkk', label: 'LLKK', base: 'https://gh.llkk.cc/' },
]

export const MAX_CUSTOM_MIRRORS = 8
export type MirrorTarget = 'github' | 'notrainmeow'
export interface CustomMirror {
  url: string
  scope: MirrorTarget | 'all'
}

export interface GithubMirrorOptions {
  proxyEnabled?: boolean
  proxies?: string[]
  custom?: CustomMirror[]
}

// Only a fixed HTTPS origin can receive a public download URL. Placeholders
// belong in the path or query, never in credentials, the host or the port.
export function customMirrorProblem(raw: string): string {
  const text = raw.trim()
  if (!text || text.length > 2048 || !/^https:\/\/[^/?#{}@\\\s]+(?:[/?]|$)/i.test(text) ||
      /[\s\\#]/.test(text)) return '请填写不含账号、密码和片段的 HTTPS 地址'
  const sample = text.replace(/\{(?:url|path)\}/, 'file')
  if (/[{}]/.test(sample) || (text.includes('?') && sample === text))
    return '可使用一个 {url} 或 {path} 占位符，含查询参数时请指定占位符'
  try {
    const u = new URL(sample)
    if (u.hostname && !u.username && !u.password) return ''
  } catch {}
  return '镜像地址无效'
}

function normalizeMirrors(rows: unknown): CustomMirror[] {
  const list: CustomMirror[] = []
  if (!Array.isArray(rows)) return list
  for (const row of rows) {
    const url = typeof row === 'string' ? row.trim() : typeof row?.url === 'string' ? row.url.trim() : ''
    const scope = row?.scope ?? 'all'
    if (!['all', 'github', 'notrainmeow'].includes(scope) || customMirrorProblem(url)) continue
    if (!list.some(m => m.url === url && m.scope === scope)) list.push({ url, scope })
    if (list.length === MAX_CUSTOM_MIRRORS) break
  }
  return list
}

export function mirrorsFor(options: GithubMirrorOptions, target: MirrorTarget) {
  return options.proxyEnabled === false ? [] :
    (options.custom || []).filter(m => m.scope === 'all' || m.scope === target)
}

export function mirrorAddress(mirror: CustomMirror, source: URL): string {
  const template = mirror.url
  const marker = template.match(/\{(url|path)\}/)
  if (!marker) return template.replace(/\/?$/, '/') + source.href
  const value = marker[1] === 'url' ? source.href : source.pathname.slice(1) + source.search
  const inQuery = template.split(marker[0])[0].includes('?')
  return template.replace(marker[0], () => inQuery ? encodeURIComponent(value) : value)
}

export function proxyOptions(settings: GithubMirrorOptions = {}) {
  const proxies = GITHUB_MIRRORS.filter(
    (p) => !Array.isArray(settings.proxies) || settings.proxies.includes(p.id),
  )
  const ids = proxies.map((p) => p.id)
  if (!Array.isArray(settings.proxies) || settings.proxies.includes('apifox')) ids.push('apifox')
  const custom = normalizeMirrors(settings.custom)
  return { proxyEnabled: settings.proxyEnabled !== false, proxies: ids, ...(custom.length ? { custom } : {}) }
}
