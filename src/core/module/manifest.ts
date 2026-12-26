import { existsSync, readFileSync, statSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'

import { validDependencies, type Dependencies } from './dependency-declaration.ts'
import type { SettingsField } from '../config/shape/schema.ts'

import { validPluginLinks } from './market/requirements.ts'

export interface ModuleManifest {
  configSections?: Array<{ title: string; fields: string[] }>
  settings: SettingsField[]

  id: string

  owner: string

  name: string
  version: string
  description: string
  usage?: string
  category: string

  sidebarIcon?: string
  kind: 'plugin' | 'adapter' | 'service'

  reusable?: boolean
  scoped?: boolean
  protocol?: string
  platforms: string[]
  capabilities: string[]
  minPluginVersion: string
  api: number
  inject: Dependencies
  provides?: string[]
  requires: string[]
  requiredPlugins?: string[]
  panel: string

  reloadOnConfig: boolean

  entry: string
  dir: string
}

export interface ManifestResult {
  manifest: ModuleManifest | null
  error: string
  invalidDeclaration?: boolean
}

const FALLBACK_ENTRY = ['index.mjs', 'index.js', 'index.ts', 'src/index.ts']
const DEFAULT_PANEL = './dist/panel.js'

const DEFAULT_ENTRY = 'lib/index.js'

function readJson(file: string): any {
  try {
    if (!existsSync(file)) return null
    if (!statSync(file).isFile()) return null
    return JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return null
  }
}

function str(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value.trim() : fallback
}

function adapterPlatforms(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  return [
    ...new Set(
      value.filter((id): id is string => typeof id === 'string' && /^[a-z][\w.-]{0,63}$/.test(id)),
    ),
  ]
}

function strings(value: unknown, fallback: string[] = []): string[] {
  return Array.isArray(value) ? value.map((item) => String(item)).filter(Boolean) : fallback
}

export function entryOf(dir: string): string {
  const pkg = readJson(join(dir, 'package.json'))
  const main = str(pkg?.main)
  if (main) {
    const file = resolve(dir, main)
    const path = relative(dir, file)
    if (!path || path === '..' || path.startsWith('..' + sep) || isAbsolute(path)) return ''
    if (existsSync(file) && statSync(file).isFile()) return file

    if (main.endsWith('.ts')) {
      const compiled = file.slice(0, -3) + '.js'
      if (existsSync(compiled) && statSync(compiled).isFile()) return compiled
    }
  }
  for (const name of FALLBACK_ENTRY) {
    const file = join(dir, name)
    if (existsSync(file)) return file
  }
  return ''
}

export function assertEsm(dir: string, entry: string): string {
  if (!entry) return '找不到入口文件（package.json 的 main，或 index.mjs / index.js）'
  if (/\.c(?:js|ts)$/i.test(entry))
    return '入口是 CommonJS，宿主只支持 ESM（.ts、.mjs 或 type: module 的 .js）'
  const pkg = readJson(join(dir, 'package.json'))
  const type = str(pkg?.type).toLowerCase()
  if (type === 'commonjs' && /\.(?:js|ts)$/i.test(entry)) {
    return 'package.json 里 type 是 commonjs，宿主只支持 ESM（把 type 改成 module，或用 .mjs）'
  }
  return ''
}

export function readManifest(dir: string, options: { id?: string } = {}): ManifestResult {
  const pkg = readJson(join(dir, 'package.json'))
  const aurabot = pkg && typeof pkg.aurabot === 'object' && pkg.aurabot ? pkg.aurabot : null
  const entry = entryOf(dir)

  if (pkg && aurabot) {
    if (!validPluginLinks(aurabot.requiredPlugins))
      return { manifest: null, invalidDeclaration: true, error: 'aurabot.requiredPlugins 需要 GitHub 仓库或 package.json 的 HTTPS 链接数组' }
    for (const flag of ['reusable', 'scoped']) {
      if (Object.hasOwn(aurabot, flag) && typeof aurabot[flag] !== 'boolean')
        return { manifest: null, invalidDeclaration: true, error: 'aurabot.' + flag + ' 必须为布尔值' }
    }
    const name = str(pkg.name)
    const scope = name.startsWith('@') && name.includes('/') ? name.slice(1).split('/')[0] : ''
    const flat = name.includes('/') ? name.split('/').pop() || '' : name
    const owner = str(aurabot.owner, scope)
    const id = options.id || (owner ? `${owner}/${flat}` : flat)
    const manifest: ModuleManifest = {
      id,
      owner,
      name: str(aurabot.displayName, flat || id),
      version: str(pkg.version, '0.0.0'),
      description: str(pkg.description),
      usage: str(aurabot.usage),
      category: str(aurabot.category, 'other'),
      sidebarIcon: typeof aurabot.sidebarIcon === 'string' ? aurabot.sidebarIcon : undefined,
      kind: aurabot.kind === 'adapter' || aurabot.kind === 'service' ? aurabot.kind : 'plugin',
      reusable: aurabot.reusable,
      scoped: aurabot.scoped,
      ...(aurabot.kind === 'adapter' && typeof aurabot.protocol === 'string' && { protocol: aurabot.protocol }),
      platforms:
        aurabot.kind === 'adapter'
          ? adapterPlatforms(aurabot.platforms)
          : strings(aurabot.platforms, ['*']),
      capabilities: strings(aurabot.capabilities),
      minPluginVersion: str(aurabot.minPluginVersion),
      api: Number(aurabot.api ?? 2) || 2,
      provides: strings(aurabot.provides),
      requires: strings(aurabot.requires),
      ...(aurabot.requiredPlugins && { requiredPlugins: aurabot.requiredPlugins }),
      inject: validDependencies(aurabot.inject) ? aurabot.inject : strings(aurabot.inject),
      configSections: Array.isArray(aurabot.configSections)
        ? aurabot.configSections.filter(
            (section) =>
              typeof section?.title === 'string' &&
              Array.isArray(section.fields) &&
              section.fields.every((key) => typeof key === 'string'),
          )
        : undefined,
      settings: Array.isArray(aurabot.settings)
        ? aurabot.settings.filter(
            (field) =>
              typeof field?.key === 'string' &&
              /^[\w-]+$/.test(field.key) &&
              !['constructor', 'prototype', '__proto__'].includes(field.key) &&
              [
                'text',
                'textarea',
                'number',
                'boolean',
                'select',
                'password',
                'object',
                'array',
                'date',
                'path',
                'dict',
                'tuple',
                'variant',
                'constant',
                'bitset',
              ].includes(field.type),
          )
        : [],
      panel: str(aurabot.panel, str(pkg.dsh?.client?.panel, DEFAULT_PANEL)),
      reloadOnConfig: aurabot.reloadOnConfig === true,
      entry,
      dir,
    }

    const error = entry
      ? assertEsm(dir, entry)
      : `找不到入口文件（${DEFAULT_ENTRY} 还没构建？跑一次 pnpm run build）`
    return { manifest, error }
  }

  return { manifest: null, error: '没有 package.json.aurabot' }
}
