import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { normalize } from '../../src/core/config/index.ts'
import { levelFor, presetFor, workerAccess } from '../../src/chat/policy/rules/access.ts'
import { computerOf, sessionKnobs } from '../../src/core/config/computer.ts'
import { authorize, DENY } from '../../src/security/authority.ts'
import { rulesText } from '../../src/persona/personas.ts'
import { createAuthority, OPERATOR } from '../../packages/modules/chat/session/authority.ts'

const OWNER = '10001'
const GUEST = '20002'
const BOT = 'adapter-onebot'
const OWNER_ROOM = `private:${OWNER}#qq/${BOT}`
const GUEST_ROOM = `private:${GUEST}#qq/${BOT}`
const GROUP_ROOM = `group:300#qq/${BOT}`
const ownerChat = { kind: 'private', chatId: OWNER_ROOM, userId: OWNER }

const config = (raw = {}) =>
  normalize({
    owners: [{ platform: 'qq', userId: OWNER }],
    allow: { groups: ['300'], users: [GUEST] },
    inboundAccess: {
      groups: [{ platform: 'qq', id: '300' }],
      privateUsers: [{ platform: 'qq', id: OWNER }, { platform: 'qq', id: GUEST }],
    },
    ...raw,
  })

test('新装默认在工作区内直接操作电脑，越界先问', () => {
  const cfg = normalize({})
  assert.deepEqual({ mode: cfg.computer.mode, ask: cfg.computer.ask }, { mode: 'workspace', ask: true })
  const stored = normalize({ ext: {}, modules: {}, botOverrides: {} })
  assert.equal(stored.computer.mode, 'workspace', '整理式存储补上的空分区不算旧安装')
  assert.deepEqual(sessionKnobs(computerOf(cfg)), { sandbox: 'workspace-write', approval: 'ask' })
})

test('老用户升级不扩大授权：原来能委派的保留隔离执行，其余不用电脑', () => {
  const upgraded = config({ ownerLevel: 'full' })
  assert.equal(upgraded.computer.mode, 'isolated')
  assert.equal(levelFor(upgraded, ownerChat), 'full')
  assert.equal(presetFor('full', upgraded), 'aurabot-private-long', '沿用原会话')
  assert.equal(config({ ownerLevel: 'chat' }).computer.mode, 'off')
  const noLocal = config({ permissions: { level5: ['chat', 'tools', 'web'] } })
  assert.equal(noLocal.computer.mode, 'off', '主人等级没有完整本机权限时不能升级成隔离执行')
  // A saved choice is kept as it is.
  assert.equal(config({ computer: { mode: 'full', ask: false } }).computer.mode, 'full')
})

test('电脑设置按机器人分开，主人私聊只在直接档位进入宿主会话', () => {
  const cfg = config({
    computer: { mode: 'off', ask: true, bots: { [`qq:${BOT}`]: { mode: 'full', ask: false } } },
  })
  assert.deepEqual(computerOf(cfg, { platform: 'qq', botId: BOT }), { mode: 'full', ask: false })
  assert.deepEqual(computerOf(cfg, { platform: 'qq', botId: 'other' }), { mode: 'off', ask: true })
  assert.equal(levelFor(cfg, ownerChat), 'host')
  assert.equal(presetFor('host', cfg), 'aurabot-owner')
  assert.deepEqual(sessionKnobs(computerOf(cfg, { platform: 'qq', botId: BOT })), {
    sandbox: 'danger-full-access',
    approval: 'never',
  })
  assert.equal(levelFor(cfg, { kind: 'private', chatId: `private:${OWNER}#qq/other`, userId: OWNER }), 'full')
})

