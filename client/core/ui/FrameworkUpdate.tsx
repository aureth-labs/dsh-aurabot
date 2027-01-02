import { compareVersions, v2ReleaseKind } from '../../../src/core/runtime/release-policy.ts'
import { FlowNumber, VersionText } from './CountText.tsx'
import React, { useEffect, useRef, useState } from './react.ts'
import { panelGet, post } from '../api/api.ts'
import { Btn } from './ui.ts'
import { copy } from './format.ts'
import { Meter } from '../../openaffectui/ui/Meter.tsx'

export function versionDataNotice(from: string, to: string) {
  if (!from || !to) return ''
  const series = (v: string) => {
    const kind = v2ReleaseKind('v' + v.split('+')[0])
    return kind === 'candy' ? 'stable' : kind
  }
  const source = series(from), target = series(to)
  const unified = (version: string) => compareVersions(version, '2.0.0-echo.3') >= 0
  if (target === 'stable' && source !== 'stable')
    return '正式版首次启动会从 v2/external 复制数据到 v2，原预览版数据保留。请先备份。'
  if (source === 'stable' && target !== 'stable')
    return '切回预览版会使用预览版自己的数据，正式版中的修改不会同步。请先备份。'
  if (unified(to) && !unified(from))
    return '首次使用 v2/external 时，将按 Beta、Canvas、Dive、Echo 的顺序合并同一位置的数据。较新配置优先，旧版独有实例默认停用，原目录保留。请先备份。'
  if (unified(from) && !unified(to))
    return '回退后会使用旧版本原来的数据目录。v2/external 保留，两边的改动不会同步。'
  if (source === target || unified(from) && unified(to)) return ''
  if (target === 'echo' && compareVersions(to, '2.0.0-echo.2') >= 0)
    return '首次启动时，如果 Echo 目录为空，系统会自动复制同一位置的 Dive 配置和数据。已有 Echo 数据不会被覆盖，原 Dive 数据保留。'
  if (source === 'echo' && target === 'dive')
    return '回退后会使用原来的 Dive 数据。Echo 数据保留，两个版本的改动不会互相同步。'
  return '跨系列安装会切换到独立的数据目录，原数据保留。请先在「备份」导出完整 ZIP，切换后按需导入。'
}

export function SourceUpgrade({ toast }) {
  const command = 'pnpm run upgrade'
  return (
    <div className="ab-flex">
      <span>
        先停止开发实例，在主框架根目录运行 <code>{command}</code>
      </span>
      <Btn small onClick={() => copy(command, toast, '已复制更新命令')}>
        复制命令
      </Btn>
    </div>
  )
}

const path = '/panel/v2/install'
const labels = {
  checking: '正在检查更新',
  resolve: '正在获取版本信息',
  metadata: '正在核对发行包信息',
  check: '正在检查安装环境',
  download: '正在下载更新包',
  install: '正在安装插件和依赖',
  verify: '正在校验安装结果',
  reload: '正在确认后台运行版本',
  cancelling: '正在取消更新',
}

// Older hosts leave pendingReload set forever. They have no server-side deadline,
// so use the original task timestamp instead of starting another wait on each mount.
function progress(task) {
  if (!task?.pendingReload && task?.phase !== 'reload') return task
  const age = Date.now() - task.startedAt
  if (!task.reloadStartedAt && !(age >= 0 && age < 30_000)) return {
    ...task, phase: 'done', restart: true, pendingReload: false, busy: false, cancellable: false,
    message: '已写入磁盘 v' + task.version + '，尚未确认后台已切换。请完全退出 DSH（包括系统托盘）后重启，再核对版本。',
  }
  return { ...task, busy: true, phase: 'reload', cancellable: false }
}

