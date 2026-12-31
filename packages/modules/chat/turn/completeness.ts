import { createHash, randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { dataDir, ensureDir } from '../../../../src/core/store/index.ts'
import { tempRoot } from '../../../../src/core/store/temp.ts'
import { buildTokenizer } from '../../../../src/core/llm/wordpiece.ts'

import { ROOT } from '../../../../src/core/support/util/root.ts'
import type { GithubMirrorOptions } from '../../../../src/core/config/github-mirrors.ts'
import { fetchMarketBytes } from '../../../../src/core/module/market/transport.ts'

const origin = 'https://github.com/aureth-labs/dsh-aurabot'
const hash = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const modelHash = '07b3b3fcfa3bed4f06cdf6acb0a0e31c1c5cc479c0347a40ed6856eca44347f9'
const vocabHash = '45bbac6b341c319adc98a532532882e91a9cefc0329aa57bac9ae761c27b291c'

async function modelAsset(name: string, sha: string, mirrors: GithubMirrorOptions) {
  const bundled = await readFile(join(ROOT, 'data', 'models', 'debouncer-small', name)).catch(
    () => null,
  )
  if (bundled && hash(bundled) === sha) return bundled
  const dest = join(ensureDir(dataDir('module-homes', 'chat', 'models', 'debouncer-small')), name)
  for (const file of [dest, join(tempRoot(), 'debouncer-small', sha)]) {
    const bytes = await readFile(file).catch(() => null)
    if (bytes && hash(bytes) === sha) return bytes
  }
  const { version } = JSON.parse(await readFile(join(ROOT, 'package.json'), 'utf8'))
  const bytes = await fetchMarketBytes(
    fetch,
    [
      origin + '/releases/download/v' + version + '/debouncer-small-' + name,
      'https://raw.githubusercontent.com/aureth-labs/dsh-aurabot/v2/data/models/debouncer-small/' +
        name,
    ],
    mirrors,
    'archive',
    60_000,
    name === 'model.onnx' ? 16 * 1024 ** 2 : 512 * 1024,
    (data) => {
      if (hash(data) !== sha) throw Error('模型文件校验失败')
    },
  )
  const temp = dest + '.' + randomUUID()
  try {
    await writeFile(temp, bytes)
    await rename(temp, dest)
  } finally {
    await rm(temp, { force: true })
  }
  return bytes
}

async function loadClassifier(mirrors: GithubMirrorOptions) {
  const ort = await import('onnxruntime-web/wasm')
  ort.env.wasm.numThreads = 1
  const [model, vocabulary] = await Promise.all([
    modelAsset('model.onnx', modelHash, mirrors),
    modelAsset('vocab.txt', vocabHash, mirrors),
  ])
  const tokenize = buildTokenizer(vocabulary.toString('utf8'))
  const session = await ort.InferenceSession.create(model, { executionProviders: ['wasm'] })
  return async (text: string) => {
    const ids = BigInt64Array.from(tokenize(Array.from(text).slice(-60).join(''), 64), BigInt)
    const tensor = (data: BigInt64Array) => new ort.Tensor('int64', data, [1, ids.length])
    const result = await session.run({
      input_ids: tensor(ids),
      attention_mask: tensor(new BigInt64Array(ids.length).fill(1n)),
    })
    const [wait, send] = result.logits.data as Float32Array
    return 1 / (1 + Math.exp(wait - send))
  }
}

// Hot reloads can overlap. Share the verified model and its serial inference
// queue, but leave cancellation and the input text with the submitting turn.
type ClassifierRuntime = {
  loading?: ReturnType<typeof loadClassifier>
  retryAfter: number
  inference: Promise<void>
}
const key = Symbol.for('aurabot.chat.completeness.wasm.v1:' + modelHash + ':' + vocabHash)
const runtime: ClassifierRuntime = ((globalThis as any)[key] ??= {
  retryAfter: 0,
  inference: Promise.resolve(),
})

export async function completionScore(
  text: string,
  current = () => true,
  mirrors: GithubMirrorOptions = {},
) {
  if (Date.now() < runtime.retryAfter) return undefined
  runtime.loading ??= loadClassifier(mirrors).catch((error) => {
    runtime.loading = undefined
    runtime.retryAfter = Date.now() + 60_000
    throw error
  })
  const predict = await runtime.loading

  const result = runtime.inference.then(() => (current() ? predict(text) : undefined))
  runtime.inference = result.then(
    () => {},
    () => {},
  )
  return result
}

export function isConversationLeadIn(text: string) {
  return /^(?:[哦噢喔哎诶啊嗯][，,、 ]*)?(?:对了|我(?:突然|刚刚|刚才)?想起来了|我想说(?:的是)?|是这样的|就是|比如(?:说)?|还有(?:一件事|个事)|话说)[，,。.…：:\s]*$/u.test(
    text,
  )
}