test('判定矩阵：权限只取决于本轮被接纳的主体，不看模型怎么说', () => {
  const cfg = config()
  const call = (name, scene, ranks, workers = false) => authorize(cfg, { name, scene, ranks, workers })
  // Host: every principal needs full local access.
  assert.equal(call('pwsh', 'host', [5]), undefined)
  assert.equal(call('pwsh', 'host', [5, 1]), DENY.rank, '主人和群友同一轮：按最低权限')
  assert.equal(call('some_future_mcp_tool', 'host', [1]), DENY.rank, '未知宿主工具按本机权限算')
  assert.equal(call('pwsh', 'host', []), DENY.silent, '没有请求者时只能回复')
  // Other chats never touch the computer.
  assert.equal(call('pwsh', 'chat', [5]), DENY.computer)
  assert.equal(call('schedule_create', 'chat', [5]), DENY.computer)
  assert.equal(call('web_search', 'chat', [5]), undefined)
  assert.equal(call('send_message', 'chat', [5]), DENY.computer)
  assert.equal(call('send_message', 'chat', [5], true), undefined, '能开工的人才能管理执行者')
  assert.equal(call('list_agents', 'chat', [5], true), DENY.computer, '任务列表会带出别人的任务')
  // AuraBot tools that act on this computer follow the same line as commands.
  for (const tool of ['edit_local_text', 'import_workspace_file', 'browser_navigate', 'device_control'])
    assert.equal(call('aura-tool-' + tool, 'chat', [5]), DENY.computer, tool)
  assert.equal(call('aura-tool-edit_local_text', 'host', [5]), undefined)
  assert.equal(call('aura-tool-send_file', 'chat', [5]), undefined, '发送授权目录里的文件不算操作电脑')
  // Without a confining sandbox the workspace boundary cannot hold.
  const loose = (name, scene, workers = false) =>
    authorize(cfg, { name, scene, ranks: [5], workers, confined: false })
  assert.equal(loose('pwsh', 'host'), DENY.sandbox)
  assert.equal(loose('pwsh', 'worker', true), DENY.sandbox)
  assert.equal(loose('web_search', 'host'), undefined)
  assert.equal(loose('aura-tool-draw_image', 'host'), undefined)
  // Workers only get their own tools.
  assert.equal(call('pwsh', 'worker', [5], true), undefined)
  assert.equal(call('pwsh', 'worker', [5], false), DENY.worker, '撤权后执行者停手')
  assert.equal(call('subagent', 'worker', [5], true), DENY.worker)
  assert.equal(call('schedule_create', 'worker', [5], true), DENY.worker)
  assert.equal(call('aura-tool-send_message', 'worker', [5], true), DENY.worker)
  // System sessions keep their own composition, minus spawning.
  assert.equal(call('pwsh', 'system', []), undefined)
  assert.equal(call('subagent', 'system', []), DENY.system)
})

test('执行者只给主人、授权管理员和开了本机任务的群', () => {
  const isolated = config({
    computer: { mode: 'isolated', ask: true },
    delegateAdminHost: true,
    group: { ownerTools: 'owner' },
  })
  assert.equal(workerAccess(isolated, OWNER_ROOM, OWNER, 5), true)
  assert.equal(workerAccess(isolated, GUEST_ROOM, GUEST, 1), false)
  assert.equal(workerAccess(isolated, GUEST_ROOM, GUEST, 4), true, '管理员需要主人另外授权')
  assert.equal(workerAccess(isolated, GROUP_ROOM, OWNER, 5), true)
  assert.equal(workerAccess(isolated, GROUP_ROOM, GUEST, 1), false)
  const direct = config({ computer: { mode: 'workspace', ask: true } })
  assert.equal(workerAccess(direct, OWNER_ROOM, OWNER, 5), false, '直接档位的主人私聊自己动手')
  const off = config({ computer: { mode: 'off', ask: true }, group: { ownerTools: 'owner' } })
  assert.equal(workerAccess(off, GROUP_ROOM, OWNER, 5), false)
})

function harness(raw = {}, services = {}, retired = undefined) {
  let cfg = config(raw)
  const rooms = new Map([['host', OWNER_ROOM], ['group', GROUP_ROOM], ['sys', 'system:diary']])
  const levels = new Map([['host', 'host'], ['group', 'group-full']])
  const turnState = new Map()
  const interrupted = []
  const killed = []
  const roots = new Map()
  const names = new Map()
  const dsh = {
    subagents: {
      rootOf: (agent) => ({ session: { id: roots.get(agent.session.id) ?? agent.session.id } }),
      resolveName: async (_caller, name) => names.get(name),
      interrupt: (id) => interrupted.push(id),
      drainDescendants: async () => {},
    },
    jobs: {
      list: (sid) => [{ id: 'job-1', owner: sid }],
      kill: (id, sid) => killed.push([id, sid]),
    },
    ...services,
  }
  const authority = createAuthority({
    dsh,
    getConfig: () => cfg,
    turnState,
    chatOfSession: (key) => rooms.get(key) || '',
    levelOf: (key) => levels.get(key),
    rankOf: (_room, user) => (user === OWNER ? 5 : 1),
    log: { warn() {}, info() {} },
    ...(retired && { retired }),
  })
  const accept = (sid, ...principals) => turnState.set(sid, { accepted: new Set(principals) })
  const exec = (sid, name, args = {}) => ({ name, arguments: args, agent: { session: { id: sid } } })
  return {
    authority, accept, exec, roots, names, interrupted, killed, dsh,
    set: (next) => { cfg = config(next) },
  }
}

