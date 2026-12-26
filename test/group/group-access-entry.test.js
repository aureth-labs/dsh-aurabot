import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readClientFile, readClientSource } from '../helpers/client-source.js'

const access = readClientFile('tabs/access/Panel.tsx')

test('平台准入页面提供白名单、黑名单和平台权限三个入口', () => {
  assert.match(access, /平台白名单/)
  assert.match(access, /平台黑名单/)
  assert.match(access, /平台权限/)
  assert.doesNotMatch(access, /value: 'groups'/)
})

test('按群响应模式旧面板不再重复出现在会话限制中', () => {
  assert.doesNotMatch(access, /群消息设置/)
  assert.doesNotMatch(access, /旧版群聊设置/)
  assert.match(readClientSource(), /群聊通用设置/)
})
