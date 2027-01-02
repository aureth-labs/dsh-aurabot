import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { writeAtomicText } from './atomic.ts'
import { ROOT } from '../support/util/root.ts'
import { v2ReleaseKind } from '../runtime/release-policy.ts'

export const V2_DATA_FOLDER = 'v2'
export const PREVIEW_FOLDER = 'external'
export const STORAGE_FOLDERS = ['beta', 'canvas', 'dive', 'echo', 'harbor']
const version = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version

export function defaultStorageBase() {
  return resolve(process.env.DSH_HOME || join(homedir(), '.dsh'), 'plugins-data', 'aurabot')
}

// 启动器与宿主始终在同一位置交接，首次选择目录也不会改变运行锁的位置。
export function controlRoot() {
  const override = process.env.AURABOT_DATA_DIR
  return override ? overrideBase(resolve(override)) : defaultStorageBase()
}

const locationFile = () => join(defaultStorageBase(), '.v2-storage.json')
let location: { file: string; directory: string }

export function savedDirectory() {
  const file = locationFile()
  if (location?.file !== file) {
    let directory = ''
    if (existsSync(file)) {
      directory = JSON.parse(readFileSync(file, 'utf8')).directory
      if (typeof directory !== 'string' || !isAbsolute(directory) || !statSync(directory, { throwIfNoEntry: false })?.isDirectory())
        throw Error('AuraBot 数据文件夹不可用，请检查磁盘或路径设置：' + file)
    }
    location = { file, directory }
  }
  return location.directory
}

export function saveDirectory(directory: string) {
  const file = locationFile()
  writeAtomicText(file, JSON.stringify({ directory }), { flush: true, mode: 0o600 })
  location = { file, directory }
}

export function storageBase() {
  return process.env.AURABOT_DATA_DIR ? resolve(process.env.AURABOT_DATA_DIR) : savedDirectory() || defaultStorageBase()
}

function overrideBase(base: string) {
  const leaf = basename(base).toLowerCase()
  if (leaf === PREVIEW_FOLDER && basename(dirname(base)).toLowerCase() === V2_DATA_FOLDER)
    return dirname(dirname(base))
  if (STORAGE_FOLDERS.includes(leaf) || leaf === V2_DATA_FOLDER) return dirname(base)
  return base
}

function folderFor(version: string) {
  return v2ReleaseKind('v' + version.split('+')[0]) === 'stable'
    ? V2_DATA_FOLDER : join(V2_DATA_FOLDER, PREVIEW_FOLDER)
}

export function versionStorageRoot(base: string, version: string) {
  return join(overrideBase(base), folderFor(version))
}

export const storageFolder = folderFor(version)

export function storageRoot() {
  const base = storageBase()
  // 用户从面板选择的始终是父目录，即使名字恰好是 dive 或 canvas。
  return process.env.AURABOT_DATA_DIR ? versionStorageRoot(base, version) : join(base, storageFolder)
}
