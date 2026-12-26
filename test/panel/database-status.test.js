import { test } from 'node:test'
import assert from 'node:assert/strict'
import { databaseContribution, dependencyRows } from '../../client/core/ui/database-status.ts'

const driver = {
  id: 'database-sqlite', databaseBackend: true, running: 'builtin', serviceState: 'ready',
  services: ['database-backend'], commands: ['local'],
}
const api = {
  id: 'database', running: 'builtin', services: ['database'], tools: ['find'], serviceState: 'ready',
}
test('依赖管理和驱动配置页共用真实的数据库能力与状态，其他驱动仍可选择', () => {
  const inactive = { ...driver, id: 'other', running: null }
  const modules = [driver, inactive, api]
  const both = databaseContribution(driver, modules)
  assert.deepEqual(dependencyRows(modules), [both, inactive])
  assert.deepEqual(both.services, ['database'])
  assert.deepEqual(both.tools, ['find'])
  assert.deepEqual(both.commands, ['local'])
  assert.equal(both.serviceState, 'ready')
  assert.deepEqual(driver.services, ['database-backend'])
})

test('数据库 API 未启动、测试中、调用失败和驱动异常单独判断', () => {
  assert.equal(databaseContribution(driver, [driver]).serviceState, 'inactive')
  assert.equal(databaseContribution(driver, [{ ...api, running: null }]).serviceState, 'inactive')
  assert.equal(databaseContribution(driver, [{ ...api, serviceState: 'testing' }]).serviceState, 'testing')
  assert.equal(databaseContribution(driver, [{ ...api, serviceState: 'failed' }]).serviceState, 'failed')
  assert.equal(databaseContribution({ ...driver, serviceState: 'failed' }, [api]).serviceState, 'failed')
  assert.equal(dependencyRows([driver, { ...api, hasUser: true }]).length, 2)
})