test('主体来自已接纳的输入：排队、主动、外部和重启都拿不到主人权限', () => {
  const { authority } = harness()
  const of = (source, room = OWNER_ROOM, text = '') => authority.principalsOfSource(room, source, text)
  assert.deepEqual(of({ kind: 'aurabot', principals: [GUEST] }), [GUEST])
  assert.deepEqual(of({ kind: 'user' }), [OWNER], '主人私聊里直接打字代表主人')
  assert.deepEqual(of({ kind: 'user' }, GROUP_ROOM), [OPERATOR], '其他会话里是这台电脑前的人')
  assert.deepEqual(of({ kind: 'user', principal: 'remote' }), [], '远程来源认不出就不代表任何人')
  const due = '[SCHEDULE REMINDER]\nschedule_id_json: "s1"'
  assert.deepEqual(of({ kind: 'schedule' }, OWNER_ROOM, due), [OWNER], '到点的定时任务代表主人')
  assert.deepEqual(of({ kind: 'schedule' }, OWNER_ROOM, '[SCHEDULE REMINDER BATCH]\n…'), [OWNER])
  assert.deepEqual(of({ kind: 'schedule' }, OWNER_ROOM, '[SCHEDULE CHANGE]\nchange: updated'), [],
    '别处改了定时的通知只供参考，不带权限')
  assert.deepEqual(of({ kind: 'schedule' }), [], '认不出的定时消息不带权限')
  assert.deepEqual(of({ kind: 'schedule' }, GROUP_ROOM, due), [], '群里的定时任务只能回复')
  assert.deepEqual(of({ kind: 'tool-jobs' }), [OWNER])
  for (const kind of ['proactive', 'restart', 'external', undefined]) assert.deepEqual(of({ kind }), [])
})

test('宿主会话：同一轮混入群友就降权，子会话继承开工时的主体', () => {
  const { authority, accept, exec } = harness({ computer: { mode: 'workspace', ask: true } })
  accept('host', OWNER)
  assert.equal(authority.check(exec('host', 'pwsh')), undefined)
  accept('host', OWNER, GUEST)
  assert.equal(authority.check(exec('host', 'pwsh')), DENY.rank)
  accept('host')
  assert.equal(authority.check(exec('host', 'pwsh')), DENY.silent)

  accept('host', OWNER)
  authority.onStart({ id: 'child', parentSessionId: 'host' })
  accept('host', GUEST)
  assert.equal(authority.check(exec('child', 'pwsh')), undefined, '子会话按开工时的主人执行')
  assert.deepEqual(authority.knobs({ session: { id: 'child' } }), {
    sandbox: 'workspace-write',
    approval: 'never',
  }, '子会话没人可问，不能停在审批上')
  assert.deepEqual(authority.knobs({ session: { id: 'host' } }), {
    sandbox: 'workspace-write',
    approval: 'ask',
  })
})

test('未登记就开跑的子会话不代表任何人；后台会话保持原样', () => {
  const { authority, exec, roots } = harness()
  roots.set('stray', 'host')
  assert.equal(authority.check({ ...exec('stray', 'pwsh'), agent: { session: { id: 'stray' } } }), DENY.silent)
  assert.equal(authority.check(exec('sys', 'pwsh')), undefined)
  assert.equal(authority.check(exec('sys', 'spawn_teammate')), DENY.system)
  assert.equal(authority.check(exec('dsh-own', 'pwsh')), undefined, '非 AuraBot 会话不管')
})

test('收紧：整台电脑改回工作区就停掉原来的后台作业和子级，当前这一步也不能再用旧沙箱', async () => {
  let running = 'danger-full-access'
  let drained = 0
  const h = harness({ computer: { mode: 'full', ask: true } }, {
    sandboxPolicy: { overrideOf: () => running },
  })
  h.dsh.subagents.listDescendants = async () => [{ id: 'kid' }]
  h.dsh.subagents.drainDescendants = async () => { drained++ }
  h.accept('host', OWNER)
  const cancels = []
  const host = { session: { id: 'host' }, cancel: (cause, options) => cancels.push([cause.kind, options]) }
  h.authority.knobs(host)
  assert.equal(h.authority.check(h.exec('host', 'pwsh')), undefined)
  h.set({ computer: { mode: 'workspace', ask: true } })
  assert.match(h.authority.check(h.exec('host', 'pwsh')), /刚收紧/, '这一步开始时还是完整权限')
  h.authority.revoke([host])
  await new Promise((r) => setTimeout(r, 0))
  assert.deepEqual(h.killed, [['job-1', 'host'], ['job-1', 'kid']], '以完整权限启动的作业不能继续跑')
  assert.deepEqual(h.interrupted, ['kid'])
  assert.equal(drained, 0, '会话还要接着用，不能关掉它开子级的能力')
  assert.deepEqual(cancels, [['user', { keepInbox: true }]], '已经过了检查的写入也要停下，排队的消息保留')
  running = 'workspace-write'
  assert.equal(h.authority.check(h.exec('host', 'pwsh')), undefined, '下一步按工作区运行')
  h.authority.revoke([host])
  await new Promise((r) => setTimeout(r, 0))
  assert.equal(h.killed.length, 2, '没有收紧就不停')
  const request = { agent: host, toolName: 'pwsh' }
  assert.equal(h.authority.approve(request, 'allowed-once'), 'allowed-once')
  h.set({ computer: { mode: 'workspace', ask: false } })
  assert.equal(h.authority.approve(request, 'allowed-once'), 'rejected')
})

