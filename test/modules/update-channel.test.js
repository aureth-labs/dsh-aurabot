import test from 'node:test'
import assert from 'node:assert/strict'
import { normalize } from '../../src/core/config/state/normalize.ts'
import { createUpdateChecker } from '../../src/core/runtime/update.ts'
import { frameworkVersions, publishedFrameworks } from '../../src/core/runtime/npm-framework.ts'
import { pluginVersions } from '../../src/core/runtime/releases.ts'
import { updateFetch } from '../../src/core/net/update-fetch.ts'
import { name, packument, registry } from '../helpers/npm-framework.js'
import { installedCommit } from '../../src/core/runtime/revision.ts'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const pkg = { name: 'dsh-aurabot-qq', version: '2.0.0-beta.35' }
const commit = 'a'.repeat(40)
const next = { commit: 'b'.repeat(40) }
const tags = {
  latest: '1.3.1', beta: '2.0.0-beta.67', canvas: '2.0.0-canvas.8', dive: '2.0.0-dive.21', echo: '2.0.0-echo.1',
}
const response = (data = packument(tags)) => Response.json(data)

test('首次启动只读本包提交，编译版和源码版不会混用标识', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'aura-revision-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'src/core/runtime'), { recursive: true })
  const file = join(root, 'src/core/runtime/revision.txt')
  for (const raw of ['', '$Format:%H$', 'deadbeef', '../' + commit]) {
    writeFileSync(file, raw)
    assert.equal(installedCommit(root), '')
  }
  writeFileSync(file, commit + '\n')
  assert.equal(installedCommit(root), commit)
  mkdirSync(join(root, 'lib/packages/app'), { recursive: true })
  writeFileSync(join(root, 'lib/packages/app/index.js'), '')
  assert.equal(installedCommit(root), '')
  writeFileSync(join(root, 'lib/revision.txt'), next.commit)
  assert.equal(installedCommit(root), next.commit)
})

test('概览与关于共用 npm 查询，强制刷新重新取值，稳定版不会收到预览包或 V1 latest', async () => {
  assert.equal(normalize({}).update.channel, 'development')
  assert.equal(normalize({ update: { channel: 'stable' } }).update.channel, 'stable')
  assert.equal(normalize({ update: { channel: 'other' } }).update.channel, 'development')
  let channel = 'development'
  const urls = []
  const check = createUpdateChecker({ pkg, commit, channel: () => channel, fetchImpl: async (url, options) => {
    urls.push(url)
    assert.equal(options.headers.Accept, 'application/json')
    assert.equal(options.redirect, 'error')
    return response()
  } })
  const [a, b] = await Promise.all([check(), check({ force: true })])
  assert.deepEqual(a, b)
  assert.equal(a.newer, true)
  assert.equal(a.latest, tags.echo)
  assert.equal(a.tag, 'echo')
  assert.equal(a.provider, 'npm')
  assert.equal(a.currentCommit, commit)
  assert.equal(a.releases, 'https://www.npmjs.com/package/dsh-aurabot-qq/v/' + tags.echo)
  assert.equal(a.integrity, packument(tags).versions[tags.echo].dist.integrity)
  assert.equal((await check.versions()).length, 4)
  channel = 'stable'
  const stable = await check()
  assert.equal(stable.latest, '')
  assert.equal(stable.newer, false)
  assert.match(stable.message, /暂无 V2 稳定版/)
  assert.deepEqual(urls, [registry])
  await check({ force: true })
  assert.deepEqual(urls, [registry, registry])
})

test('按 V2 标签跨系列升级，兼容 preview 和 next，不把未标记、已弃用或其他渠道的包推给用户', async () => {
  for (const tag of ['echo', 'next', 'preview']) {
    const channels = { ...tags, echo: undefined, [tag]: tags.echo, canary: '2.5.0-echo.15' }
    const data = packument(channels, [...Object.values(tags), '2.5.0-echo.15', '2.0.0-echo.12'])
    for (const version of [tags.beta, tags.canvas, tags.dive, tags.echo, '2.0.0-echo.3']) {
      const check = createUpdateChecker({ pkg: { name, version }, fetchImpl: async () => response(data) })
      const result = await check()
      assert.equal(result.latest, tags.echo)
      assert.equal(result.newer, !version.includes('echo'))
    }
    data.versions[tags.echo].deprecated = 'broken'
    const check = createUpdateChecker({ pkg, fetchImpl: async () => response(data) })
    assert.equal((await check()).latest, tags.dive)
    assert.ok(!(await check.versions()).some(row => row.version === tags.echo))
  }
})

