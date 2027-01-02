import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { dirname, join } from 'node:path'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { prepareStorage, storageRoot } from '../../src/core/store/layout.ts'
import { dataDir, pluginDataDir } from '../../src/core/store/index.ts'
import { needsStorageSetup, prepareDirectory } from '../../src/core/store/storage-setup.ts'
import { saveDirectory } from '../../src/core/store/version-root.ts'
import { canvasTree, readSettings, writeSettings } from '../../src/core/config/state/files.ts'
import { applyPendingReset, scheduleReset } from '../../packages/app/backup/reset.ts'

function fixture(t) {
  const home = fs.mkdtempSync(join(tmpdir(), 'aurabot-echo-'))
  const base = join(home, 'plugins-data', 'aurabot')
  const original = { DSH_HOME: process.env.DSH_HOME, AURABOT_DATA_DIR: process.env.AURABOT_DATA_DIR }
  process.env.DSH_HOME = home
  delete process.env.AURABOT_DATA_DIR
  t.after(() => {
    for (const [key, value] of Object.entries(original)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    fs.rmSync(home, { recursive: true, force: true, maxRetries: 3 })
  })
  return { home, base, dive: join(base, 'dive'), echo: join(base, 'v2/external') }
}
function put(root, path, value = 'sample') {
  const file = join(root, path)
  fs.mkdirSync(dirname(file), { recursive: true })
  fs.writeFileSync(file, value)
}
const text = (root, file) => fs.readFileSync(join(root, file), 'utf8')
const link = (from, to) => fs.symlinkSync(from, to, process.platform === 'win32' ? 'junction' : 'dir')

function seed(root, value = 'Dive') {
  put(root, 'config/.layout-v2', '2\n')
  put(root, 'config/global.json', JSON.stringify({ name: value }))
  put(root, 'data/framework/personas/custom.md', value)
}

test('旧安装无位置文件也能继承，SQLite WAL、插件、会话映射和聊天记录都是独立副本', t => {
  const { dive, echo } = fixture(t)
  seed(dive)
  const kept = [
    'data/modules/owner/plugin/index.js', 'data/instances/item/data/state.json',
    'mappings/owned-sessions.jsonl', 'mappings/personas/one/sessions.json', 'logs/chat/one.jsonl',
  ]
  const ignored = [
    '.backup/zips/backup.zip', '.aurabot-reset-request.json', '.aurabot-rollback-request.json',
    'config/.lock.sqlite-journal', 'mappings/.sessions.lock.sqlite', 'mappings/.sessions.lock.sqlite-wal',
    'data/framework/dev-build.pid', 'data/framework/dev-build.lock', 'data/framework/.restore/file',
    'data/framework/.restore-pending.json', 'data/framework/.restore-modules.json',
    'data/framework/.restore-apply-1.tmp/item',
    'data/instances/browser/data/profiles/' + '1'.repeat(64) + '/SingletonLock',
  ]
  for (const path of [...kept, ...ignored]) put(dive, path, path)
  const alias = 'data/instances/item/dist'
  link(join(dive, 'data/modules/owner/plugin'), join(dive, alias))
  const file = 'data/framework/memory.sqlite'
  const source = new DatabaseSync(join(dive, file))
  let copy
  try {
    source.exec("PRAGMA journal_mode=WAL; CREATE TABLE note(body TEXT); INSERT INTO note VALUES ('original')")
    assert.ok(fs.statSync(join(dive, file + '-wal')).size > 0)
    assert.equal(needsStorageSetup(), false)
    assert.equal(fs.existsSync(echo), false)
    assert.equal(prepareStorage(), 'dive')
    assert.equal(storageRoot(), echo)
    assert.equal(dataDir('sessions.json'), join(echo, 'mappings/sessions.json'))
    assert.equal(fs.existsSync(join(echo, file + '-shm')), false)
    copy = new DatabaseSync(join(echo, file))
    assert.equal(copy.prepare('SELECT body FROM note').get().body, 'original')
    copy.exec("UPDATE note SET body = 'echo-only'")
    assert.equal(source.prepare('SELECT body FROM note').get().body, 'original')
    for (const path of kept) {
      assert.equal(text(echo, path), path)
      put(echo, path, 'modified')
      assert.equal(text(dive, path), path)
    }
    for (const path of ignored) {
      assert.equal(fs.existsSync(join(echo, path)), false, path)
      assert.equal(text(dive, path), path)
    }
    assert.equal(fs.lstatSync(join(echo, alias), { throwIfNoEntry: false }), undefined)
    assert.equal(fs.lstatSync(join(dive, alias)).isSymbolicLink(), true)
  } finally {
    copy?.close()
    source.close()
  }
})

test('只改副本中指向 Dive 数据树的绝对路径，外部文件、相邻目录和普通正文不变', t => {
  const { home, dive, echo } = fixture(t)
  seed(dive)
  const cfg = {
    output: join(dive, 'data/instances/one/data/files'),
    similar: join(dive + '-old', 'data/files'),
    location: join(home, 'user-workspace'),
    label: '保存到 ' + join(dive, 'logs'),
    relative: 'data/files',
  }
  const file = 'config/instances/one/config.json'
  put(dive, file, JSON.stringify(cfg))
  put(dive, 'config/global.json', JSON.stringify({ workspaceDir: join(dive, 'data/workspace') }))
  assert.equal(prepareStorage(), 'dive')
  assert.deepEqual(JSON.parse(text(echo, file)), { ...cfg, output: join(echo, 'data/instances/one/data/files') })
  assert.deepEqual(JSON.parse(text(echo, 'config/global.json')), { workspaceDir: join(echo, 'data/workspace') })
  assert.equal(text(dive, file), JSON.stringify(cfg))
})

test('配置损坏时不启用残缺副本，错误信息不带配置正文，修复后可重试', t => {
  const { dive, echo } = fixture(t)
  seed(dive)
  put(dive, 'config/global.json', '{"token":broken-secret-value}')
  assert.throws(() => prepareStorage(), error => {
    assert.match(error.message, /Dive 配置格式无效/)
    assert.ok(error.message.includes(join(dive, 'config/global.json')))
    assert.doesNotMatch(error.message, /broken-secret-value/)
    return true
  })
  assert.equal(fs.existsSync(echo), false)
  assert.equal(text(dive, 'config/global.json'), '{"token":broken-secret-value}')
  seed(dive)
  assert.equal(prepareStorage(), 'dive')
})

test('真实分组、实例 UUID 和插件业务数据保留，两个方向的写入和删除互不传播', t => {
  const { dive, echo } = fixture(t)
  prepareStorage()
  writeSettings({ modules: { weather: { enabled: true } }, ext: { weather: { city: '成都' } } }, {})
  const tree = canvasTree()
  const id = tree.instances.find(row => row.moduleId === 'weather').id
  const state = 'data/instances/' + id + '/data/state.txt'
  put(pluginDataDir('weather'), 'state.txt', 'dive-data')
  fs.renameSync(echo, dive)
  assert.equal(prepareStorage(), 'dive')
  const settings = readSettings()
  assert.equal(settings.ext.weather.city, '成都')
  assert.deepEqual(canvasTree(), tree)
  assert.equal(join(pluginDataDir('weather'), 'state.txt'), join(echo, state))
  assert.equal(text(echo, state), 'dive-data')
  const updated = structuredClone(settings)
  updated.ext.weather.city = '上海'
  writeSettings(updated, settings)
  fs.unlinkSync(join(echo, state))
  assert.equal(text(dive, state), 'dive-data')
  put(dive, state, 'later Dive session')
  assert.equal(prepareStorage(), undefined)
  assert.equal(readSettings().ext.weather.city, '上海')
  assert.equal(fs.existsSync(join(echo, state)), false)
  assert.equal(text(dive, state), 'later Dive session')
})

for (const mode of ['saved', 'base', 'dive', 'echo']) {
  test('严格使用选定位置，兼容预建空目录，路径形式 ' + mode, t => {
    const { dive, home } = fixture(t)
    seed(dive, 'other-profile')
    const parent = join(home, '自选 目录', mode === 'saved' ? 'dive' : 'storage')
    seed(join(parent, 'dive'), 'chosen')
    if (mode === 'saved') saveDirectory(prepareDirectory(parent))
    else process.env.AURABOT_DATA_DIR = mode === 'base' ? parent : join(parent, mode)
    assert.equal(storageRoot(), join(parent, 'v2/external'))
    assert.equal(prepareStorage(), 'dive')
    assert.equal(text(storageRoot(), 'data/framework/personas/custom.md'), 'chosen')
    assert.equal(text(dive, 'data/framework/personas/custom.md'), 'other-profile')
  })
}

test('首次选择不跨配置档，已有 v2/external、无标记和外部目录都不被接管', t => {
  const { base, home, echo, dive } = fixture(t)
  fs.mkdirSync(base, { recursive: true })
  seed(join(home, 'external'))
  link(join(home, 'external'), dive)
  assert.equal(needsStorageSetup(), true)
  fs.unlinkSync(dive)
  put(dive, 'config/global.json', '{"name":"unrelated"}')
  assert.equal(needsStorageSetup(), true)
  seed(dive)
  seed(echo, 'existing')
  assert.equal(prepareStorage(), undefined)
  assert.equal(text(echo, 'config/global.json'), '{"name":"existing"}')
  assert.equal(text(echo, 'data/framework/personas/custom.md'), 'existing')
  assert.equal(text(dive, 'data/framework/personas/custom.md'), 'Dive')
})

for (const archive of [true, false]) {
  test('主动重置后重启不会重新导入 Dive，归档=' + archive, t => {
    const { dive, echo } = fixture(t)
    seed(dive)
    assert.equal(prepareStorage(), 'dive')
    scheduleReset(archive)
    applyPendingReset()
    assert.equal(needsStorageSetup(), false)
    assert.equal(prepareStorage(), undefined)
    assert.equal(fs.existsSync(join(echo, 'config/global.json')), false)
    assert.equal(fs.existsSync(join(echo, 'data/framework/personas/custom.md')), false)
    assert.equal(prepareStorage(), undefined)
    assert.equal(text(dive, 'config/global.json'), '{"name":"Dive"}')
  })
}

test('宿主先取得运行锁，再继承旧安装并跳过目录引导，不会启动已停用的机器人', async t => {
  const { home, echo, dive } = fixture(t)
  seed(dive)
  put(dive, 'config/global.json', JSON.stringify({ enabled: false, workspaceDir: join(home, 'workspace') }))
  const { createFakeDsh } = await import('../helpers/fake-dsh.js')
  const { acquireInstance } = await import('../../src/core/runtime/instance.ts')
  const fake = createFakeDsh({})
  const release = acquireInstance()
  try {
    const { apply } = await import('../../packages/app/index.ts')
    assert.throws(() => apply(fake.ctx), /已有正在运行的 AuraBot/)
    assert.equal(fs.existsSync(echo), false)
    release()
    const app = apply(fake.ctx)
    await app.ready
    assert.equal(app.getConfig().enabled, false)
    const boot = (await fake.call('/panel/bootstrap')).json()
    assert.equal(boot.ok, true)
    assert.equal(boot.storageSetup, undefined)
    assert.equal(text(echo, 'data/framework/personas/custom.md'), 'Dive')
    assert.equal(text(dive, 'data/framework/personas/custom.md'), 'Dive')
    assert.equal(fake.turns.length, 0)
  } finally {
    release()
    await fake.dispose()
  }
})

for (const fault of ['disk-full', 'source-change', 'occupied', 'unexpected-link']) {
  test('复制中断不发布半份数据，清除故障后可重试 ' + fault, t => {
    const { base, home, dive, echo } = fixture(t)
    seed(dive)
    fs.mkdirSync(echo, { recursive: true })
    const path = 'config/global.json'
    const outside = join(home, 'outside')
    const linked = join(dive, 'data/unexpected')
    if (fault === 'unexpected-link') {
      put(outside, 'state', 'untouched')
      link(outside, linked)
    }
    const copy = fs.copyFileSync
    const mock = t.mock.method(fs, 'copyFileSync', (source, ...args) => {
      const result = copy(source, ...args)
      if (source === join(dive, path)) {
        if (fault === 'disk-full') throw Object.assign(Error('ENOSPC'), { code: 'ENOSPC' })
        if (fault === 'source-change') put(dive, path, '{"name":"changed"}')
        if (fault === 'occupied') put(echo, 'new-user-file', 'keep')
      }
      return result
    })
    syncBuiltinESMExports()
    try {
      assert.throws(() => prepareStorage(), fault === 'disk-full' ? /ENOSPC/ :
        fault === 'source-change' ? /发生变化/ : fault === 'unexpected-link' ? /链接/ : /ENOTEMPTY|EEXIST|EPERM/)
    } finally {
      mock.mock.restore()
      syncBuiltinESMExports()
    }
    assert.deepEqual(fs.readdirSync(base).sort(), ['dive', 'v2'])
    assert.deepEqual(fs.readdirSync(join(base, 'v2')), ['external'])
    if (fault === 'occupied') {
      assert.equal(text(echo, 'new-user-file'), 'keep')
      fs.unlinkSync(join(echo, 'new-user-file'))
    }
    if (fault === 'unexpected-link') {
      assert.equal(text(outside, 'state'), 'untouched')
      fs.unlinkSync(linked)
    }
    assert.deepEqual(fs.readdirSync(echo), [])
    assert.equal(prepareStorage(), 'dive')
    assert.equal(text(echo, path), text(dive, path))
    assert.equal(text(echo, 'data/framework/personas/custom.md'), 'Dive')
  })
}
