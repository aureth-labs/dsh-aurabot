import React from './react.ts'
import { ActionIcon } from './ActionIcon.tsx'
import { askText, confirmRemoval } from './dialog.ts'
import { pluginTab } from '../nav.ts'
import { useState } from './react.ts'
import { Btn, Select } from './ui.ts'
import { ScriptTakeover, scriptSlots, useLocalScripts } from './script-takeover.ts'
import { post } from '../api/api.ts'

export function ConflictNotice({ mod, go }) {
  if (!mod?.conflictWith) return null
  const keys = [...new Set([mod.key || mod.id, mod.conflictWith])]
  return (
    <div role="alert" className="ab-note err">
      {mod.error}{' '}
      {keys.map((id) => (
        <Btn key={id} small onClick={() => go(pluginTab(id))}>
          {id + ' 配置'}
        </Btn>
      ))}
    </div>
  )
}

export function PluginControls({
  mod, canvas, rename, title,
  instance,
  probeService,
  st,
  toast,
  onModuleChange,
  reload,
  go,
  connect,
  copyConfiguration,
  removeConfiguration,
}: {
  mod: any
  canvas: any
  rename: any
  title: string
  instance?: string
  probeService?: any
  st: any
  toast: any
  onModuleChange: any
  reload: any
  go: any
  connect?: () => void
  copyConfiguration?: any
  removeConfiguration?: any
}) {
  const [busy, setBusy] = useState(false)
  const [account, setAccount] = useState('')
  const accounts = (st.connections || []).filter((row) => row.selfId && row.status === 'online')
  const accountKey = (row) => JSON.stringify([row.platform, row.id, row.selfId])
  const chosen =
    accounts.find((row) => accountKey(row) === account) || (accounts.length === 1 && accounts[0])
  const service = instance ? mod.instances?.find((item) => item.id === instance) : mod
  const probe = async () => {
    setBusy(true)
    try {
      await probeService(
        service.key || mod.id,
        chosen
          ? {
              platform: chosen.platform,
              botId: chosen.id,
              selfId: chosen.selfId,
            }
          : undefined,
      )
    } finally {
      setBusy(false)
    }
  }
  const slot = scriptSlots[mod.id]
  const scripts = useLocalScripts(Boolean(slot), st.config?.local)
  const actions = canvas.pluginActions({ ...mod, instance })
  const toggle = async () => {
    setBusy(true)
    try { await actions.toggle() } finally { setBusy(false) }
  }
  const editName = async () => {
    const value = await askText('侧栏显示名称', title)
    if (value !== null) rename(instance ? mod.id + '@' + instance : mod.id, value.trim() || null)
  }
  const canUninstall = !instance && mod.hasUser && !mod.localDevelopment && !mod.locked &&
    !(mod.builtin && mod.kind === 'adapter')
  const canCopy = mod.reusable && copyConfiguration
  const canRemove = !mod.locked && removeConfiguration
  async function edit(action) {
    setBusy(true)
    try {
      await action({ ...mod, instance })
    } catch (error) {
      toast(error.message, 'err')
    } finally {
      setBusy(false)
    }
  }
  const uninstall = async () => {
    const purge = await confirmRemoval(mod.name, '插件将从当前安装列表移除。')
    if (purge === null) return
    setBusy(true)
    try {
      const result = await post(mod.community ? '/modules/community/remove' : '/modules/remove', {
        id: mod.id,
        purge,
      })
      if (!result.ok) throw Error(result.message)
      onModuleChange({ modules: result.modules || result.list })
      await reload()
      go('modules')
      toast(result.message, 'ok')
    } catch (error) {
      toast(error.message, 'err')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div className="ab-plugin-controls ab-action-strip">
      <ConflictNotice mod={mod} go={go} />
      {connect && <ActionIcon icon="connect" label="接入机器人" onClick={connect} />}
      {mod.serviceState && mod.running && mod.id === 'stickers' && accounts.length > 1 && (
        <Select
          ariaLabel="测试表情的账号"
          value={account}
          options={[
            { value: '', label: '选择测试账号' },
            ...accounts.map((row) => ({
              value: accountKey(row),
              label:
                row.platform +
                ' · ' +
                (row.nickname || row.appId || row.selfId) +
                (row.appId ? '' : ' · ' + row.id),
            })),
          ]}
          onChange={setAccount}
        />
      )}
      {service?.serviceState && (
        <ActionIcon icon="test" label={service.serviceState === 'testing' ? '正在检测…' :
          service.serviceState === 'ready' ? '重新测试服务' : '测试服务'}
          disabled={
            busy ||
            !service.running ||
            service.serviceState === 'testing' ||
            (mod.id === 'stickers' && !chosen)
          }
          title="调用已保存配置的服务。生成测试内容可能消耗额度。"
          onClick={probe}
        />
      )}
      <ScriptTakeover script={scripts.find((item) => item.slot === slot)} />
      {(!mod.locked || instance) && <ActionIcon icon="power" aria-pressed={actions.on}
        label={actions.on ? '停用插件' : '启用插件'} disabled={busy || canvas.busy} onClick={toggle}
        title={(actions.on ? '停用插件' : '启用插件') + (!actions.on && mod.serviceState ? '，将测试服务，可能消耗额度' : '')} />}
      {actions.row && !mod.locked && <ActionIcon icon="refresh" label="重载配置"
        disabled={busy || canvas.busy || !actions.running} onClick={actions.reload} />}
      <ActionIcon icon="rename" label="重命名插件" onClick={editName} />
      {canCopy && <ActionIcon icon="copy" label="复制配置" disabled={busy || canvas.busy} onClick={() => edit(copyConfiguration)} />}
      {canCopy && <ActionIcon icon="instances" label="管理多份配置" onClick={actions.manage} />}
      {canRemove && <ActionIcon icon="remove" label="删除此配置" disabled={busy || canvas.busy}
        onClick={() => edit(removeConfiguration)} />}
      {canUninstall && <ActionIcon icon="uninstall" label={mod.builtin ? '卸载副本' : '卸载'}
        disabled={busy || canvas.busy} onClick={uninstall} />}
    </div>
  )
}
