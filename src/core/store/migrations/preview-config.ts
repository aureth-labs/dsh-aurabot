import { existsSync, renameSync } from 'node:fs'
import { isAbsolute, join, relative, sep } from 'node:path'
import { bindInstances, checkBindings, emptyTree, type CanvasInstance } from '../../config/canvas/tree.ts'
import { loadTree, persistTree } from '../../config/canvas/storage.ts'
import { atomic, child, parse } from '../../config/state/disk.ts'
import { readSettings } from '../../config/state/files.ts'
import { checked, keyOf, transaction, type Entry, type Parts } from '../../config/state/settings-transaction.ts'
import { forgetStorage, migratePluginData } from '../layout.ts'

const object = (item: any) => item !== null && typeof item === 'object' && !Array.isArray(item)

// Arrays are user choices (including []), not dictionaries. Named instances
// are merged separately by moduleId + instance, never by their array offsets.
export function fillMissing(current: any, older: any) {
  if (!object(current) || !object(older)) return current
  for (const [key, value] of Object.entries(older)) {
    if (Object.hasOwn(current, key)) fillMissing(current[key], value)
    else Object.defineProperty(current, key, { value, enumerable: true, writable: true, configurable: true })
  }
  return current
}

function normalize(dir: string) {
  // Use the actual Beta/Canvas upgrader, including pending config transactions
  // and per-instance data adoption. It must only touch the staged copy.
  try {
    migratePluginData(dir)
    readSettings(undefined, undefined, dir)
    return transaction((config, _apply, read, mapping) => {
      const entries = mapping()
      const tree = loadTree(config, entries) ?? emptyTree()
      const global: Parts = read().global ?? {}
      return { dir, config, tree, entries, global, aliases: new Map<string, string>() }
    }, undefined, dir)
  } finally {
    forgetStorage(dir)
  }
}

// Rewrite references, never fragments of user text or arbitrary external paths.
function remap(value: any, ids: Map<string, string>, target: string): any {
  if (Array.isArray(value)) return value.map(item => remap(item, ids, target))
  if (object(value)) return Object.fromEntries(Object.entries(value)
    .map(([key, item]) => [ids.get(key) ?? key, remap(item, ids, target)]))
  if (typeof value !== 'string') return value
  if (ids.has(value)) return ids.get(value)
  if (!isAbsolute(value)) return value
  const path = relative(target, value).split(sep)
  if ((path[0] === 'data' || path[0] === 'config') && path[1] === 'instances' && ids.has(path[2]))
    return join(target, path[0], 'instances', ids.get(path[2])!, ...path.slice(3))
  return value
}

type Binding = { row: Entry; node: CanvasInstance; body?: Parts }

// Inputs are ordered newest first. Keep the newest identity, placement and
// enable state, but carry older-only instances forward in the off state.
export function mergeConfig(dirs: string[], target: string) {
  const profiles = dirs.map(normalize)
  const latest = profiles[0]
  const bindings = new Map<string, Binding>()
  const groups = new Map(latest.tree.groups.map(group => [group.id, group]))
  const claimed = new Map<string, string>()
  for (const profile of profiles) {
    const { tree, entries, aliases } = profile
    aliases.set(tree.rootId, latest.tree.rootId)
    for (const group of tree.groups) {
      if (group.id === tree.rootId || groups.has(group.id)) continue
      groups.set(group.id, { ...group, parentId: aliases.get(group.parentId) ?? group.parentId })
    }
    const byId = new Map(tree.instances.map(node => [node.id, node]))
    for (const row of entries) {
      const key = keyOf(row.id, row.instance)
      if (claimed.has(row.uuid) && claimed.get(row.uuid) !== key)
        throw Error('不同插件实例占用了同一 UUID，请检查旧配置：' + row.uuid)
      claimed.set(row.uuid, key)
      const found = bindings.get(key)
      if (found) aliases.set(row.uuid, found.row.uuid)
      else {
        const node = { ...byId.get(row.uuid)! }
        if (profile !== latest) node.enabled = false
        node.groupId = aliases.get(node.groupId) ?? node.groupId
        bindings.set(key, { row, node })
      }
    }
  }
  const global: Parts = {}
  for (const { dir, config, entries, aliases, global: raw } of profiles) {
    const values = remap(raw, aliases, target)
    // An absent permission in a newer profile must not revive a previous grant.
    if (dir !== latest.dir)
      for (const key of ['owners', 'ownerQQ', 'inboundAccess', 'ownerAuthorizationRevision']) delete values[key]
    fillMissing(global, values)
    for (const { id, instance, uuid } of entries) {
      const binding = bindings.get(keyOf(id, instance))!
      const body = remap(parse(join(config, 'instances', uuid, 'config.json')), aliases, target)
      if (binding.body) {
        delete body.instanceFiles
        if (body.state) for (const key of ['enabled', 'baseEnabled', 'independentBase', 'baseDisabled', 'removed'])
          delete body.state[key]
        fillMissing(binding.body, body)
      } else binding.body = body
      if (uuid !== binding.row.uuid) {
        const from = join(dir, 'data/instances', uuid)
        const to = join(dir, 'data/instances', binding.row.uuid)
        if (existsSync(from)) {
          if (existsSync(to)) throw Error('实例数据目录冲突：' + binding.row.uuid)
          renameSync(from, to)
        }
      }
    }
  }
  const rows = [...bindings.values()].map(item => item.row)
  const entries = [...checked(rows).values()]
  const tree = bindInstances({ ...latest.tree, groups: [...groups.values()] }, entries)
  tree.revision++
  for (const node of tree.instances) {
    const binding = bindings.get(keyOf(node.moduleId, node.instance))!
    Object.assign(node, { ...binding.node, packageId: node.packageId })
    const body = binding.body!
    if (!node.instance) {
      const copies = entries.filter(row => row.id === node.moduleId && row.instance)
      if (copies.length) {
        body.settings ??= {}
        const refs: Parts[] = body.instanceFiles ??= []
        for (const copy of copies)
          if (!refs.some(ref => ref.uuid === copy.uuid)) refs.push({ uuid: copy.uuid })
      }
      if (body.state?.independentBase && !latest.entries.some(row => row.id === node.moduleId))
        body.state.enabled = false
    }
    atomic(join(child(child(latest.config, 'instances'), node.id), 'config.json'), body)
  }
  checkBindings(tree, entries)
  persistTree(latest.config, tree, entries)
  atomic(join(latest.config, 'global.json'), global)
  atomic(join(child(latest.dir, 'mappings'), 'plugin-instances.json'), entries)
  return profiles.map(({ dir, aliases }) => ({ dir, aliases }))
}
