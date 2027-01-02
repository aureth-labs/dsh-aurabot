import { buildInfo } from './build-info.ts'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { ROOT as packageRoot } from '../../src/core/support/util/root.ts'

export const ROOT = packageRoot
export const PKG = (() => {
  try {
    const pkg = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
    if (buildInfo.version) pkg.version = buildInfo.version
    return pkg
  } catch (error) {
    return { version: buildInfo.version || '?' }
  }
})()
export const VERSION = PKG.version
export const STARTED_AT = Date.now()
export const PREFIX = '/aurabot/api'
