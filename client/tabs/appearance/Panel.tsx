import styles from './panel.css'
import React from '../../core/ui/react.ts'
import { Button } from '../../openaffectui/ui/Button.tsx'
import { SegmentedControl } from '../../affectui/SegmentedControl.tsx'
import { followsMode } from '../../../src/core/config/appearance-css.ts'
import { activeAccent, fontSizeFor, resolvedKey } from '../system/theme-state.ts'
export { initialAppearance } from '../system/theme-state.ts'

const fonts = [
  ['maple', 'Maple Mono CN'],
  ['deng', '清透等线'],
  ['sans', '思源黑体'],
]
const presets = [
  { name: '哦鲸鲸', accent: 'ocean' },
  { name: '阿巴龙', accent: 'mono' },
  { name: '哈基米', accent: 'ink' },
  { name: '小克', accent: 'coffee' },
]
const modes = [
  { value: 'light', label: '浅色' },
  { value: 'dark', label: '深色' },
]

export function Appearance({
  appearance,
  changeAppearance,
  extraThemes = {},
  onboarding = false,
}) {
  const picker = React.useRef(null)
  const current = resolvedKey(appearance, extraThemes)
  const size = appearance.fontSize ?? fontSizeFor(appearance.font)
  const apply = (patch) => changeAppearance({ ...appearance, ...patch })
  return (
    <div className="canvas-appearance" ref={picker}>
      <style>{styles}</style>
      {followsMode(appearance.scheme) && (
        <section className="window-card canvas-mode">
          <h3>主题模式</h3>
          <SegmentedControl aria-label="主题模式" className="ab-appearance-seg" size="lg" fullWidth
            options={modes} value={appearance.mode}
            onChange={mode => {
              const layer = picker.current?.closest('.ab-root')?.querySelector(':scope > .ab-palette-underlay')
              if (layer?.animate && current.startsWith('default-') && !onboarding) {
                const color = getComputedStyle(layer.parentElement).backgroundColor
                layer.getAnimations().forEach(animation => animation.cancel())
                layer.style.backgroundColor = color
                layer.animate([{ opacity: .86 }, { opacity: 0 }],
                  { duration: 245, easing: 'cubic-bezier(.22,.8,.28,1)' })
              }
              apply({ mode })
            }} />
        </section>
      )}
      <section className="window-card canvas-colors">
        <h3>主题配色</h3>
        <div className="window-samples">
          {presets.map(({ name, accent }) => {
            const chosen = current.startsWith('default-') && activeAccent(appearance.accent, current) === accent
            return (
              <Button variant="plain"
                key={name}
                type="button"
                aria-pressed={chosen}
                onClick={() => apply({ scheme: 'default', accent })}
              >
                <span className="window-mini" data-preview={accent} aria-hidden>
                  <span className="mini-nav">
                    <i />
                    <i />
                    <i />
                    <i />
                  </span>
                  {chosen && (
                    <svg viewBox="0 0 24 24">
                      <path
                        d="m6 12 4 4 8-8"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                      />
                    </svg>
                  )}
                </span>
                {name}
              </Button>
            )
          })}
          {Object.keys(extraThemes).map(id => (
            <Button variant="plain" type="button" key={id} aria-pressed={current === id} onClick={() => apply({ scheme: id })}>
              <span className="window-mini" data-scheme={id} aria-hidden>
                <span className="mini-nav"><i /><i /><i /><i /></span>
              </span>
              {extraThemes[id].name}
            </Button>
          ))}
        </div>
      </section>
      {!onboarding && (
        <section className="window-card canvas-effects">
          <div className="font-setting" role="group" aria-label="界面字体">
            <span>界面字体</span>
            <div>
              {fonts.map(([font, label]) => (
                <Button variant="plain" key={font} type="button" data-font={font}
                  aria-pressed={(appearance.font ?? 'maple') === font}
                  onClick={() => apply({ font })}>{label}</Button>
              ))}
            </div>
          </div>
          <label>
            文字大小
            <input
              aria-label="文字大小"
              type="range"
              min="13"
              max="18"
              step="1"
              value={size}
              style={{ '--progress': (size - 13) * 20 + '%' } as React.CSSProperties}
              onChange={(event) => apply({ fontSize: Number(event.currentTarget.value) })}
            />
            <output>{size} px</output>
          </label>
        </section>
      )}
    </div>
  )
}
