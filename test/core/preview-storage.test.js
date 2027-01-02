import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { createHash } from 'node:crypto'
import { readSettings, writeSettings, canvasTree, validateCanvasBackup, backupSettings } from '../../src/core/config/state/files.ts'
import { prepareStorage, storageRoot } from '../../src/core/store/layout.ts'
import { pluginDataDir } from '../../src/core/store/index.ts'
import { importPreviousV2 } from '../../src/core/store/import-version.ts'
import { needsStorageSetup } from '../../src/core/store/storage-setup.ts'
import { controlRoot } from '../../src/core/store/version-root.ts'
import { applyPendingReset, scheduleReset } from '../../packages/app/backup/reset.ts'

function fixture(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'aura-preview-'))
  const base = join(home, 'plugins-data/aurabot')
  fs.mkdirSync(base, { recursive: true })
  const saved = { DSH_HOME: process.env.DSH_HOME, AURABOT_DATA_DIR: process.env.AURABOT_DATA_DIR }
  process.env.DSH_HOME = home
  delete process.env.AURABOT_DATA_DIR
  t.after(() => {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  })
  return { home, base, target: join(base, 'v2/external') }
}

function put(root, rel, value) {
  const path = join(root, rel)
  fs.mkdirSync(dirname(path), { recursive: true })
  fs.writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value))
}
const text = (dir, path) => fs.readFileSync(join(dir, path), 'utf8')
const read = (dir, path) => JSON.parse(text(dir, path))
function fingerprint(root) {
  const hash = createHash('sha256')
  for (const name of fs.readdirSync(root, { recursive: true }).sort()) {
    if (name.split(/[\\/]/)[0] === 'external') continue
    const file = join(root, name)
    if (fs.statSync(file).isFile()) hash.update(name).update(fs.readFileSync(file))
  }
  return hash.digest('hex')
}
function profile(home, destination, config, customize = () => {}) {
  process.env.AURABOT_DATA_DIR = fs.mkdtempSync(join(home, 'seed-'))
  try {
    prepareStorage()
    writeSettings({ canvasInitialized: true, ...config }, {})
    customize(storageRoot(), canvasTree())
    fs.renameSync(storageRoot(), destination)
  } finally { delete process.env.AURABOT_DATA_DIR }
}
function legacy(dir, values = {}) {
  put(dir, 'config/.layout-v2', '2\n')
  put(dir, 'config/global.json', values)
}

