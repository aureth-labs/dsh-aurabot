import test from 'node:test'
import assert from 'node:assert/strict'
import { purposeChoiceKey, runPurpose, storedPurposeOwner } from '../../client/core/ui/purpose-run.ts'
import { purposeFailureCode, purposeRunResult } from '../../src/chat/proactive-results.ts'
import { createFeedback } from '../../client/core/ui/feedback-channel.ts'
import { observeFeedbackHeader } from '../../client/core/ui/feedback-layout.ts'

test('#840 浮层按嵌入面板内的标题定位，不重复计算宿主标题栏、缩放或滚动', t => {
  const old = globalThis.ResizeObserver
  const watched = new Set()
  let resize
  globalThis.ResizeObserver = class {
    constructor(fn) { resize = fn }
    observe(el) { watched.add(el) }
    disconnect() { watched.clear() }
  }
  t.after(() => {
    if (old) globalThis.ResizeObserver = old
    else delete globalThis.ResizeObserver
  })
  const root = { offsetTop: 46, querySelectorAll: () => [crumb, title] }
  const main = { offsetParent: root, offsetTop: 12, clientTop: 1, scrollTop: 50 }
  const crumb = { offsetParent: main, offsetTop: 12, offsetHeight: 20 }
  const title = { offsetParent: main, offsetTop: 44, offsetHeight: 52 }
  const css = new Map()
  const dispose = observeFeedbackHeader({
    closest: () => root,
    style: { setProperty: (key, value) => css.set(key, value), removeProperty: key => css.delete(key) },
  })
  assert.equal(css.get('--feedback-header'), '117px')
  assert.deepEqual([...watched], [root, crumb, title])
  root.offsetTop = 92
  main.scrollTop = 0
  resize()
  assert.equal(css.get('--feedback-header'), '117px')
  title.offsetHeight = 0
  resize()
  assert.equal(css.get('--feedback-header'), '53px')
  crumb.offsetHeight = 0
  resize()
  assert.equal(css.has('--feedback-header'), false)
  dispose()
  assert.equal(watched.size, 0)
})

test('同类反馈去重并延长展示时间，旧计时器无法移除更新的反馈', () => {
  const channel = createFeedback()
  channel.toast('已保存', 'ok')
  const previous = channel.read()[0]
  channel.toast('已保存', 'ok')
  assert.equal(channel.read().length, 1)
  const updated = channel.read()[0]
  assert.notEqual(previous.id, updated.id)
  channel.dismiss(previous.id)
  assert.equal(channel.read()[0], updated)
  channel.dismiss(updated.id)
  assert.deepEqual(channel.read(), [])
})

test('最多三条普通反馈，只在所属控制台展示，挂载和卸载不丢失累积队列', () => {
  const channel = createFeedback()
  const other = createFeedback()
  channel.toast('前一条')
  const events = []
  const off = channel.subscribe(rows => events.push(rows))
  assert.equal(events[0][0].text, '前一条')
  channel.toast('撤销失败')
  channel.toast('注意', 'warn')
  channel.toast('已经复制', 'ok')
  channel.toast('  ')
  assert.deepEqual(events.at(-1).map(item => item.kind), ['ok', 'warn', 'err'])
  assert.deepEqual(other.read(), [])
  off()
  channel.toast('下一个页面')
  assert.equal(events.length, 4)
  assert.equal(channel.read()[0].text, '下一个页面')
})

test('#846 只有一个绑定时可自动选择，保存的账号离线或换号后不得默认改发给另一人', () => {
  const key = (selfId, id) => JSON.stringify({ platform: 'qq', botId: 'ob', selfId, id, type: 'private' })
  const a = { value: key('one', 'owner') }
  const b = { value: key('two', 'owner') }
  const c = { value: key('one', 'another') }
  assert.equal(purposeChoiceKey([], a.value), '')
  assert.equal(purposeChoiceKey([a], ''), a.value)
  assert.equal(purposeChoiceKey([a, b], ''), '')
  assert.equal(purposeChoiceKey([a, b], b.value), b.value)
  const primary = { ...a, primary: true }
  assert.equal(purposeChoiceKey([c, primary], ''), a.value)
  assert.equal(purposeChoiceKey([primary, { ...c, primary: true }], ''), '')
  assert.equal(purposeChoiceKey([primary, c], c.value), c.value)
  assert.equal(purposeChoiceKey([primary, c], b.value), '')
  assert.equal(purposeChoiceKey([b], a.value), '')
  assert.equal(purposeChoiceKey([c], a.value), '')
  assert.equal(storedPurposeOwner(a.value, { platform: 'qq', botId: 'ob' }), a.value)
  assert.equal(storedPurposeOwner(a.value, { platform: 'qq', botId: 'other' }), '')
  assert.equal(storedPurposeOwner(a.value, { platform: 'tg', botId: 'ob' }), '')
})

test('#840 两个入口展示一致的发送、沉默和失败结果，仅错误提供日志入口', async t => {
  const failure = purposeFailureCode({ status: 403, code: 'account_unavailable', message: 'private-text' })
  const target = { id: 'owner', selfId: 'one' }
  let response
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    assert.deepEqual(JSON.parse(init.body), { target })
    return Response.json(response)
  })
  for (const [outcome, kind] of [
    ['sent', 'ok'], ['silent', 'info'], ['disabled', 'warn'], ['skipped-busy', 'warn'],
    ['failed', 'err'], ['delivery-failed', 'err'], ['delivery-partial', 'err'], ['unknown', 'err'],
    ['delivery-skipped', 'warn'], ['delivery-unknown', 'err'],
  ]) {
    response = purposeRunResult({ outcome, failureCode: failure })
    const channel = createFeedback()
    const pages = []
    for (const path of ['/purpose/fire', '/panel/purpose/run']) {
      await runPurpose(path, target, channel.toast, page => pages.push(page))
      const [notice] = channel.read()
      assert.equal(notice.kind, kind, outcome)
      assert.equal(notice.action?.label, kind === 'err' ? '查看日志' : undefined)
      notice.action?.run()
      assert.doesNotMatch(notice.text, /private-text|account_unavailable/)
      if (outcome === 'failed') assert.match(notice.text, /生成失败.*403/)
    }
    assert.equal(channel.read().length, 1)
    assert.deepEqual(pages, kind === 'err' ? ['logs', 'logs'] : [])
  }
})