test('沙箱：工作区档和执行者要求宿主的命令与文件执行器真的受限', () => {
  const loose = { sandboxMode: undefined }
  const h = harness({ computer: { mode: 'workspace', ask: true } }, { shell: loose })
  h.accept('host', OWNER)
  assert.equal(h.authority.check(h.exec('host', 'pwsh')), DENY.sandbox)
  assert.equal(h.authority.check(h.exec('host', 'web_search')), undefined)
  h.set({ computer: { mode: 'full', ask: true } })
  assert.equal(h.authority.check(h.exec('host', 'pwsh')), undefined, '整台电脑档本来就不限')
  const tight = harness({ computer: { mode: 'workspace', ask: true } },
    { shell: { sandboxMode: 'workspace-write' }, fs: { sandboxMode: 'workspace-write' } })
  tight.accept('host', OWNER)
  assert.equal(tight.authority.check(tight.exec('host', 'pwsh')), undefined)
  const fsLoose = harness({ computer: { mode: 'isolated', ask: true }, group: { ownerTools: 'owner' } },
    { shell: { sandboxMode: 'workspace-write' }, fs: loose })
  fsLoose.authority.register('task-a', { scene: 'worker', room: GROUP_ROOM, principals: [OWNER] })
  assert.equal(fsLoose.authority.check(fsLoose.exec('task-a', 'write')), DENY.sandbox)
})

test('定时和后台作业是整台宿主共用的：只能看、改本会话的', async () => {
  // Shapes as rc.4 returns them: a task carries its timing kind, a miss carries a code.
  const to = (sessionId) => ({ kind: 'session', sessionId })
  const tasks = {
    mine: { kind: 'rrule', id: 'mine', target: to('host'), involvedSessionIds: ['host'] },
    theirs: { kind: 'rrule', id: 'theirs', target: to('other-bot-host'), involvedSessionIds: ['other-bot-host'] },
    moved: { kind: 'once', id: 'moved', target: to('other-bot-host'), involvedSessionIds: ['host', 'other-bot-host'] },
    also: { kind: 'once', id: 'also', target: to('host'), involvedSessionIds: ['other-bot-host', 'host'] },
  }
  const owners = { 'job-1': 'host', 'job-x': undefined }
  let down = false
  const h = harness({ computer: { mode: 'workspace', ask: true } }, {
    schedule: {
      view: async ({ id }) => {
        if (down) throw new Error('schedule offline')
        return tasks[id] ?? { id, code: 'schedule_not_found' }
      },
      list: async ({ limit, offset }) => {
        const all = Object.values(tasks)
        return { items: all.slice(offset, offset + limit), shown: 0, total: all.length, limit, offset }
      },
    },
    jobs: {
      list: () => [],
      kill() {},
      get: (id) => (id in owners ? { id, owner: owners[id] } : (() => { throw new Error('no job') })()),
    },
  })
  h.accept('host', OWNER)
  const args = (name, a) => h.authority.checkArgs(h.exec('host', name, a))
  assert.equal(await args('schedule_view', { id: 'mine' }), undefined)
  assert.match(await args('schedule_view', { id: 'theirs' }), /本会话/)
  assert.match(await args('schedule_edit', { id: 'theirs', action: 'update', prompt: 'x' }), /本会话/,
    '只改正文也不行')
  assert.match(await args('schedule_edit', { id: 'mine', action: 'update', target: 'new_once' }), /当前会话/)
  assert.equal(await args('schedule_edit', { id: 'missing', action: 'delete' }), undefined, '不存在的交给工具报错')
  down = true
  assert.match(await args('schedule_view', { id: 'mine' }), /本会话/, '查不到归属就不放行')
  down = false
  assert.equal(await args('job_output', { job_id: 'job-1' }), undefined)
  assert.match(await args('job_kill', { job_id: 'job-x' }), /本会话/, '宿主上无主的作业也不碰')

  assert.match(await args('schedule_edit', { id: 'moved', action: 'update', prompt: '改正文' }), /本会话/,
    '被挪到别的会话后，曾经参与过也不能再改')
  const list = h.exec('host', 'schedule_list')
  // Listed entries carry their target as the host read it.
  const row = ({ id, target }) => ({ id, target })
  const whole = { items: Object.values(tasks).map(row), shown: 4, total: 4, limit: 20, offset: 0 }
  assert.equal(h.authority.trims(list, { isError: false, value: whole }), true)
  assert.deepEqual(await h.authority.trim(list, whole),
    { ...whole, items: [row(tasks.mine), row(tasks.also)], shown: 2, total: 2 }, '一页装得下就只报自己的数量')
  const first = { items: [row(tasks.theirs)], shown: 1, total: 4, limit: 1, offset: 1 }
  assert.deepEqual(await h.authority.trim(list, first), { ...first, items: [], shown: 0 },
    '分页时保留宿主的页码，后面的页才翻得到')
  assert.deepEqual(await h.authority.trim(h.exec('host', 'job_list'), [{ id: 'job-1' }, { id: 'job-x' }]),
    [{ id: 'job-1' }])
  assert.equal(h.authority.trims(h.exec('dsh-own', 'job_list'), { isError: false, value: [] }), false,
    '非 AuraBot 会话不管')
  assert.equal(h.authority.trims(list, { isError: true }), false)
})