test('Beta 原址、Canvas、Dive 和 Echo 一次合并：最新字段优先，实例映射、分组、路径和旧版数据保留', t => {
  const { home, base, target } = fixture(t)
  const roots = ['v2', 'canvas', 'dive', 'echo'].map(name => join(base, name))
  const [beta, canvas, dive, echo] = roots
  put(base, 'config.json', { ownerQQ: 'V1-OWNER' })
  legacy(beta, { betaOnly: 42, owners: [{ userId: 'retired' }] })
  put(beta, 'config/plugin-weather.json', {
    id: 'weather', state: { enabled: true }, sections: {}, settings: { data: { beta: 1, city: '北京' } },
  })
  put(beta, 'data/plugins/weather/beta.json', { count: 10 })
  profile(home, canvas, {
    ext: { weather: { data: { canvas: 2, city: '上海' } }, retired: { mode: 'old' } },
    modules: { weather: { enabled: false }, retired: { enabled: true } },
  }, (_, tree) => {
    const made = canvasTree({ type: 'add', parentId: tree.rootId, label: '旧分组' }, tree.revision)
    canvasTree({ type: 'move', id: tree.instances.find(x => x.moduleId === 'retired').id,
      groupId: made.groups.find(g => g.label === '旧分组').id }, made.revision)
  })
  const oldIds = []
  profile(home, dive, {
    ext: { weather: { data: { dive: 3, city: '厦门', flag: true, list: [1], clear: 3 }, instances: [
      { id: 'west', enabled: true, config: { city: '成都', zone: 1 } },
      { id: 'south', enabled: true, config: { city: '广州' } },
    ] } }, modules: { weather: { enabled: true } },
  }, (root, tree) => {
    oldIds.push(...tree.instances.map(item => item.id))
    const dir = pluginDataDir('weather', 'west')
    put(dir, 'state.json', { data: { old: 5, common: 'dive' } })
    const settings = readSettings()
    const next = structuredClone(settings)
    next.ext.weather.outputDir = join(dive, 'data/instances', tree.instances.find(x => x.instance === 'west').id, 'data')
    writeSettings(next, settings)
  })
  let latestId
  profile(home, echo, {
    ext: { weather: { data: { city: '杭州', flag: false, list: [], clear: null }, instances: [
      { id: 'west', enabled: false, config: { city: '重庆' } },
    ] } }, modules: { weather: { enabled: true } },
  }, (_, tree) => {
    latestId = tree.instances.find(x => x.instance === 'west').id
    put(pluginDataDir('weather', 'west'), 'state.json', { data: { new: 6, common: 'echo' } })
  })
  assert.ok(!oldIds.includes(latestId))
  const originals = roots.map(fingerprint)
  assert.equal(needsStorageSetup(), false)
  assert.equal(prepareStorage(), 'beta、canvas、dive、echo')
  const cfg = readSettings()
  assert.equal(cfg.betaOnly, 42)
  assert.equal(cfg.owners, undefined)
  assert.equal(cfg.ownerQQ, undefined)
  assert.deepEqual(cfg.ext.weather.data, { beta: 1, canvas: 2, dive: 3, city: '杭州', flag: false, list: [], clear: null })
  assert.deepEqual(cfg.ext.weather.instances.find(x => x.id === 'west'), { id: 'west', config: { city: '重庆', zone: 1 }, enabled: false })
  assert.equal(cfg.ext.weather.instances.find(x => x.id === 'south').enabled, false)
  assert.equal(cfg.modules.retired.enabled, false)
  assert.equal(cfg.ext.retired.mode, 'old')
  assert.equal(cfg.ext.weather.outputDir, join(target, 'data/instances', latestId, 'data'))
  assert.deepEqual(read(pluginDataDir('weather', 'west'), 'state.json'), { data: { old: 5, common: 'echo', new: 6 } })
  assert.equal(read(pluginDataDir('weather'), 'beta.json').count, 10)
  const tree = canvasTree()
  assert.equal(tree.instances.find(x => x.moduleId === 'retired').groupId, tree.groups.find(g => g.label === '旧分组').id)
  assert.equal(validateCanvasBackup(backupSettings()).length, tree.instances.length)
  assert.deepEqual(roots.map(fingerprint), originals)
  assert.equal(read(base, 'config.json').ownerQQ, 'V1-OWNER')
  fs.unlinkSync(join(pluginDataDir('weather'), 'beta.json'))
  assert.equal(prepareStorage(), undefined)
  assert.equal(fs.existsSync(join(pluginDataDir('weather'), 'beta.json')), false)
  process.env.AURABOT_DATA_DIR = target
  assert.equal(controlRoot(), base)
  scheduleReset(false)
  applyPendingReset()
  prepareStorage()
  assert.deepEqual(roots.map(fingerprint), originals)
  assert.equal(readSettings().ext.weather, undefined)
})

test('只启动过的 Echo 出厂配置不覆盖 Dive 已启用的实例和自定义人格', async t => {
  const { home, base, target } = fixture(t)
  const { createFakeDsh } = await import('../helpers/fake-dsh.js')
  const { apply } = await import('../../packages/app/index.ts')
  const fake = createFakeDsh({})
  process.env.AURABOT_DATA_DIR = base
  try {
    const app = apply(fake.ctx)
    await app.ready
    assert.equal(canvasTree().instances.length, 23)
    assert.equal(fake.turns.length, 0)
  } finally {
    await fake.dispose()
    delete process.env.AURABOT_DATA_DIR
  }
  const echo = join(base, 'echo')
  fs.renameSync(target, echo)
  const md = 'data/framework/personas/dafeiyu/dafeiyu.md'
  const original = text(echo, md)
  const dive = join(base, 'dive')
  profile(home, dive, {
    ext: { weather: { city: '杭州' } }, modules: { weather: { enabled: true } },
  }, root => put(root, md, 'Dive 自定义人格'))
  assert.equal(prepareStorage(), 'dive、echo')
  assert.equal(canvasTree().instances.find(row => row.moduleId === 'weather')?.enabled, true)
  assert.equal(readSettings().ext.weather.city, '杭州')
  assert.equal(text(target, md), 'Dive 自定义人格')
  assert.equal(text(echo, md), original)
})

