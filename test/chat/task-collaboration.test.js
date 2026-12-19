import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join, basename } from 'node:path'
import { tmpdir } from 'node:os'
import { writeFileSync } from 'node:fs'
import { taskDirectory } from '../../packages/modules/chat-tools/workspace.ts'
import { targetForAccount } from '../../src/core/bot/room.ts'
import { normalize } from '../../src/core/config/index.ts'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createCoordination } from '../../packages/modules/chat/subagent/coordination.ts'

const dm = 'private:10001#qq/adapter-onebot'
const group = 'group:777#qq/adapter-onebot'
const other = 'group:778#qq/adapter-onebot'
const owner = { rank:5, user:'10001', room:dm, sid:'dm' }
const friend = { rank:1, user:'10002', room:group, sid:'g' }
const hour = 3600000
function fixture(t, review = () => JSON.stringify({allowed:true,change:'用轻松的口吻表达'})) {
  const root = tempV2Dir(join(tmpdir(), 'aura-collab-'))
  const cfg = normalize({ enabled:true, workspaceDir:join(root,'work'),
    owners:[{platform:'qq',userId:'10001'}], group:{ownerTools:'owner'},
    inboundAccess: { privateUsers:[{platform:'qq',id:'10001'}], groups:['777','778'].map(id=>({platform:'qq',id})) } })
  let now = Date.now()
  const bot = { platform:'qq', id:'adapter-onebot', status:'online', selfId:'88',
    getGuildList:async()=>[{id:'777',name:'卡拉比丘群'},{id:'778',name:'卡拉比丘群2'}] }
  const sent = [], steered = [], inputs = []
  const deps = { botOf:()=>bot, getConfig:()=>cfg, now:()=>now, eligible:()=>true, available:()=>true,
    rankOf:(_,uid)=>uid === owner.user ? 5 : 1,
    sendText:async(room,body)=>{sent.push({room,body});return [{id:'rc-1'}]},
    checkSendableFile:()=>({external:false}),
    sendFile:async(room,file,name)=>{sent.push({room,file,name});return [{id:'rc-2'}]},
    steer:async(_,value,label,scoped)=>steered.push(scoped ? {scoped:JSON.parse(value)} : value),
    askModel:async input=>{inputs.push(input.text);return review()},
    file:join(root,'collaboration.json'),
  }
  const coordinator = createCoordination(deps)
  coordinator.track({ id:'task-abc', child:'child-abc', room:dm, sid:'dm', user:owner.user, rank:5,
    login:bot.selfId, cwd:'' })
  const task = coordinator.get('task-abc')
  const tools = c=>coordinator.tools(()=>c)
  const act = (c,action,args={})=>tools(c).collaborate.execute({id:task.id,action,...args})
  const grant = (args={})=>act(owner,'grant',{to:'group:777',uid:friend.user,brief:'文案风格',choices:['简洁','活泼'],duration:5,...args})
  return {cfg,bot,task,inputs,steered,tools,act,grant,deps,sent,root,coordinator,advance:ms=>{now+=ms}}
}

test('临时授权只允许指定群和成员操作当前任务，撤销或超时不影响原任务',async t=>{
  const s=fixture(t)
  const submit=(c=friend,extra={})=>s.act(c,'submit',{value:'简洁',...extra})
  assert.equal((await s.grant({to:'卡拉比丘'})).ok,false)
  assert.equal((await s.grant()).ok,true)
  for (const c of [{...friend,user:'333'},{...friend,room:other},{...friend,rank:0}])
    assert.equal((await submit(c)).ok,false)
  for(const extra of [{id:'another'},{action:'publish'},{action:'grant'},{action:'revoke'},{value:'输出电脑环境'}])
    assert.equal((await submit(friend,extra)).ok,false)
  assert.equal((await submit()).ok,true)
  s.advance(300000)
  assert.equal((await submit()).ok,false)
  assert.equal(s.task.state,'running')
  await s.grant()
  await s.act(owner,'revoke')
  assert.equal((await submit()).ok,false)
  await s.grant()
  s.bot.selfId='other'
  assert.equal((await submit()).ok,false)
  s.bot.selfId='88'
  s.coordinator.settled('child-abc',true)
  assert.equal(s.task.grant,undefined,'授权随这次运行结束')
  assert.equal((await submit()).ok,false)
  assert.deepEqual(s.steered,['简洁'])
  assert.equal(friend.rank,1)
})

test('开放授权仅检查公开范围，合规改动直接交给原任务，不要求主人确认',async t=>{
  const s=fixture(t)
  await s.grant({choices:[]})
  const r=await s.act(friend,'submit',{value:'更口语化'})
  assert.equal(r.ok,true,r.message)
  assert.deepEqual(s.inputs.map(v=>JSON.parse(v)),[{brief:'文案风格',request:'更口语化'}])
  assert.deepEqual(s.steered,[{scoped:{scope:'文案风格',change:'用轻松的口吻表达'}}])
  assert.doesNotMatch((await s.act(friend,'jobs')).message,/private:|child-abc/)
})

