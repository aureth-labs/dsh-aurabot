import { lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { join, relative } from 'node:path'
import { writeAtomicText } from '../../store/atomic.ts'

export function regularFile(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error('配置路径不是独立文件：' + path)
}

export function parse(path: string) {
  regularFile(path)
  return JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/, ''))
}

export function atomic(path: string, value: any) {
  writeAtomicText(path, JSON.stringify(value, null, 2) + '\n', { mode: 0o600, flush: true })
}

export function directory(dir: string, name: string, create = false) {
  const path = join(dir, name)
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat && !stat.isDirectory()) throw Error('配置目录无效：' + path)
  if (!stat && create) mkdirSync(path, { recursive: true })
  if (!stat && !create) return path
  if (relative(path, realpathSync.native(path))) throw Error('配置目录不能是链接：' + path)
  return path
}

export function child(dir: string, name: string) {
  return directory(dir, name, true)
}
