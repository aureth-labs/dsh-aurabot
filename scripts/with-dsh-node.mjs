import { spawnSync } from 'node:child_process'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { formatRuntimeLabel, resolveHarnessRuntime } from './resolve-harness.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)

function runNode(runtime, args) {
  const result = spawnSync(runtime.nodeExec, args, {
    cwd: ROOT,
    stdio: 'inherit',
    env: {
      ...process.env,
      ...runtime.env,
      AURABOT_DSH_NODE_ACTIVE: '1',
    },
  })
  if (result.error) {
    console.error('[runtime] 启动 Node 失败：', result.error.message)
    process.exit(1)
  }
  if (result.signal) console.error('[runtime] Node 被信号终止：', result.signal)
  return result.status ?? 1
}

const runtime = await resolveHarnessRuntime({ requireHarness: false })
if (process.env.AURABOT_DSH_NODE_ACTIVE !== '1') {
  console.log(`[runtime] ${formatRuntimeLabel(runtime)}`)
}

if (argv[0] === '--check') {
  const tscBin = join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc')
  for (const args of [
    [tscBin, '-p', 'tsconfig.json', '--noEmit'],
    [tscBin, '-p', 'tsconfig.client.json', '--noEmit'],
    [join(ROOT, 'scripts', 'check-lifecycle.mjs')],
    [join(ROOT, 'scripts', 'check-test-assertions.mjs')],
  ]) {
    const code = runNode(runtime, args)
    if (code !== 0) process.exit(code)
  }
  process.exit(0)
}

if (argv[0] === '--test') {
  const extra = argv.slice(1)
  const takesValue = /^--(?:test-(?:concurrency|timeout|reporter|reporter-destination|name-pattern|skip-pattern|shard|isolation|coverage-include|coverage-exclude)|import|require)$/
  const targets = extra.filter((arg, i) => !arg.startsWith('-') && !takesValue.test(extra[i - 1]))
  // These are registration helpers. Node otherwise marks the file itself as a
  // successful test even if none of its cases ever registered.
  const helper = targets.find(arg => arg.endsWith('.cases.js'))
  if (helper) {
    console.error('[test] ' + helper + ' 只负责注册用例，请运行引用它的 .test.js 入口。')
    process.exit(1)
  }
  const testArgs = [
    '--import',
    './scripts/ts-resolution.mjs',
    '--test',
    ...(targets.length ? extra : [...extra, 'test/**/*.test.js']),
  ]
  process.exit(runNode(runtime, testArgs))
}

if (!argv.length) {
  console.error(
    '[runtime] 用法：node scripts/with-dsh-node.mjs [--check | --test | <script.mjs> ...args]',
  )
  process.exit(1)
}

process.exit(runNode(runtime, argv))
