// QQ 主人命令：解析、闭嘴/恢复、群插话模式、开关。
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

let parseCommand
let runCommand
let createMutes
let normalize

before(async () => {
  process.env.AURABOT_DATA_DIR = mkdtempSync(join(tmpdir(), 'aurabot-cmd-'))
  ;({ parseCommand, runCommand, createMutes } = await import('../src/chat/commands.js'))
  ;({ normalize } = await import('../src/core/config.js'))
})

test('解析：英文、中文别名、全角斜杠、中文命令不加空格', () => {
  assert.deepEqual(parseCommand('/silent 30'), { name: 'silent', arg: '30' })
  assert.deepEqual(parseCommand('／闭嘴'), { name: 'silent', arg: '' })
  assert.deepEqual(parseCommand('/记住我不吃香菜'), { name: 'remember', arg: '我不吃香菜' })
  assert.deepEqual(parseCommand('/ACTIVE'), { name: 'active', arg: '' })
  assert.equal(parseCommand('/不存在的命令'), null)
  assert.equal(parseCommand('在吗'), null)
})

function deps() {
  let cfg = normalize({ enabled: true, ownerQQ: '10000001', allow: { groups: ['555'] } })
  const calls = []
  return {
    calls,
    cfg: () => cfg,
    d: {
      getConfig: () => cfg,
      setConfig: (next) => { cfg = normalize(next) },
      mutes: createMutes(),
      hub: { joinTopic: (g) => calls.push(['join', g]), leaveTopic: (g) => calls.push(['leave', g]), resetChat: (c) => calls.push(['reset', c]), stats: () => ({ received: 3, sent: 2 }) },
      mood: { label: () => '开心' },
      memory: { add: (x) => { calls.push(['remember', x.text]); return { ok: true, id: 'm1' } } },
      qzone: null,
    },
  }
}
const grp = { kind: 'group', chatId: 'group:555', groupId: '555', userId: '10000001' }
const priv = { kind: 'private', chatId: 'private:10000001', userId: '10000001' }

test('/silent 和 /active：按聊天闭嘴，带分钟数会自己解除', async () => {
  const { d, calls } = deps()
  assert.match(await runCommand(parseCommand('/silent'), grp, d), /不说话/)
  assert.equal(d.mutes.muted('group:555'), true)
  assert.equal(d.mutes.muted('private:10000001'), false, '只影响这个群')
  await runCommand(parseCommand('/active'), grp, d)
  assert.equal(d.mutes.muted('group:555'), false)
  assert.deepEqual(calls.map((c) => c[0]), ['leave', 'join'])

  await runCommand(parseCommand('/闭嘴 10'), priv, d)
  assert.equal(d.mutes.muted('private:10000001'), true)
  assert.equal(d.mutes.muted('private:10000001', Date.now() + 11 * 60_000), false, '10 分钟后自动解除')
})

test('/quiet /chatty /normal 改这个群的插话频率', async () => {
  const { d, cfg } = deps()
  await runCommand(parseCommand('/quiet'), grp, d)
  assert.equal(cfg().group.overrides['555'].interjectChance, 0)
  await runCommand(parseCommand('/chatty'), grp, d)
  assert.equal(cfg().group.overrides['555'].interjectChance, 0.4)
  await runCommand(parseCommand('/normal'), grp, d)
  assert.equal(cfg().group.overrides['555'], undefined)
  assert.match(await runCommand(parseCommand('/quiet'), priv, d), /要在群里用/)
})

test('/off /on /status /remember /reset /help', async () => {
  const { d, cfg, calls } = deps()
  await runCommand(parseCommand('/off'), priv, d)
  assert.equal(cfg().enabled, false)
  await runCommand(parseCommand('/开机'), priv, d)
  assert.equal(cfg().enabled, true)
  assert.match(await runCommand(parseCommand('/status'), grp, d), /心情：开心[\s\S]*主动加入话题：开；窗口内接话：开/)
  assert.equal(await runCommand(parseCommand('/记住 我不吃香菜'), priv, d), '记住了')
  await runCommand(parseCommand('/reset'), grp, d)
  assert.deepEqual(calls.filter((c) => c[0] !== 'join' && c[0] !== 'leave'), [['remember', '我不吃香菜'], ['reset', 'group:555']])
  assert.match(await runCommand(parseCommand('/help'), priv, d), /\/silent/)
})

