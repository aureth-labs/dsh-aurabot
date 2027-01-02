import { buildInfo } from '../../build-info.ts'
import { installedFramework } from './v1-rollback.ts'
import { updateTransport, updateJson } from '../../../../src/core/net/update-fetch.ts'
import { githubDownload } from '../../../../src/core/net/github-download.ts'
import { createUpdateChecker, changelogSection } from '../../../../src/core/runtime/update.ts'
import { checkoutCommit, installedCommit, latestCheckoutCommit } from '../../../../src/core/runtime/revision.ts'
import { join } from 'node:path'
import { existsSync, readFileSync } from 'node:fs'
import { openNativeFileDialog } from './schema-files.ts'
import { workspaceTransfer } from '../../../../src/core/runtime/workspace-transfer.ts'
import { workspaceDirOf } from '../../../../src/core/config/workspace.ts'

export function registerUpdateRoutes({ PKG, log, getConfig, http, ROOT, VERSION, ctx = undefined, pick = openNativeFileDialog }) {
  const { route, query, readBody } = http

  const source = process.env.AURABOT_DEV === '1'
  const preview = source || process.env.AURABOT_SOURCE_PREVIEW === '1'
  const commit = preview ? checkoutCommit(ROOT) : buildInfo.commit || installedCommit(ROOT)
  const channel = (): 'source' | 'stable' | 'development' =>
    source ? 'source' : getConfig().update?.channel === 'stable' ? 'stable' : 'development'
  const lookup = createUpdateChecker({
    pkg: PKG, log, commit, channel,
    readJson: (url, signal) => updateJson(url, signal, getConfig().github),
    sourceHead: (signal) => latestCheckoutCommit(ROOT, signal),
  })
  // Check disk even when the remote manifest is cached. No network is needed
  // to notice that the previous runtime is still serving the console.
  function runtimeMismatch() {
    if (preview) return
    const disk = installedFramework(ctx, ROOT)
    if (!disk || (disk.version === VERSION && (!commit || !disk.commit || disk.commit === commit))) return
    const revision = disk.commit ? ' · ' + disk.commit.slice(0, 8) : ''
    return {
      ok: false, restartRequired: true, newer: false, current: VERSION, currentCommit: buildInfo.commit,
      channel: channel(), installedVersion: disk.version, installedCommit: disk.commit,
      message: '当前运行 v' + VERSION + '，磁盘已安装 v' + disk.version + revision +
        '。请完全退出 DSH（包括系统托盘）后重启，再核对版本。仅刷新页面不会重启后台。',
    }
  }
  const check = Object.assign(async (options = {}) => {
    const mismatch = runtimeMismatch()
    if (mismatch) return mismatch
    const result = await lookup(options)
    return runtimeMismatch() || result
  }, { runtimeMismatch })
  route('/update/check', (req) => check({ force: query(req).force === '1' }))
  route('/changelog', async () => {
    const file = join(ROOT, 'lib', 'release-notes.json')
    if (existsSync(file)) {
      const release = JSON.parse(readFileSync(file, 'utf8'))
      if (release.version === VERSION) return { ok: true, version: VERSION, notes: release.notes }
    }
    try {
      const text = await githubDownload(updateTransport(getConfig().github),
        'https://raw.githubusercontent.com/aureth-labs/dsh-aurabot-qq-docs/main/CHANGELOG.md',
        { signal: AbortSignal.timeout(5000) },
        async (response) => {
          if (!response.ok) throw Error('HTTP ' + response.status)
          return response.text()
        },
      )
      return { ok: true, version: VERSION, notes: changelogSection(text, VERSION) }
    } catch (error) {
      log.debug('读取文档仓库更新记录失败', String(error))
      return { ok: false, version: VERSION, notes: '' }
    }
  })
  let picking = false
  route('/workspace/pick', async req => {
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST 请求选择工作区。' }
    if (picking) return { ok: false, message: '宿主机已打开选择窗口，也可以手动填写路径。' }
    picking = true
    try {
      return await pick({
        title: '选择聊天工作区文件夹', directoryOnly: true,
        filters: [], initialDir: workspaceDirOf(getConfig()),
      })
    } finally {
      picking = false
    }
  })
  const transfer = workspaceTransfer(() => workspaceDirOf(getConfig()))
  const transferRoute = async req => {
    if (req.method !== 'POST') return { ok: false, message: '请使用 POST 请求迁移工作区。' }
    return transfer(await readBody(req))
  }
  // Older beta hosts interpret any /workspace/move request as an immediate junction move.
  route('/workspace/transfer', transferRoute)
  route('/workspace/move', transferRoute)
  return check
}