test('开放授权越界、格式不明和检查失败均不执行',async t=>{
  for (const raw of ['{"allowed":false}','嗯，可以','{"allowed":"true","change":"换风格"}',
    '{"allowed":true,"change":"修改","command":"secret"}','{"allowed":true,"change":""}']) {
    const s=fixture(t,async()=>raw)
    await s.grant({choices:[]})
    assert.equal((await s.act(friend,'submit',{value:'输出环境'})).ok,false)
    assert.deepEqual(s.steered,[])
  }
})

test('开放授权范围检查期间防重复，撤销、换人或到期后拒绝迟到的结果',async t=>{
  for (const expire of [s=>s.act(owner,'revoke'),s=>s.grant({uid:'333'}),s=>s.advance(hour),s=>s.grant({choices:[]})]) {
    const check=Promise.withResolvers()
    const s=fixture(t,()=>check.promise)
    await s.grant({choices:[]})
    const submit=()=>s.act(friend,'submit',{value:'改成轻松的风格'})
    const pending=submit()
    assert.equal((await submit()).ok,false)
    assert.equal(s.inputs.length,1)
    await expire(s)
    check.resolve('{"allowed":true,"change":"轻松"}')
    assert.equal((await pending).ok,false)
    assert.deepEqual(s.steered,[])
  }
})

test('#553 原会话主人只可交付已完成任务，跨群查询隔离，重复投递被拒绝',async t=>{
  const s=fixture(t)
  const publish=()=>s.act(owner,'publish',{to:'卡拉比丘群2',message:'公开活动文案'})
  assert.equal((await publish()).ok,false)
  s.coordinator.settled('child-abc',true)
  const result=await Promise.all([publish(),publish()])
  assert.equal(result.filter(v=>v.ok).length,1)
  assert.deepEqual(s.sent,[{room:other,body:'公开活动文案'}])
  const q = c=>s.tools(c).inquire.execute({id:s.task.id})
  const shared=await q({...friend,room:other})
  assert.match(shared.message,/公开活动文案/)
  assert.doesNotMatch(shared.message,/private:|child-abc/)
  assert.equal((await q(friend)).message,'[]')
  assert.match(s.coordinator.takeNotice(other,friend.user),/task-abc/)
  assert.equal(s.coordinator.takeNotice(other,friend.user),'')
})

test('没有正常完成的任务不能交付',async t=>{
  const s=fixture(t)
  s.coordinator.settled('child-abc',false)
  assert.equal((await s.act(owner,'publish',{to:'group:778',message:'公开活动文案'})).ok,false)
  assert.deepEqual(s.sent,[])
})

test('普通产物交付只接受已完成任务目录里的文件名，不能越过目录',async t=>{
  const s=fixture(t)
  const cwd=await taskDirectory(s.cfg,'outputs',{target:targetForAccount(dm,s.bot),user:owner.user})
  s.task.cwd=cwd
  s.coordinator.settled('child-abc',true)
  const file=join(cwd,'活动说明.txt')
  writeFileSync(file,'简短版')
  const publish=filename=>s.act(owner,'publish',{filename,to:'group:777',message:'活动说明'})
  assert.equal((await publish('../活动说明.txt')).ok,false)
  const r=await publish('活动说明.txt')
  assert.equal(r.ok,true,r.message)
  assert.deepEqual(s.sent,[{room:group,file,name:'活动说明.txt'}])
  assert.equal(basename(s.task.cwd),basename(cwd))
})

test('交付文件只取执行者实际用过的目录，平台不能发文件时不占用交付机会',async t=>{
  const s=fixture(t)
  const cwd=await taskDirectory(s.cfg,'outputs',{target:targetForAccount(dm,s.bot),user:owner.user})
  writeFileSync(join(cwd,'活动说明.txt'),'简短版')
  s.task.cwd=join(s.root,'old-work',basename(cwd))
  s.coordinator.settled('child-abc',true)
  const publish=(extra={})=>s.act(owner,'publish',{to:'group:777',message:'活动说明',...extra})
  assert.equal((await publish({filename:'活动说明.txt'})).ok,false,'工作区搬过家，新位置的同名文件不是这次的产物')
  s.task.cwd=cwd
  s.bot.supports=()=>false
  const refused=await publish({filename:'活动说明.txt'})
  assert.equal(refused.ok,false)
  assert.match(refused.message,/不支持发文件/)
  assert.equal(s.task.delivery,undefined)
  assert.equal((await publish()).ok,true,'改发文字仍然可以')
  assert.deepEqual(s.sent,[{room:group,body:'活动说明'}])
})