test('重置后宿主还没归档的旧会话：什么都不能做', () => {
  const h = harness({}, {}, (key) => key === 'old-host')
  assert.equal(h.authority.check(h.exec('old-host', 'pwsh')), DENY.silent)
  assert.equal(h.authority.check(h.exec('dsh-own', 'pwsh')), undefined)
})

test('撤权：设置收紧后宿主会话不能再执行，后台作业被停，审批结果失效', async () => {
  const h = harness({ computer: { mode: 'full', ask: true } })
  h.accept('host', OWNER)
  const request = { agent: { session: { id: 'host' } }, toolName: 'pwsh' }
  assert.equal(h.authority.approve(request, 'allowed'), 'allowed')
  h.set({ computer: { mode: 'isolated', ask: true } })
  assert.equal(h.authority.check(h.exec('host', 'pwsh')), DENY.computer)
  assert.equal(h.authority.approve(request, 'allowed'), 'rejected', '审批期间被撤权也不能执行')
  h.authority.revoke([{ session: { id: 'host' } }])
  await new Promise((r) => setTimeout(r, 0))
  assert.deepEqual(h.killed, [['job-1', 'host']])
})

test('补报前按当下复核：群关了响应、等级降了就不发，改成直连的主人照样收到', () => {
  const groupTools = { ownerTools: 'owner' }
  const h = harness({ computer: { mode: 'isolated', ask: true }, group: groupTools })
  h.authority.register('task-g', { scene: 'worker', room: GROUP_ROOM, principals: [OWNER] })
  assert.equal(h.authority.mayReport('task-g'), true)
  assert.equal(h.authority.mayReceive(GROUP_ROOM, OWNER, 'host', 5), true)
  assert.equal(h.authority.mayReceive(GROUP_ROOM, OWNER, 'host', 1), false, '按开工时和现在较低的等级算')
  assert.equal(h.authority.mayReceive(GROUP_ROOM, GUEST, 'host', 5), false)
  assert.equal(h.authority.check(h.exec('task-g', 'pwsh')), undefined)
  h.set({ computer: { mode: 'isolated', ask: true }, group: { ...groupTools, disabledGroups: ['300'] } })
  assert.equal(h.authority.mayReport('task-g'), false, '群响应关了，结果不再发进群')
  assert.equal(h.authority.mayReceive(GROUP_ROOM, OWNER, 'host', 5), false)
  assert.equal(h.authority.check(h.exec('task-g', 'pwsh')), DENY.worker, '群关了，正在跑的执行者也停')
  h.authority.revoke([])
  assert.deepEqual(h.interrupted, ['task-g'])
  h.set({ computer: { mode: 'isolated', ask: true }, files: { enabled: false } })
  assert.equal(h.authority.mayReceive(GUEST_ROOM, GUEST, 'workspace', 3), false, '文件功能关了，旧产物不再外发')
  h.set({ computer: { mode: 'workspace', ask: true } })
  assert.equal(h.authority.mayReceive(OWNER_ROOM, OWNER, 'host', 5), true, '改成直连后主人仍收到自己的旧结果')
  assert.equal(h.authority.mayReceive(GUEST_ROOM, GUEST, 'host', 5), false)
})

