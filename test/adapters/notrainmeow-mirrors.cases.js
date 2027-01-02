import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  downloadAndInstallNotRainMeow, downloadNotRainMeowZip, resolveLatestNotRainMeowRelease,
} from '../../packages/adapters/qq/onebot-v11/src/notrainmeow.ts'

const primary = 'https://rainmeow.de'
const backup = 'https://git.snownative.dpdns.org'
const api = '/api/v1/repos/slowsnowwww/NotRainMeow/releases?limit=5'
const path = '/slowsnowwww/NotRainMeow/releases/download/v1/'
const name = 'NotRainMeow-v1-lite.zip'
const file = primary + path + name
const sums = primary + path + 'SHA256SUMS.txt'
const mirrors = { proxies: [], custom: [
  { url: 'https://mirror.test/{path}', scope: 'notrainmeow' },
  { url: 'https://github.test/', scope: 'github' },
] }

function pending(signal) {
  return new Promise((_, reject) => {
    signal.throwIfAborted()
    signal.addEventListener('abort', () => reject(signal.reason), { once: true })
  })
}

export function registerMirrorTests({ makeStoredZip }) {
  const zip = makeStoredZip([['runtime/index.mjs', 'export default 123\n']])
  const digest = createHash('sha256').update(zip).digest('hex')
  const corrupt = Buffer.from(zip)
  corrupt[48] ^= 1
  const metadata = (source = file, checksum = sums) => Response.json([{ tag_name: 'v1', assets: [
    { name, browser_download_url: source, size: zip.length },
    { name: 'SHA256SUMS.txt', browser_download_url: checksum },
  ] }])

  test('新站响应及时则只访问新站，使用与压缩包名称精确匹配的哈希', async () => {
    const calls = []
    const fetcher = async url => {
      calls.push(url)
      if (url === primary + api) return metadata()
      if (url === sums) return new Response('0'.repeat(64) + '  other.zip\r\n' + digest.toUpperCase() + ' *' + name)
      return new Response(zip)
    }
    const release = await resolveLatestNotRainMeowRelease({ fetcher, mirrors })
    assert.equal(release.sha256, digest)
    const result = await downloadNotRainMeowZip(release.downloadUrl, release.size, { fetcher, mirrors, sha256: release.sha256 })
    assert.deepEqual(result, zip)
    assert.deepEqual(calls, [primary + api, sums, file])
  })

  test('主站元数据无响应时从旧站接管，关闭代理也可读取官方备站', { timeout: 3000 }, async () => {
    const calls = []
    let stalled
    const release = await resolveLatestNotRainMeowRelease({
      standbyMs: 5, mirrors: { ...mirrors, proxyEnabled: false },
      fetcher: async (url, { signal }) => {
        calls.push(url)
        if (url === primary + api) { stalled = signal; return pending(signal) }
        if (url === backup + api) return metadata(backup + path + name, backup + path + 'SHA256SUMS.txt')
        if (url === sums) throw Error('offline')
        return new Response(digest + '  ' + name)
      },
    })
    assert.equal(release.sha256, digest)
    assert.equal(stalled.aborted, true)
    assert.deepEqual(calls, [primary + api, backup + api, sums, backup + path + 'SHA256SUMS.txt'])
  })

  test('主站和旧站提供等长损坏包时，只有通过哈希校验的自定义镜像能部署', async t => {
    const baseDir = mkdtempSync(join(tmpdir(), 'nrm-mirror-'))
    t.after(() => rmSync(baseDir, { recursive: true, force: true }))
    const calls = []
    const install = await downloadAndInstallNotRainMeow({
      baseDir, mirrors, fetcher: async url => {
        calls.push(url)
        if (url === primary + api) return metadata()
        if (url === sums) return new Response(digest + '  ' + name)
        if (url === 'https://mirror.test' + path + name) return new Response(zip)
        return new Response(corrupt)
      },
    })
    assert.deepEqual(calls, [primary + api, sums, file, backup + path + name, 'https://mirror.test' + path + name])
    assert.equal(readFileSync(join(install.runtimeDir, 'index.mjs'), 'utf8'), 'export default 123\n')
    assert.ok(!readdirSync(baseDir).some(d => d.startsWith('.staging-')))
    await assert.rejects(downloadNotRainMeowZip(file, zip.length, {
      mirrors, sha256: digest, fetcher: async () => new Response(corrupt),
    }), /直连.*SHA-256.*备用站.*SHA-256.*自定义镜像.*SHA-256/)
  })

  test('下载中取消会同时停掉主站、旧站和自定义镜像，不再重试', { timeout: 3000 }, async () => {
    const running = new Map()
    const controller = new AbortController()
    const task = downloadNotRainMeowZip(file, zip.length, {
      mirrors, signal: controller.signal, directHeadstartMs: 5,
      fetcher: async (url, { signal }) => {
        running.set(url, signal)
        if (running.size === 3) controller.abort()
        return pending(signal)
      },
    })
    await assert.rejects(task, { name: 'AbortError' })
    assert.deepEqual([...running.keys()], [file, backup + path + name, 'https://mirror.test' + path + name])
    for (const signal of running.values()) assert.equal(signal.aborted, true)
  })

  test('拒绝不匹配的发行来源、版本和校验清单，不向自定义镜像发送查询参数', async () => {
    for (const [source, checksum] of [
      ['https://unrelated.test/' + name, sums], [file.replace('/v1/', '/v2/'), sums],
      [file + '?token=private', sums], [file, 'https://unrelated.test/SHA256SUMS.txt'],
    ]) {
      const calls = []
      await assert.rejects(resolveLatestNotRainMeowRelease({
        mirrors, fetcher: async url => { calls.push(url); return metadata(source, checksum) },
      }), /来源/)
      assert.equal(calls.length, 4)
      for (const url of calls) assert.match(new URL(url).pathname, /^\/api\/v1\//)
    }
    await assert.rejects(resolveLatestNotRainMeowRelease({
      mirrors, fetcher: async url => url.includes('/api/') ? metadata() : new Response(digest + '  wrong.zip'),
    }), /校验文件缺少/)
    const calls = []
    await assert.rejects(downloadNotRainMeowZip(file + '?token=private', zip.length, {
      mirrors, fetcher: async url => { calls.push(url); throw Error('offline') },
    }), /offline/)
    assert.deepEqual(calls, [file + '?token=private'])
  })
}
