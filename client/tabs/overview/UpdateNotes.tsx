import { Dialog } from '../../affectui/Dialog.tsx'
import updateStyles from './updates.css'
import { FrameworkUpdate, SourceUpgrade, useFrameworkInstall, versionDataNotice } from '../../core/ui/FrameworkUpdate.tsx'
import React from '../../core/ui/react.ts'
import { confirmAction } from '../../core/ui/dialog.ts'
import { useState, useEffect, useRef, Fragment } from '../../core/ui/react.ts'
import { get, panelGet } from '../../core/api/api.ts'
import { Btn, FlowNumber, VersionText } from '../../core/ui/ui.ts'

export function UpdateNotes(props) {
  return useUpdateNotes(props, true, props.compact)
}

export function useUpdateNotes({ st, toast }, visible = true, compact = false) {
  const [open, setOpen] = useState(false)
  const [hidden, setHidden] = useState('')
  const [upd, setUpd] = useState(null)
  const [notes, setNotes] = useState(null)
  const [checkingSince, setCheckingSince] = useState(0)
  const checking = checkingSince > 0
  const checks = useRef(new Set<AbortController>())
  const update = useFrameworkInstall(visible && !st.sourceCheckout)
  const installing = update.busy
  const source = st.sourceCheckout || upd?.channel === 'source'
  const restart = !installing && !!(update.task?.restart || upd?.restartRequired)
  const installed = !restart && update.task?.phase === 'done'
  const updateKey = JSON.stringify([upd?.channel, upd?.latest, upd?.commit])
  const showUpdate = !installing && !installed && !restart && (upd?.newer || upd?.switchable) && hidden !== updateKey
  const ignore = () => {
    setHidden(updateKey)
    try {
      localStorage.setItem('aurabot.ignoredUpdate', updateKey)
    } catch {}
  }
  const install = async () => {
    const target = 'v' + upd.latest + (upd.commit ? ' · ' + upd.commit.slice(0, 8) : '')
    if (
      !(await confirmAction(
        '确认由 DSH 从 npm 安装 ' + target + '？' +
          (versionDataNotice(st.version, upd.latest) || '请先备份。') + '安装后可能需要重启 DSH。',
        { title: '安装框架更新', accept: '安装更新', destructive: true },
      ))
    )
      return
    await update.start(upd.latest, upd.commit, upd.integrity)
  }
  const refresh = async (force = false) => {
    if (installing || installed || checks.current.size) return
    if (force && !update.task?.restart) update.clear()
    const registry = checks.current
    setCheckingSince(Date.now())
    const result = await panelGet('/update/check' + (force ? '?force=1' : ''), {
      timeout: 60000,
      registry,
    })
    if (registry !== checks.current) return
    let ignored = ''
    if (!force) {
      try {
        ignored = localStorage.getItem('aurabot.ignoredUpdate') || ''
      } catch {}
    }
    setHidden(ignored)
    setUpd({ current: st.version, ...result })
    setCheckingSince(0)
  }
  useEffect(() => {
    if (!visible) return
    void refresh()
    return () => {
      for (const check of checks.current) check.abort()
      checks.current = new Set()
    }
  }, [visible, st.version, st.config?.update?.channel])
  useEffect(() => {
    let seen = null
    try {
      seen = localStorage.getItem('aurabot.seenVersion')
    } catch (e) {}
    if (seen && seen !== st.version) get('/changelog').then((r) => r.notes && setNotes(r.notes))
    else if (!seen) {
      try {
        localStorage.setItem('aurabot.seenVersion', st.version)
      } catch (e) {}
    }
  }, [st.version])
  const dismiss = () => {
    try {
      localStorage.setItem('aurabot.seenVersion', st.version)
    } catch (e) {}
    setNotes(null)
  }
  if (!visible) return null
  function headline() {
    if (restart) return '需要重启 DSH'
    if (installed) return '安装完成'
    if (checking || !upd) return '正在检查更新'
    if (!upd.ok) return '检查更新失败'
    if (!upd.latest && upd.ok && upd.provider === 'npm') return '暂无可用版本'
    if (showUpdate) return upd.switchable ? '可切换开发版' : '检测到新版本'
    if (upd.newer || upd.switchable) return '已忽略此版本'
    return '已是最新版本'
  }
  const details = (
    <Fragment>
      {!!checkingSince && !update.task && <FrameworkUpdate update={update} checkingSince={checkingSince} />}
      {!installing && (!checking || restart) && <div className="release-headline" role="status" data-new={showUpdate || undefined}>
        <strong>{headline()}</strong>
        {showUpdate && upd.latest && <VersionText value={upd.latest} from={upd.current || st.version} />}
      </div>}
      {notes && !restart && !installing ? (
        <div className="ab-note">
          <div className="ab-flex">
            <b>已更新到 v<VersionText value={st.version} /></b>
            <div className="ab-spacer" />
            <Btn small kind="ghost" onClick={dismiss}>
              知道了
            </Btn>
          </div>
          <div style={{ whiteSpace: 'pre-wrap', marginTop: 6 }}>{notes}</div>
        </div>
      ) : null}
      {upd && (!compact || (!checking && (showUpdate || upd.message || (source && !upd.ok)))) ? (
        <div className="release-info">
          {showUpdate && (upd.count || upd.changes?.length || upd.releases) ? (
            <details className="release-changes"><summary>{upd.provider === 'npm' ? 'npm 发行版本' : '更新内容'}</summary>
              {upd.commit && <code>{upd.commit.slice(0, 8)}</code>}
              {upd.count ? <strong>新增 <FlowNumber value={upd.count} /> 次提交</strong> : null}
              {upd.changes?.map((change, i) => (
                <div key={i}>{change}</div>
              ))}
              {upd.releases && (
                <a href={upd.releases} target="_blank" rel="noopener noreferrer">
                  {upd.provider === 'npm' ? '在 npm 查看 v' + upd.latest : '查看变更'} ↗
                </a>
              )}
            </details>
          ) : null}
          <div className="ab-flex ab-version-actions">
            {upd.message && !update.task?.restart && !installing && !installed && <span style={{ visibility: checking ? 'hidden' : undefined }}>{upd.message}</span>}
            {!compact && (
              <Btn small disabled={checking || installing || installed} onClick={() => refresh(true)}>
                {checking ? '检查中…' : '检查更新'}
              </Btn>
            )}
            {showUpdate && (
              <Btn small kind="ghost" disabled={checking || installing} onClick={ignore}>
                忽略此版本
              </Btn>
            )}
            {showUpdate && !source && (
              <Btn small kind="primary" trackBusy={false} disabled={checking || installing || installed} onClick={install}>
                {installing ? '正在安装…' : upd.switchable ? '切换到开发版' : '立即更新'}
              </Btn>
            )}
          </div>
          {source && !upd.ok && upd.releases && (
            <a href={upd.releases} target="_blank" rel="noopener noreferrer">
              查看变更 ↗
            </a>
          )}
          {source && (showUpdate || !upd.ok) && <SourceUpgrade toast={toast} />}
        </div>
      ) : null}
      {update.task && <FrameworkUpdate update={update} />}
      <small className="current-release">当前版本 <VersionText value={upd?.current || st.version} />{upd?.currentCommit && !restart && ' · ' + upd.currentCommit.slice(0, 8)}{upd?.provider === 'npm' && ' · npm' + (upd.tag ? ' / ' + upd.tag : '')}</small>
    </Fragment>
  )
  if (!compact) return <><style>{updateStyles}</style>{details}</>
  return (
    <span>
      <style>{updateStyles}</style>
      <Btn small kind={showUpdate ? 'primary' : 'ghost'} onClick={() => {
        setOpen(true)
        if (!showUpdate && !checking) void refresh(true)
      }}>
        {installing ? '正在安装…' : restart ? '需要重启 DSH' : showUpdate ? '有新版本' : '检查更新'}
      </Btn>
      {open && <Dialog open title="版本更新" width={520} closeLabel="关闭" onOpenChange={setOpen}>
        <div className="version-summary about-update">{details}</div>
      </Dialog>}
    </span>
  )
}
