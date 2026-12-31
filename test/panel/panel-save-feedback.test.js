import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { readClientSource } from '../helpers/client-source.js'

const src = readClientSource()

const start = src.indexOf('const saveImpl = async (override')
const end = src.indexOf('saveRef.current = save', start)
assert.ok(start > 0 && end > start, '找不到面板 save 实现')
const block = src.slice(start, end)
const wrapperStart = src.indexOf('const save = async (override', start)

test('面板保存有异常兜底、重复点击保护和反馈', () => {
  assert.doesNotMatch(src, /className="v2-saved"/, '已移除底部重复打勾浮层，统一使用顶部单次 toast')
  assert.match(src, /data-saved=\{savedAt && !dirty \? '' : undefined\}/)
  assert.match(src, /<Feedback channel=\{feedback\} pageId=\{pageId\}>\s*<PluginAlerts/, '换页后插件提示仍使用顶部反馈层并跟随页头定位')
  assert.match(src, /role=\{kind === 'err' \? 'alert' : 'status'\}/)
  assert.ok(wrapperStart > 0 && wrapperStart < end, '缺 save 包装器')
  assert.match(src.slice(wrapperStart, end), /savingRef\.current/)
  assert.match(src.slice(wrapperStart, end), /保存失败：/)
})
