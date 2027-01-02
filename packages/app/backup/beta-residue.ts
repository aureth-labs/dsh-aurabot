import { lstatSync, readdirSync, realpathSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { hasLayout, previewRoot } from '../../../src/core/store/storage-sources.ts'
import { storageRoot } from '../../../src/core/store/version-root.ts'

const archivePattern = /^\.v2-beta-archive-\d{14}-[\da-zA-Z]{6}$/

// v2 is now either the active root or its parent. Preserve read-only discovery
// of existing archives for older consoles, but never issue a move ticket.
export function inspectBetaData() {
  const active = storageRoot()
  const path = previewRoot(active) ? dirname(active) : active
  const base = dirname(path)
  const result = {
    path, active, mixed: '', archives: [] as string[], folders: [] as string[],
    status: 'protected', message: 'v2 目录用于正式版和预览版，不能移出。',
  }
  try {
    if (relative(base, realpathSync.native(base))) return result
    if (hasLayout(base)) result.mixed = base
    for (const name of readdirSync(base).filter(name => archivePattern.test(name)).sort().reverse()) {
      const dir = join(base, name)
      if (lstatSync(dir).isDirectory() && hasLayout(join(dir, 'v2'))) result.archives.push(join(dir, 'v2'))
    }
    const entry = lstatSync(path, { throwIfNoEntry: false })
    if (!entry) return { ...result, status: 'absent', message: '尚未建立 v2 目录。' }
    if (entry.isDirectory())
      result.folders = readdirSync(path).filter(name => ['config', 'data', 'mappings', 'logs', '.backup', 'external'].includes(name))
  } catch {
    return { ...result, message: '无法确认数据目录，已保留原状。' }
  }
  return result
}
