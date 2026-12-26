import test from 'node:test'
import assert from 'node:assert/strict'
import { uptimeParts } from '../../client/tabs/about/uptime.ts'

test('运行时长按实际月末、闰年和整秒进位', () => {
  const start = Date.UTC(2024, 0, 31, 12)
  assert.equal(uptimeParts(undefined, start), null)
  assert.deepEqual(uptimeParts(start, start - 500), { elapsed: '', clock: '00:00:00' })
  assert.deepEqual(uptimeParts(start, Date.UTC(2024, 1, 29, 11, 59, 59)), { elapsed: '28 天', clock: '23:59:59' })
  assert.deepEqual(uptimeParts(start, Date.UTC(2024, 1, 29, 12)), { elapsed: '1 个月', clock: '00:00:00' })
  assert.deepEqual(uptimeParts(start, Date.UTC(2025, 2, 1, 13, 2, 3)), { elapsed: '1 年 1 个月 1 天', clock: '01:02:03' })
})
