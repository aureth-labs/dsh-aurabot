import assert from 'node:assert/strict'
import { test } from 'node:test'
import { catalogRequirements, packageSource, validPluginLinks } from '../../src/core/module/market/requirements.ts'

const repo = 'https://github.com/shangxueink/collection'
const source = name => repo + '/blob/main/data/modules/' + name + '/package.json'
const provider = { id: 'shangxueink/bilibili-browse', name: 'bilibili-browse', displayName: '网上冲浪',
  source: source('bilibili-browse'), provides: ['bilibili'] }
const dynamic = { id: 'shangxueink/bilibili-dynamic', name: 'bilibili-dynamic', source: source('bilibili-dynamic'),
  requires: ['bilibili', 'database'], requiredPlugins: [provider.source] }
const resolve = (installed = [], entries = [dynamic, provider]) =>
  catalogRequirements(entries, new Set(installed), name => name === 'database')

test('GitHub 原始文件、固定提交和文件浏览页指向同一个仓库路径', () => {
  const raw = 'https://raw.githubusercontent.com/ShangXueInk/collection/refs/heads/main/data/modules/bilibili-browse/package.json'
  assert.deepEqual(packageSource(provider.source), packageSource(raw))
  assert.deepEqual(packageSource(provider.source), packageSource(source('bilibili-browse').replace('main', 'a'.repeat(40))))
  assert.ok(validPluginLinks([repo, raw]))
  for (const bad of [repo.replace('https:', 'http:'), repo + '?token=1', repo + '/blob/main/../package.json',
    'https://github.com@example.com/abc', 'https://github.com.evil.org/a/repo', 'https://localhost/t/package.json',
    repo + '/blob/main/index.ts', repo + '/blob/main/file/package.json#v1', {}, 123, '']) {
    assert.equal(validPluginLinks([bad]), false, String(bad))
  }
  assert.equal(validPluginLinks([repo, repo]), false)
})

test('服务与清单声明指向同一个插件时只显示一次，并提供精确的市场搜索条件', () => {
  assert.deepEqual(resolve()(dynamic), [{ label: '网上冲浪', query: provider.id, missing: true }])
  assert.deepEqual(resolve([provider.id, 'bilibili'])(dynamic), [{ label: '网上冲浪', query: provider.id, missing: false }])
  assert.deepEqual(resolve()({ ...dynamic, requiredPlugins: [] }), resolve()(dynamic))
  assert.equal(resolve()({ ...dynamic, requiredPlugins: [repo] })[0].problem.includes('package.json'), true)
  assert.equal(resolve([], [provider])({ ...dynamic, requiredPlugins: [repo] })[0].label, '网上冲浪')
  assert.equal(resolve()({ ...dynamic, requiredPlugins: [dynamic.source] })[0].problem, '插件不能依赖自身')
  assert.equal(resolve([], [])(dynamic)[0].missing, true)
})

test('多个插件提供同一服务时搜索所有提供者，已有服务时不强制指定一家', () => {
  const multiple = [provider, { ...provider, id: 'two/other', displayName: '其他实现', source: source('other') }]
  const plugin = { ...dynamic, requiredPlugins: undefined }
  assert.equal(resolve([], multiple)(plugin)[0].query, 'service:bilibili')
  assert.equal(resolve(['bilibili'], multiple)(plugin)[0].missing, false)
})
