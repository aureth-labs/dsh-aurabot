import { existsSync, lstatSync, readdirSync, renameSync, rmSync, rmdirSync } from 'node:fs'
import { join } from 'node:path'
import { UUID } from '../config/canvas/tree.ts'
import { atomic, directory, parse } from '../config/state/disk.ts'
import { legacyOneBot, oneBotModule } from '../config/state/onebot.ts'
import { pluginPackage } from './plugin-package.ts'

type Binding = { id: string; instance: string; uuid: string }
type Bindings = Map<string, Map<string, string>>

// 只缓存已校验的实例身份，不从可修改的插件名、显示名称或分组路径生成数据目录。
const profiles = new Map<string, Bindings>()

export function clearInstanceDataIndex(root: string) {
  profiles.delete(root)
}

export function instanceUuid(root: string, id: string, instance = '') {
  return profiles.get(root)?.get(id)?.get(instance)
}

function folder(root: string, uuid: string, create: boolean) {
  if (!UUID.test(uuid)) throw Error('无效的实例数据 UUID')
  const data = directory(root, 'data', create)
  return directory(directory(data, 'instances', create), uuid, create)
}

function checkOwner(home: string, id: string, create = false) {
  const name = pluginPackage(id)
  const marker = join(home, 'owner.json')
  if (existsSync(marker)) {
    if (parse(marker).packageName !== name) throw Error('实例数据属于其他插件：' + home)
  } else if (create) atomic(marker, { packageName: name })
}

export function verifyInstanceOwner(root: string, id: string, uuid: string) {
  const home = folder(root, uuid, false)
  if (existsSync(home)) checkOwner(home, id)
}

export function instanceHome(root: string, id: string, uuid: string) {
  const home = folder(root, uuid, true)
  checkOwner(home, id, true)
  directory(home, 'data', true)
  return home
}

function legacyFolder(root: string, id: string) {
  const [scope, name] = pluginPackage(id).split('/')
  return directory(directory(directory(directory(root, 'data'), 'plugins'), scope), name)
}

// 旧布局将副实例放在主实例目录内。必须先拆出所有已绑定的副实例。
// 未绑定的旧副实例单独保留，不能被主配置或后来创建的同名配置接管。
function adopt(root: string, row: Binding, from: string) {
  const { instance, uuid, id } = row
  if (instance && !/^[\w-]+$/.test(instance)) return
  const source = instance ? directory(directory(from, 'instances'), instance) : from
  if (!existsSync(source)) return
  const home = folder(root, uuid, true)
  checkOwner(home, id, true)
  const destination = directory(home, 'data')
  const children = instance ? undefined : directory(source, 'instances')
  if (children && existsSync(children)) {
    if (readdirSync(children).length) {
      const archive = directory(join(root, 'data'), 'unbound-instances', true)
      const target = join(archive, uuid)
      if (lstatSync(target, { throwIfNoEntry: false })) throw Error('待归档的旧实例目录冲突：' + uuid)
      renameSync(children, target)
    } else rmdirSync(children)
  }
  if (!existsSync(destination)) {
    renameSync(source, destination)
    return
  }
  // 中断后可重试，只移动剩余文件，绝不覆盖已有数据。
  const files = readdirSync(source)
  for (const name of files)
    if (lstatSync(join(destination, name), { throwIfNoEntry: false }))
      throw Error('新旧实例数据冲突：' + uuid)
  directory(home, 'data', true)
  for (const name of files) renameSync(join(source, name), join(destination, name))
  if (!readdirSync(source).length) rmdirSync(source)
}

// 配置事务持锁期间发布新映射。每个档案首次读取或实例变动时接收旧数据。
export function bindInstanceData(root: string, rows: Binding[]) {
  const previous = profiles.get(root)
  const next: Bindings = new Map()
  const legacy = new Map<string, Set<string>>()
  for (const { id, instance, uuid } of rows) {
    if (!UUID.test(uuid)) throw Error('无效的实例 UUID')
    if (!next.has(id)) next.set(id, new Map())
    next.get(id)!.set(instance, uuid)
    const name = pluginPackage(id)
    if (!legacy.has(name)) legacy.set(name, new Set())
    legacy.get(name)!.add(id)
  }
  const changed = rows.filter(row => previous?.get(row.id)?.get(row.instance) !== row.uuid)
  const old = existsSync(join(root, 'data', 'plugins'))
  for (const row of changed.sort((a, b) => Number(!a.instance) - Number(!b.instance))) {
    verifyInstanceOwner(root, row.id, row.uuid)
    if (row.id === 'memory' && !row.instance) {
      const previous = directory(directory(directory(join(root, 'data'), 'homes'), 'memory'), 'person-cards')
      if (existsSync(previous)) {
        const cards = join(instanceHome(root, row.id, row.uuid), 'data', 'person-cards')
        if (lstatSync(cards, { throwIfNoEntry: false })) throw Error('人物卡目录冲突：' + row.uuid)
        renameSync(previous, cards)
      }
    }
    if (!old) continue
    const aliases = [row.id]
    if (row.id === 'adapter-sandbox' && !next.has('sandbox')) aliases.push('sandbox')
    if (row.id === oneBotModule && !next.has(legacyOneBot)) aliases.push(legacyOneBot)
    for (const alias of aliases) {
      const source = legacyFolder(root, alias)
      if (!existsSync(source)) continue
      if ((legacy.get(pluginPackage(alias))?.size ?? 0) > 1)
        throw Error('旧数据目录对应多个插件，请手动分配：' + source)
      adopt(root, row, source)
    }
  }
  profiles.set(root, next)
}

// 卸载前记录本次操作的 UUID，避免保存空配置后找不到原目录，或误删同名新配置。
export function dataPurge(root: string, id: string) {
  const ids = [...(profiles.get(root)?.get(id)?.values() ?? [])]
  return () => {
    for (const uuid of ids) {
      const home = folder(root, uuid, false)
      if (!existsSync(home)) continue
      checkOwner(home, id)
      const data = directory(home, 'data')
      rmSync(data, { recursive: true, force: true })
    }
  }
}
