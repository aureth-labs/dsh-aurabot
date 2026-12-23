import test from 'node:test'
import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import { captureTarget, currentBotRef } from '../../src/core/bot/target-scope.ts'
import { withActiveBot } from '../../src/core/module/context/bot-scope.ts'

test('延迟回调只捕获原会话路由，嵌套和并发的账号上下文分别恢复', async () => {
  const message = { platform: 'qq', botId: 'A', type: 'group', id: '123', content: '不保留' }
  const first = captureTarget(message)
  const second = captureTarget('group:123#qq/B')
  message.botId = 'changed'
  assert.deepEqual(first.target, { platform: 'qq', botId: 'A', type: 'group', id: '123' })
  assert.ok(Object.isFrozen(first.target))
  await withActiveBot({ platform: 'qq', botId: 'event' }, async () => {
    await Promise.all([first, second].map((scope, i) => scope.run(async () => {
      await delay(i ? 1 : 8)
      assert.equal(currentBotRef().botId, i ? 'B' : 'A')
      await captureTarget(null).run(async () => {
        await Promise.resolve()
        assert.equal(currentBotRef(), undefined)
      })
      assert.equal(currentBotRef(), scope.target)
    })))
    assert.equal(currentBotRef().botId, 'event')
  })
  assert.equal(currentBotRef(), undefined)
})

test('后台任务从另一账号的消息回调进入时，以已保存的目标为准，目标缺失时清除账号', async () => {
  const saved = captureTarget('group:abc#telegram/other').run
  await withActiveBot({ platform: 'qq', botId: 'source' }, async () => {
    await saved(async () => {
      await delay(1)
      assert.equal(currentBotRef().botId, 'other')
      assert.equal(currentBotRef().platform, 'telegram')
      captureTarget(null).run(() => assert.equal(currentBotRef(), undefined))
      assert.equal(currentBotRef().botId, 'other')
    })
    assert.equal(currentBotRef().botId, 'source')
  })
})