export function reconnectedInstall(task, active) {
  const commit = task.commit || task.installedCommit
  if (active?.id === task.id && active.runtimeVersion !== task.version) return {
    phase: 'failed', restart: true,
    message: '目标版本 v' + task.version + '，' +
      (active.runtimeVersion ? '后台仍报告 v' + active.runtimeVersion : '未能确认后台运行版本') +
      '。请完全退出 DSH（包括系统托盘）后重启，再核对版本。',
  }
  if (
    active?.id === task.id &&
    active.version === task.version &&
    active.runtimeVersion === task.version &&
    (!commit || active.commit === commit)
  ) {
    if (active.booting) return { phase: 'reload', busy: true, message: '正在等待社区插件启动。' }
    if (active.sdkError) return {
      phase: 'failed',
      restart: true,
      message: '已安装 v' + active.version + '，但「' + active.sdkError +
        '」无法加载框架公共接口。请完全退出 DSH（包括系统托盘）后重启，再检查插件和日志。',
    }
    const revision = active.commit ? ' · ' + active.commit.slice(0, 8) : ''
    return {
      phase: 'done',
      message: '已连接到新安装的后台 v' + active.version + revision + '，正在刷新控制台。',
    }
  }
  return {
    phase: 'failed', restart: true,
    message:
      '更新期间后台连接已切换，未能确认目标版本已加载。请完全退出 DSH（包括系统托盘）后重启，在「概览」核对版本和提交。',
  }
}

export function useUpdateControls(task) {
  const [notice, setNotice] = useState('')
  const [stopping, setStopping] = useState(false)
  async function cancel() {
    if (!task?.cancellable || stopping) return
    setStopping(true)
    setNotice('')
    try {
      const result = await post('/panel/v2/cancel', { id: task.id })
      if (!result.ok) setNotice(result.message || '无法取消，请核对当前更新进度。')
    } finally {
      setStopping(false)
    }
  }
  return { task, stopping, notice, setNotice, cancel }
}

