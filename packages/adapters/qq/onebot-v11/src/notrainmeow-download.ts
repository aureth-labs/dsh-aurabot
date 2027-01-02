import { createHash } from 'node:crypto'
import { apifoxFetch } from '../../../../../src/core/net/apifox.ts'
import { mirrorAddress, mirrorsFor, proxyOptions, type GithubMirrorOptions } from '../../../../../src/core/config/github-mirrors.ts'
import {
  NOTRAINMEOW_RELEASES_API, NOTRAINMEOW_LATEST_API, NOTRAINMEOW_REPO_URL,
  NOTRAINMEOW_FALLBACK_ORIGIN, type NotRainMeowRelease, MAX_ZIP_BYTES,
} from './notrainmeow-types.ts'

const DIRECT_HEADSTART_MS = 2500
const DIRECT_STALL_CHECK_MS = 3500
const DIRECT_MIN_BYTES_PER_SEC = 64 * 1024
const primary = new URL(NOTRAINMEOW_REPO_URL)

// Both sites serve the same public release paths. Never forward arbitrary
// API URLs or signed download links to another site or a custom mirror.
function releaseSites(url: string) {
  const u = new URL(url)
  if (u.username || u.password || u.hash ||
    (u.origin !== primary.origin && u.origin !== NOTRAINMEOW_FALLBACK_ORIGIN)) return [url]
  if (url !== NOTRAINMEOW_RELEASES_API && url !== NOTRAINMEOW_LATEST_API &&
    (u.search || !u.pathname.startsWith(primary.pathname + '/releases/download/'))) return [url]
  return [primary.origin, NOTRAINMEOW_FALLBACK_ORIGIN].map(origin => origin + u.pathname + u.search)
}

