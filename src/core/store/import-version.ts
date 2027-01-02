import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  rmdirSync,
  writeFileSync,
} from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { DIVE_DATA_FOLDER, STORAGE_FOLDERS } from './version-root.ts'

const owned = ['config', 'data', 'logs', 'mappings']
const locks = /^(?:config\/\.lock|mappings\/\.sessions\.lock)\.sqlite(?:-(?:wal|shm|journal))?$/
const pendingRestore = /^data\/framework\/\.restore(?:-sessions|-(?:pending|modules)\.json|-(?:stage|apply)-.*\.tmp)?$/
const generatedLink = /^data\/(?:homes\/(?:@?[^/]+\/)?[^/]+\/(?:instances\/[^/]+\/)?(?:data|dist)|instances\/[^/]+\/dist)$/
const browserSession = /^data\/instances\/[^/]+\/data\/profiles\/[a-f0-9]{64}\/(?:Singleton(?:Cookie|Lock|Socket)|DevToolsActivePort)$/
const settings = /^config\/(?:global|import|\.pending|instances\/[^/]+\/config)\.json$/

// A plugin may have saved an absolute output folder. Rebase complete paths
// inside the copied trees only. Leave unrelated paths and prompt text alone.
function rebaseSettings(file: string, from: string, to: string, rel: string) {
  const raw = readFileSync(file, 'utf8')
  let changed = false
  const relocate = (_key: string, item: unknown) => {
    if (typeof item !== 'string' || !isAbsolute(item)) return item
    const path = relative(from, item)
    if (isAbsolute(path) || (path && !owned.includes(path.split(sep)[0]))) return item
    changed = true
    return join(to, path)
  }
  let value: unknown
  try {
    value = JSON.parse(raw.replace(/^\uFEFF/, ''), relocate)
  } catch {
    // JSON.parse can include a fragment of a credential in its diagnostic.
    throw Error('Dive 配置格式无效，未启用 Echo 副本。请检查 ' + join(from, rel))
  }
  if (changed) writeFileSync(file, JSON.stringify(value, null, 2) + '\n')
}

function hasLayout(source: string) {
  const marker = join(source, 'config', '.layout-v2')
  if (!lstatSync(join(source, 'config'), { throwIfNoEntry: false })?.isDirectory()) return false
  const file = lstatSync(marker, { throwIfNoEntry: false })
  return file?.isFile() && file.size <= 16 && readFileSync(marker, 'utf8').trim() === '2'
}

// Only consider the sibling in the selected storage location. Do not search
// other profiles, fall back to Canvas, or merge into an initialized Echo.
export function diveSourceForEcho(root: string) {
  if (basename(root).toLowerCase() !== 'echo') return
  const source = join(dirname(root), DIVE_DATA_FOLDER)
  if (!lstatSync(source, { throwIfNoEntry: false })?.isDirectory()) return
  if (!relative(source, realpathSync.native(source)) && hasLayout(source)) return source
}

// Only the startup path holding the instance lock opts into Dive inheritance.
// Looking up a plugin path or starting the dev watcher must not copy live data.
export function importPreviousV2(root: string, { inheritDive = false } = {}) {
  const parent = dirname(root)
  mkdirSync(parent, { recursive: true })
  if (relative(parent, realpathSync.native(parent)))
    throw Error('数据目录不能经过符号链接：' + parent)
  const existing = lstatSync(root, { throwIfNoEntry: false })
  if (existing && (!existing.isDirectory() || relative(root, realpathSync.native(root))))
    throw Error('v2 数据目录不能是链接：' + root)
  if (existsSync(join(root, 'config/.layout-v2'))) return
  const folder = basename(root).toLowerCase()
  const migratingDive = folder === 'echo'
  let from = parent
  if (migratingDive) {
    if (!inheritDive || (existing && readdirSync(root).length)) return
    const dive = diveSourceForEcho(root)
    if (!dive) return
    from = dive
  } else {
    if (STORAGE_FOLDERS.includes(folder) || !hasLayout(parent)) return
    if (existing && readdirSync(root).length)
      throw Error('发现未初始化的 v2 目录，请先备份并移出：' + root)
  }
  const stage = mkdtempSync(join(parent, '.v2-import-'))
  const snapshots = new Map<string, string>()
  const stamp = (info: ReturnType<typeof lstatSync>) =>
    [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join('/')
  function copy(rel: string) {
    if (locks.test(rel) || /^data\/framework\/dev-build\.(?:pid|lock)$/.test(rel)) return
    // SQLite rebuilds the shared-memory index from the copied database and WAL.
    if (migratingDive && (pendingRestore.test(rel) || browserSession.test(rel) || /\.(?:db|sqlite3?)-shm$/.test(rel))) return
    const source = join(from, rel)
    const info = lstatSync(source)
    snapshots.set(source, stamp(info))

    if (info.isSymbolicLink() && generatedLink.test(rel)) return
    if (info.isDirectory()) {
      mkdirSync(join(stage, rel), { mode: info.mode })
      for (const name of readdirSync(source)) copy(rel + '/' + name)
    } else if (info.isFile()) {
      const destination = join(stage, rel)
      copyFileSync(source, destination)
      if (migratingDive && settings.test(rel)) rebaseSettings(destination, from, root, rel)
    } else {
      throw Error('旧版 v2 数据含有链接或特殊文件，无法独立复制：' + source)
    }
  }
  try {
    if (migratingDive) snapshots.set(from, stamp(lstatSync(from)))
    for (const name of owned)
      if (lstatSync(join(from, name), { throwIfNoEntry: false })) copy(name)
    if (!hasLayout(stage)) throw Error('迁移期间旧版数据目录发生变化，请重试：' + from)
    for (const [path, before] of snapshots) {
      if (before !== stamp(lstatSync(path)))
        throw Error('迁移期间旧版数据发生变化，请停止旧实例后重试：' + path)
    }
    let removed = false
    try {
      if (existing) {
        const current = lstatSync(root)
        if (!current.isDirectory() || current.dev !== existing.dev || current.ino !== existing.ino)
          throw Error('迁移期间 v2 目录被替换：' + root)
        rmdirSync(root)
        removed = true
      }
      renameSync(stage, root)
      return migratingDive ? 'dive' : 'legacy'
    } catch (error) {
      const target = lstatSync(root, { throwIfNoEntry: false })
      if (removed && !target) mkdirSync(root, { mode: existing?.mode })
      if (!target?.isDirectory() || !existsSync(join(root, 'config', '.layout-v2'))) throw error
    }
  } finally {
    rmSync(stage, { recursive: true, force: true })
  }
}