test('数据库按键补齐缺项，重号聊天记录按内容去重，保留 WAL 且不向旧文件写入', t => {
  const databases = []
  t.after(() => { for (const db of databases) db.close() })
  const { base, target } = fixture(t)
  const file = 'data/framework/database.sqlite'
  for (const [i, name] of ['dive', 'echo'].entries()) {
    const root = join(base, name)
    legacy(root, { name })
    fs.mkdirSync(join(root, 'data/framework'), { recursive: true })
    const db = new DatabaseSync(join(root, file))
    databases.push(db)
    db.exec(`PRAGMA journal_mode=WAL;
      CREATE TABLE note(id TEXT PRIMARY KEY, body TEXT);
      INSERT INTO note VALUES('same','${name}'),('${name}','own');
      CREATE TABLE chat_journal(id INTEGER PRIMARY KEY AUTOINCREMENT, scope TEXT, day TEXT, at REAL, payload TEXT);
      INSERT INTO chat_journal(scope, day, at, payload) VALUES ('room','day',1,'shared'),('room','day',2,'${name}')`)
    db.exec('CREATE TABLE identity_subject(id TEXT PRIMARY KEY, level INTEGER)')
    if (!i) db.exec(`CREATE TABLE older(a INTEGER PRIMARY KEY); INSERT INTO older VALUES(3);
      CREATE INDEX lookup ON older(a); CREATE TABLE legacy_view(a INTEGER);
      INSERT INTO identity_subject VALUES ('retired',5),('active',1)`)
    else db.exec(`CREATE INDEX lookup ON note(body); CREATE VIEW legacy_view AS SELECT 42 AS a;
      INSERT INTO identity_subject VALUES ('active',4)`)
    put(root, 'logs/chat/room.jsonl', '{"text":"shared"}\n{"text":"' + name + '"}\n')
  }
  prepareStorage()
  const result = new DatabaseSync(join(target, file))
  try {
    assert.equal(result.prepare("SELECT body FROM note WHERE id='same'").get().body, 'echo')
    assert.equal(result.prepare('SELECT count(*) AS n FROM note').get().n, 3)
    assert.equal(result.prepare('SELECT a FROM older').get().a, 3)
    assert.equal(result.prepare('SELECT a FROM legacy_view').get().a, 42)
    assert.equal(result.prepare("SELECT tbl_name FROM sqlite_schema WHERE name='lookup'").get().tbl_name, 'note')
    assert.equal(result.prepare("SELECT level FROM identity_subject WHERE id='retired'").get().level, 1)
    assert.equal(result.prepare("SELECT level FROM identity_subject WHERE id='active'").get().level, 4)
    assert.deepEqual(result.prepare('SELECT payload FROM chat_journal ORDER BY payload').all().map(r => r.payload), ['dive', 'echo', 'shared'])
    assert.deepEqual(text(target, 'logs/chat/room.jsonl').trim().split('\n').map(line => JSON.parse(line).text), ['dive', 'shared', 'echo'])
    for (const db of databases) assert.equal(db.prepare('SELECT count(*) AS n FROM note').get().n, 2)
  } finally { result.close() }
})

test('正式版在 v2 启用 external 副本，保留 Beta 归档和预览版，目录切换中断也能续做', t => {
  const { base, target } = fixture(t)
  const stable = join(base, 'v2')
  legacy(stable, { name: 'beta' })
  legacy(target, { name: 'echo', output: join(target, 'data/ok') })
  put(stable, 'data/framework/file', 'beta-only')
  put(target, 'data/framework/file', 'preview')
  const original = fs.renameSync
  const mock = t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === join(stable, 'data')) throw Error('simulated interruption')
    return original(from, to)
  })
  syncBuiltinESMExports()
  try { assert.throws(() => importPreviousV2(stable, { startup: true }), /interruption/) }
  finally { mock.mock.restore(); syncBuiltinESMExports() }
  assert.equal(importPreviousV2(stable, { startup: true }), 'v2/external')
  assert.equal(read(stable, 'config/global.json').output, join(stable, 'data/ok'))
  assert.equal(text(stable, 'data/framework/file'), 'preview')
  assert.equal(text(stable, '.backup/before-stable/before/data/framework/file'), 'beta-only')
  put(stable, 'data/framework/file', 'stable')
  assert.equal(importPreviousV2(stable, { startup: true }), undefined)
  assert.equal(text(target, 'data/framework/file'), 'preview')
  assert.equal(text(stable, 'data/framework/file'), 'stable')
})
