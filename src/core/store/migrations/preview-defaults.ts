import { createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { loadTree } from '../../config/canvas/storage.ts'
import { parse } from '../../config/state/disk.ts'
import { ROOT } from '../../support/util/root.ts'

// The preset shipped with Echo.1 and Echo.2. Do not compare to the current
// default switches: later releases may add or remove built-ins.
const preset = ('http mood memory stickers purpose owner-commands hook logger database-sqlite database ' +
  'subscriptions browser ffmpeg outbound-filter voice imagegen asr meme-wiki autotelic song video gif-to-grid adapter-sandbox').split(' ')
const off = new Set(['imagegen', 'meme-wiki', 'song', 'video'])
const flags = { canvasInitialized: true, canvasPluginPresetsV2: true, canvasPluginPresetsV3: true }

function defaultDatabase(file: string) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    db.exec('PRAGMA trusted_schema=OFF')
    for (const { name } of db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()) {
      if (name === '_aurabot_models' || name === 'sqlite_sequence') continue
      if (name === 'bot_profile') {
        if (db.prepare("SELECT 1 FROM bot_profile WHERE instance IS NOT 'adapter-sandbox' OR selfId IS NOT 'sandbox-bot' LIMIT 1").get()) return false
      } else if (name === 'sandbox_user') {
        if (db.prepare("SELECT 1 FROM sandbox_user WHERE scope IS NOT 'sandbox' OR id IS NOT 'admin' OR body IS NOT ? LIMIT 1")
          .get('{"id":"admin","name":"Admin"}')) return false
      } else if (!/^\w+$/.test(String(name)) || db.prepare('SELECT 1 FROM "' + name + '" LIMIT 1').get()) return false
    }
    return true
  } finally {
    db.close()
  }
}

function defaultCards(folder: string) {
  const base = join(ROOT, 'data/personas/dafeiyu')
  const hash = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')
  const text = (file: string) => readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
  const common = [hash(join(base, '3526.webp')), hash(join(base, 'deepseek.webp'))]
  for (const id of readdirSync(folder)) {
    if (!/^dafeiyu(?:-blue|-qq|-proplus)?$/.test(id)) return false
    const card = join(folder, id)
    const template = id === 'dafeiyu' ? base : join(base, 'variants', id)
    const md = text(join(template, id + '.md'))
    if (text(join(card, id + '.md')) !== md) return false
    const look = parse(join(card, 'look.json'))
    if (look.source !== 'manual' || look.appearanceAt !== 0 ||
        !md.includes('appearance: ' + JSON.stringify(look.appearance))) return false
    const cover = id === 'dafeiyu' ? join(ROOT, 'data/assets/dafeiyu.jpg') : join(template, 'cover.png')
    const expected = new Set([...common, hash(cover)])
    if (readdirSync(card).length !== expected.size + 2) return false
    for (const image of look.images) {
      if (!/^[a-f0-9]{32}$/.test(image.id) || !expected.delete(image.hash) || image.note ||
          !image.reference || hash(join(card, 'look.' + image.id + '.' + image.hash + '.img')) !== image.hash)
        return false
    }
    if (expected.size) return false
  }
  return true
}

// Only disregard a newer snapshot when it is demonstrably untouched. An
// unknown file, edited preset, chat, plugin state or database row counts as use.
export function isDefaultProfile(root: string) {
  try {
    const config = join(root, 'config')
    const global = parse(join(config, 'global.json'))
    const entries = join(root, 'mappings/plugin-instances.json')
    const tree = loadTree(config, existsSync(entries) ? parse(entries) : [])
    if (tree) {
      if (!isDeepStrictEqual(global, flags) || tree.revision !== 1 || tree.groups.length !== 1 ||
          tree.groups[0].label !== '全局设置' || tree.instances.length !== preset.length) return false
      for (const row of tree.instances) {
        if (row.instance || row.label || row.moduleId !== preset[row.order] || row.enabled === off.has(row.moduleId))
          return false
        const settings = row.moduleId === 'http' ? { settings: { mode: 'direct', githubProxy: true } } : {}
        if (!isDeepStrictEqual(parse(join(config, 'instances', row.id, 'config.json')),
          { state: {}, sections: {}, ...settings })) return false
      }
    } else if (Object.keys(global).length || existsSync(entries)) return false
    const visit = (rel: string): boolean => readdirSync(join(root, rel), { withFileTypes: true }).every(entry => {
      const name = rel ? rel + '/' + entry.name : entry.name
      const file = join(root, name)
      if (entry.isDirectory()) return name === 'data/framework/personas' ? defaultCards(file) : visit(name)
      if (/^config\/(?:\.layout-v2|global\.json)$/.test(name)) return true
      if (tree && /^config\/(?:root\.json|(?:packages|groups)\/[\da-f-]+\.json|instances\/[\da-f-]+\/(?:instance|config)\.json)$/.test(name)) return true
      if (/^logs\/aurabot-[\d-]+\.log$/.test(name))
        return !/数据已重置|已恢复备份|已回滚至历史快照|已从 Dive 复制/.test(readFileSync(file, 'utf8'))
      if (/^mappings\/(?:plugin-instances|service-health)\.json$/.test(name) ||
          /^data\/(?:instances\/[\da-f-]+\/owner\.json|modules\/(?:API\.md|LLM\.txt|aurabot\.d\.ts))$/.test(name)) return true
      if (name === 'data/framework/message-counts.json')
        return Object.entries(parse(file)).every(([key, n]) => key === 'day' || n === 0)
      if (name === 'data/framework/database.sqlite') return defaultDatabase(file)
      return false
    })
    return visit('')
  } catch {
    return false
  }
}