function networkReason(error: unknown): string {
  if (!(error instanceof Error)) return '网络请求失败'
  const code = (error.cause as { code?: string })?.code
  if (error.name === 'TimeoutError' || code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') return '请求超时'
  if (code === 'ECONNRESET') return '连接被重置'
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') return '域名解析失败'
  if (error.message === 'fetch failed') return '连接失败' + (code ? '（' + code + '）' : '')
  return error.message
}

function requestError(error: unknown, routes: string[]) {
  if (!(error instanceof AggregateError)) return error
  return new Error(error.errors.map((e, i) => routes[i] + '：' + networkReason(e)).join('，'))
}

export function selectNotRainMeowRelease(releases: unknown): NotRainMeowRelease | null {
  if (!Array.isArray(releases)) return null
  for (const item of releases) {
    if (!item || typeof item !== 'object') continue
    const rel = item as {
      draft?: boolean
      tag_name?: string
      name?: string
      assets?: Array<{
        name?: string
        browser_download_url?: string
        size?: number
      }>
    }
    if (rel.draft) continue
    const assets = Array.isArray(rel.assets) ? rel.assets : []
    const lite =
      assets.find(
        (asset) =>
          typeof asset.name === 'string' &&
          /^NotRainMeow-.*-lite\.zip$/i.test(asset.name) &&
          typeof asset.browser_download_url === 'string' &&
          asset.browser_download_url,
      ) ||
      assets.find(
        (asset) =>
          typeof asset.name === 'string' &&
          /\.zip$/i.test(asset.name) &&
          typeof asset.browser_download_url === 'string' &&
          asset.browser_download_url,
      )
    if (lite && lite.browser_download_url && lite.name) {
      const checksums = assets.find(a => a.name === 'SHA256SUMS.txt')?.browser_download_url
      return {
        tag: String(rel.tag_name || rel.name || 'latest'),
        name: String(rel.name || rel.tag_name || lite.name),
        assetName: lite.name,
        downloadUrl: lite.browser_download_url,
        size: Number(lite.size) || 0,
        ...(checksums && { checksumsUrl: checksums }),
      }
    }
  }
  return null
}

export async function fetchWithApifoxFallback<T>(
  url: string,
  accept: (response: Response, viaApifox: boolean) => Promise<T>,
  opts?: {
    mirrors?: GithubMirrorOptions
    signal?: AbortSignal
    apifox?: typeof fetch
    fetcher?: typeof fetch
    timeoutMs?: number
    retries?: number
    standbyMs?: number
  },
): Promise<T> {
  const fetcher = opts?.fetcher ?? fetch
  const selected = proxyOptions(opts?.mirrors)
  const useApifox = selected.proxyEnabled && selected.proxies.includes('apifox')
  const timeoutMs = opts?.timeoutMs ?? 20000
  const maxAttempts = Math.max(1, (opts?.retries ?? 1) + 1)
  opts?.signal?.throwIfAborted()

  const runOnce = async () => {
    const stops: AbortController[] = []
    let winner: AbortController | undefined
    const run = async (address: string, init: RequestInit, viaApifox: boolean) => {
      const stop = new AbortController()
      stops.push(stop)
      const signals: AbortSignal[] = [stop.signal]
      if (opts?.signal) signals.push(opts.signal)
      if (timeoutMs > 0) signals.push(AbortSignal.timeout(timeoutMs))
      const signal = AbortSignal.any(signals)
      try {
        const response = viaApifox
          ? await (opts?.apifox ?? apifoxFetch.bind(null, fetcher))(address, { ...init, signal })
          : await fetcher(address, { ...init, signal })
        if (!response.ok) throw new Error(`HTTP ${response.status}`)

        const result = await accept(response, viaApifox)
        signal.throwIfAborted()
        return { result, stop }
      } catch (error) {
        stop.abort()
        throw error
      }
    }

    const [main, standby] = releaseSites(url)
    const tasks: Array<Promise<{ result: T; stop: AbortController }>> = []
    const routes = useApifox ? ['Apifox', '直连'] : ['直连']
    if (useApifox) tasks.push(run(main, {}, true))
    const direct = run(main, { method: 'GET', headers: { accept: '*/*' } }, false)
    tasks.push(direct)
    let standbyTimer: ReturnType<typeof setTimeout> | undefined
    if (standby) {
      routes.push('备用站')
      const start = Promise.withResolvers<void>()
      standbyTimer = setTimeout(start.resolve, opts?.standbyMs ?? 2000)
      direct.catch(() => start.resolve())
      tasks.push(start.promise.then(() => {
        opts?.signal?.throwIfAborted()
        if (winner) return direct
        return run(standby, {}, false)
      }))
    }

    try {
      const first = await Promise.any(tasks)
      winner = first.stop
      return first.result
    } catch (error) {
      opts?.signal?.throwIfAborted()
      throw requestError(error, routes)
    } finally {
      clearTimeout(standbyTimer)
      for (const stop of stops) if (stop !== winner) stop.abort()
    }
  }

  let lastError: unknown
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    opts?.signal?.throwIfAborted()
    try {
      return await runOnce()
    } catch (error) {
      opts?.signal?.throwIfAborted()
      lastError = error
      if (attempt + 1 < maxAttempts) {
        await new Promise((r) => setTimeout(r, 600))
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError || '网络请求失败'))
}

export async function downloadNotRainMeowZip(
  url: string,
  expectedTotal: number,
  opts?: {
    mirrors?: GithubMirrorOptions
    signal?: AbortSignal
    apifox?: typeof fetch
    fetcher?: typeof fetch
    timeoutMs?: number
    directHeadstartMs?: number
    stallCheckMs?: number
    minBytesPerSec?: number
    sha256?: string
    onProgress?: (downloadedBytes: number, totalBytes: number) => void
  },
): Promise<Buffer> {
  const fetcher = opts?.fetcher ?? fetch
  const selected = proxyOptions(opts?.mirrors)
  const useApifox = selected.proxyEnabled && selected.proxies.includes('apifox')
  const timeoutMs = opts?.timeoutMs ?? 180000
  const headstartMs = opts?.directHeadstartMs ?? DIRECT_HEADSTART_MS
  const stallCheckMs = opts?.stallCheckMs ?? DIRECT_STALL_CHECK_MS
  const minBytesPerSec = opts?.minBytesPerSec ?? DIRECT_MIN_BYTES_PER_SEC
  opts?.signal?.throwIfAborted()

  let maxDownloaded = 0
  let reportedTotal = expectedTotal > 0 ? expectedTotal : 0
  const reportProgress = (downloaded: number, total: number) => {
    if (total > reportedTotal) reportedTotal = total
    if (downloaded > maxDownloaded) maxDownloaded = downloaded
    opts?.onProgress?.(maxDownloaded, reportedTotal)
  }

  const runCandidate = async (
    address: string,
    init: RequestInit,
    viaApifox: boolean,
    stop: AbortController,
    onChunk?: (downloaded: number) => void,
  ): Promise<Buffer> => {
    const signals: AbortSignal[] = [stop.signal]
    if (opts?.signal) signals.push(opts.signal)
    if (timeoutMs > 0) signals.push(AbortSignal.timeout(timeoutMs))
    const signal = AbortSignal.any(signals)
    try {
      const response = viaApifox
        ? await (opts?.apifox ?? apifoxFetch.bind(null, fetcher))(address, { ...init, signal })
        : await fetcher(address, { ...init, signal })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)

      const headerLen = Number(response.headers.get('content-length') || 0)
      const total = expectedTotal || headerLen
      const limit = Math.min(expectedTotal || MAX_ZIP_BYTES, MAX_ZIP_BYTES)
      if (headerLen > MAX_ZIP_BYTES || total > MAX_ZIP_BYTES) throw new Error('协议端压缩包过大')
      if (!response.body) throw new Error('协议端下载返回了空响应')
      const reader = response.body.getReader()
      const stopReading = () => { void reader.cancel().catch(() => {}) }
      signal.addEventListener('abort', stopReading, { once: true })
      try {
        signal.throwIfAborted()
        const chunks: Buffer[] = []
        let downloaded = 0
        while (true) {
          const { done, value } = await reader.read()
          signal.throwIfAborted()
          if (done) break
          const piece = Buffer.from(value)
          if (chunks.length === 0 && piece.length >= 4 && piece.readUInt32LE(0) !== 0x04034b50) {
            throw new Error('返回的不是有效的 zip 文件')
          }
          chunks.push(piece)
          downloaded += piece.length
          if (downloaded > limit) throw new Error('下载大小超过压缩包预期')
          onChunk?.(downloaded)
          reportProgress(downloaded, total)
        }
        if (expectedTotal && downloaded !== expectedTotal) throw new Error('下载的压缩包不完整')
        const combined = Buffer.concat(chunks)
        if (combined.length < 22 || combined.readUInt32LE(0) !== 0x04034b50) {
          throw new Error('下载的压缩包不完整')
        }
        if (opts?.sha256 && createHash('sha256').update(combined).digest('hex') !== opts.sha256)
          throw new Error('内置协议端压缩包 SHA-256 校验失败')
        return combined
      } finally {
        signal.removeEventListener('abort', stopReading)
        reader.releaseLock()
      }
    } catch (error) {
      stop.abort()
      throw error
    }
  }

  const [main, standby] = releaseSites(url)
  const alternatives: Array<{ url: string; name: string; apifox?: boolean }> = []
  if (standby) {
    alternatives.push({ url: standby, name: '备用站' })
    for (const m of mirrorsFor(selected, 'notrainmeow')) {
      const address = mirrorAddress(m, new URL(main))
      if (address !== main && !alternatives.some(a => a.url === address))
        alternatives.push({ url: address, name: '自定义镜像' })
    }
  }
  if (useApifox) alternatives.push({ url: main, name: 'Apifox', apifox: true })
  const directStop = new AbortController()
  let directBytes = 0
  const direct = runCandidate(
    main,
    { method: 'GET', headers: { accept: '*/*' } },
    false,
    directStop,
    (bytes) => {
      directBytes = bytes
    },
  )
  if (!alternatives.length) return direct

  const stops = alternatives.map(() => new AbortController())
  let startProxy!: () => void
  const fallback = new Promise<void>((resolve) => {
    startProxy = resolve
  })
  const headstart = setTimeout(() => {
    if (!directBytes) startProxy()
  }, headstartMs)
  let sampleBytes = 0
  let sampleTime = performance.now()
  let sampling: ReturnType<typeof setTimeout>
  const checkSpeed = () => {
    const now = performance.now()
    const rate = ((directBytes - sampleBytes) * 1000) / Math.max(1, now - sampleTime)
    if (rate < minBytesPerSec) return startProxy()
    sampleBytes = directBytes
    sampleTime = now
    sampling = setTimeout(checkSpeed, stallCheckMs)
  }
  sampling = setTimeout(checkSpeed, stallCheckMs)
  direct.catch(startProxy)
  const backups = alternatives.map((candidate, i) => fallback.then(() => {
    clearTimeout(sampling)
    stops[i].signal.throwIfAborted()
    opts?.signal?.throwIfAborted()
    return runCandidate(candidate.url, {}, !!candidate.apifox, stops[i])
  }))
  try {
    return await Promise.any([direct, ...backups])
  } catch (error) {
    opts?.signal?.throwIfAborted()
    throw requestError(error, ['直连', ...alternatives.map(a => a.name)])
  } finally {
    clearTimeout(headstart)
    clearTimeout(sampling)
    directStop.abort()
    for (const stop of stops) stop.abort()
    startProxy()
  }
}

