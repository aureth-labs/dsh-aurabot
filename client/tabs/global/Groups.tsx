import React, { useEffect, useRef, useState } from '../../core/ui/react.ts'
import { ActionIcon } from '../../core/ui/ActionIcon.tsx'
import { groupView, groupRegistrations } from '../../core/canvas.ts'
import { rendererGroups } from '../manage/renderers.ts'

function AddMenu({ canvas, id }) {
  const box = useRef(null)
  const timer = useRef(null)
  const [open, setOpen] = useState(false)
  const clear = () => clearTimeout(timer.current)
  const close = () => { clear(); setOpen(false) }
  useEffect(() => {
    const outside = e => { if (!box.current?.contains(e.target)) close() }
    const escape = e => {
      if (e.key !== 'Escape' || !open) return
      close()
      box.current?.querySelector('button')?.focus()
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape)
    return () => {
      clear()
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape)
    }
  }, [open])
  return <div className="ab-canvas-add" ref={box}
    onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) close() }}
    onPointerEnter={e => {
      clear()
      if (!open && !canvas.busy && e.pointerType === 'mouse') timer.current = setTimeout(() => setOpen(true), 180)
    }}
    onPointerLeave={e => {
      clear()
      if (e.pointerType === 'mouse') timer.current = setTimeout(close, 240)
    }}>
    <ActionIcon icon="add" label="添加配置" disabled={canvas.busy || !id} aria-expanded={open}
      onClick={() => { clear(); setOpen(true) }} />
    {open && id && <div className="ab-reset-options">
      <button type="button" onClick={() => { close(); canvas.pick(id) }}>添加插件</button>
      <button type="button" onClick={() => { close(); void canvas.add(id) }}>新建子分组</button>
    </div>}
  </div>
}

export function GroupActions({ canvas, root }) {
  const { tree, busy, selected, apply } = canvas
  const row = tree?.groups.find(group => group.id === (root ? tree.rootId : selected))
  if (!root && !row?.parentId) return null
  if (root && canvas.error) return <span role="alert">{canvas.error}
    <ActionIcon icon="refresh" label="重试读取分组" onClick={canvas.refresh} />
  </span>
  const id = row?.id
  return <div className="ab-action-strip" role="group" aria-label="分组操作">
    {!root && <>
      <ActionIcon icon="power" label={row.enabled ? '停用分组' : '启用分组'} aria-pressed={row.enabled}
        disabled={busy} onClick={() => apply({ type: 'update', id, enabled: !row.enabled })} />
      <ActionIcon icon="refresh" label="重载分组" disabled={busy || groupView(tree, id).frozen}
        onClick={() => apply({ type: 'reload', id })} />
      <ActionIcon icon="rename" label="重命名分组" disabled={busy} onClick={() => canvas.renameGroup(row)} />
      <ActionIcon icon="copy" label="复制分组" disabled={busy} onClick={() => apply({ type: 'copy', id })} />
      <ActionIcon icon="remove" label="删除分组" disabled={busy || !canvas.empty(id)}
        title={canvas.empty(id) ? '删除分组' : '只能删除空分组'} onClick={() => canvas.removeGroup(row)} />
    </>}
    <AddMenu canvas={canvas} id={id} />
  </div>
}

export function Groups({ st, canvas, openPlugin }) {
  const { tree, selected, error, busy, refresh, show } = canvas
  if (error) return <p role="alert">{error} <button onClick={refresh}>重试</button></p>
  if (!tree) return <p role="status">正在读取分组…</p>
  const view = groupView(tree, selected)
  if (view.current.id !== selected || !view.current.parentId)
    return <p>分组已不存在。<button onClick={() => show(tree.rootId)}>返回全局设置</button></p>
  const stats = groupRegistrations(view.children, st.modules || [])
  return <div className="ab-grid" aria-busy={busy}>
    {view.frozen && <p role="status" className="ab-note">{view.current.enabled
      ? '上级分组已停用，本组暂停运行。' : '分组已停用。'} 组内配置和开关已保留。</p>}
    {!view.children.length ? <p className="ab-muted">分组为空。点击右上角的加号添加插件或子分组。</p> :
      <div>{view.children.map(row => {
        const group = 'parentId' in row
        const item = !group && stats.entries.get(row.id)
        const label = group ? row.label : canvas.labelOf(row) || item.label
        return <div key={row.id} className="ab-canvas-row" data-paused={view.frozen || row.enabled === false}>
          <button className="ab-canvas-name" type="button" title={label}
            onClick={() => group ? show(row.id) : openPlugin(row)}>{group && '▸ '}{label}</button>
          <small>{view.frozen ? '已暂停' : row.enabled === false ? '已停用' : group ? '子分组' :
            item.status ? '运行中' : '未运行'}</small>
        </div>
      })}</div>}
    <div>
      <h3>本组注册信息</h3>
      <p>{stats.commands} 条指令 · {stats.tools} 个工具 · {stats.services} 个服务 · {stats.renderers} 个 XML 渲染器</p>
      {stats.list.map(({ label, status, instance }) => {
        const rows = [
          { title: '指令', names: status?.commands },
          { title: '工具', names: status?.tools },
          { title: '服务', names: status?.services },
          ...rendererGroups(status),
        ].filter(row => row.names?.length)
        return rows.length > 0 && <div key={instance.id} className="ab-canvas-reg">
          <strong>{canvas.labelOf(instance) || label}</strong>
          {rows.map(row => <div key={row.title}>{row.title}　<code>{row.names.join('、')}</code></div>)}
        </div>
      })}
    </div>
  </div>
}
