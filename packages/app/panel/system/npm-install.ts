import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { compareVersions } from '../../../../src/core/runtime/release-policy.ts'
import { frameworkName, frameworkVersion } from '../../../../src/core/runtime/npm-framework.ts'

// HMR hosts refuse a second named install, and updateBundle only supports a
// newer registry dependency. For other HMR transitions and same-version repair,
// give DSH a fresh archive from npm so pnpm cannot reuse a damaged directory.
export function npmInstallMode(installed, version: string, manager, cli: boolean, hmr: boolean) {
  if (!frameworkVersion(version)) throw Error('无效的 npm 框架版本')
  if (installed.version === version) return 'archive'
  if (cli || !hmr) return 'install'
  if (installed.update === 'registry' && typeof manager.updateBundle === 'function' &&
      compareVersions(version, installed.version) > 0) return 'update'
  return 'archive'
}

export function profileDependency(dir: string) {
  const pkg = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
  return pkg.dependencies?.[frameworkName]
}

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
const receipt = (dir: string) => join(dir, '.aurabot-install', 'npm.json')

// An npm dependency does not carry our installation UUID in its filename.
// Bind the new runtime to the initiating task without changing the host manifest.
export function registryTask(dir: string, version: string) {
  if (!frameworkVersion(version) || profileDependency(dir) !== version) return
  try {
    const record = JSON.parse(readFileSync(receipt(dir), 'utf8'))
    if (record.version === version && typeof record.id === 'string' && uuid.test(record.id)) return record.id
  } catch { /* The profile can also have been installed outside the AuraBot panel. */ }
}

export async function installRegistry(
  dir: string, version: string, id: string, install: (spec: string) => Promise<boolean>,
) {
  if (!uuid.test(id) || !frameworkVersion(version)) throw Error('安装任务或版本无效')
  const folder = join(dir, '.aurabot-install')
  mkdirSync(folder, { recursive: true })
  if (!lstatSync(folder).isDirectory()) throw Error('请检查配置档中的安装包目录。')
  const temp = join(folder, id + '.json')
  writeFileSync(temp, JSON.stringify({ version, id }), { flag: 'wx', mode: 0o600 })
  renameSync(temp, receipt(dir))
  try {
    const restart = await install(frameworkName + '@' + version)
    if (profileDependency(dir) !== version)
      throw Error('DSH 未将当前配置档锁定到 npm 版本 v' + version + '，请核对插件管理中的安装结果。')
    return restart
  } catch (error) {
    try {
      if (JSON.parse(readFileSync(receipt(dir), 'utf8')).id === id) unlinkSync(receipt(dir))
    } catch { /* Preserve the host's installation error. */ }
    throw error
  }
}
