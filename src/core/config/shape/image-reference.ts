export const REFERENCE_FORMATS = {
  png: 'PNG',
  jpeg: 'JPEG',
  webp: 'WebP',
  gif: 'GIF',
  bmp: 'BMP',
  tiff: 'TIFF',
} as const

export type ReferenceFormat = keyof typeof REFERENCE_FORMATS
export const DEFAULT_REFERENCE_FORMATS: readonly ReferenceFormat[] = ['png', 'jpeg', 'webp']

export const REFERENCE_PNG_LIMITS = {
  bytes: 20 * 1024 * 1024,
  pixels: 25_000_000,
  side: 4096,
  timeoutMs: 15_000,
} as const

export function isReferenceFormat(value: string): value is ReferenceFormat {
  return Object.hasOwn(REFERENCE_FORMATS, value)
}

export function normalizeReferenceFormats(value: unknown): ReferenceFormat[] {
  const formats = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[,，\s]+/)
      : []
  const recognized = [...new Set(formats.map((item) => {
    const type = String(item ?? '').trim().toLowerCase().replace(/^image\//, '')
    return type === 'jpg' ? 'jpeg' : type === 'tif' ? 'tiff' : type
  }).filter(isReferenceFormat))]
  return recognized.length ? recognized : [...DEFAULT_REFERENCE_FORMATS]
}