export async function resolveLatestNotRainMeowRelease(opts?: {
  mirrors?: GithubMirrorOptions
  signal?: AbortSignal
  apifox?: typeof fetch
  fetcher?: typeof fetch
  apiUrl?: string
  standbyMs?: number
  onRetry?: (reason: string) => void
}): Promise<NotRainMeowRelease> {
  const query = (url: string) => fetchWithApifoxFallback(url, async response => {
    const text = await response.text()
    if (!text.trim()) throw new Error('版本接口返回空响应')
    let data: unknown
    try {
      data = JSON.parse(text)
    } catch {
      throw new Error('版本接口返回的数据格式无效')
    }
    const picked = selectNotRainMeowRelease(Array.isArray(data) ? data : [data])
    if (!picked) throw new Error('未在 Release 中找到内置协议端压缩包')
    const [archive, backup] = releaseSites(picked.downloadUrl)
    if (!opts?.apiUrl) {
      const expected = NOTRAINMEOW_REPO_URL + '/releases/download/' +
        encodeURIComponent(picked.tag) + '/' + encodeURIComponent(picked.assetName)
      if (!backup || archive !== expected) throw new Error('版本信息中的压缩包来源、版本或文件名不匹配')
    }
    if (picked.checksumsUrl) {
      const [checksums] = releaseSites(picked.checksumsUrl)
      if (!backup || checksums !== new URL('SHA256SUMS.txt', archive).href)
        throw new Error('版本校验文件与压缩包来源不一致')
    }
    return picked
  }, { ...opts, timeoutMs: 12000, retries: 0 })

  let release: NotRainMeowRelease
  try {
    release = await query(opts?.apiUrl || NOTRAINMEOW_RELEASES_API)
  } catch (error) {
    opts?.signal?.throwIfAborted()
    opts?.onRetry?.(networkReason(error))
    try {
      release = await query(opts?.apiUrl || NOTRAINMEOW_LATEST_API)
    } catch (error) {
      opts?.signal?.throwIfAborted()
      const host = new URL(opts?.apiUrl || NOTRAINMEOW_LATEST_API).hostname
      throw new Error(`无法获取 NotRainMeow 版本信息（${networkReason(error)}）。请检查到 ${host} 的网络连接后重试，或改用手动连接。`)
    }
  }
  if (release.checksumsUrl) {
    release.sha256 = await fetchWithApifoxFallback(release.checksumsUrl, async response => {
      const sums = await response.text()
      for (const line of sums.split(/\r?\n/)) {
        const match = /^([a-fA-F0-9]{64})\s+\*?(.+)$/.exec(line.trim())
        if (match?.[2] === release.assetName) return match[1].toLowerCase()
      }
      throw new Error('发布方校验文件缺少对应压缩包的 SHA-256')
    }, { ...opts, timeoutMs: 12000, retries: 0 })
  }
  return release
}
