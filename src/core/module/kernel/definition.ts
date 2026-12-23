import { existsSync } from 'node:fs'
import { resolve } from 'node:path'
import type { createImporter } from '../importer.ts'
import { checkDef, namedModuleDef, type ModuleDef } from '../loader.ts'
import { assertEsm, readManifest, type ModuleManifest } from '../manifest.ts'

export function pluginFlags(
  code: Pick<ModuleDef, 'reusable' | 'scoped'>,
  manifest?: Pick<ModuleManifest, 'reusable' | 'scoped'>,
) {
  function flag(name: 'reusable' | 'scoped') {
    const value = code[name]
    const declared = manifest?.[name]
    if (value !== undefined && typeof value !== 'boolean') throw Error(name + ' 必须为布尔值')
    if (value !== undefined && declared !== undefined && value !== declared)
      throw Error(name + ' 在入口和 package.json 中的声明不一致')
    return value ?? declared ?? false
  }
  return { reusable: flag('reusable'), scoped: flag('scoped') }
}

export async function loadDefinition(
  importer: ReturnType<typeof createImporter>,
  source: { id: string; dir: string; file: string },
) {
  const formatError = assertEsm(source.dir, source.file)
  if (formatError) throw new Error(formatError)
  const metadata = readManifest(source.dir, { id: source.id })
  if (metadata.invalidDeclaration) throw Error(metadata.error)
  const { manifest } = metadata
  const { mod, stamp } = await importer.load(source)
  const named = namedModuleDef(mod)
  if (!named) throw new Error('入口要具名导出 apply(ctx, config)')
  const def: ModuleDef = {
    ...manifest,
    ...named,
    ...pluginFlags(named, manifest),
    inject: named.inject ?? manifest?.inject,
    id: source.id,
  }
  if (manifest) {
    if (named.name === source.id.split('/').pop()) def.name = manifest.name
    if (
      def.kind !== 'adapter' &&
      manifest.platforms?.length &&
      (!named.platforms?.length || !manifest.platforms.includes('*'))
    )
      def.platforms = manifest.platforms
    if (def.kind === 'adapter')
      def.platforms = manifest.kind === 'adapter' ? manifest.platforms : []
    def.api = Math.max(Number(named.api || 1) || 1, manifest.api)
    if (!named.panel && manifest.panel && !existsSync(resolve(source.dir, String(manifest.panel))))
      delete def.panel
  }
  const error = checkDef(def, source.id)
  if (error) throw new Error(error)
  return { def, stamp }
}
