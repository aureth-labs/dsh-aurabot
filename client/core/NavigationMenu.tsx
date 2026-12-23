import { isLocalSandboxPage, pluginPageUrl } from './ui/page-url.ts'
import React, { useEffect, useRef, useState } from './ui/react.ts'

export function useNavMenu({ select, rename, add, remove, toast, canvas, archive }) {
  const [menu, setMenu] = useState(null)
  const [editing, setEditing] = useState(false)
  const [label, setLabel] = useState('')
  const popup = useRef(null)
  const hold = useRef(null)
  const skipClick = useRef(false)
  const clear = () => {
    if (hold.current) clearTimeout(hold.current.timer)
    hold.current = null
  }
  useEffect(() => () => clear(), [])
  const close = () => {
    setMenu(null)
    setEditing(false)
  }
  React.useLayoutEffect(() => {
    if (!menu) return
    const node = popup.current
    if (editing) {
      node.showModal()
      const input = node.querySelector('input')
      input.focus()
      input.select()
      return () => node.close()
    }
    node.showPopover()
    const box = node.getBoundingClientRect()
    node.style.left = Math.max(6, Math.min(innerWidth - box.width - 6, menu.x)) + 'px'
    node.style.top = Math.max(6, Math.min(innerHeight - box.height - 6, menu.y)) + 'px'
    const field = node.querySelector('input')
    if (field) {
      field.focus()
      field.select()
    } else node.querySelector('button')?.focus()
    const outside = (e) => {
      if (e.button !== 2 && !node.contains(e.target)) close()
    }
    const escape = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        close()
        menu.anchor.focus()
      }
    }
    document.addEventListener('pointerdown', outside, true)
    document.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('pointerdown', outside, true)
      document.removeEventListener('keydown', escape, true)
    }
  }, [menu, editing])

  const events = (tab, plugin, rail = false) => {
    const show = (anchor, x, y) => {
      setEditing(false)
      setMenu({ tab, plugin, rail, x, y, anchor })
    }
    return {
      onContextMenu: (e) => {
        clear()
        e.preventDefault()
        const rect = e.currentTarget.getBoundingClientRect()
        show(e.currentTarget, e.clientX || rect.left, e.clientY || rect.bottom)
      },
      onPointerDown: (e) => {
        clear()
        skipClick.current = false
        if (e.pointerType !== 'touch' || !e.isPrimary) return
        const { currentTarget: anchor, clientX: x, clientY: y } = e
        hold.current = {
          x,
          y,
          timer: setTimeout(() => {
            skipClick.current = true
            show(anchor, x, y)
          }, 500),
        }
      },
      onPointerMove: (e) => {
        if (hold.current && Math.hypot(e.clientX - hold.current.x, e.clientY - hold.current.y) > 9)
          clear()
      },
      onPointerUp: clear,
      onPointerCancel: clear,
      onPointerLeave: clear,
      onClickCapture: (e) => {
        if (skipClick.current) {
          skipClick.current = false
          e.preventDefault()
          e.stopPropagation()
        }
      },
    }
  }
  function action(text, run, disabled = false) {
    return (
      <button
        key={text}
        disabled={disabled}
        type="button"
        role="menuitem"
        onClick={() => {
          close()
          run()
        }}
      >
        {text}
      </button>
    )
  }
  const renameId = menu?.rail
    ? menu.tab.id
    : menu?.tab.instance
      ? menu.tab.id.slice(4)
      : menu?.plugin?.id || menu?.tab.id
  const renameButton = menu && (
    <button
      key="rename"
      type="button"
      role="menuitem"
      onClick={() => {
        setLabel(menu.tab.navLabel || menu.tab.label || menu.plugin?.name || '控制台')
        setEditing(true)
      }}
    >
      重命名插件
    </button>
  )
  const folder = menu?.tab.folder
  const controls = menu?.plugin && canvas?.pluginActions(menu.plugin)
  const id = folder?.id
  const busy = !!canvas?.busy
  const groupMenu = folder && [
    ...(folder.parentId ? [
      action(folder.enabled ? '停用分组' : '启用分组',
        () => canvas.apply({ type: 'update', id, enabled: !folder.enabled }), busy),
      action('重载分组', () => canvas.apply({ type: 'reload', id }), busy || !!menu.anchor.closest('[data-paused]')),
      action('重命名分组', () => canvas.renameGroup(folder), busy),
      action('复制分组', () => canvas.apply({ type: 'copy', id }), busy),
    ] : []),
    action('添加插件', () => canvas.pick(id), busy),
    action('新建子分组', () => canvas.add(id), busy),
    folder.parentId && action('删除分组', () => canvas.removeGroup(folder), busy || !canvas.empty(id)),
  ]
  const content =
    menu &&
    (editing ? (
      <dialog
        ref={popup}
        className="ab-rename-dialog"
        aria-label="重命名插件"
        onCancel={(e) => {
          e.preventDefault()
          close()
          menu.anchor.focus()
        }}
      >
        <form
          onSubmit={(e) => {
            e.preventDefault()
            rename(renameId, label.trim() || null)
            close()
            menu.anchor.focus()
          }}
        >
          <label>
            侧栏显示名称
            <input
              className="ab-input"
              maxLength={64}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              data-empty={(label ?? '') === '' || undefined}
            />
          </label>
          <div className="ab-flex">
            <button type="button" className="ab-btn" onClick={close}>
              取消
            </button>
            <button type="submit" className="ab-btn primary">
              保存名称
            </button>
          </div>
        </form>
      </dialog>
    ) : (
      <div
        ref={popup}
        popover="manual"
        className="ab-nav-menu"
        role="menu"
        aria-label="页面操作"
        onContextMenu={() => close()}
      >
        {folder ? groupMenu : menu.rail
          ? [
              renameButton,
              action('在新标签页中打开', () => {
                const consoleTab = !menu.tab.page || isLocalSandboxPage(menu.tab.page)
                const url = new URL(
                  consoleTab ? location.href : pluginPageUrl(menu.tab.page.url),
                  location.href,
                )
                if (consoleTab) url.searchParams.set('aurabotTab', menu.tab.id)
                if (['http:', 'https:'].includes(url.protocol))
                  window.open(url.href, '_blank', 'noopener,noreferrer')
              }),
              menu.plugin
                ? action('跳转到插件配置项', () => select({ id: menu.plugin.tab }))
                : !menu.tab.page && action('打开全局设置', () => select({ id: 'global' })),
            ]
          : [
              controls?.row && (!menu.plugin.locked || menu.plugin.instance) &&
                action(controls.on ? '停用插件' : '启用插件', controls.toggle, busy),
              controls?.row && !menu.plugin.locked && action('重载配置', controls.reload, busy || !controls.running),
              renameButton,
              menu.tab.archivable && action('移入收纳箱', () => archive(menu.tab.id)),
              controls?.row && menu.plugin.reusable && action('管理多份配置', controls.manage),
              menu.plugin?.kind === 'adapter' && action('删除此适配器', () => remove(menu.plugin)),
              menu.plugin && menu.plugin.kind !== 'adapter' && !menu.plugin.locked &&
                action('删除此配置', () => remove(menu.plugin)),
              menu.plugin?.reusable && action('复制配置', () => add(menu.plugin)),
            ]}
      </div>
    ))
  return { events, content }
}
