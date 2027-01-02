import assert from 'node:assert/strict'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { feedGif } from '../helpers/feed-gif.js'
import { feedDelivery } from '../helpers/feed-delivery.js'
import { createMessageFeed } from '../../packages/app/runtime/message-feed.ts'

export function registerFeedCases(consolePage, requirements) {
  test('实时消息私聊和频道可直接发言、上传附件和引用，切换同号会话时草稿互不串用', requirements, async t => {
    const { wrap, receive, request, events } = feedDelivery()
    const calls = []
    const account = { platform: 'discord', id: 'adapter', instanceId: 'adapter', selfId: 'bot',
      status: 'online', nickname: '测试机器人' }
    const capture = method => async (id, content, options) => {
      calls.push({ method, id, content, options })
      return [{ id: 'receipt-' + calls.length, channelId: method === 'private' ? 'dm-7' : id }]
    }
    let fileAllowed = false
    wrap({ ...account, supports: cap => cap !== 'file' || fileAllowed,
      sendPrivateMessage: capture('private'), sendMessage: capture('channel') })
    receive({ type: 'channel', channelId: '42', guildId: 'g1', channelName: '发布频道',
      userId: 'other', messageId: 'channel-1', content: '频道原文' })
    receive({ type: 'private', userId: '42', channelId: 'dm-7', userName: '阿青',
      messageId: 'dm-1', content: '私聊原文' })
    const { page, show } = await consolePage(t, async (path, req) =>
      request(path, req.method() === 'POST' ? await req.fetchPostData() : undefined))
    await show('MessageFeed', { st: { connections: [account], config: {} } })
    const field = '.feed-compose textarea'
    const quote = async () => {
      await page.click('.feed-bubble', { button: 'right' })
      await page.waitForSelector('.feed-context:popover-open')
      await page.click('.feed-context button:nth-child(3)')
      await page.waitForSelector('.feed-reply', { visible: true })
    }
    for (const [label, method, id, guildId] of [['私聊', 'private', 'dm-1'], ['频道', 'channel', 'channel-1', 'g1']]) {
      await page.waitForSelector(field + '[aria-label="' + label + '消息"]:enabled')
      assert.doesNotMatch(await page.$eval('.chat-pan footer', el => el.innerText), /只读/)
      assert.equal(await page.$eval(field, el => el.value), '')
      assert.equal(await page.$('.feed-reply'), null)
      await page.type(field, 'hello')
      await page.keyboard.press('Enter')
      await page.waitForFunction(() => document.querySelector('.feed-history .message.me')?.innerText.includes('hello'))
      const sent = calls.at(-1)
      assert.equal(sent.method, method)
      assert.equal(sent.id, '42')
      assert.deepEqual(sent.content.map(el => el.type), ['text'])
      assert.equal(sent.options.guildId, guildId)
      assert.equal(sent.options.replyTo, undefined)
      await quote()
      assert.match(await page.$eval('.feed-reply', el => el.innerText), new RegExp(label + '原文'))
      await page.$eval('.feed-compose input[type=file]', input => {
        const transfer = new DataTransfer()
        transfer.items.add(new File(['abc'], 'notes.txt', { type: 'text/plain' }))
        input.files = transfer.files
        input.dispatchEvent(new Event('change', { bubbles: true }))
      })
      await page.waitForSelector('.feed-compose [aria-label="移除附件 notes.txt"]')
      if (method === 'private') {
        await page.type(field, 'draft')
        await page.click('.feed-compose button[type=submit]')
        await page.waitForSelector('.feed-compose [role=alert]')
        assert.match(await page.$eval('.feed-compose [role=alert]', el => el.innerText), /不支持文件/)
        assert.equal(calls.length, 1)
        assert.equal(await page.$eval(field, el => el.value), 'draft')
        assert.ok(await page.$('.feed-compose [aria-label="移除附件 notes.txt"]'))
        assert.match(await page.$eval('.feed-reply', el => el.innerText), /私聊原文/)
        await page.$eval(field, el => el.select())
        await page.keyboard.press('Backspace')
        assert.equal(await page.$eval(field, el => el.value), '')
        fileAllowed = true
      } else {
        await page.setViewport({ width: 390, height: 844 })
        await page.waitForSelector('.ab-feed[data-compact=true] .feed-reply', { visible: true })
        assert.equal(await page.$eval(field, el => el.placeholder), '输入频道消息')
        assert.ok(await page.$('.feed-compose [aria-label="移除附件 notes.txt"]'))
      }
      await page.click('.feed-compose button[type=submit]')
      await page.waitForSelector('.feed-reply', { hidden: true })
      const attachment = calls.at(-1)
      assert.equal(attachment.method, method)
      assert.equal(attachment.id, '42')
      assert.equal(attachment.options.replyTo, id)
      assert.deepEqual(attachment.content.map(el => el.type), ['quote', 'file'])
      assert.equal(attachment.content[0].attrs.id, id)
      assert.equal(attachment.content[1].attrs.url, 'data:text/plain;base64,YWJj')
      assert.equal(events.at(-1).type, method)
      assert.equal(events.at(-1).guildId, guildId)
      if (method === 'private') {
        await quote()
        await page.type(field, 'unsent')
        await page.click('.friend-body[aria-description^="发布频道"]')
      }
    }
    assert.equal(calls.length, 4)
    assert.equal(events.length, 4)
  })

  async function openFeed(t) {
    const feed = createMessageFeed()
    const bot = { platform: 'qq', id: 'adapter-onebot', instanceId: 'adapter-onebot', selfId: '101',
      nickname: '演示机器人', status: 'online' }
    const group = { type: 'group', channelId: '42', channelName: '测试群', userId: '2', userName: '小雪' }
    const gif = feedGif()
    feed.receive(bot, { ...group, channelId: '43', channelName: '另一群', messageId: '1', content: '独立会话' })
    feed.receive(bot, { ...group, messageId: '2', elements: [{ type: 'image', attrs: { url: 'data:image/gif;base64,' + gif.toString('base64') } }] })
    feed.receive(bot, { ...group, messageId: '3', content: '选中这条' })
    feed.receive(bot, { ...group, messageId: '4', content: '更新的一条' })
    const row = feed.read('', 0).rows[1]
    const asset = await feed.attachment(row.parts[0].id, true, () => bot)
    const sent = []
    const { page, show } = await consolePage(t, (path, request) => {
      const query = new URL(path, 'https://console.test').searchParams
      if (path.startsWith('/panel/messages?')) return feed.read(query.get('epoch'), Number(query.get('after')))
      if (path.startsWith('/panel/messages/media?') && query.get('thumb') === '1') return asset.bytes
      if (path.startsWith('/panel/messages/elements?'))
        return { ok: true, ...feed.elements(feed.locate(query.get('epoch'), Number(query.get('seq')))) }
      if (path === '/panel/messages/send') {
        sent.push(JSON.parse(request.postData()))
        return { ok: sent.length > 1, message: '模拟发送失败' }
      }
    })
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { value: {
      writeText: async value => { window.copied = value },
    } }))
    await show('MessageFeed', { st: { connections: [bot], config: {} } })
    const image = await page.waitForSelector('.feed-image img', { visible: true })
    await page.waitForFunction(() => document.querySelector('.feed-image img')?.naturalWidth === 16)
    return { page, image, sent, feed, bot, group }
  }

  test('实时消息气泡随媒体缩放，GIF 自动播放', requirements, async t => {
    const { page, image } = await openFeed(t)
    const sizes = await image.evaluate(img => {
      const bubble = img.closest('.feed-bubble')
      return [bubble.offsetWidth - img.offsetWidth, bubble.offsetHeight - img.offsetHeight]
    })
    for (const gap of sizes) assert.ok(gap >= 0 && gap <= 12, '媒体周边多余间距 ' + sizes)
    // Compare the rendered pixels, not two reads of the encoded GIF.
    const box = await image.boundingBox()
    const frame = () => page.screenshot({ clip: { x: box.x + 4, y: box.y + 4, width: 8, height: 8 } })
    const first = await frame()
    let animated = false
    for (let i = 0; i < 12 && !animated; i++) {
      await delay(67)
      animated = !Buffer.from(await frame()).equals(first)
    }
    assert.ok(animated, '未打开原图时应已切换 GIF 帧')
    // Keep the same rendered bubble and change the image's intrinsic dimensions.
    for (const width of [1280, 390]) {
      await page.setViewport({ width, height: 860 })
      if (width === 390) {
        const room = await page.waitForSelector('.ab-feed[data-compact=true] .friend-body[aria-description^="测试群"]', { visible: true })
        await room.click()
      }
      const preview = await page.waitForSelector('.feed-image img', { visible: true })
      for (const [w, h] of [[900, 200], [500, 500], [330, 900]]) {
        const result = await preview.evaluate(async (img, w, h) => {
          const canvas = document.createElement('canvas')
          canvas.width = w
          canvas.height = h
          img.src = canvas.toDataURL()
          await img.decode()
          const bubble = img.closest('.feed-bubble').getBoundingClientRect()
          const rect = img.getBoundingClientRect()
          const history = img.closest('.feed-history')
          return { w: rect.width, h: rect.height, x: bubble.width - rect.width, y: bubble.height - rect.height,
            overflow: history.scrollWidth - history.clientWidth }
        }, w, h)
        const details = JSON.stringify({ width, w, h, result })
        assert.ok(result.w > 0 && result.h > 0 && Math.abs(result.w - result.h * w / h) < 1, details)
        assert.ok(result.x >= 0 && result.x <= 12 && result.y >= 0 && result.y <= 12, details)
        assert.equal(result.overflow, 0, details)
      }
    }
  })

  // A viewport change intentionally dismisses popovers. Exercise actions
  // on a fresh page, independent of the responsive layout case above.
  test('实时消息右键菜单按顺序展示复制、原始元素和引用，收到新消息也不改变引用目标', requirements, async t => {
    const { page, sent, feed, bot, group } = await openFeed(t)
    const text = '.feed-history .message:nth-child(2) .feed-bubble'
    const choose = async n => {
      await page.click(text, { button: 'right' })
      const menu = await page.waitForSelector('.feed-context[role="menu"]:popover-open', { visible: true })
      assert.deepEqual(await menu.evaluate(el => [...el.querySelectorAll('button[role="menuitem"]')].map(x => x.textContent)),
        ['复制', '查看原始消息元素', '引用'])
      await page.click('.feed-context button:nth-child(' + n + ')')
    }
    await choose(1)
    assert.equal(await page.evaluate(() => window.copied), '选中这条')
    await choose(2)
    await page.waitForFunction(() => document.querySelector('.feed-inspector')?.textContent.includes('选中这条'))
    await page.keyboard.press('Escape')
    await page.waitForSelector('.feed-inspector', { hidden: true })
    await choose(3)
    await page.waitForSelector('.feed-reply')
    assert.match(await page.$eval('.feed-reply', el => el.textContent), /选中这条/)
    await page.click('[aria-label="取消引用"]')
    assert.equal(await page.$('.feed-reply'), null)
    await choose(3)
    await page.type('.feed-compose textarea', 'reply')
    feed.receive(bot, { ...group, messageId: '5', content: '引用后新到的消息' })
    await page.waitForFunction(() => document.querySelector('.feed-history')?.innerText.includes('引用后新到的消息'))
    assert.match(await page.$eval('.feed-reply', el => el.textContent), /选中这条/)
    await page.click('.feed-compose button[type="submit"]')
    await page.waitForSelector('.feed-compose [role="alert"]')
    assert.equal(sent[0].quoteSeq, 3)
    assert.equal(sent[0].seq, 5)
    assert.equal(sent[0].text, 'reply')
    assert.ok(await page.$('.feed-reply'))
    await page.click('.feed-compose button[type="submit"]')
    await page.waitForSelector('.feed-reply', { hidden: true })
    assert.deepEqual(sent[1], sent[0])
    await choose(3)
    await page.click('.friend-body:not(.active)')
    await page.waitForFunction(() => document.querySelector('.feed-history')?.innerText.includes('独立会话'))
    assert.equal(await page.$('.feed-reply'), null)
  })
}
