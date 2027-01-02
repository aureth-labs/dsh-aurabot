import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { child, directory, regularFile } from '../../config/state/disk.ts'
import { hasLayout } from '../storage-sources.ts'

// Stable lives beside external inside v2/. Only exchange the four owned
// directories. Keep external available for rollback and archive the old Beta
// directories. A restart can resume between any two renames.
export function promotePreview(root: string, snapshot: (from: string, stage: string, to: string) => () => void) {
  const marker = join(root, '.v2-stable')
  const work = directory(root, '.v2-promote')
  const preview = directory(root, 'external')
  if (!existsSync(work)) {
    if (existsSync(marker) || !hasLayout(preview)) return
    const staging = mkdtempSync(join(root, '.v2-staging-'))
    try {
      const verify = snapshot(preview, join(staging, 'next'), root)
      mkdirSync(join(staging, 'before'), { mode: 0o700 })
      writeFileSync(join(staging, 'plan'), 'v2/external\n', { flag: 'wx' })
      verify()
      renameSync(staging, work)
    } finally {
      rmSync(staging, { force: true, recursive: true })
    }
  }
  const plan = join(work, 'plan')
  regularFile(plan)
  const next = directory(work, 'next')
  const before = directory(work, 'before')
  if (readFileSync(plan, 'utf8') !== 'v2/external\n' || !existsSync(before) ||
      (!hasLayout(next) && !hasLayout(root))) throw Error('正式版数据迁移记录不完整，请检查 ' + work)
  const backup = child(root, '.backup')
  const archive = join(backup, 'before-stable')
  if (lstatSync(archive, { throwIfNoEntry: false })) throw Error('旧版归档位置已被占用：' + archive)
  for (const name of ['data', 'mappings', 'logs', 'config']) {
    const source = directory(next, name)
    const target = directory(root, name)
    const previous = directory(before, name)
    if (!existsSync(source)) continue
    if (existsSync(target)) {
      if (existsSync(previous)) throw Error('正式版数据迁移期间目标目录已变更：' + target)
      renameSync(target, previous)
    }
    renameSync(source, target)
  }
  if (!existsSync(marker)) writeFileSync(marker, '2\n', { flag: 'wx', mode: 0o600 })
  renameSync(work, archive)
  return 'v2/external'
}