test('同一版本只看 npm 发行状态，本地提交不能触发自动重装，源码检查也不访问 GitHub', async () => {
  for (const channel of ['source', 'development']) {
    for (const revision of [commit, '', 'invalid']) {
      const check = createUpdateChecker({ pkg: { name, version: tags.echo }, commit: revision, channel: () => channel,
        fetchImpl: async url => {
          assert.equal(url, registry)
          return response()
        } })
      const result = await check()
      assert.equal(result.ok, true)
      assert.equal(result.channel, channel)
      assert.equal(result.newer, false)
      assert.equal(result.latest, tags.echo)
      assert.equal(result.currentCommit, revision === commit ? revision : '')
    }
  }
})

test('稳定版只选受支持的 V2 稳定标记，忽略更高的预览版和 V1 latest', async () => {
  for (const [key, value] of [['stable', '2.0.1'], ['latest', '2.1.0'], ['candy', '2.0.0-candy.1']]) {
    const check = createUpdateChecker({ pkg, channel: () => 'stable', fetchImpl: async () =>
      response(packument({ ...tags, echo: '2.2.0-echo.1', [key]: value })) })
    const result = await check()
    assert.equal(result.newer, true)
    assert.equal(result.latest, value)
  }
})

test('历史版本按数字倒序列出，包括不带 dist-tag 的旧包，排除被替换的地址、错误摘要与非 DSH 包', async () => {
  const versions = ['2.0.0-dive.9', '2.0.0-dive.12', '2.0.0-canvas.3', '2.0.0-beta.57']
  const data = packument(tags, [...versions, tags.dive, '2.0.0-dive.01', '2.0.0-evil/path', '2.0.0-unsupported.5',
    '2.0.0-stage', '2.0.0-beta.067', '2.0.0-echo.00', '1.3.1', '3.0.0'])
  const rows = await frameworkVersions(pkg.version, undefined, async () => response(data))
  assert.deepEqual(rows.map(row => row.version), [tags.dive, versions[1], versions[0], versions[2], versions[3]])
  for (const patch of [
    { name: 'elsewhere' }, { version: '2.0.0-dive.8' }, { dsh: {} }, { deprecated: 'old' },
    { dist: { ...rows[0], tarball: 'https://example.com/untrusted.tgz' } },
    { dist: { ...data.versions[tags.dive].dist, integrity: 'sha512-bad' } },
  ]) {
    const bad = packument({ dive: tags.dive })
    Object.assign(bad.versions[tags.dive], patch)
    assert.throws(() => publishedFrameworks(bad, pkg.version), /没有可校验/)
  }
})

test('npm 限流、损坏或包名不匹配时明确失败，不显示最新、不转到 GitHub、不吞取消', async () => {
  for (const failure of [
    () => new Response('', { status: 429 }), () => new Response('invalid json'),
    () => response({ ...packument(tags), name: 'untrusted' }), () => response(packument({ latest: '1.3.1' })),
  ]) {
    const calls = []
    const check = createUpdateChecker({ pkg, fetchImpl: async url => {
      calls.push(url)
      return calls.length === 1 ? failure() : response()
    } })
    const result = await check()
    assert.equal(result.ok, false)
    assert.equal(result.newer, false)
    assert.match(result.message, /npm/)
    assert.equal((await check()).ok, false)
    await assert.rejects(check({ signal: AbortSignal.abort() }), { name: 'AbortError' })
    assert.deepEqual(calls, [registry])
    assert.equal((await check({ force: true })).latest, tags.echo)
    assert.deepEqual(calls, [registry, registry])
  }
})

test('框架只走 npm，社区插件继续使用 GitHub 镜像，二者保留系统 HTTP 代理', async (t) => {
  const saved = process.env.https_proxy
  process.env.https_proxy = 'http://127.0.0.1:34567'
  t.after(() => {
    if (saved === undefined) delete process.env.https_proxy
    else process.env.https_proxy = saved
  })
  const seen = []
  const fetcher = async (url, options) => {
    seen.push(url)
    assert.ok(options.dispatcher)
    return url === registry ? response() : Response.json([])
  }
  await frameworkVersions(pkg.version, AbortSignal.timeout(5000), updateFetch(fetcher))
  const mirrors = { proxies: ['hk'] }
  await pluginVersions({ version: '2.0.0', artifact: { url: 'https://github.com/example/repo/releases/download/test-v2.0.0/test-v2.0.0.zip' } }, { fetcher, mirrors })
  assert.equal(seen.shift(), registry)
  assert.deepEqual(seen, ['https://hk.gh-proxy.com/https://api.github.com/repos/example/repo/releases?per_page=100&page=1'])
})
