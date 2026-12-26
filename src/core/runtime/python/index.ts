import { execFile, spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { promisify } from 'node:util'
import { isAbsolute, join, normalize } from 'node:path'
import type { PluginContext } from '../../../types/plugin/ctx.ts'
import { installUv } from './uv.ts'

const inspect =
  'import sys,json,importlib.util; print(json.dumps([sys.executable,list(sys.version_info[:3]),[importlib.util.find_spec(m) is not None for m in sys.argv[1:]]]))'
const execute = promisify(execFile)
export interface PythonRuntime {
  ensureUv(options?: { executable?: string; signal?: AbortSignal }): Promise<string>
  detect(options?: {
    executable?: string
    userSite?: boolean
    modules?: string[]
    force?: boolean
  }): { path: string; version: string; modules: Record<string, boolean> } | null
  prepare(
    directory: string,
    options?: {
      version?: string
      uv?: string
      env?: Record<string, string>
      signal?: AbortSignal
    },
  ): Promise<string>
}
type Info = ReturnType<PythonRuntime['detect']>

export function createPythonRuntime(ctx: Pick<PluginContext, 'scope' | 'dataDir'>): PythonRuntime {
  const cache = new Map<string, { at: number; value: Info }>()
  const detect: PythonRuntime['detect'] = ({
    executable,
    modules = [],
    force = false,
    userSite = false,
  } = {}) => {
    const candidates = executable
      ? [executable]
      : [
          ...new Set(
            [
              'python',
              'python3',
              'py',
              'python3.13',
              'python3.12',
              'python3.11',
              'python3.10',
              'python3.9',
            ].filter(Boolean),
          ),
        ]
    if (!modules.every((m) => /^[a-zA-Z_]\w*$/.test(m))) throw Error('请输入顶层 Python 模块名')
    const key = JSON.stringify([candidates, modules, userSite])
    const old = cache.get(key)
    if (!force && old && Date.now() - old.at < 30000) return old.value
    let value: Info = null
    for (const file of candidates) {
      const args = [
        ...(file === 'py' ? ['-3'] : []),
        '-I',
        '-c',
        (userSite ? 'import sys,site; sys.path.append(site.getusersitepackages()); ' : '') +
          inspect,
        ...modules,
      ]
      const result = spawnSync(file, args, { encoding: 'utf8', windowsHide: true, timeout: 2500 })
      if (result.status !== 0) continue
      try {
        const [path, version, found] = JSON.parse(result.stdout.trim())
        if (!isAbsolute(path) || version[0] !== 3 || found.length !== modules.length) continue
        value = {
          path,
          version: version.join('.'),
          modules: Object.fromEntries(modules.map((m, i) => [m, found[i]])),
        }
        break
      } catch {
        continue
      }
    }
    if (cache.size >= 128) cache.clear()
    cache.set(key, { at: Date.now(), value })
    return value
  }
  const ensureUv: PythonRuntime['ensureUv'] = ({ executable, signal } = {}) =>
    ctx.scope.run(async (combined) => {
      const managed = ctx.dataDir('bin', process.platform === 'win32' ? 'uv.exe' : 'uv')
      for (const file of [
        process.env.AURABOT_UV,
        executable,
        managed,
        'uv',
        join(homedir(), '.local/bin/uv'),
        join(homedir(), '.cargo/bin/uv'),
      ]) {
        if (!file) continue
        try {
          const { stdout } = await execute(file, ['--version'], {
            windowsHide: true,
            timeout: 5000,
            signal: combined,
          })
          if (/^uv\s+\d/.test(stdout)) return file
        } catch {
          combined.throwIfAborted()
        }
      }
      return installUv(managed, combined)
    }, signal)
  const createEnvironment: PythonRuntime['prepare'] = async (
    directory,
    { version, uv, env, signal } = {},
  ) => {
    if (!isAbsolute(directory)) throw Error('虚拟环境需要绝对路径')
    if (version && !/^3(?:\.\d+){0,2}$/.test(version)) throw Error('虚拟环境需要 Python 3 版本号')
    const bin = join(directory, process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python')
    const matches = (info: Info) =>
      info && (!version || info.version === version || info.version.startsWith(version + '.'))
    signal?.throwIfAborted()
    const existing = detect({ executable: bin, force: true })
    if (matches(existing)) return bin
    if (existing)
      throw Error(
        '现有虚拟环境使用 Python ' +
          existing.version +
          '，请为 Python ' +
          version +
          ' 选择独立目录',
      )
    const host = detect()
    const options = { windowsHide: true, timeout: 1800000, env: { ...process.env, ...env } }
    await ctx.scope.run(async (combined) => {
      if (!uv && matches(host)) {
        try {
          await execute(host!.path, ['-m', 'venv', directory], { ...options, signal: combined })
          return
        } catch {
          combined.throwIfAborted()
        }
      }
      const installer = uv || (await ensureUv({ signal: combined }))
      await execute(
        installer,
        [
          'venv',
          '--allow-existing',
          directory,
          '--python',
          matches(host) ? host!.path : version || '3.12',
        ],
        { ...options, signal: combined },
      )
    }, signal)
    cache.clear()
    if (!matches(detect({ executable: bin }))) throw Error('虚拟环境解释器未通过版本检测')
    return bin
  }
  const preparing = new Set<string>()
  const prepare: PythonRuntime['prepare'] = async (directory, options) => {
    const key =
      process.platform === 'win32' ? normalize(directory).toLowerCase() : normalize(directory)
    if (preparing.has(key)) throw Error('正在准备此虚拟环境，请稍后重试')
    preparing.add(key)
    try {
      return await createEnvironment(directory, options)
    } finally {
      preparing.delete(key)
    }
  }
  return { detect, prepare, ensureUv }
}
