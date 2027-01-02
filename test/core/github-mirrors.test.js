import test from 'node:test'
import assert from 'node:assert/strict'
import { normalize } from '../../src/core/config/state/normalize.ts'
import { proxyOptions } from '../../src/core/config/github-mirrors.ts'
import { githubDownload } from '../../src/core/net/github-download.ts'
import { manualDownload } from '../../src/core/net/update-fetch.ts'
import { latestV1 } from '../../packages/app/panel/system/v1-rollback.ts'

const asset = 'https://github.com/owner/project/releases/download/v1/file.zip'
const settings = { proxies: [], custom: [
  { url: 'https://github-only.example/download?url={url}', scope: 'github' },
  { url: 'https://files.example/{path}', scope: 'all' },
  { url: 'https://qq-only.example', scope: 'notrainmeow' },
] }

test('下载镜像：保留旧配置，过滤无效地址和重复项，最多八条', () => {
  const old = { proxyEnabled: false, proxies: ['hk'] }
  assert.deepEqual(normalize({ github: old }).github, old)
  const github = normalize({ github: { proxies: [], custom: [
    'http://insecure.example/', 'https://user:pass@mirror.example', 'https://{url}/foo',
    'https://proxy.example/{url}/{path}', 'https://proxy.example/raw#abc', 'https://a.example\\@other.example/',
    { url: 'https://a.example/{file}' }, { url: 'https://a.example', scope: 'unknown' },
    null, {}, '   ', ...settings.custom, ...settings.custom,
    ...Array.from({ length: 9 }, (_, i) => 'https://m' + i + '.example'),
  ] } }).github
  assert.deepEqual(github.custom, [
    ...settings.custom, ...Array.from({ length: 5 }, (_, i) => ({ url: 'https://m' + i + '.example', scope: 'all' })),
  ])
  assert.deepEqual(normalize({ github }).github, github)
  assert.deepEqual(proxyOptions({ ...settings, proxyEnabled: false }).custom, settings.custom)
})

test('GitHub 按范围送到指定镜像，只接受校验通过的文件，取消慢线路', async () => {
  const requests = []
  const mirrors = { ...settings, custom: [...settings.custom, { url: 'https://slow.example', scope: 'all' }] }
  const transport = {
    mirrors, mirrorOnly: true,
    fetcher: async (url, init) => {
      requests.push({ url, signal: init.signal })
      if (url.startsWith('https://slow.')) return new Promise((_, reject) => {
        init.signal.addEventListener('abort', () => reject(init.signal.reason), { once: true })
      })
      return new Response(url.startsWith('https://files.') ? 'accepted' : '<html>error</html>')
    },
  }
  const got = await githubDownload(transport, asset + '#fragment', {}, async (r, mirrored) => {
    const text = await r.text()
    if (text !== 'accepted') throw new Error('invalid')
    return { text, mirrored }
  })
  assert.deepEqual(got, { text: 'accepted', mirrored: true })
  const expected = 'https://github-only.example/download?url=' + encodeURIComponent(asset)
  assert.deepEqual(requests.map(r => r.url), [
    expected, 'https://files.example/owner/project/releases/download/v1/file.zip', 'https://slow.example/' + asset,
  ])
  assert.equal(manualDownload(settings, asset), expected)
  assert.equal(manualDownload(settings, asset + '#fragment'), expected)
  assert.equal(requests[2].signal.aborted, true)
  assert.equal(requests[1].signal.aborted, false)
})

test('自定义镜像不接收带凭据、私有参数和非下载请求，关闭时仅直连', async () => {
  const calls = []
  const fetcher = async url => { calls.push(url); return new Response('ok') }
  for (const [url, init] of [
    [asset, { headers: { Authorization: 'Bearer example' } }],
    [asset, { headers: { Cookie: 'session=example' } }],
    [asset, { method: 'POST', body: '{}' }],
    [asset + '?token=example', {}],
    ['https://github.com/owner/project/issues/1', {}],
    ['https://elsewhere.example/download', {}],
  ]) {
    await githubDownload({ mirrors: settings, fetcher }, url, init, r => r.text())
    assert.deepEqual(calls.splice(0), [url])
    if (url !== asset) assert.equal(manualDownload(settings, url), url)
  }
  await githubDownload({ mirrors: { ...settings, proxyEnabled: false }, fetcher }, asset, {}, r => r.text())
  assert.deepEqual(calls, [asset])
})

test('V1 回退也能只用自定义镜像，按合法清单选最新，不向内置协议端专属线路发请求', async t => {
  const urls = []
  t.mock.method(globalThis, 'fetch', async url => {
    urls.push(url)
    return Response.json({ name: 'dsh-aurabot-qq', version: url.startsWith('https://files.') ? '1.3.5' : '1.3.3' })
  })
  assert.equal(await latestV1(settings), '1.3.5')
  assert.equal(urls.length, 2)
  assert.ok(urls.some(url => url.startsWith('https://github-only.example/')))
  assert.ok(urls.some(url => url.startsWith('https://files.example/')))
})
