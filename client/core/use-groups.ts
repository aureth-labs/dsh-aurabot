import { useEffect, useRef, useState } from './ui/react.ts'
import { get, post } from './api/api.ts'
import { askText, confirmAction } from './ui/dialog.ts'
import type { GroupCatalog } from './canvas.ts'

// 侧栏和设置面板共用一份有版本号的目录。加载配置时，忽略早于本次移动的读取结果。
export function useGroups(ready: boolean, revision: unknown, navigation: unknown) {
  const [tree, setTree] = useState(null as GroupCatalog | null)
  const [picker, pick] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [query, setQuery] = useState(0)
  const lock = useRef(false)
  const sequence = useRef(0)
  const refresh = () => setQuery(n => n + 1)
  useEffect(() => {
    if (!ready || lock.current) return
    const request = ++sequence.current
    get('/modules/tree').then(result => {
      if (request !== sequence.current) return
      if (result?.ok && result.rootId && Array.isArray(result.groups) && Array.isArray(result.instances)) {
        setTree(result)
        setError('')
      } else setError(result?.message || '分组读取失败')
    })
    return () => { sequence.current++ }
  }, [ready, revision, navigation, query])

  function connect({ reloadAccounts, dirtyIds, toast, go, tab }) {
    const selected = tab.startsWith('folder:') ? tab.slice(7) : ''
    const show = (id: string) => go(id === tree?.rootId ? 'global' : 'folder:' + id)
    const dirty = new Set<string>(tree ? dirtyIds(tree.instances) : [])
    async function apply(change, expected = tree?.revision) {
      if (!tree || !change || lock.current) return
      if (expected !== tree.revision) {
        toast('分组已更新，请重新操作', 'err')
        return
      }
      lock.current = true
      sequence.current++
      setBusy(true)
      try {
        const result = await post('/modules/tree/edit', {
          revision: expected, change, dirty: [...dirty],
        })
        if (!result.ok) {
          toast(result.message || '分组操作失败', 'err')
          if (result.message?.includes('未保存')) signalUnsaved(change.id)
          refresh()
          if (change.type === 'reload') await reloadAccounts()
          return
        }
        setTree(result)
        setError('')
        if (change.type === 'remove' && change.id === selected)
          await show(tree.groups.find(row => row.id === change.id).parentId)
        if (change.type === 'reload') toast('重载完成', 'ok')
        if (result.copy) {
          await show(result.copy.groupId)
          const { instances, skipped } = result.copy
          toast('已复制 ' + instances + ' 份配置，副本已关闭' +
            (skipped.length ? '。跳过不可复用的插件 ' + skipped.map(x => x.moduleId).join('、') : ''))
        }
        await reloadAccounts()
        return result
      } catch (err) {
        toast(err.message || '分组操作失败', 'err')
        refresh()
      } finally {
        lock.current = false
        setBusy(false)
      }
    }
    async function add(parentId: string) {
      const input = await askText('新分组名称', '')
      if (input === null) return
      if (!input.trim()) return toast('请输入分组名称', 'err')
      const result = await apply({ type: 'add', parentId, label: input })
      const added = result?.groups.find(row => row.parentId === parentId && !tree.groups.some(old => old.id === row.id))
      if (added) await show(added.id)
      return result
    }
    async function renameGroup(row) {
      const input = await askText('重命名分组', row.label)
      if (input === null || input.trim() === row.label) return
      if (!input.trim()) return toast('请输入分组名称', 'err')
      return apply({ type: 'update', id: row.id, label: input.trim() })
    }
    const empty = (id: string) => !tree.groups.some(g => g.parentId === id) && !tree.instances.some(i => i.groupId === id)
    async function removeGroup(row) {
      if (!empty(row.id)) return toast('只能删除空分组，请先移出组内项目', 'err')
      if (await confirmAction('删除空分组「' + row.label + '」？')) return apply({ type: 'remove', id: row.id })
    }
    return { tree, picker, pick, selected, busy, error, dirty, refresh, apply, add, show, renameGroup, removeGroup, empty }
  }
  return { tree, connect }
}

export function signalUnsaved(id: string) {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  const row = document.querySelector<HTMLElement>('[data-canvas-id="' + id + '"]')
  const bar = document.querySelector<HTMLElement>('.ab-savebar')
  if (!reduced) row?.animate?.([0, -6, 6, -4, 4, 0].map(x => ({ transform: 'translateX(' + x + 'px)' })), 320)
  for (const target of [row, bar])
    target?.animate?.([{ outline: '2px solid var(--acc)' }, { outline: '2px solid transparent' }], 1000)
}
