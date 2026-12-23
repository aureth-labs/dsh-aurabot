import { dataPurge, instanceHome, instanceUuid } from './instance-data.ts'
import { readFileSync, mkdirSync, existsSync, rmSync } from 'node:fs'
import { sleepSync, writeAtomicText } from './atomic.ts'
import { homedir } from 'node:os'
import { pluginPackage } from './plugin-package.ts'
import { importPreviousV2 } from './import-version.ts'
import { layoutPath, organized, storageRoot } from './layout.ts'
import { join, dirname } from 'node:path'

export function dshHome() {
  return process.env.DSH_HOME || join(homedir(), '.dsh')
}

const checkedParents = new Set<string>()
export function dataDir(...parts) {
  const root = storageRoot()
  if (!checkedParents.has(root)) {
    if (existsSync(join(dirname(root), 'config/.layout-v2'))) importPreviousV2(root)
    checkedParents.add(root)
  }
  if (organized(root) && parts[0] === 'modules-data' && parts[1]) {
    const instance = parts[2] === 'instances' && parts[3] ? parts[3] : ''
    const uuid = instanceUuid(root, parts[1], instance)
    if (uuid) return join(instanceHome(root, parts[1], uuid), 'data', ...parts.slice(instance ? 4 : 2))
    return join(root, 'data/plugins', pluginPackage(parts[1]), ...parts.slice(2))
  }
  return organized(root) ? join(root, layoutPath(parts.join('/'))) : join(root, ...parts)
}

export function pluginDataDir(id: string, instance?: string) {
  return dataDir('modules-data', id, ...(instance ? ['instances', instance] : []))
}

export function preparePluginPurge(id: string) {
  const root = storageRoot()
  if (organized(root)) return dataPurge(root, id)
  const path = dataDir('modules-data', id)
  return () => rmSync(path, { recursive: true, force: true })
}

export function ensureDir(p) {
  mkdirSync(p, { recursive: true })
  return p
}

export function readJson(file, fallback) {
  for (let i = 0; i < 3; i++) {
    try {
      let text = readFileSync(file, 'utf8')
      if (text.charCodeAt(0) === 0xfeff) text = text.slice(1)
      if (!text.trim()) throw Object.assign(new Error(`文件是空的：${file}`), { code: 'EMPTYFILE' })
      return JSON.parse(text)
    } catch (error) {
      if (error.code === 'ENOENT') break
      if (i < 2) sleepSync(40)
    }
  }
  return typeof fallback === 'function' ? fallback() : fallback
}

export function writeJson(file, value) {
  ensureDir(dirname(file))
  writeAtomicText(file, JSON.stringify(value, null, 2))
}

export { existsSync }
