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
import { STORAGE_FOLDERS } from './version-root.ts'
import { hasLayout, previewRoot, previewSources, type Source } from './storage-sources.ts'
import { mergeProfiles } from './migrations/preview.ts'
import { promotePreview } from './migrations/promote.ts'

const owned = ['config', 'data', 'logs', 'mappings']
const locks = /^(?:config\/\.lock|mappings\/\.sessions\.lock)\.sqlite(?:-(?:wal|shm|journal))?$/
const pendingRestore = /^data\/framework\/\.restore(?:-sessions|-(?:pending|modules)\.json|-(?:stage|apply)-.*\.tmp)?$/
const generatedLink = /^data\/(?:homes\/(?:@?[^/]+\/)?[^/]+\/(?:instances\/[^/]+\/)?(?:data|dist)|instances\/[^/]+\/dist)$/
const browserSession = /^data\/instances\/[^/]+\/data\/profiles\/[a-f0-9]{64}\/(?:Singleton(?:Cookie|Lock|Socket)|DevToolsActivePort)$/
const settings = /^config\/(?:global|import|\.pending|plugin-[^/]+|(?:instances|@[^/]+\/[^/]+)\/[^/]+\/config)\.json$/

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
    throw Error((basename(from) === 'dive' ? 'Dive ' : '') + '配置格式无效，未启用副本。请检查 ' + join(from, rel))
  }
  if (changed) writeFileSync(file, JSON.stringify(value, null, 2) + '\n')
}

const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false })
const stamp = (info: ReturnType<typeof lstatSync>) =>
  [info.dev, info.ino, info.size, info.mtimeMs, info.ctimeMs].join('/')

// Only operate on private copies. In particular, opening a live SQLite file
// to inspect its schema can create or modify its shared memory sidecar.
function snapshot(from: string, stage: string, root: string) {
  const snapshots = new Map<string, string>()
  snapshots.set(from, stamp(lstatSync(from)))
  function copy(rel: string) {
    if (locks.test(rel) || /^data\/framework\/dev-build\.(?:pid|lock)$/.test(rel)) return
    if (pendingRestore.test(rel) || browserSession.test(rel) || /\.(?:db|sqlite3?)-shm$/.test(rel)) return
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
      if (settings.test(rel)) rebaseSettings(destination, from, root, rel)
    } else throw Error('旧版 v2 数据含有链接或特殊文件，无法独立复制：' + source)
  }
  mkdirSync(stage, { mode: 0o700 })
  for (const name of owned) if (stat(join(from, name))) copy(name)
  if (!hasLayout(stage)) throw Error('迁移期间旧版数据目录发生变化，请重试：' + from)
  return () => {
    for (const [path, before] of snapshots) {
      const current = stat(path)
      if (!current || before !== stamp(current))
        throw Error('迁移期间旧版数据发生变化，请停止旧实例后重试：' + path)
    }
  }
}

// The caller holds the runtime lock for the entire operation. Only an empty
// destination is eligible. Even a deliberately reset config/ must stay empty.
export function importPreviousV2(root: string, { startup = false } = {}) {
  const parent = dirname(root)
  const preview = previewRoot(root)
  if (preview && !startup) return
  mkdirSync(parent, { recursive: true, mode: 0o700 })
  if (relative(parent, realpathSync.native(parent)))
    throw Error('数据目录不能经过符号链接：' + parent)
  const existing = stat(root)
  if (existing && (!existing.isDirectory() || relative(root, realpathSync.native(root))))
    throw Error('v2 数据目录不能是链接：' + root)
  if (!preview && startup && existing && (hasLayout(join(root, 'external')) || stat(join(root, '.v2-promote'))))
    return promotePreview(root, snapshot)

  if (existsSync(join(root, 'config/.layout-v2'))) return
  let sources: Source[]
  if (preview) {
    if (existing && readdirSync(root).length) return
    sources = previewSources(root)
    if (!sources.length) return
  } else {
    if (STORAGE_FOLDERS.includes(basename(root).toLowerCase()) || !hasLayout(parent)) return
    if (existing && readdirSync(root).length)
      throw Error('发现未初始化的 v2 目录，请先备份并移出：' + root)
    sources = [{ name: 'legacy', path: parent }]
  }
  const work = mkdtempSync(join(parent, '.v2-import-'))
  try {
    const copies = sources.map(({ path, name }, i) => {
      const dir = join(work, String(i))
      return { dir, name, verify: snapshot(path, dir, root) }
    })
    const stage = copies.length > 1 ? mergeProfiles(copies, root) : copies[0].dir
    for (const copy of copies) copy.verify()
    if (existing) {
      const current = lstatSync(root)
      if (!current.isDirectory() || current.dev !== existing.dev || current.ino !== existing.ino)
        throw Error('迁移期间 v2 目录被替换：' + root)
      rmdirSync(root)
    } else if (stat(root)) throw Error('迁移期间 v2 目录已被占用：' + root)
    try {
      renameSync(stage, root)
    } catch (error) {
      if (existing && !stat(root)) mkdirSync(root, { mode: existing.mode })
      throw error
    }
    return [...new Set(sources.map(row => row.name))].join('、')
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