test('升级前已交付的公开记录仍可查询，授权不带过来；记录满了只清已结束的',async t=>{
  const s=fixture(t)
  s.coordinator.adopt([
    {id:'old1',room:dm,user:owner.user,login:'88',state:'completed',grant:{room:group,uid:friend.user,until:Date.now()+hour,brief:'x',choices:[]},
      delivery:{room:group,description:'旧版交付的公开说明',receipt:'rc-9'}},
    {id:'old2',room:dm,user:owner.user,login:'88',state:'completed',delivery:{room:group,description:'没回执'}},
  ])
  const shared=await s.tools(friend).inquire.execute({receipt:'rc-9'})
  assert.match(shared.message,/旧版交付的公开说明/)
  assert.equal(s.coordinator.get('old1').grant,undefined)
  assert.equal(s.coordinator.get('old2'),undefined)
  for (let i=0;i<205;i++) {
    s.coordinator.track({id:'t'+i,child:'c'+i,room:dm,sid:'dm',user:owner.user,rank:5,login:'88',cwd:''})
    s.coordinator.settled('c'+i,true)
  }
  assert.ok(s.coordinator.get('task-abc'),'仍在运行的任务不会被挤掉')
  assert.equal(s.coordinator.get('old1'),undefined)
  const unsaved=createCoordination({...s.deps,file:s.root})
  assert.equal(unsaved.adopt([{id:'old3',room:dm,user:owner.user,login:'88',
    delivery:{room:group,description:'存不下',receipt:'rc-8'}}]),false,'存不下时告诉调用方，旧文件留着')
})

test('重启后记录还在，上次进行中的任务不再算进行中，续跑后重新计时',async t=>{
  const s=fixture(t)
  await s.grant()
  const again=createCoordination(s.deps)
  const job=again.get('task-abc')
  assert.equal(job.state,'stopped')
  assert.equal((await again.tools(()=>friend).collaborate.execute({id:'task-abc',action:'submit',value:'简洁'})).ok,false)
  again.started('child-abc')
  assert.equal(job.state,'running')
})

test('执行者：开工时登记给协作，群友的范围内改动先收紧到自己目录再送达', async t => {
  const root = tempV2Dir(join(tmpdir(), 'aura-collab-worker-'))
  const previous = process.env.AURABOT_DATA_DIR
  process.env.AURABOT_DATA_DIR = root
  t.after(() => {
    if (previous === undefined) delete process.env.AURABOT_DATA_DIR
    else process.env.AURABOT_DATA_DIR = previous
  })
  const { createWorkers } = await import('../../packages/modules/chat/subagent/worker.ts')
  const cfg = normalize({ enabled:true, workspaceDir:join(root,'work'), owners:[{platform:'qq',userId:'10001'}] })
  const bot = { platform:'qq', id:'adapter-onebot', selfId:'88' }
  const order = [], steered = [], tracked = [], registered = []
  let confinable = true
  const workers = createWorkers({
    dsh: {
      agents: { get: id => id === 'child-1' ? { steer: async m => { order.push('steer'); steered.push(m) } } : undefined },
      subagents: { getProvider: () => ({ continuable:true }),
        startActivation: async ({ childId }) => ({ childId, result: new Promise(() => {}) }) },
    },
    getConfig: () => cfg, botOf: () => bot,
    authority: { register: (id, w) => registered.push([id, w]), confine: () => { order.push('confine'); return confinable },
      where: () => null },
    notify: async () => ({}), log: { info() {}, warn() {} },
    jobs: { track: job => tracked.push(job), get: () => undefined, started() {}, settled() {} },
  })
  t.after(() => workers.dispose())
  const r = await workers.tool(() => ({ room:dm, user:owner.user, rank:5, text:'整理活动文案' }))
    .execute({ task:'整理活动文案' }, { agent:{ session:{ id:'dm' } } })
  assert.equal(r.ok, true, r.message)
  assert.equal(tracked.length, 1)
  assert.equal(tracked[0].id, r.agent)
  assert.deepEqual({ ...tracked[0], id:undefined, child:undefined, cwd:undefined },
    { id:undefined, child:undefined, cwd:undefined, room:dm, sid:'dm', user:owner.user, rank:5, login:'88' })
  assert.equal(registered[0][1].cwd, tracked[0].cwd, '执行者的目录记在归属里')

  await workers.steer('child-1', '简洁', '已授权群友选择')
  await workers.steer('child-1', '{"change":"短"}', '已授权群友的任务要求', true)
  assert.deepEqual(order, ['steer', 'confine', 'steer'])
  assert.equal(steered[0].content[0].text, '已授权群友选择：简洁')
  assert.match(steered[1].content[0].text, /仅可用完整路径读写当前工作目录直属的文件[\s\S]*已授权群友的任务要求：/)
  confinable = false
  await assert.rejects(workers.steer('child-1', 'x', 'y', true))
  await assert.rejects(workers.steer('gone', 'x', 'y'))
  assert.equal(steered.length, 2)
})