export function useFrameworkInstall(enabled = true) {
  const [task, setTask] = useState(null)
  const controls = useUpdateControls(task)
  const { setNotice } = controls
  const started = useRef(false)
  useEffect(() => {
    if (!enabled) return
    let live = true
    void panelGet(path, {}).then((r) => {
      if (!live || started.current) return
      if (r.task?.busy || r.task?.restart || r.task?.pendingReload) setTask(progress(r.task))
      else if (r.restartMessage) setTask({ phase: 'done', restart: true, message: r.restartMessage })
    })
    return () => {
      live = false
    }
  }, [enabled])

  const id = task?.busy && task.id
  useEffect(() => {
    if (!id) return
    let timer
    let live = true
    let lost = 0
    let checkingAt = 0
    let latest = task
    async function poll() {
      const data = await panelGet(path, {})
      if (!live) return
      if (!data.ok) {
        if (!lost) lost = Date.now()
        if (Date.now() - lost > 45000 || data.code === 'AUTH') {
          setTask({
            phase: 'failed',
            manualUrl: latest.manualUrl,
            message: '无法确认更新结果，请刷新控制台并核对 DSH 中的版本。',
          })
          return
        }
        setNotice('暂时无法读取进度，正在重新连接…')
      } else if (data.task?.id !== id) {
        setNotice('')
        const result = reconnectedInstall(latest, data.active)
        if (result.phase === 'reload') {
          if (!checkingAt) checkingAt = Date.now()
          if (Date.now() - checkingAt >= 45000) {
            setTask({ phase: 'failed', manualUrl: latest.manualUrl,
              message: '新后台已连接，尚未确认插件启动完成。请查看 DSH 日志，再核对插件状态。' })
            return
          }
          setTask({ ...latest, ...result })
          timer = setTimeout(poll, 1000)
          return
        }
        setTask({ ...result, manualUrl: latest.manualUrl })
        if (result.phase === 'done') location.reload()
        return
      } else {
        latest = progress(data.task)
        if (lost || !latest.busy) setNotice('')
        lost = 0
        setTask(latest)
        if (!latest.busy) return
      }
      timer = setTimeout(poll, lost ? 1500 : 500)
    }
    void poll()
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [id])

  async function start(version: string, commit?: string, integrity?: string) {
    started.current = true
    setNotice('')
    setTask({ version, phase: 'resolve', busy: true, startedAt: Date.now() })
    const r = await post(path, {
      version,
      confirm: true,
      background: true,
      ...(commit && { commit }),
      ...(integrity && { integrity }),
    })
    setTask(progress(r.task) || { phase: r.ok ? 'done' : 'failed', message: r.message })
  }

  return { ...controls, busy: !!task?.busy, start, clear: () => setTask(null) }
}

function size(n: number) {
  return n >= 1048576 ? (n / 1048576).toFixed(1) + ' MB' : Math.floor(n / 1024) + ' KB'
}

export function ManualInstall({ url }) {
  if (!url) return null
  const file = url.split('/').pop()
  const npm = url.startsWith('https://registry.npmjs.org/dsh-aurabot-qq/-/')
  return (
    <span className="ab-manual-install">
      <a href={url} target="_blank" rel="noopener noreferrer">
        {npm ? '从 npm 下载 ' : '手动下载 '}{file}
      </a>{' '}
      备份后，在 DSH「插件」中选择下载的压缩包安装，再到概览核对版本。
    </span>
  )
}

export function FrameworkUpdate({ update, checkingSince = 0 }) {
  const { stopping, notice, cancel } = update
  const checking = !update.task && !!checkingSince
  const task =
    update.task || (checking && { phase: 'checking', busy: true, startedAt: checkingSince })
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (!checking) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [checking])
  if (!task) return null
  if (!task.busy)
    return (
      <p className="ab-update-result" role={task.phase === 'failed' ? 'alert' : 'status'}>
        {task.message}
        {task.phase === 'failed' && !task.restart && <ManualInstall url={task.manualUrl} />}
      </p>
    )
  const downloading = task.phase === 'download' && !task.retry
  const percent =
    downloading && task.total
      ? Math.min(100, Math.floor((100 * task.received) / task.total))
      : undefined
  const elapsed = Math.max(0, Math.floor(((checking ? now : Date.now()) - task.startedAt) / 1000))
  const label = task.retry ? '正在重试 · 第 ' + task.retry + ' 次' : labels[task.phase]
  if (checking) return (
    <div className="ab-release-poll">
      <div className="ab-update-line">
        <strong role="status">{label}</strong>
        <small><FlowNumber value={elapsed} /> 秒</small>
      </div>
      <Meter className="ab-update-track" role="progressbar" label={label} />
    </div>
  )
  const locked = task.id && !task.cancellable && task.phase !== 'cancelling'
  return (
    <section className="ab-update-progress" aria-label="框架更新">
      <div className="ab-update-line">
        <strong role="status">{label}</strong>
        {task.version && (
          <b>{percent === undefined ? <>v<VersionText value={task.version} /></> : <FlowNumber value={percent + '%'} />}</b>
        )}
      </div>
      <Meter className="ab-update-track" role="progressbar" label={label} value={percent} />
      <div className="ab-update-line ab-small">
        <span>
          {downloading && task.total
            ? <><FlowNumber value={size(task.received)} /> / <FlowNumber value={size(task.total)} /></>
            : task.phase === 'reload'
              ? '文件已写入，可离开本页。刷新页面不会重启后台。'
              : locked
              ? '正在切换和校验文件，请勿中断'
              : <>已用时 <FlowNumber value={elapsed} /> 秒</>}
        </span>
        {downloading && <span>已用时 <FlowNumber value={elapsed} /> 秒</span>}
      </div>
      {notice && <div role="status">{notice}</div>}
      {!locked && (
        <div className="ab-update-actions">
          <Btn small disabled={!task.cancellable || stopping} onClick={cancel}>
            {stopping || task.phase === 'cancelling' ? '正在取消…' : '取消更新'}
          </Btn>
        </div>
      )}
    </section>
  )
}
