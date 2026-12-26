import { useEffect, useRef, useState } from './ui/react.ts'
import { panelGet, post } from './api/api.ts'
import { askText, askDialog } from './ui/dialog.ts'
import type { GroupCatalog } from './canvas.ts'
import { visibleTree } from './console-view.ts'

// 侧栏和设置面板共用一份有版本号的目录。加载配置时，忽略早于本次移动的读取结果。
export function useGroups(ready: boolean, revision: unknown, navigation: unknown) {
  const [tree, setTree] = useState(null as GroupCatalog | null)
  const [picker, setPicker] = useState({ id: '' as string | null, search: '' })
  const pick = (id: string, search = '') => setPicker({ id, search })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [query, setQuery] = useState(0)
  const lock = useRef(false)
  const sequence = useRef(0)
  const refresh = () => setQuery(n => n + 1)
  useEffect(() => {
    if (!ready || lock.current) return
    const request = ++sequence.current
    const registry = new Set<AbortController>()
    panelGet('/modules/tree', { timeout: 10000, registry }).then(result => {
      if (request !== sequence.current) return
      if (result?.ok && result.rootId && Array.isArray(result.groups) && Array.isArray(result.instances)) {
        setTree(visibleTree(result))
        setError('')
      } else {
        const message = result?.reason || result?.message || '分组读取失败'
        setError(message)
      }
    })
    return () => {
      sequence.current++
      registry.forEach(controller => controller.abort())
    }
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
        // 等待运行状态同步后一起切换分组视图，避免把停用前后的数据拼在一起。
        const toggling = change.type === 'update' && change.enabled !== undefined
        if (toggling) await reloadAccounts()
        setTree(visibleTree(result))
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
        if (!toggling) {
          // A successful edit has already committed. Preserve its created ID
          // so that the guide can still finish or roll back this exact entry.
          try {
            await reloadAccounts()
          } catch {
            toast('分组已更新，账号信息暂未刷新。', 'err')
            refresh()
          }
        }
        return result
      } catch (err) {
        toast(err.message || '分组操作失败', 'err')
        refresh()
      } finally {
        lock.current = false
        setBusy(false)
      }
    }
    async function locateCopy(moduleId: string, instance: string) {
      const result = await panelGet('/modules/tree', { timeout: 10000 })
      const row = result?.instances?.find(item => item.moduleId === moduleId && item.instance === instance)
      if (!result?.ok || !row) {
        refresh()
        return false
      }
      sequence.current++
      setTree(visibleTree(result))
      setError('')
      return true
    }
    async function add(parentId: string) {
      const input = await askText('新分组名称', '', '请输入分组名称')
      if (input === null) return
      const result = await apply({ type: 'add', parentId, label: input.trim() })
      const added = result?.groups.find(row => row.parentId === parentId && !tree.groups.some(old => old.id === row.id))
      if (added) await show(added.id)
      return result
    }
    async function renameGroup(row) {
      const input = await askText('重命名分组', row.label, '请输入分组名称')
      if (input === null || input.trim() === row.label) return
      return apply({ type: 'update', id: row.id, label: input.trim() })
    }
    const empty = (id: string) => !tree.groups.some(g => g.parentId === id) && !tree.instances.some(i => i.groupId === id)
    async function removeGroup(row) {
      if (!empty(row.id)) return toast('只能删除空分组，请先移出组内项目', 'err')
      const result = await askDialog({
        title: '删除分组', message: '确定删除空分组「' + row.label + '」？',
        destructive: true, accept: '删除分组',
      })
      if (result.action === 'accept') return apply({ type: 'remove', id: row.id })
    }
    function pickRoot(search = '') {
      // 首次加载时目录可能尚未返回。保留打开意图，拿到真实根组后再显示。
      if (!tree && error) {
        toast('正在重新读取插件分组', 'ok')
        refresh()
      }
      setPicker({ id: null, search })
    }
    return { tree, picker: picker.id ?? tree?.rootId, pickerSearch: picker.search, pick, pickRoot, selected, busy, error, dirty, refresh, locateCopy, apply, add, show, renameGroup, removeGroup, empty }
  }
  return { tree, connect }
}

export function signalUnsaved(id: string) {
  const row = document.querySelector<HTMLElement>('[data-canvas-id="' + id + '"]')
  const bar = document.querySelector<HTMLElement>('.ab-savebar')
  row?.animate?.([0, -6, 6, -4, 4, 0].map(x => ({ transform: 'translateX(' + x + 'px)' })), 320)
  for (const target of [row, bar])
    target?.animate?.([{ outline: '2px solid var(--acc)' }, { outline: '2px solid transparent' }], 1000)
}
