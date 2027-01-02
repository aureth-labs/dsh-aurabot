import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { cleanupDir } from '../helpers/cleanup.js'
import { buildIndexes, writePages } from '../../.github/scripts/update-pages.mjs'
import { frameworkPackages } from '../../src/core/runtime/release-assets.ts'
import { withFallback, releaseRows, developmentManifest, releaseManifest, legacyManifest } from '../../src/core/runtime/update-index.ts'
import { updateJson } from '../../src/core/net/update-fetch.ts'

const commit = 'a'.repeat(40)
const previous = 'b'.repeat(40)
const pkg = { name: 'dsh-aurabot-qq', version: '2.1.0-beta.47' }
const source = {
  package: { size: 456, sha256: '1'.repeat(64) },
  ...pkg, commit, size: 123, sha256: 'f'.repeat(64),
  history: [{ sha: commit, subject: '更新' }, { sha: previous }],
}
const download = 'https://github.com/aureth-labs/dsh-aurabot/releases/download/'
function release(version, prerelease) {
  const name = 'aurabot-' + version + '.tgz'
  return { tag_name: 'v' + version, draft: false, prerelease, assets: [{
    name, state: 'uploaded', size: 456, digest: 'sha256:' + '1'.repeat(64),
    browser_download_url: download + 'v' + version + '/' + name,
  }] }
}
const beta = release(pkg.version, true)
const stable = release('2.0.0', false)
const alias = { tag_name: 'v2-latest', draft: false, assets: [{ ...beta.assets[0], name: 'aurabot.tgz' }] }
const rows = [alias, beta, stable, release('1.3.4', false), { ...beta, tag_name: 'v2-development' }]
test('Pages 只发布清单和下载页，保留旧客户端的提交历史、摘要及版本列表', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'aurabot-pages-'))
  t.after(() => cleanupDir(folder))
  writePages(folder, source, rows, commit)
  const read = (file) => readFileSync(join(folder, 'v2', file), 'utf8')
  const legacy = JSON.parse(read('development.json'))
  const catalog = JSON.parse(read('releases.json'))
  const { package: file, ...archive } = source
  assert.deepEqual(legacy, { ...archive, releases: catalog.releases,
    installer: { ...file, url: beta.assets[0].browser_download_url } })
  assert.equal(legacy.sha256, source.sha256)
  assert.equal(legacy.releases[0].assets[0].digest, beta.assets[0].digest)
  assert.deepEqual(catalog.releases.map((r) => r.tag_name), [beta.tag_name, stable.tag_name])
  assert.ok(read('index.html').includes(download + 'v2-latest/aurabot.tgz'))
  const page = read('index.html')
  assert.ok(page.includes('dsh-aurabot-qq@' + pkg.version))
  const url = beta.assets[0].browser_download_url
  assert.ok(page.includes('href="' + url + '"'))
  for (const host of ['edgeone.gh-proxy.com', 'hk.gh-proxy.com', 'gh-proxy.com'])
    assert.ok(page.includes('href="https://' + host + '/' + url + '"'))
  assert.doesNotMatch(page, /gh\.llkk\.cc|web-proxy\.apifox\.cn/)
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(init.redirect, 'error')
    if (url === developmentManifest) return Response.json(legacy)
    assert.equal(url, releaseManifest)
    return Response.json(catalog)
  })
  const request = (url) => updateJson(url, AbortSignal.timeout(5000), { proxies: ['hk'] })
  assert.equal((await request(developmentManifest)).commit, commit)
  const packages = frameworkPackages(releaseRows(await request(releaseManifest)), pkg.version)
  assert.deepEqual(packages.map(r => r.version), [pkg.version, '2.0.0'])
})

for (const version of ['2.1.0-canvas.1', '2.1.0-dive.1', '2.1.0-echo.1']) {
  test(version + ' 发版将固定入口和开发版清单切到同一个发行包', async () => {
    const artifact = release(version, true)
    const sha256 = 'a'.repeat(64)
    artifact.assets[0].digest = 'sha256:' + sha256
    const fixed = { ...alias, assets: [{ ...artifact.assets[0], name: 'aurabot.tgz' }] }
    const target = { ...source, version, package: { size: 456, sha256 } }
    assert.throws(() => buildIndexes(target, [artifact, ...rows], commit), /fixed installer/)
    const { development, catalog } = buildIndexes(target, [fixed, artifact, beta], commit)
    assert.equal(development.installer.url, artifact.assets[0].browser_download_url)
    assert.equal(development.installer.sha256, sha256)
    assert.equal(catalog.version, version)
    const [published] = frameworkPackages(releaseRows(catalog), pkg.version)
    assert.equal(published.version, version)
    assert.equal(published.url, development.installer.url)
    assert.equal(published.sha256, sha256)
  })
}

test('发布前拒绝错配的源码、固定安装包或发行地址', () => {
  assert.throws(() => buildIndexes(source, rows, previous), /snapshot/)
  assert.throws(() => buildIndexes(source, [beta, stable], commit), /installer/)
  const forged = structuredClone(beta)
  forged.assets[0].browser_download_url = 'https://example.org/unverified.tgz'
  assert.throws(() => buildIndexes(source, [alias, forged], commit), /installer/)
  const stale = structuredClone(alias)
  stale.assets[0].digest = 'sha256:' + '2'.repeat(64)
  assert.throws(() => buildIndexes(source, [stale, beta], commit), /installer/)
})

test('旧版清单仍可通过原镜像下载，取消后不再切换线路', async (t) => {
  const { development } = buildIndexes(source, rows, commit)
  const calls = []
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(url)
    if (url === developmentManifest) return new Response(null, { status: 503 })
    assert.equal(url, 'https://hk.gh-proxy.com/' + legacyManifest)
    return Response.json(development)
  })
  const read = signal => withFallback(signal,
    () => updateJson(developmentManifest, signal, {}),
    () => updateJson(legacyManifest, signal, { proxies: ['hk'] }))
  assert.equal((await read(AbortSignal.timeout(5000))).commit, commit)
  assert.deepEqual(calls, [developmentManifest, 'https://hk.gh-proxy.com/' + legacyManifest])
  const aborted = AbortSignal.abort()
  await assert.rejects(read(aborted), { name: 'AbortError' })
  assert.equal(calls.length, 2)
})

test('同版本新提交只更新开发版安装地址，源码和固定发行包的摘要各自保留', () => {
  const sha256 = '2'.repeat(64)
  const latest = { ...source, package: { size: 789, sha256 } }
  const name = 'aurabot-' + sha256 + '.tgz'
  const url = download + 'v2-development/' + name
  const dev = { tag_name: 'v2-development', draft: false, assets: [{
    state: 'uploaded', name, digest: 'sha256:' + sha256, size: 789, browser_download_url: url,
  }] }
  assert.throws(() => buildIndexes(latest, rows, commit), /development package/)
  const { development, current } = buildIndexes(latest, [dev, ...rows], commit)
  assert.deepEqual(development.installer, { url, size: 789, sha256 })
  assert.equal(development.sha256, source.sha256)
  assert.equal(current.digest, beta.assets[0].digest)
})
