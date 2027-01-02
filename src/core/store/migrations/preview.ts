import { closeSync, existsSync, lstatSync, openSync, readFileSync, readdirSync, readSync, renameSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { atomic } from '../../config/state/disk.ts'
import { readSettings } from '../../config/state/files.ts'
import { forgetStorage } from '../layout.ts'
import { fillMissing, mergeConfig } from './preview-config.ts'
import { isDefaultProfile } from './preview-defaults.ts'
import { mergeDatabase } from './preview-db.ts'

const database = /\.(?:db|sqlite3?)$/i
const sidecar = /\.(?:db|sqlite3?)-(?:shm|wal|journal)$/i

function json(file: string) {
  const text = readFileSync(file, 'utf8')
  try {
    return JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    // A plugin may have written non-JSON under this extension.
    return undefined
  }
}

function eachLine(path: string, line: (bytes: Buffer) => void) {
  const fd = openSync(path, 'r')
  let tail = Buffer.alloc(0)
  try {
    const chunk = Buffer.alloc(64 * 1024)
    for (;;) {
      const count = readSync(fd, chunk)
      if (!count) break
      const data = Buffer.concat([tail, chunk.subarray(0, count)])
      let start = 0
      for (let end = data.indexOf(10); end >= 0; end = data.indexOf(10, start)) {
        line(data.subarray(start, end))
        start = end + 1
      }
      tail = data.subarray(start)
    }
    if (tail.length) line(tail)
  } finally {
    closeSync(fd)
  }
}

function mergeHistory(newer: string, older: string) {
  const same = new Set<string>()
  const key = (line: Buffer) => createHash('sha256').update(line).digest('base64')
  eachLine(newer, line => same.add(key(line)))
  const file = newer + '.merge.tmp'
  const out = openSync(file, 'wx', 0o600)
  try {
    const append = (line: Buffer) => {
      writeFileSync(out, line)
      writeFileSync(out, '\n')
    }
    eachLine(older, line => { if (!same.has(key(line))) append(line) })
    eachLine(newer, append)
  } finally {
    closeSync(out)
  }
  renameSync(file, newer)
}

function mergeFiles(target: string, source: string, rel: string) {
  const from = join(source, rel)
  const to = join(target, rel)
  if (!existsSync(from)) return
  if (!existsSync(to)) {
    renameSync(from, to)
    if (database.test(from)) {
      for (const ext of ['-journal', '-wal']) if (existsSync(from + ext)) renameSync(from + ext, to + ext)
    }
    return
  }
  if (lstatSync(from).isDirectory()) {
    if (!lstatSync(to).isDirectory()) return
    // Installed programs are distributed as units. Do not splice older code
    // into an updated package, including its node_modules.
    if (rel.startsWith('data/modules/') && ['package.json', 'index.js', 'index.mjs'].some(file => existsSync(join(to, file)))) return
    for (const name of readdirSync(from)) {
      const path = rel + '/' + name
      if (sidecar.test(path) || path === 'mappings/plugin-instances.json' ||
          path === 'mappings/service-health.json' || path === 'mappings/.sessions.lock.sqlite') continue
      mergeFiles(target, source, path)
    }
  } else if (lstatSync(to).isFile()) {
    if (database.test(from)) mergeDatabase(to, from)
    else if (rel.endsWith('.jsonl') || rel.startsWith('logs/') && rel.endsWith('.log')) mergeHistory(to, from)
    else if (rel.endsWith('.json') && !rel.startsWith('data/modules/')) {
      const latest = json(to)
      const previous = json(from)
      if (latest && typeof latest === 'object' && !Array.isArray(latest) && previous)
        atomic(to, fillMissing(latest, previous))
    }
  }
}

export function mergeProfiles(copies: { dir: string }[], target: string) {
  const dirs = copies.map(row => row.dir).reverse().filter(dir => !isDefaultProfile(dir))
  if (!dirs.length) return copies.at(-1)!.dir
  if (dirs.length === 1) return dirs[0]
  const [latest, ...older] = mergeConfig(dirs, target)
  for (const profile of older)
    for (const folder of ['data', 'logs', 'mappings']) mergeFiles(latest.dir, profile.dir, folder)
  // Resolve the final tree once before publishing, including instance owners.
  try {
    readSettings(undefined, undefined, latest.dir)
  } finally {
    forgetStorage(latest.dir)
  }
  return latest.dir
}
