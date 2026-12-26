import test from 'node:test'
import assert from 'node:assert/strict'
import { parseFieldJson } from '../../client/core/ui/field-json.ts'

test('JSON 字段编辑在提交前检查实际类型，保留空字符串、空白与空值', () => {
  assert.match(parseFieldJson('123', 'string').error, /双引号/)
  assert.equal(parseFieldJson('"123"', 'string').value, '123')
  assert.equal(parseFieldJson('" "', 'string').value, ' ')
  assert.equal(parseFieldJson('""', 'string').value, '')
  assert.equal(parseFieldJson('null', 'password').value, null)
  assert.equal(parseFieldJson('false', 'switch').error, '')
  assert.match(parseFieldJson('"false"', 'boolean').error, /false/)
  assert.match(parseFieldJson('1e1000', 'number').error, /数字/)
  assert.match(parseFieldJson('[]', 'object').error, /对象/)
  assert.match(parseFieldJson('{}', 'array').error, /数组/)
  assert.deepEqual(parseFieldJson('[1]', 'array').value, [1])
  assert.deepEqual(parseFieldJson('{"id":1}', 'variant').value, { id: 1 })
})

test('JSON 语法错误不回显输入片段', () => {
  const bad = parseFieldJson('{"private":}', 'password')
  assert.match(bad.error, /JSON 格式不正确/)
  assert.doesNotMatch(bad.error, /private|Unexpected|token/)
})
