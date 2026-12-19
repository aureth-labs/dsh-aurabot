import { localAccess, permits, permitsTool, toolFeature, type Feature } from '../core/config/permissions.ts'
import { AURA_TOOL_PREFIX } from '../tools/index.ts'

// Where a tool call runs.
// - host: the owner's private chat with direct computer access, and everything it spawns.
// - chat: every other chat session, including the owner's chat without direct access.
// - worker: an isolated worker started for one person.
// - system: the bot's own background sessions. They keep their own composition.
export type Scene = 'host' | 'chat' | 'worker' | 'system'

export interface Call {
  name: string
  scene: Scene
  // Live rank of every principal whose input the session has accepted this turn.
  ranks: number[]
  // Every principal may run isolated workers from this chat.
  workers: boolean
  // The host can hold shell and file tools to the boundary this scene needs.
  confined?: boolean
  // A group member has adjusted this worker's product through an owner's grant.
  scoped?: boolean
}

// Host tools that never touch the computer. Every other host tool counts as full computer access,
// including tools added later by other plugins and MCP servers.
const HOST_FEATURES: Record<string, Feature> = {
  web_search: 'web',
  web_fetch: 'web',
  skill: 'chat',
  todo_write: 'chat',
}
// Native controls for workers the caller started, by name. Results come back on their own.
export const WORKER_CONTROL = new Set(['send_message', 'interrupt_agent'])
const WORKER_TOOLS = new Set([
  'pwsh', 'bash', 'read', 'read_image', 'write', 'edit', 'apply_patch', 'glob', 'grep',
  'list_directory', 'list_files', 'search_files', 'web_search', 'web_fetch',
  'job_output', 'job_list', 'job_kill',
])
export const SPAWN_TOOLS = new Set(['subagent', 'subagent_fork', 'spawn_teammate', 'spawn_agent'])
// What such a worker may still do, each time on a plain file directly in its own directory.
export const SCOPED_TOOLS = new Set(['read', 'read_image', 'write', 'edit'])

export const DENY = {
  silent: '这一轮没有可确认的请求者，只能回复。',
  rank: '本轮请求者没有这项权限。',
  computer: '这里不能直接操作电脑。',
  worker: '执行者没有这项操作的授权。',
  system: '后台会话不能创建成员。',
  sandbox: '这台电脑没有可用的沙箱，限在工作区的命令和文件操作无法执行。可以请主人在面板改用完整权限。',
  scoped: '有群友参与过这项任务，执行者只能用完整路径读写自己目录里直属的文件。',
}

// AuraBot tools that act on this computer itself: commands, local files, the browser.
const onComputer = (tool: string) =>
  tool.startsWith('browser_') || ['harness', 'localRead', 'localWrite'].includes(toolFeature(tool))

// Returns why the call is refused, or nothing when every principal may make it.
export function authorize(cfg: any, { name, scene, ranks, workers, confined = true, scoped = false }: Call): string | undefined {
  if (scene === 'system') return SPAWN_TOOLS.has(name) ? DENY.system : undefined
  if (!ranks.length) return DENY.silent
  const every = (ok: (rank: number) => boolean) => ranks.every(ok)
  if (name.startsWith(AURA_TOOL_PREFIX)) {
    const tool = name.slice(AURA_TOOL_PREFIX.length)
    if (scene === 'worker') return DENY.worker
    if (onComputer(tool) && scene !== 'host') return DENY.computer
    return every((rank) => permitsTool(cfg, rank, tool)) ? undefined : DENY.rank
  }
  const feature = HOST_FEATURES[name]
  if (scene === 'worker' && !(workers && WORKER_TOOLS.has(name))) return DENY.worker
  if (scene === 'worker' && scoped && !SCOPED_TOOLS.has(name)) return DENY.scoped
  if (feature) return every((rank) => permits(cfg, rank, feature)) ? undefined : DENY.rank
  if (!confined && (scene === 'host' || scene === 'worker')) return DENY.sandbox
  if (scene === 'worker') return
  if (scene === 'host') return every((rank) => localAccess(cfg, rank)) ? undefined : DENY.rank
  return workers && WORKER_CONTROL.has(name) ? undefined : DENY.computer
}

// Global host tools a chat session may see. Host sessions see everything.
export const chatVisible = (name: string) => Object.hasOwn(HOST_FEATURES, name)