test('/model：默认按私聊或群独立绑定，支持 /model 全局 单独修改全局模型', async () => {
  const { d, cfg } = deps()
  d.listModels = async () => [
    { provider: 'deepseek-account', model: 'deepseek-flash', name: 'DeepSeek Flash' },
    { provider: 'deepseek-account', model: 'deepseek-pro', name: 'DeepSeek Pro' },
  ]
  d.defaultModel = () => ({ provider: 'deepseek-account', model: 'deepseek-pro' })

  const list = await runCommand(parseCommand('/model'), priv, d)
  assert.match(list, /跟随 DSH 默认：deepseek-pro/)
  assert.match(list, /1\. DeepSeek Flash（deepseek-flash）/)

  // 私聊切换：只写 privates[userId]，不动全局，也不会被群切换覆盖
  assert.match(await runCommand(parseCommand('/model 1'), priv, d), /本私聊换成 DeepSeek Flash/)
  assert.equal(cfg().model.model, '')
  assert.deepEqual([cfg().chatModels.privates[priv.userId].provider, cfg().chatModels.privates[priv.userId].model], ['deepseek-account', 'deepseek-flash'])
  const privList = await runCommand(parseCommand('/model'), priv, d)
  assert.match(privList, /本私聊单独设置/)
  assert.match(privList, /deepseek-flash）  ← 当前/)

  // 群里切换：只写 groups[groupId]，保留私聊绑定
  assert.match(await runCommand(parseCommand('/model 2'), grp, d), /这个群换成 DeepSeek Pro/)
  assert.equal(cfg().chatModels.privates[priv.userId].model, 'deepseek-flash')
  assert.equal(cfg().chatModels.groups[grp.groupId].model, 'deepseek-pro')
  assert.equal(cfg().model.model, '')

  await runCommand(parseCommand('/换模型 pro'), priv, d)
  assert.equal(cfg().chatModels.privates[priv.userId].model, 'deepseek-pro')
  assert.match(await runCommand(parseCommand('/model gpt'), priv, d), /没找到/)

  // /model 默认：只清当前聊天的独立绑定，不影响另一个聊天
  assert.match(await runCommand(parseCommand('/model 默认'), priv, d), /本私聊已恢复跟随全局/)
  assert.equal(cfg().chatModels.privates[priv.userId], undefined)
  assert.equal(cfg().chatModels.groups[grp.groupId].model, 'deepseek-pro')

  // /model 全局：显式改全局与恢复默认（不带参数时也展示可选列表并标出当前项）
  assert.match(await runCommand(parseCommand('/model 全局 1'), grp, d), /全局模型已换成 DeepSeek Flash/)
  assert.deepEqual([cfg().model.provider, cfg().model.model], ['deepseek-account', 'deepseek-flash'])
  const globalList = await runCommand(parseCommand('/model 全局'), grp, d)
  assert.match(globalList, /全局模型：deepseek-flash/)
  assert.match(globalList, /1\. DeepSeek Flash（deepseek-flash）  ← 当前/)
  assert.match(globalList, /2\. DeepSeek Pro（deepseek-pro）/)
  assert.match(await runCommand(parseCommand('/model 全局 默认'), grp, d), /全局模型已换回跟随 DSH 默认/)
  assert.equal(cfg().model.model, '')
})


test('群命令覆盖新开关，/normal 恢复继承，/status 显示实际策略', async () => {
  const { d, cfg } = deps()
  d.setConfig({ ...cfg(), group: { ...cfg().group, overrides: { '555': { proactiveEnabled: false, engagedEnabled: true } } } })
  assert.match(await runCommand(parseCommand('/status'), grp, d), /主动加入话题：关；窗口内接话：开/)
  await runCommand(parseCommand('/quiet'), grp, d)
  assert.equal(cfg().group.overrides['555'].engagedEnabled, false)
  assert.equal(cfg().group.overrides['555'].proactiveEnabled, false)
  assert.match(await runCommand(parseCommand('/status'), grp, d), /主动加入话题：关；窗口内接话：关/)
  await runCommand(parseCommand('/chatty'), grp, d)
  assert.equal(cfg().group.overrides['555'].proactiveEnabled, true)
  assert.equal(cfg().group.overrides['555'].engagedEnabled, true)
  await runCommand(parseCommand('/normal'), grp, d)
  assert.equal(cfg().group.overrides['555'], undefined)
})