test('执行者：只能由同一主体管理，撤权即中断，定时任务只能回到当前会话', async () => {
  const h = harness({ computer: { mode: 'isolated', ask: true }, group: { ownerTools: 'owner' } })
  h.authority.register('task-a', { scene: 'worker', room: GROUP_ROOM, principals: [OWNER] })
  h.names.set('task-a', 'task-a')
  h.accept('group', OWNER)
  assert.equal(await h.authority.checkArgs(h.exec('group', 'interrupt_agent', { agent: 'task-a' })), undefined)
  h.accept('group', GUEST)
  assert.match(await h.authority.checkArgs(h.exec('group', 'interrupt_agent', { agent: 'task-a' })), /自己发起/)
  assert.match(
    await h.authority.checkArgs(h.exec('host', 'schedule_create', { target: 'new' })),
    /当前会话/,
  )
  assert.equal(await h.authority.checkArgs(h.exec('host', 'schedule_create', {})), undefined)
  assert.equal(h.authority.check(h.exec('task-a', 'pwsh')), undefined)
  h.set({ computer: { mode: 'off', ask: true }, group: { ownerTools: 'owner' } })
  assert.equal(h.authority.check(h.exec('task-a', 'pwsh')), DENY.worker)
  h.authority.revoke([])
  assert.deepEqual(h.interrupted, ['task-a'])
})

