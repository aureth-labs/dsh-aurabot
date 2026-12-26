import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, writeFile, link, readdir, rm, symlink } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { createGalleryStore } from '../../packages/modules/gallery/store.ts'
import { checkout, folderTools, readOriginal, registerFolderRoutes, workspaceFile } from '../../packages/modules/gallery/folder.ts'

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'aurabot-folder-'))
  t.after(() => rm(root, { recursive: true, force: true, maxRetries: 3 }))
  const cfg = { workspaceDir: join(root, 'work'), files: { maxMB: 10, enabled: true } }
  await mkdir(cfg.workspaceDir)
  const store = createGalleryStore(join(root, '原件'))
  const item = await store.archive({
    buffer: Buffer.from('%PDF-1.7 initial'), filename: '../合同.pdf', category: '合同', source: 'panel',
  })
  return { cfg, store, root, first: item.item }
}

test('工作区副本和新版本互相独立，旧图库不可修改原件，重复上传不产生多余数据', async t => {
  const { cfg, store, first } = await fixture(t)
  assert.equal(first.name, '合同.pdf')
  assert.equal(store.remove(first.id), null)
  assert.equal(store.update(first.id, { name: '覆盖' }), null)
  assert.equal(store.move(first.id, '新分类'), null)
  assert.equal(store.get(first.id), null)
  assert.equal(store.categories().length, 0)
  assert.equal(store.list().total, 0)
  const copy = await checkout(cfg, store, first.id, 1024)
  assert.equal(await readFile(copy.file, 'utf8'), '%PDF-1.7 initial')
  await writeFile(copy.file, 'new')
  const data = await workspaceFile(cfg, copy.path, 1024)
  const save = () => store.archive({ buffer: data, filename: copy.name, previous: first.id, category: '合同', source: 'workspace' })
  const saved = await Promise.all([save(), save()])
  assert.equal(saved[0].item.id, saved[1].item.id)
  assert.notEqual(saved[0].deduplicated, saved[1].deduplicated)
  assert.equal(saved[0].item.previous, first.id)
  assert.equal((await readOriginal(store, first.id, 1024)).data.toString(), '%PDF-1.7 initial')
  assert.equal((await readOriginal(store, saved[0].item.id, 1024)).data.toString(), 'new')
  assert.equal(store.list({ includeFiles: true }).total, 2)
  assert.equal((await readdir(join(store.root, '.originals'))).length, 2)
})

test('工作区拒绝跳出目录、联接、硬链接、超限文件和无效分类路径', async t => {
  const { cfg, root, store, first } = await fixture(t)
  const other = join(root, 'outside')
  await mkdir(other)
  await writeFile(join(other, 'secret.txt'), 'other')
  await symlink(other, join(cfg.workspaceDir, 'redirect'), 'junction')
  await link(join(other, 'secret.txt'), join(cfg.workspaceDir, 'linked.txt'))
  await assert.rejects(workspaceFile(cfg, '../outside/secret.txt', 1024))
  await assert.rejects(workspaceFile(cfg, 'redirect/secret.txt', 1024))
  await assert.rejects(workspaceFile(cfg, 'linked.txt', 1024))
  await assert.rejects(readOriginal(store, first.id, 1))
  await assert.rejects(store.archive({ buffer: Buffer.from('hi'), filename: 'CON.txt', category: 'A', source: 'panel' }))
  const unsafe = createGalleryStore(join(root, 'unsafe'))
  await mkdir(unsafe.root)
  await symlink(other, join(unsafe.root, '.originals'), 'junction')
  await assert.rejects(unsafe.archive({ buffer: Buffer.from('hi'), filename: 'a.txt', category: 'A', source: 'panel' }))
  assert.deepEqual(await readdir(other), ['secret.txt'])
})

test('模型只能在获权的当前聊天中收录和发送文件，权限撤销即时生效', async t => {
  const { cfg, store, first } = await fixture(t)
  const inbox = [{ name: '案卷.docx', at: Date.now(), url: 'https://example.org/archive' }]
  const bot = { status: 'online', selfId: '123', supports: () => true, readAsset: async () => Buffer.from('file') }
  const sent = []
  const ctx = { root: { config: cfg }, config: {}, bots: { get: () => bot },
    chat: {
      recentFiles: id => id === 'test' ? inbox : [],
      sendFile: async (id, file, name) => sent.push([id, name, await readFile(file, 'utf8')]),
    } }
  const session = { authority: 1, userId: 'primary' }
  const available = () => folderTools(ctx, { target: { type: 'private', id: '123' }, chat: { chatId: 'test' }, session }, () => store)
  assert.deepEqual(available(), [])
  session.authority = 5
  const tools = available()
  const execute = (name, args) => tools.find(tool => tool.name === 'aura-tool-folder_' + name).execute(args)
  const saved = await execute('archive', { category: '资料', attachment: '案卷.docx' })
  assert.ok(saved.ok, saved.message)
  const edit = await execute('checkout', { id: first.id })
  assert.ok(edit.ok, edit.message)
  await writeFile(join(cfg.workspaceDir, edit.path), 'work')
  const next = await execute('archive', { path: edit.path, previous: first.id, category: '资料' })
  assert.ok(next.ok, next.message)
  assert.ok((await execute('send', { id: saved.id })).ok)
  assert.deepEqual(sent, [['test', '案卷.docx', 'file']])
  session.authority = 1
  assert.equal((await execute('send', { id: saved.id })).ok, false)
  session.authority = 5
  cfg.files.folderEnabled = false
  assert.deepEqual(available(), [])
  assert.equal((await execute('checkout', { id: saved.id })).ok, false)
})

test('控制台收录 ZIP 仅允许二进制，下载使用附件响应且不在页面执行', async t => {
  const { cfg, store } = await fixture(t)
  const routes = new Map()
  const register = (name, handler, opts) => {
    assert.equal(opts.access, 'panel')
    routes.set(name, handler)
  }
  const bytes = Buffer.from('PK archive')
  const ctx = { config: {}, root: { config: cfg }, server: {
    get: register, post: register, raw: () => bytes, send: (_, status, data, mime) => ({ status, data, mime }),
  } }
  registerFolderRoutes(ctx, req => ({ store, q: req.query }))
  const upload = routes.get('/gallery/upload')
  assert.equal((await upload({ headers: {} })).ok, false)
  const saved = await upload({ headers: { 'content-type': 'application/octet-stream' }, query: { name: '文档.zip', category: '资料' } })
  assert.ok(saved.ok, saved.message)
  const headers = {}
  const reply = await routes.get('/gallery/download')({ query: { id: saved.id } }, { setHeader(k, v) { headers[k] = v } })
  assert.equal(reply.mime, 'application/octet-stream')
  assert.deepEqual(reply.data, bytes)
  assert.match(headers['Content-Disposition'], /^attachment;/)
})
