import { createHash } from 'node:crypto'

export const name = 'dsh-aurabot-qq'
export const registry = 'https://registry.npmjs.org/dsh-aurabot-qq'

export function packument(tags, versions = Object.values(tags), bytes = 'abcdefgh') {
  const integrity = 'sha512-' + createHash('sha512').update(bytes).digest('base64')
  return { name, 'dist-tags': tags, versions: Object.fromEntries(versions.map(version => [
    version, {
      name, version, dsh: { bundle: { patch: './cordis.patch.yml' } },
      dist: { integrity, tarball: registry + '/-/dsh-aurabot-qq-' + version + '.tgz' },
    },
  ])) }
}
