import { lstatSync, realpathSync } from 'node:fs'
import { basename, join } from 'node:path'
import { authorize, DENY, WORKER_CONTROL, type Scene } from '../../../../src/security/authority.ts'
import { checkAllowed, levelFor, isOwner, workerAccess } from '../../../../src/chat/policy/rules/access.ts'
import { computerOf, sessionKnobs } from '../../../../src/core/config/computer.ts'
import { isPrivateRoom, roomOf, scopeOfRoom } from '../../../../src/core/bot/room.ts'
import { sessionKey, SOURCE_KIND } from '../context/context.ts'
import { readJson, writeJson } from '../../../../src/core/store/index.ts'
import { permits } from '../../../../src/core/config/permissions.ts'

// The person at this computer typing into an AuraBot session through DSH.
export const OPERATOR = '@operator'

interface Where {
  scene: Scene
  room: string
  principals: string[]
  // A worker's own directory, and whether a group member has adjusted it (see confine).
  cwd?: string
  scoped?: boolean
}

// A plain file directly in root, given by its full path (DSH resolves a bare name against the
// session's current directory, which may not be root); one that does not exist yet only when the
// call creates it. Rejects aliases, alternate streams, links and traversal before DSH sees the path.
function plainFileIn(root: string | undefined, args, create: boolean) {
  const raw = args?.file_path ?? args?.path
  if (!root || typeof raw !== 'string' || !raw || (args.file_path != null && args.path != null && args.file_path !== args.path)) return false
  const leaf = basename(raw)
  if (!/^[\p{L}\p{N}_ -][\p{L}\p{N}_ .-]{0,159}$/u.test(leaf) || /[. ]$/.test(leaf) ||
      /^(con|prn|aux|nul|com\d|lpt\d) *(\.|$)/i.test(leaf)) return false
  const file = join(root, leaf)
  if (raw !== file) return false
  try {
    if (realpathSync(root) !== root) return false
    const info = lstatSync(file, { throwIfNoEntry: false })
    return info ? info.isFile() && info.nlink === 1 && realpathSync(file) === file : create
  } catch {
    return false
  }
}

