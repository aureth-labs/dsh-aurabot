import { createMessageFeed, registerMessageFeed } from '../../packages/app/runtime/message-feed.ts'
import { wrapAdapterBot } from '../../src/core/bot/instance/bot.ts'
import { createSendEvents } from '../../src/core/bot/send-events.ts'

// Keep the panel routes, bot wrapper, before-send checks and send events real.
// The caller supplies a platform transport or a local protocol server.
export function feedDelivery() {
  const feed = createMessageFeed()
  const routes = new Map(), events = []
  let bot
  const wrap = (adapter, options = {}) => {
    bot = wrapAdapterBot(adapter, {
      allowed: () => true, log() {}, ...options,
      events: createSendEvents(async () => false, (_, event) => {
        events.push(event)
        feed.sent(event)
      }),
    })
    return bot
  }
  registerMessageFeed({
    route: (path, handler) => routes.set(path, handler),
    readRaw: req => Buffer.from(req.raw),
    query: req => req.query,
  }, { get: () => ({ admit: req => ({ peer: { principal: { kind: req.role } } }) }) }, feed, () => bot)
  const request = (path, raw, role = 'owner') => {
    const url = new URL(path, 'https://console.test')
    return routes.get(url.pathname)?.({
      raw, role, method: raw == null ? 'GET' : 'POST', query: Object.fromEntries(url.searchParams),
    }, {})
  }
  const send = (row, body, role) => request('/panel/messages/send', JSON.stringify({
    epoch: feed.read('', 0).epoch, seq: row.seq, type: row.type, room: row.room, ...body,
  }), role)
  const receive = input => {
    feed.receive(bot, input)
    return feed.read('', 0).rows.at(-1)
  }
  return { feed, wrap, request, send, receive, events }
}
