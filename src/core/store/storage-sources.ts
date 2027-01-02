import { existsSync, lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { PREVIEW_FOLDER, V2_DATA_FOLDER } from './version-root.ts'

export function hasLayout(root: string) {
  const directory = (path: string) => lstatSync(path, { throwIfNoEntry: false })?.isDirectory()
  if (!directory(root) || !directory(join(root, 'config'))) return false
  const marker = join(root, 'config', '.layout-v2')
  const file = lstatSync(marker, { throwIfNoEntry: false })
  return file?.isFile() && file.size <= 16 && readFileSync(marker, 'utf8').trim() === '2'
}

export function previewRoot(root: string) {
  return basename(root) === PREVIEW_FOLDER && basename(dirname(root)) === V2_DATA_FOLDER
}

export type Source = { name: string; path: string }

// Some early Betas shared the V1 parent, later Betas wrote to v2/ itself.
// Never infer a V2 source just from a config.json (also used by V1).
export function previewSources(root: string): Source[] {
  if (!previewRoot(root)) return []
  const base = dirname(dirname(root))
  if (!existsSync(base) || relative(base, realpathSync.native(base))) return []
  const names = readdirSync(base).sort()
  const sources: Source[] = []
  function add(name: string, path: string) {
    if (hasLayout(path) && !relative(path, realpathSync.native(path))) sources.push({ name, path })
  }
  add('beta', base)
  for (const name of ['v2', 'beta', 'canvas', 'dive', 'echo']) {
    for (const entry of names.filter(entry => entry.toLowerCase() === name)) {
      const path = join(base, entry)
      if (name === 'v2' && existsSync(join(path, '.v2-stable'))) continue
      add(name === 'v2' ? 'beta' : name, path)
    }
  }
  return sources
}