// Who a session acts for and where it runs. Every AuraBot execution point asks here.
export function createAuthority({
  dsh, getConfig, turnState, chatOfSession, levelOf, rankOf, log, file = '', retired = (_id: string) => false,
}) {
  // Children spawned under AuraBot sessions. A registration made before the child
  // starts wins; otherwise a child acts for its parent's principals at spawn time.
  // Kept on disk so a child continued after a restart still acts for the same people.
  const children = new Map<string, Where>(file ? Object.entries(readJson(file, {})) : [])
  // The sandbox each host session last ran with, to notice when the owner narrows it.
  const pinned = new Map<string, string>()

  const service = (name: string) => {
    try {
      return dsh.get?.(name) ?? dsh[name]
    } catch {
      return undefined
    }
  }

  function remember(id: string, where: Where) {
    children.set(sessionKey(id), where)
    if (children.size > 2000) children.delete(children.keys().next().value)
    if (!file) return
    try {
      writeJson(file, Object.fromEntries(children))
    } catch (error) {
      log.warn('子会话归属写入失败：', error?.message)
    }
  }

  function chatOf(room: string) {
    const r = roomOf(room)
    const scope = scopeOfRoom(room)
    if (!r || !scope) return null
    return { chatId: room, kind: r.kind, platform: scope.platform, botId: scope.botId,
      ...(r.kind === 'private' ? { userId: r.id } : { groupId: r.id }) }
  }

  // The owner's chat may run host tools only while the live settings still say so.
  const hostLive = (room: string) => {
    const chat = chatOf(room)
    return Boolean(chat && levelFor(getConfig(), chat) === 'host')
  }
  // Whether the bot still answers this person in this chat (account limits, closed groups).
  const answers = (room: string, user: string) => {
    const r = roomOf(room)
    return Boolean(r) && checkAllowed(getConfig(), {
      chatId: room, kind: r.kind, groupId: r.id, channelId: r.id, userId: user,
    }).allowed
  }

  function ownerOf(room: string) {
    const r = roomOf(room)
    return r?.kind === 'private' && isOwner(getConfig(), r.id, { chatId: room }) ? r.id : ''
  }

  function rootOf(agent): string {
    try {
      return sessionKey(service('subagents')?.rootOf?.(agent)?.session?.id)
    } catch {
      return ''
    }
  }

  const nobody = (room = ''): Where => ({ scene: 'chat', room, principals: [] })

  function where(id: string, agent?): Where | null {
    const key = sessionKey(id)
    const child = children.get(key)
    if (child) return child.scene === 'host' && !hostLive(child.room) ? { ...child, scene: 'chat' } : child
    const room = chatOfSession(key)
    if (room) {
      if (room.startsWith('system:')) return { scene: 'system', room, principals: [] }
      const host = levelOf(key) === 'host' && hostLive(room)
      return { scene: host ? 'host' : 'chat', room, principals: [...(turnState.get(key)?.accepted || [])] }
    }
    // A chat that was reset but whose session the host has not archived yet.
    if (retired(key)) return nobody()
    // A child that started before we could see it acts for nobody.
    const root = agent && rootOf(agent)
    if (root && root !== key && (chatOfSession(root) || children.has(root))) return nobody()
    return null
  }

  // Principals an accepted input speaks for. Anything we cannot attribute speaks for nobody.
  function principalsOfSource(room: string, source, text = ''): string[] {
    switch (source?.kind) {
      case SOURCE_KIND:
        return Array.isArray(source.principals) ? source.principals.map(String) : []
      case 'user':
        return source.principal ? [] : [ownerOf(room) || OPERATOR]
      // Only the owner's chat has jobs and schedules, and only that chat can create or edit them.
      // A schedule change notice shares the source kind and only informs.
      case 'schedule':
        if (!String(text).startsWith('[SCHEDULE REMINDER')) return []
      // falls through
      case 'tool-jobs':
        return isPrivateRoom(room) ? [roomOf(room)!.id] : []
      case 'subagent-settled':
      case 'agent-message':
        return children.get(sessionKey(source.senderSessionId))?.principals ?? []
      default:
        return []
    }
  }

  function ranks(w: Where) {
    return w.principals.map((p) => (p === OPERATOR ? 5 : Number(rankOf(w.room, p)) || 0))
  }

  // Shell and file tools stay inside the workspace only when the host's executors confine them.
  // An executor we cannot look up counts as one that does not.
  function confined(agent, w: Where) {
    if (w.scene === 'host' && computerOf(getConfig(), scopeOfRoom(w.room)).mode === 'full') return true
    if (w.scene !== 'host' && w.scene !== 'worker') return true
    return ['shell', 'fs'].every((name) => {
      try {
        const executor = agent?.ctx?.get?.(name) ?? dsh.get?.(name) ?? dsh[name]
        return !executor || executor.sandboxMode !== undefined
      } catch {
        return false
      }
    })
  }

  // The sandbox the session is running this step with, when the host can tell.
  function runningSandbox(agent): string | undefined {
    try {
      return service('sandboxPolicy')?.overrideOf?.(agent?.session)
    } catch {
      return undefined
    }
  }

  // Whether everyone a worker acts for may still have local work done from this chat.
  function mayWork(w: Where) {
    const cfg = getConfig()
    const r = ranks(w)
    return r.length > 0 && w.principals.every((p, i) =>
      p !== OPERATOR && answers(w.room, p) && workerAccess(cfg, w.room, p, r[i]))
  }

  function decide(w: Where, name: string, agent?) {
    const cfg = getConfig()
    const r = ranks(w)
    const reason = authorize(cfg, {
      name, scene: w.scene, ranks: r, workers: mayWork(w), confined: confined(agent, w), scoped: w.scoped,
    })
    // A step that began before the owner narrowed access still runs with the old sandbox.
    if (!reason && w.scene === 'host' && runningSandbox(agent) === 'danger-full-access' &&
        wanted(agent)?.sandbox !== 'danger-full-access') return '电脑权限刚收紧，这一步不能执行，请重新发起。'
    return reason
  }

  // Schedules and jobs are host-wide; an AuraBot session reaches only its own.
  const missing = (task) => task?.code === 'schedule_not_found'
  async function scheduleOf(id: string) {
    try {
      return await service('schedule')?.view?.({ id })
    } catch {
      return undefined
    }
  }
  // A session's own schedules are the ones that deliver to it now. (DSH also remembers every
  // session a task ever involved; after someone moves a task elsewhere, that is not ours.)
  function ownsSchedule(sid: string, task) {
    return Boolean(task?.target?.sessionId) && sessionKey(task.target.sessionId) === sid
  }
  function ownsJob(sid: string, id: string) {
    try {
      return sessionKey(service('jobs')?.get?.(id, sid)?.owner) === sid
    } catch {
      return true // Unknown ids fail in the tool itself.
    }
  }

  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x))

  // Asks every job the session owns to stop. False when any of them could not be asked.
  function killJobs(sid: string, reason: string) {
    const jobs = service('jobs')
    let own = []
    try {
      own = (jobs?.list?.(sid) || []).filter((job) => job.owner === sid)
    } catch (error) {
      log.warn('列出后台作业失败：', error?.message)
      return false
    }
    let all = true
    for (const job of own) {
      try {
        jobs.kill(job.id, sid, reason)
      } catch (error) {
        all = false
        log.warn('停止后台作业失败：', error?.message)
      }
    }
    return all
  }

  // Stops what a session left running: its background jobs and the children it spawned.
  async function stop(agent, reason: string) {
    const sid = agent?.session?.id
    if (!sid) return
    killJobs(sid, reason)
    try {
      await service('subagents')?.drainDescendants?.([agent])
    } catch (error) {
      log.warn('停止子任务失败：', error?.message)
    }
  }

  // A worker that may not go on: end its run and anything it left in the background.
  function halt(id: string, reason: string) {
    try {
      service('subagents')?.interrupt?.(id, { kind: 'user' })
    } catch {}
    killJobs(id, reason)
  }

  // Ends what a session that stays open started earlier, and keeps it able to start more.
  // (DSH's drainDescendants would close the root to new children for good.)
  async function curb(agent, reason: string) {
    const sid = sessionKey(agent?.session?.id)
    if (!sid) return
    // A tool already past its checks still holds the old sandbox: end the turn, keep the queue.
    try {
      agent.cancel?.({ kind: 'user' }, { keepInbox: true })
    } catch {}
    killJobs(sid, reason)
    try {
      for (const child of await service('subagents')?.listDescendants?.(sid) || [])
        if (child?.id) halt(String(child.id), reason)
    } catch (error) {
      log.warn('停止子任务失败：', error?.message)
    }
  }

  // The sandbox and approval knobs a session must run with, or nothing to leave it alone.
  function wanted(agent) {
    const key = sessionKey(agent?.session?.id)
    const w = key && where(key, agent)
    if (!w || (w.scene !== 'host' && w.scene !== 'worker')) return null
    if (w.scene === 'worker') return { sandbox: 'workspace-write', approval: 'never' }
    const own = sessionKnobs(computerOf(getConfig(), scopeOfRoom(w.room)))
    // Children never ask anyone; DSH pins them to "never" and so do we.
    return children.has(key) ? { ...own, approval: 'never' } : own
  }

  // What the next step runs with; remembered to notice when the owner narrows it.
  function knobs(agent) {
    const want = wanted(agent)
    if (want) pinned.set(sessionKey(agent.session.id), want.sandbox)
    return want
  }

  return {
    where,
    principalsOfSource,
    principals: (id: string) => where(id)?.principals ?? [],
    isChild: (id: string) => children.has(sessionKey(id)),
    // Whether a child's outcome may still go to the chat it was started from.
    mayReport(id: string) {
      const w = children.get(sessionKey(id))
      if (w?.scene === 'host') return hostLive(w.room)
      return w?.scene === 'worker' && mayWork(w)
    },
    // Whether a pre-upgrade task's result may still go to the person who started it: the
    // lower of then and now must still carry the task's old scope.
    mayReceive(room: string, user: string, scope: string, rank: number) {
      const cfg = getConfig()
      const now = Math.min(Number(rank) || 0, Number(rankOf(room, user)) || 0)
      if (!cfg.enabled || !answers(room, user) || !permits(cfg, now, 'chat') || !permits(cfg, now, 'tools')) return false
      if (scope === 'workspace') return Boolean(cfg.files?.enabled) && permits(cfg, now, 'outputs')
      // The owner who since switched to direct access still gets their own results.
      return workerAccess(cfg, room, user, now) || (hostLive(room) && now >= 5)
    },
    register: (id: string, w: Where) => remember(id, w),
    // From a group member's first change on, a worker keeps to plain files in its own directory.
    // Set before the change reaches it, so calls already waiting for approval are held too. Jobs it
    // started earlier are stopped on every change, or they could act on the member's edits; when
    // one cannot be stopped the change is not delivered.
    confine(id: string) {
      const key = sessionKey(id)
      const w = children.get(key)
      if (w?.scene !== 'worker' || !w.cwd) return false
      if (!w.scoped) remember(key, { ...w, scoped: true })
      return killJobs(key, '有群友参与，后台作业停止')
    },

    onStart(info) {
      const key = sessionKey(info?.id)
      if (!key || children.has(key)) return
      const parent = where(info.parentSessionId)
      if (!parent) return
      remember(key, { scene: parent.scene, room: parent.room, principals: parent.principals })
    },

    // Synchronous: tools/pre-execute and the guard after any approval.
    check(exec): string | undefined {
      const w = exec?.agent?.session?.id && where(exec.agent.session.id, exec.agent)
      if (!w) return undefined
      const reason = decide(w, String(exec.name || ''), exec.agent)
      if (reason || !w.scoped) return reason
      // Only on this machine: a call routed to another exec host would open that host's files.
      return exec.host === undefined && plainFileIn(w.cwd, exec.arguments, exec.name === 'write') ? undefined : DENY.scoped
    },

    // Argument checks that need the host. Runs before any approval is asked.
    async checkArgs(exec): Promise<string | undefined> {
      const w = where(exec.agent.session.id, exec.agent)
      if (!w || w.scene === 'system') return
      const args = exec.arguments || {}
      const sid = sessionKey(exec.agent.session.id)
      if (/^schedule_(create|edit)$/.test(exec.name) && (args.target ?? 'this_session') !== 'this_session')
        return '定时任务只能回到当前会话。'
      if (/^schedule_(view|edit)$/.test(exec.name)) {
        const task = await scheduleOf(String(args.id))
        if (!missing(task) && !ownsSchedule(sid, task)) return '只能查看或修改本会话的定时任务。'
      }
      if (/^job_(output|kill)$/.test(exec.name) && !ownsJob(sid, String(args.job_id)))
        return '只能操作本会话的后台作业。'
      if (WORKER_CONTROL.has(exec.name) && typeof args.agent === 'string') {
        let target = ''
        try {
          target = sessionKey(await service('subagents')?.resolveName(exec.agent, args.agent, exec.signal))
        } catch {}
        const owner = target && children.get(target)
        if (!owner || !same(owner.principals, w.principals)) return '只能管理自己发起的任务。'
      }
    },

    // Host-wide listings are trimmed to what this session owns.
    trims: (exec, result) =>
      !result?.isError && /^(schedule|job)_list$/.test(exec?.name) &&
      Boolean(where(exec.agent?.session?.id, exec.agent)),
    async trim(exec, value) {
      const sid = sessionKey(exec.agent.session.id)
      if (exec.name === 'job_list') return (Array.isArray(value) ? value : []).filter((job) => ownsJob(sid, job?.id))
      if (!Array.isArray(value?.items)) return value
      // Each listed task carries its target as read. A page holding the whole host list counts
      // only ours; past that the host's paging stays, or later pages could never be reached.
      const items = value.items.filter((item) => ownsSchedule(sid, item))
      const whole = Number(value.offset) === 0 && Number(value.total) <= value.items.length
      return { ...value, items, shown: items.length, ...(whole ? { total: items.length } : {}) }
    },

    knobs,

    // An approval granted in QQ or DSH still needs the requester's current rights, and
    // nothing to grant once the owner has turned asking off.
    approve(request, outcome) {
      if (!String(outcome).startsWith('allowed')) return outcome
      const agent = request?.agent
      const w = agent?.session?.id && where(agent.session.id, agent)
      if (!w) return outcome
      const reason = decide(w, String(request.toolName || ''), agent) ??
        (wanted(agent)?.approval === 'never' ? '主人已关闭越界询问' : undefined)
      if (!reason) return outcome
      log.warn(`审批结果已失效（${request.toolName}）：${reason}`)
      return 'rejected'
    },

    stop,
    halt,

    // Settings changed. Work its principals may no longer run stops now; later calls are refused anyway.
    revoke(agents: any[]) {
      for (const agent of agents) {
        const key = sessionKey(agent?.session?.id)
        const room = key && chatOfSession(key)
        if (!room || levelOf(key) !== 'host') continue
        const before = pinned.get(key)
        // Leaving the owner's direct access opens a new session; this one is done.
        if (!hostLive(room)) {
          pinned.delete(key)
          void stop(agent, '电脑权限已变更')
          continue
        }
        // Narrowed but still direct: the same session goes on, without what ran with wider access.
        const now = sessionKnobs(computerOf(getConfig(), scopeOfRoom(room))).sandbox
        if (before === 'danger-full-access' && now !== before) {
          pinned.set(key, now)
          void curb(agent, '电脑权限已收紧')
        }
      }
      for (const [id, w] of children) if (w.scene === 'worker' && !mayWork(w)) halt(id, '执行权限已撤销')
    },
  }
}