test('执行者：群友参与后只能读写自己目录里的普通文件，重启后照样收紧', async () => {
  const { mkdtempSync, rmSync, writeFileSync, mkdirSync, realpathSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'aurabot-scoped-')))
  const cwd = join(dir, 'work')
  mkdirSync(join(cwd, 'sub'), { recursive: true })
  writeFileSync(join(cwd, '文案.txt'), '原稿')
  try {
    const h = harness({ computer: { mode: 'isolated', ask: true }, group: { ownerTools: 'owner' } })
    h.authority.register('task-a', { scene: 'worker', room: GROUP_ROOM, principals: [OWNER], cwd })
    const check = (name, args) => h.authority.check(h.exec('task-a', name, args))
    assert.equal(check('pwsh'), undefined)
    assert.equal(h.authority.confine('group'), false, '只有执行者能这样收紧')
    assert.equal(h.authority.confine('task-a'), true)
    assert.deepEqual(h.killed, [['job-1', 'task-a']], '之前开的后台作业一并停掉')
    for (const name of ['pwsh', 'bash', 'web_fetch', 'glob', 'apply_patch', 'job_list'])
      assert.equal(check(name, { path: '文案.txt' }), DENY.scoped, name)
    assert.equal(check('read', { file_path: join(cwd, '文案.txt') }), undefined)
    assert.equal(check('edit', { path: join(cwd, '文案.txt') }), undefined)
    assert.equal(check('edit', { path: '文案.txt' }), DENY.scoped, '只给文件名时 DSH 按会话当前目录解析，不认')
    const remote = { ...h.exec('task-a', 'read', { file_path: join(cwd, '文案.txt') }), host: { id: 'ssh-box' } }
    assert.equal(h.authority.check(remote), DENY.scoped, '转到其他执行主机的调用打开的是那台机器的文件')
    assert.equal(check('write', { file_path: join(cwd, '新稿.txt') }), undefined, '可以新建')
    assert.equal(check('edit', { file_path: join(cwd, '新稿.txt') }), DENY.scoped, '不存在的文件只能新建')
    for (const path of ['../文案.txt', join(cwd, 'sub', 'x.txt'), join(cwd, 'sub'), '文案.txt:流', 'con.txt',
      join(dir, '文案.txt'), '文案.txt.'])
      assert.equal(check('read', { file_path: path }), DENY.scoped, path)
    assert.equal(check('read', { file_path: '文案.txt', path: '新稿.txt' }), DENY.scoped, '两个路径参数不一致')

    let stubborn = true
    const kills = []
    const s = harness({ computer: { mode: 'isolated', ask: true } }, {
      jobs: { list: (sid) => [{ id: 'j1', owner: sid }, { id: 'j2', owner: sid }],
        kill: (id) => { kills.push(id); if (id === 'j1' && stubborn) throw new Error('busy') } },
    })
    s.authority.register('task-c', { scene: 'worker', room: GROUP_ROOM, principals: [OWNER], cwd })
    assert.equal(s.authority.confine('task-c'), false, '有作业停不下来时这次改动不送达')
    assert.deepEqual(kills, ['j1', 'j2'], '一个停不下来不影响其他作业')
    assert.equal(s.authority.check(s.exec('task-c', 'pwsh')), DENY.scoped, '收紧照样生效')
    stubborn = false
    assert.equal(s.authority.confine('task-c'), true, '下次改动会再停一次')

    const file = join(dir, 'children.json')
    const make = () => createAuthority({
      dsh: {}, getConfig: () => config({ computer: { mode: 'isolated', ask: true } }), turnState: new Map(),
      chatOfSession: () => '', levelOf: () => '', rankOf: () => 5, log: { warn() {} }, file,
    })
    const before = make()
    before.register('task-b', { scene: 'worker', room: GROUP_ROOM, principals: [OWNER], cwd })
    before.confine('task-b')
    const after = make()
    assert.equal(after.check({ name: 'pwsh', arguments: {}, agent: { session: { id: 'task-b' } } }), DENY.scoped)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('人格和预设：不再强制委派，主人私聊按实际工具行事', () => {
  const cfg = config({ ownerName: '主人' })
  const text = rulesText('private', cfg)
  assert.doesNotMatch(text, /aura-tool-task\b|委派|随即结束本轮/)
  assert.match(text, /aura-tool-start_task/)
  const yml = readFileSync(new URL('../../cordis.patch.yml', import.meta.url), 'utf8')
  const presets = yml.split('    - id: preset-aurabot-')
  const owner = presets.find((p) => p.split(/\r?\n/)[0] === 'owner')
  assert.ok(owner, '缺主人宿主预设')
  assert.match(owner, /- id: tool-schedule/)
  for (const name of ['private-long', 'group-owner', 'social']) {
    const preset = presets.find((p) => p.split(/\r?\n/)[0] === name)
    assert.ok(preset, name)
    assert.doesNotMatch(preset, /- id: tool-(bash|pwsh|fs|web|jobs|schedule)/)
  }
})

test('重启后：子会话仍按原请求者执行，未完成的后台命令告知结果未知', async () => {
  const { mkdtempSync, rmSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { createBackgroundLedger } = await import('../../packages/modules/chat/session/background.ts')
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-restart-'))
  try {
    const cfg = config({ computer: { mode: 'isolated', ask: true }, group: { ownerTools: 'owner' } })
    const make = () => createAuthority({
      dsh: {}, getConfig: () => cfg, turnState: new Map(), chatOfSession: () => '',
      levelOf: () => '', rankOf: () => 5, log: { warn() {} }, file: join(dir, 'children.json'),
    })
    make().register('task-a', { scene: 'worker', room: GROUP_ROOM, principals: [OWNER] })
    assert.deepEqual(make().principals('task-a'), [OWNER])

    let listener
    const dsh = { jobs: { events: { subscribe: (_filter, fn) => { listener = fn; return () => {} } } } }
    const rooms = { host: OWNER_ROOM, sys: 'system:diary' }
    const ledger = () => createBackgroundLedger({
      dsh, file: join(dir, 'jobs.json'), chatOfSession: (id) => rooms[id] || '', log: { warn() {} },
    })
    ledger().watch()
    const job = (id, owner, label = id) => ({ id, owner, label })
    listener({ type: 'registered', job: job('j1', 'host', '编译') })
    listener({ type: 'registered', job: job('j2', 'host') })
    listener({ type: 'registered', job: job('j3', 'sys') })
    listener({ type: 'settled', cause: 'exited', job: job('j2', 'host') })
    listener({ type: 'settled', cause: 'teardown', job: job('j1', 'host') })
    const tick = () => new Promise((r) => setTimeout(r, 0))
    const failed = []
    ledger().reportLeftover((room) => (failed.push(room), null))
    await tick()
    assert.deepEqual(failed, [OWNER_ROOM], 'sendText 发不出也进不了队列时给 null')
    const told = []
    ledger().reportLeftover((room, text) => told.push([room, text]))
    await tick()
    assert.equal(told.length, 1, '没发出去的下次还会告知')
    assert.equal(told[0][0], OWNER_ROOM)
    assert.match(told[0][1], /编译.*结果未知.*没有自动重跑/)
    const again = []
    ledger().reportLeftover((room, text) => again.push(room))
    await tick()
    assert.deepEqual(again, [], '只告知一次')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('执行者：每次运行都有时限；原对话已关闭时结果直接发到聊天；旧任务的结果照常交付', async () => {
  const { mkdtempSync, rmSync, writeFileSync, mkdirSync, existsSync } = await import('node:fs')
  const { tmpdir } = await import('node:os')
  const { join } = await import('node:path')
  const { createHash } = await import('node:crypto')
  const dir = mkdtempSync(join(tmpdir(), 'aurabot-workers-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = dir
  try {
    const { dataDir } = await import('../../src/core/store/index.ts')
    const { createWorkers } = await import('../../packages/modules/chat/subagent/worker.ts')
    const sent = []
    const halted = []
    const live = new Set(['group-session'])
    const reg = new Map([['task-1', { scene: 'worker', room: GROUP_ROOM, principals: [OWNER] }]])
    let reportable = true
    const authority = {
      where: (id) => reg.get(id) ?? null,
      isChild: (id) => reg.has(id),
      halt: (id) => halted.push(id),
      mayReport: () => reportable,
      mayReceive: (_room, user, scope) => user !== 'banned' && scope !== 'gone',
    }
    let deliverable = true
    const interrupted = []
    const workers = createWorkers({
      dsh: { agents: { get: (id) => (live.has(id) ? {} : undefined) },
        subagents: { interrupt: (id) => interrupted.push(id) } },
      getConfig: () => ({ delegatedTaskMinutes: 1 }),
      botOf: () => ({ selfId: 'bot-1' }),
      authority,
      notify: async (room, text) => (deliverable ? (sent.push([room, text]), { messageId: 1 }) : null),
      log: { info() {}, warn() {} },
    })
    workers.onStart({ id: 'task-1', parentSessionId: 'group-session' })
    workers.onStart({ id: 'stranger', parentSessionId: 'x' })
    const done = { id: 'task-1', parentSessionId: 'group-session', stopReason: 'completed',
      lastAssistantMessage: [{ type: 'text', text: '已经整理好了' }] }
    workers.onEnd(done)
    await new Promise((r) => setTimeout(r, 0))
    assert.deepEqual(sent, [], '父会话在线时 DSH 自己会送达')
    live.delete('group-session')
    reportable = false
    workers.onEnd(done)
    await new Promise((r) => setTimeout(r, 0))
    assert.deepEqual(sent, [], '发起人已被撤权，结果不再发回群里')
    reportable = true
    workers.onEnd(done)
    await new Promise((r) => setTimeout(r, 0))
    assert.equal(sent.length, 1)
    assert.equal(sent[0][0], GROUP_ROOM)
    assert.match(sent[0][1], /task-1.*完成了[\s\S]*已经整理好了/)
    workers.dispose()

    const key = createHash('sha256').update(JSON.stringify(['qq', BOT])).digest('hex')
    const tasks = dataDir('modules-data', 'chat', 'tasks')
    mkdirSync(tasks, { recursive: true })
    const rows = [
      { id: 'a1', room: OWNER_ROOM, user: OWNER, state: 'completed', notice: 'pending', evidence: '报表已生成' },
      { id: 'a2', room: OWNER_ROOM, user: OWNER, state: 'running', notice: 'none', child: 'c2' },
      { id: 'a3', room: OWNER_ROOM, user: OWNER, state: 'completed', notice: 'done', evidence: '早就说过了' },
      { id: 'a4', room: GROUP_ROOM, user: 'banned', state: 'completed', notice: 'pending', evidence: '不该再发' },
      { id: 'a5', room: OWNER_ROOM, user: OWNER, login: 'old-bot', state: 'completed', notice: 'pending', evidence: '换号前的' },
      { id: 'a6', room: GROUP_ROOM, user: 'm', scope: 'gone', state: 'running', notice: 'none', child: 'c6' },
    ]
    const file = join(tasks, key + '.json')
    writeFileSync(file, JSON.stringify(rows))
    const settle = () => new Promise((r) => setTimeout(r, 10))
    deliverable = false
    workers.retireLegacy({ platform: 'qq', botId: BOT })
    await settle()
    assert.ok(existsSync(file) && !existsSync(file + '.retired'), '一条都没发出去时留到下次启动')
    const { readFileSync } = await import('node:fs')
    const left = JSON.parse(readFileSync(file, 'utf8'))
    assert.deepEqual(left.map((t) => [t.id, t.state]), [['a1', 'completed'], ['a2', 'interrupted']])
    deliverable = true
    sent.length = 0
    workers.retireLegacy({ platform: 'qq', botId: BOT })
    await settle()
    assert.deepEqual(interrupted, ['c2', 'c6'], '运行中的都要停，不管还能不能告知；停过的不再重复')
    assert.ok(existsSync(file + '.retired'))
    const texts = sent.map(([, text]) => text).join('\n')
    assert.match(texts, /a1 已完成：\n报表已生成/, '完成待告知的结果照常交付')
    assert.match(texts, /a2 没有完成：\n升级时已停止，执行结果未知/)
    assert.doesNotMatch(texts, /早就说过了|不该再发|换号前的|a6/)
  } finally {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
    rmSync(dir, { recursive: true, force: true })
  }
})
