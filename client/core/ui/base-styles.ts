import accents from '../../../src/core/config/appearance.css'
import { affectBase, affectControls } from '../../openaffectui/core-styles.ts'
import brandMark from './brand-mark.css'
import base from './base-styles.css'
import theme from './console-theme.css'
import controls from './console-controls.css'
import pathPicker from '../../tabs/system/schema-path.css'
import redesign from './redesign.css'
import personas from '../../tabs/system/personas.css'
import market from '../../tabs/system/market.css'
import lattice from '../../react-bits/LatticeLoader.css'
import tide from './tide.css'
import motion from './panel-motion.css'
import components from '../../affectui/components.css'
import themeBridge from '../../affectui/canvas.css'
import coverFlow from '../../affectui/cover-flow.css'
import visuals from './visuals.css'
import canvasTheme from './canvas-theme.css'
import { appearanceCss } from '../../../src/core/config/appearance-css.ts'
import { typographyCss } from '../../../src/core/config/typography.ts'

export const CSS = [
  affectBase,
  base,
  theme,
  appearanceCss,
  accents,
  controls,
  redesign,
  brandMark,
  pathPicker,
  personas,
  tide,
  market,
  lattice,
  canvasTheme,
  visuals,
  affectControls,
  motion,
  components,
  coverFlow,
  themeBridge,
  typographyCss('.ab-root'),
].join('\n')
