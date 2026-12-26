import { schemeIds, themeKey } from '../../../src/core/config/appearance-css.ts'
export type Appearance = {
  scheme: string
  mode: string
  accent: string
  fontSize?: number
  font?: 'maple' | 'deng' | 'sans'
  ambientGlow?: boolean
}
export const DEFAULT_FONT_SIZE = 16
export const fontSizeFor = (font: Appearance['font'] = 'maple') => font === 'maple' ? 15 : DEFAULT_FONT_SIZE
// The design grid stays at 16 px. Changing the suggested size must not rescale
// existing explicit choices.
export function appearanceScale(size?: number, font?: Appearance['font']) {
  return String(clampFontSize(size ?? fontSizeFor(font)) / 16)
}
export function activeAccent(accent: string, scheme: string) {
  if (accent === 'rose' && scheme.startsWith('default-')) return 'mono'
  return accent
}
export function clampFontSize(value: unknown) {
  const n = Number(value)
  if (!Number.isFinite(n)) return DEFAULT_FONT_SIZE
  return Math.min(18, Math.max(13, Math.round(n)))
}
export function readAppearance(storage: Storage): Appearance {
  let scheme = storage.getItem('aurabot.theme')
  if (!scheme) {
    const previous = storage.getItem('aurabot.appearance')
    let legacy = { palette: '', mode: '' }
    try {
      legacy = JSON.parse(previous || '{}') || legacy
    } catch {}
    const next = {
      scheme: 'default',
      mode: legacy.mode === 'light' ? 'light' : 'dark',
      accent: legacy.palette === 'rose' ? 'rose' : legacy.palette === 'ink' ? 'ink' : 'ocean',
    }
    writeAppearance(storage, next)
    return next
  }
  const mode = storage.getItem('aurabot.mode'),
    accent = storage.getItem('aurabot.accent'),
    rawFont = storage.getItem('aurabot.fontSize'),
    rawGlow = storage.getItem('aurabot.ambientGlow')
  const legacyMono = scheme === 'mono'
  if (legacyMono) scheme = 'default'
  const result: Appearance = {
    scheme: schemeIds.includes(scheme) || /^ext-[a-z0-9-]{1,80}$/.test(scheme) ? scheme : 'default',
    mode: mode === 'light' ? 'light' : 'dark',
    accent: legacyMono ? 'mono' : ['mono', 'rose', 'ocean', 'coffee', 'ink'].includes(accent) ? accent : 'ocean',
  }
  const font = storage.getItem('aurabot.font')
  if (font === 'maple' || font === 'deng' || font === 'sans') result.font = font
  if (rawFont !== null) result.fontSize = clampFontSize(rawFont)
  if (rawGlow !== null) result.ambientGlow = rawGlow !== '0'
  return result
}
export function writeAppearance(storage: Storage, value: Appearance) {
  storage.setItem('aurabot.theme', value.scheme)
  storage.setItem('aurabot.font', value.font ?? 'maple')
  storage.setItem('aurabot.mode', value.mode === 'light' ? 'light' : 'dark')
  storage.setItem('aurabot.accent', value.accent)
  if (value.fontSize != null) storage.setItem('aurabot.fontSize', String(clampFontSize(value.fontSize)))
  if (value.ambientGlow != null) storage.setItem('aurabot.ambientGlow', value.ambientGlow ? '1' : '0')
}
export function initialAppearance() {
  try {
    return readAppearance(localStorage)
  } catch {
    return { scheme: 'default', mode: 'dark', accent: 'ocean' }
  }
}
export function resolvedKey(value: Appearance, extra = {}) {
  if (Object.hasOwn(extra, value.scheme)) return value.scheme
  return themeKey(value.scheme, value.mode !== 'light')
}
