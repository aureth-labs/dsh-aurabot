// Dependency URLs identify entries in the verified catalog. Do not issue HTTP
// requests to URLs supplied in a package, or treat them as download targets.
export function packageSource(value: unknown) {
  if (typeof value !== 'string' || value.length > 500) return
  const matched = /^https:\/\/(github\.com|raw\.githubusercontent\.com)\/([\w.-]+)\/([\w.-]+)(?:\/([\w.@/-]+))?\/?$/i.exec(value)
  if (!matched) return
  const [, host, owner, repo, tail] = matched
  if (!/^[\w-]+$/.test(owner) || !/[\w-]/.test(repo)) return
  const repository = (owner + '/' + repo.replace(/\.git$/i, '')).toLowerCase()
  const raw = host.toLowerCase() !== 'github.com'
  if (!tail && !raw) return { repository, path: '' }
  if (!tail || !tail.endsWith('/package.json')) return
  const parts = tail.split('/')
  if (parts.some(part => !part || part === '..' || part === '.')) return
  if (!raw && !['blob', 'raw'].includes(parts.shift() || '')) return
  if (parts[0] === 'refs' && ['heads', 'tags'].includes(parts[1])) parts.splice(0, 2)
  if (parts.length < 2) return
  // Registry sources may point at a branch or a pinned commit.
  const root = parts.findIndex((part, i) => i > 0 && part === 'data' && parts[i + 1] === 'modules')
  return { repository, path: parts.slice(root > 0 ? root : 1).join('/') }
}

export function validPluginLinks(value: unknown) {
  return value === undefined || (Array.isArray(value) && value.length <= 64 &&
    new Set(value).size === value.length && value.every(link => !!packageSource(link)))
}
