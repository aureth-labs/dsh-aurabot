import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { checkTestAssertions } from '../../scripts/check-test-assertions.mjs'

test('断言检查识别恒真比较、未等待的 Promise 和整项静默退出', () => {
  const issues = checkTestAssertions('sample.js', [
    'test("example", async t => {',
    '  if (!ready) return',
    '  if (!ctx) { return }',
    '  assert.ok(rows.length >= 0)',
    '  assert(true)',
    '  assert.ok(sent || true)',
    '  assert.equal(outcome, outcome)',
    '  assert.deepEqual(1, 1)',
    '  assert.rejects(send())',
    '  t.assert.doesNotReject(load())',
    '})',
  ].join('\n'))
  assert.deepEqual(issues.map(line => line.split(' ')[0]),
    [2, 3, 4, 5, 6, 7, 8, 9, 10].map(i => 'sample.js:' + i))
})

test('断言检查允许显式跳过、正常夹具、异步断言和有副作用的独立调用', () => {
  const issues = checkTestAssertions('sample.js', [
    'test("example", async t => {',
    '  if (!browser) return t.skip("需要浏览器")',
    '  const mock = t.mock.fn(() => [])',
    '  assert.equal(mock().length, 0)',
    '  assert.deepStrictEqual(read(), read())',
    '  assert.ok(queue.length > 0)',
    '  assert.notEqual(random(), random())',
    '  await assert.rejects(send(), /denied/)',
    '  return assert.doesNotReject(load())',
    '})',
  ].join('\n'))
  assert.deepEqual(issues, [])
})

test('测试入口拒绝仅导出注册函数的用例文件，避免 Node 把空文件当作一项成功', () => {
  const runner = fileURLToPath(new URL('../../scripts/with-dsh-node.mjs', import.meta.url))
  const result = spawnSync(process.execPath, [runner, '--test', 'test/adapters/notrainmeow-mirrors.cases.js'],
    { encoding: 'utf8', timeout: 15_000, windowsHide: true })
  assert.ifError(result.error)
  assert.equal(result.status, 1)
  assert.match(result.stderr, /只负责注册用例.*\.test\.js/)
})
