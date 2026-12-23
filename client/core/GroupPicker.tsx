import React, { useEffect, useRef, useState } from './ui/react.ts'
import { ActionIcon } from './ui/ActionIcon.tsx'
import { groupPlugins, groupView } from './canvas.ts'

export function GroupPicker({ canvas, mods, onAdded }) {
  const dialog = useRef(null)
  const [category, setCategory] = useState('全部插件')
  const [query, setQuery] = useState('')
  const { tree, picker, pick, busy } = canvas
  const parent = tree.groups.find(group => group.id === picker)
  useEffect(() => {
    if (!parent) return pick('')
    const box = dialog.current
    box.showModal()
    box.querySelector('input[type=search]')?.focus()
    return () => box.close()
  }, [picker, !!parent])
  if (!parent) return null
  const matches = groupPlugins(tree, mods, query, picker).filter(row =>
    category === '全部插件' || row.source === category ||
    (category === '适配器' && row.kind === 'adapter') || (category === '服务' && row.kind === 'service'))
  async function create(moduleId: string) {
    const result = await canvas.apply({ type: 'instance', groupId: picker, moduleId })
    if (!result?.created) return
    pick('')
    onAdded(picker, result.instances.find(row => row.id === result.created))
  }
  return (
    <dialog ref={dialog} aria-label="添加配置" className="ab-dialog ab-group-picker"
      onCancel={event => { event.preventDefault(); if (!busy) pick('') }}>
      <div className="ab-picker-heading">
        <h3>添加到「{parent.label}」</h3>
        <ActionIcon icon="close" label="关闭" disabled={busy} onClick={() => pick('')} />
      </div>
      <p>新配置默认关闭，填写好设置后再开启。</p>
      <input className="ab-input wide" type="search" autoFocus aria-label="搜索插件" placeholder="搜索名称、包名、作者或功能"
        value={query} onChange={event => setQuery(event.target.value)} />
      <div className="ab-picker-categories" role="group" aria-label="插件分类">
        {['全部插件', '适配器', '服务', '内置插件', '社区插件', '本地插件'].map(name =>
          <button key={name} type="button" aria-pressed={category === name} onClick={() => setCategory(name)}>{name}</button>)}
      </div>
      <div className="ab-picker-list">
        {matches.map(({ id, name, source, reason, description }) =>
          <button key={id} type="button" data-module={id} disabled={busy || !!reason}
            onClick={() => create(id)}>
            <span>{name}<small>{id}</small>{description && <small>{description}</small>}</span>
            <small>{reason || source}</small>
          </button>)}
        {!matches.length && <p>没有匹配的插件。</p>}
      </div>
    </dialog>
  )
}

export function InstanceList({ canvas, select, tabOf }) {
  const dialog = useRef(null)
  const { instanceList, tree, setInstanceList, labelOf } = canvas
  const close = () => setInstanceList('')
  useEffect(() => {
    const box = dialog.current
    box.showModal()
    return () => box.close()
  }, [])
  return <dialog ref={dialog} aria-label="管理多份配置" className="ab-dialog ab-group-picker" onCancel={close}>
    <div className="ab-picker-heading">
      <h3>管理多份配置</h3>
      <ActionIcon icon="close" label="关闭" onClick={close} />
    </div>
    <div className="ab-picker-list">
      {tree.instances.filter(row => row.moduleId === instanceList).map(row => {
        const view = groupView(tree, row.groupId)
        return <button type="button" key={row.id} onClick={() => { close(); select({ id: tabOf(row) }) }}>
          <span>{labelOf(row) || row.label || row.moduleId}
            <small>{view.breadcrumbs.map(group => group.label).join(' / ')}</small>
          </span>
          <small>{view.frozen ? '已暂停' : row.enabled === false ? '已停用' : '已启用'}</small>
        </button>
      })}
    </div>
  </dialog>
}
