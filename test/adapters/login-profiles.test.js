import { test } from 'node:test'
import assert from 'node:assert/strict'
import { OneBotBot } from '../../packages/adapters/qq/onebot-v11/src/bot.ts'
import { SatoriBot } from '../../packages/adapters/satori/src/bot.ts'
import { TelegramBot } from '../../packages/adapters/telegram/src/bot.ts'
import { telegramApi } from '../../packages/adapters/telegram/src/api.ts'

test('OneBot 仅用登录后的 QQ 号生成头像地址', async () => {
  const bot = new OneBotBot({
    isConnected: () => true,
    call: async () => ({ user_id: 12345, nickname: '测试' }),
  })
  bot.setSelfId('adapter-onebot')
  assert.equal(bot.user.avatar, undefined)
  bot.markOnline()
  assert.equal((await bot.getSelf()).avatar, 'https://q1.qlogo.cn/g?b=qq&nk=12345&s=100')
  assert.equal(bot.user.name, '测试')
})

test('Satori 只在网关声明接口且资料不完整时补查，并保留登录昵称', async () => {
  const requests = []
  const bot = new SatoriBot('discord', {
    async call(...args) {
      requests.push(args)
      return { id: 'a', name: '原名', avatar: 'https://example.org/a.jpg' }
    },
  }, () => {}, new Set())
  bot.setLogin({ user: { id: 'a' } })
  bot.markOnline()
  assert.equal((await bot.getSelf()).avatar, undefined)
  const features = ['user.get']
  bot.setLogin({ user: { id: 'a', name: '昵称' }, features })
  await Promise.all([bot.getSelf(), bot.getLogin(), bot.getSelf()])
  assert.equal(bot.user.name, '昵称')
  assert.equal(bot.user.avatar, 'https://example.org/a.jpg')
  bot.setLogin({ user: { id: 'b', nick: 'B', avatar: 'https://example.org/b.jpg' }, features })
  assert.equal((await bot.getSelf()).avatar, 'https://example.org/b.jpg')
  assert.deepEqual(requests, [['user.get', { user_id: 'a' }]])
})

test('Satori 切换账号后忽略迟到的旧头像，资料查询失败仍在线', async () => {
  const pending = Promise.withResolvers()
  const bot = new SatoriBot('discord', {
    async call(_, { user_id }) {
      if (user_id === 'a') return pending.promise
      throw Error('unavailable')
    },
  }, () => {}, new Set())
  bot.markOnline()
  bot.setLogin({ user: { id: 'a' }, features: ['user.get'] })
  const request = bot.getSelf()
  bot.setLogin({ user: { id: 'b' }, features: ['user.get'] })
  pending.resolve({ id: 'a', avatar: 'https://example.org/a.jpg' })
  await request
  assert.equal((await bot.getSelf()).avatar, undefined)
  assert.equal(bot.user.id, 'b')
  assert.equal(bot.status, 'online')
})

test('Telegram 登录后选最小头像，只请求一次，下载地址及密钥不进入资料', async t => {
  const requests = []
  const api = telegramApi('123:test-token', 'https://example.org', new AbortController().signal)
  t.mock.method(globalThis, 'fetch', async (url, opts) => {
    const method = new URL(url).pathname.split('/').pop()
    requests.push([method, opts.body && JSON.parse(opts.body)])
    if (method === 'getUserProfilePhotos') return Response.json({ ok: true, result: { photos: [[
      { file_id: 'large', width: 800, height: 800 },
      { file_id: 'small', width: 100, height: 100 },
    ]] } })
    if (method === 'getFile') return Response.json({ ok: true, result: { file_path: 'photos/s.jpg' } })
    return new Response(Uint8Array.of(255, 216, 255, 217))
  })
  const bot = new TelegramBot('instance', { id: 123, first_name: '小蓝' }, api)
  await Promise.all([bot.getSelf(), bot.getSelf()])
  assert.equal(bot.user.avatar, 'data:image/jpeg;base64,/9j/2Q==')
  assert.doesNotMatch(JSON.stringify(await bot.getSelf()), /test-token/)
  assert.deepEqual(requests, [
    ['getUserProfilePhotos', { user_id: 123, limit: 1 }],
    ['getFile', { file_id: 'small' }],
    ['s.jpg', undefined],
  ])
})

test('Telegram 无头像、下载失败或图片过大时仍可显示名称与 ID', async t => {
  const api = telegramApi('123:test-token', 'https://example.org', new AbortController().signal)
  for (const mode of ['none', 'error', 'large']) {
    const mock = t.mock.method(globalThis, 'fetch', async url => {
      if (mode === 'error') throw Error('unavailable')
      if (url.endsWith('getUserProfilePhotos')) return Response.json({
        ok: true, result: { photos: mode === 'none' ? [] : [[{ file_id: 'large' }]] },
      })
      if (url.endsWith('getFile')) return Response.json({ ok: true, result: { file_path: 's.jpg' } })
      return new Response(new Uint8Array(65537))
    })
    const bot = new TelegramBot('instance', { id: 123, first_name: '小蓝' }, api)
    assert.deepEqual(await bot.getSelf(), { id: '123', isBot: true, name: '小蓝', nick: undefined })
    assert.equal(bot.status, 'online')
    mock.mock.restore()
  }
})
