import { PANEL_ID } from './core/api/constants.ts'
import { WhaleIcon } from './core/ui/icons.ts'
import { PanelEntry } from './shell/PanelEntry.tsx'

function apply(ctx) {
  const slots = ctx.get('slots')
  if (slots === undefined) return

  slots.inject('main', () => slots.register({ name: 'main', key: PANEL_ID }, PanelEntry))
  slots.inject('sidebar.panellist', () =>
    slots.register(
      { name: 'sidebar.panellist', id: PANEL_ID, order: 20, label: () => 'Aurabot' },
      WhaleIcon,
    ),
  )
  if (new URLSearchParams(location.search).has('aurabotTab'))
    ctx.get('layout')?.selectPanel(PANEL_ID)
}

export { apply }
