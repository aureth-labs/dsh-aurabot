import { test } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { readdirSync } from 'node:fs'
import { normalize } from '../../src/core/config/index.ts'
import { tempV2Dir } from '../helpers/v2-data.js'
import { createTurnEvents } from '../../packages/modules/chat/turn/events.ts'
import { createImageReader } from '../../packages/modules/chat/media/images.ts'
import { createQuoteResolver } from '../../packages/modules/chat/format/quote.ts'
import { assetStore } from '../../packages/modules/chat/media/assets.ts'

const dm = 'private:10001#qq/adapter-onebot'
const group = 'group:777#qq/adapter-onebot'
const other = 'group:778#qq/adapter-onebot'
const owner = { rank:5, user:'10001', room:dm, sid:'dm' }
const friend = { rank:1, user:'10002', room:group, sid:'g' }
const hour = 3600000
const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRfcAAAAASUVORK5CYII='
const logger = { warn() {}, debug() {} }
function fixture(t) {
  const root = tempV2Dir(join(tmpdir(), 'aura-assets-'))
  const cfg = normalize({ enabled:true, workspaceDir:join(root,'work'),
    owners:[{platform:'qq',userId:'10001'}], group:{ownerTools:'owner'},
    inboundAccess: { privateUsers:[{platform:'qq',id:'10001'}], groups:['777','778'].map(id=>({platform:'qq',id})) } })
  let now = Date.now()
  const bot = { platform:'qq', id:'adapter-onebot', status:'online', selfId:'88',
    getGuildList:async()=>[{id:'777',name:'卡拉比丘群'},{id:'778',name:'卡拉比丘群2'}] }
  const deps = { botOf:()=>bot, getConfig:()=>cfg, now:()=>now }
  return {cfg,bot,deps,root,advance:ms=>{now+=ms}}
}

test('#555 无发言人的后台消息不沿用上轮权限',()=>{
  for (const uid of [owner.user,friend.user]) {
    const st={senders:new Set([uid]),toolRound:Symbol(),messageId:'before',authoritySenders:[uid]}
    let refreshed=false
    const {onSessionEvent}=createTurnEvents({isDisposed:()=>false,sessionToChat:new Map([['g',group]]),
      store:{sessionPersona:new Map(),pnow:()=>''},turnState:new Map([['g',st]]),turnGuard:{},
      refreshQueuedTools:()=>{refreshed=true}})
    onSessionEvent({id:'g'},{type:'user/message',data:{source:{kind:'timer'},content:[]}})
    assert.ok(refreshed)
    assert.equal(st.senders.size,0)
    assert.equal(st.toolRound,undefined)
    assert.equal(st.messageId,'')
  }
  // The same turn also took a chat message: its speaker and source stay.
  const st={senders:new Set([friend.user]),toolRound:Symbol(),messageId:'m1',taskSourceId:'m0',accepted:new Set()}
  const {onSessionEvent}=createTurnEvents({isDisposed:()=>false,sessionToChat:new Map([['g',group]]),
    store:{sessionPersona:new Map(),pnow:()=>''},turnState:new Map([['g',st]]),turnGuard:{},
    principalsOfSource:(_,source)=>source?.principals||[],refreshQueuedTools:()=>{}})
  onSessionEvent({id:'g'},{type:'user/message',data:{source:{kind:'aurabot',principals:[friend.user]},content:[]}})
  onSessionEvent({id:'g'},{type:'user/message',data:{source:{kind:'timer'},content:[]}})
  assert.equal(st.messageId,'m1')
  assert.equal(st.taskSourceId,'m0','图片气泡前的文字原话也留着')
  assert.deepEqual([...st.senders],[friend.user])
  // A re-prompt of our own speaks for nobody and does not count as chat input.
  const repair={senders:new Set([friend.user]),toolRound:Symbol(),messageId:'m1',accepted:new Set()}
  const second=createTurnEvents({isDisposed:()=>false,sessionToChat:new Map([['g',group]]),
    store:{sessionPersona:new Map(),pnow:()=>''},turnState:new Map([['g',repair]]),turnGuard:{},
    principalsOfSource:(_,source)=>source?.principals||[],refreshQueuedTools:()=>{}})
  second.onSessionEvent({id:'g'},{type:'user/message',data:{source:{kind:'aurabot'},content:[]}})
  second.onSessionEvent({id:'g'},{type:'user/message',data:{source:{kind:'timer'},content:[]}})
  assert.equal(repair.messageId,'')
  assert.equal(repair.senders.size,0)
})

test('#331 图片未回复，跨 7 小时和重启后离线读取，跨群拒绝、撤回与过期清理、哈希去重', async t=>{
  const s=fixture(t)
  const path=join(s.root,'cache')
  const open=()=>assetStore(path,s.deps.getConfig,s.deps.botOf,logger,s.deps.now)
  let cache=open()
  t.after(()=>cache.dispose())
  const add=(chatId,mid)=>cache.remember({chatId,messageId:mid,userId:friend.user,media:[{type:'image',attrs:{url:'base64://'+png}}]})
  for(let n=1;n<=12;n++)add(group,String(n))
  add(other,'1')
  await t.waitFor(()=>assert.equal(cache.pending(),0))
  const first=cache.list(group,'1')[0]
  assert.equal(cache.list(group).length,12)
  assert.equal(readdirSync(path).filter(f=>f.length===64).length,1)
  cache.dispose()
  s.advance(7*hour)
  cache=open()
  assert.deepEqual((await cache.read(group,first.id)).bytes,Buffer.from(png,'base64'))
  assert.equal(await cache.read(other,first.id),undefined)
  const account = { assets:cache, quotes:new Map() }
  const opts = { currentMedia:()=>account, bot:s.deps.botOf, getConfig:s.deps.getConfig,
    recentMediaOf:()=>[], log:logger, selfId:()=>s.bot.selfId, historyVisible:()=>true }
  const quote = createQuoteResolver({...opts,...createImageReader(opts)})
  const q = await quote.info('1',{chatId:group,channelId:'777'})
  assert.equal(q?.uid,friend.user)
  assert.equal((await quote.images(q))[0]?.data,png)
  cache.discard(group,new Set(['1']))
  assert.deepEqual(await quote.images(q),[])
  assert.equal(await cache.read(group,first.id),undefined)
  assert.ok(await cache.read(other,cache.list(other)[0].id))
  s.advance(5*hour)
  assert.equal(cache.list(other).length,0)
  cache.cleanup()
  assert.equal(readdirSync(path).filter(f=>f.length===64).length,0)
})
