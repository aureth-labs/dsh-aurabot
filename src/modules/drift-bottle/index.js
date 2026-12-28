// 内置模块：漂流瓶。把想说的话装进瓶子扔进海里，谁都能捞一个起来看看。
// 直接说话就能用（前面带 / 也认）：
//   扔瓶子 内容 ／ 匿名瓶子 内容    投放瓶子
//   捡瓶子                         随机捞一个别人的瓶子
//   查看瓶子 ID ／ 举报瓶子 ID      看指定瓶子 ／ 举报不良内容
//   我的瓶子 ／ 瓶子信息 ／ 瓶子排行榜
// 数据存在 modules-data/drift-bottle/bottles.json。

import { readFileSync, writeFileSync, renameSync } from 'node:fs'

const DEFAULT_BLOCKED = '傻逼,煞笔,操你妈,草泥马,约炮,裸聊,卖淫,嫖娼,赌博,博彩,网赌,毒品,冰毒,海洛因,代开发票,办假证,加微信,刷单,兼职日结'

const HELP = [
  '漂流瓶这么玩：',
  '  扔瓶子 内容 ／ 匿名瓶子 内容 —— 把话装进瓶子扔进海里（请不要投放不良信息）',
  '  捡瓶子 —— 随机捞一个别人的瓶子',
  '  查看瓶子 ID —— 看指定编号的瓶子',
  '  我的瓶子 —— 看看自己扔过哪些',
  '  举报瓶子 ID —— 举报不良内容',
  '  瓶子信息 ／ 瓶子排行榜 —— 海里有多少瓶子、谁最受欢迎',
].join('\n')

const short = (s, n = 24) => {
  const t = String(s || '').replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, n) + '…' : t
}
const pad = (x) => String(x).padStart(2, '0')
const fmtTime = (t) => {
  const d = new Date(Number(t) || Date.now())
  return `${d.getMonth() + 1}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export default {
  id: 'drift-bottle',
  name: '漂流瓶',
  version: '1.0.0',
  api: 1,
  description: '漂流瓶：扔瓶子 / 匿名瓶子 把话装进瓶子扔进海里，捡瓶子随机捞一个，查看瓶子、我的瓶子、举报瓶子、瓶子信息、瓶子排行榜。',
  defaults: { maxLength: 200, cooldownSec: 30, reportThreshold: 3, blockedWords: DEFAULT_BLOCKED },
  settings: [
    { key: 'maxLength', label: '瓶子最长字数', type: 'number', hint: '一个瓶子最多能装多少个字' },
    { key: 'cooldownSec', label: '扔瓶子冷却（秒）', type: 'number', hint: '同一个人两次扔瓶子之间要隔多久，0 = 不限制' },
    { key: 'reportThreshold', label: '举报几次下架', type: 'number', hint: '同一个瓶子被几个人举报后自动下架，默认 3' },
    { key: 'blockedWords', label: '屏蔽词', type: 'textarea', hint: '逗号或换行隔开；瓶子内容里出现这些词就不让扔（带链接的也不让扔）' },
  ],
  setup(api) {
    const file = api.dataDir('bottles.json')
    const cooldowns = new Map() // userId → 上次扔瓶子的时间

    const settings = () => api.settings() || {}
    const load = () => {
      try {
        const d = JSON.parse(readFileSync(file, 'utf8'))
        if (d && Array.isArray(d.bottles)) return { nextId: 1, bottles: [], ...d }
      } catch (error) {}
      return { nextId: 1, bottles: [] }
    }
    const save = (db) => {
      const tmp = file + '.tmp'
      writeFileSync(tmp, JSON.stringify(db))
      renameSync(tmp, file)
    }
    const nickOf = (msg) => String(msg.nickname || msg.userId || '某人')
    const reply = (msg, text) => api.reply(msg, text)

    const throwBottle = async (msg, raw, anon) => {
      const s = settings()
      const content = String(raw || '').trim()
      if (!content) return reply(msg, '瓶子里要写点东西：扔瓶子 内容')
      const maxLen = Math.max(10, Number(s.maxLength) || 200)
      if (content.length > maxLen) return reply(msg, `太长啦，瓶子装不下（最多 ${maxLen} 个字）`)
      const low = content.toLowerCase()
      const words = String(s.blockedWords ?? DEFAULT_BLOCKED).split(/[\n,，;；\s]+/).map((w) => w.trim().toLowerCase()).filter(Boolean)
      if (words.some((w) => low.includes(w)) || /https?:\/\/|www\.|t\.me\//i.test(content)) {
        return reply(msg, '这个内容不太合适，别投放不良信息哦')
      }
      const wait = Math.max(0, Number(s.cooldownSec ?? 30) || 0)
      const last = cooldowns.get(String(msg.userId)) || 0
      if (wait && Date.now() - last < wait * 1000) {
        const left = Math.ceil((wait * 1000 - (Date.now() - last)) / 1000)
        return reply(msg, `扔太快啦，歇 ${left} 秒再来`)
      }
      const db = load()
      const id = Number(db.nextId) || 1
      db.nextId = id + 1
      db.bottles.push({ id, text: content, anon: Boolean(anon), uid: String(msg.userId), nick: nickOf(msg), chatId: msg.chatId, at: Date.now(), pickers: [], reports: [], removed: false })
      save(db)
      cooldowns.set(String(msg.userId), Date.now())
      api.log.info(`漂流瓶 #${id}：${nickOf(msg)}(${msg.userId})${anon ? ' 匿名' : ''} 投放`)
      return reply(msg, `瓶子 #${id} 已经扔进海里了${anon ? '（匿名）' : ''}\n请不要投放不良信息~`)
    }

    const pickBottle = async (msg) => {
      const uid = String(msg.userId)
      const db = load()
      const pool = db.bottles.filter((b) => !b.removed && String(b.uid) !== uid && !(b.pickers || []).some((p) => String(p.uid) === uid))
      if (!pool.length) return reply(msg, '海里暂时没有能捞的瓶子，过会儿再来，或者先扔一个')
      const least = Math.min(...pool.map((b) => (b.pickers || []).length))
      const cands = pool.filter((b) => (b.pickers || []).length === least)
      const b = cands[Math.floor(Math.random() * cands.length)]
      b.pickers = b.pickers || []
      b.pickers.push({ uid, nick: nickOf(msg), at: Date.now() })
      save(db)
      const from = b.anon ? '匿名' : b.nick || '某人'
      api.log.info(`漂流瓶 #${b.id}：${nickOf(msg)}(${uid}) 捞起（第 ${b.pickers.length} 次）`)
      return reply(msg, `捞到一个瓶子 #${b.id}\n「${b.text}」\n—— ${from}\n觉得不好就发：举报瓶子 ${b.id}`)
    }

    const viewBottle = async (msg, id) => {
      const db = load()
      const b = db.bottles.find((x) => Number(x.id) === Number(id))
      if (!b) return reply(msg, `没找到瓶子 #${id}`)
      if (b.removed) return reply(msg, `瓶子 #${id} 被举报下架了`)
      const from = b.anon ? '匿名' : b.nick || '某人'
      return reply(msg, `瓶子 #${id}\n「${b.text}」\n—— ${from} · ${fmtTime(b.at)} 投放\n已经被捞 ${(b.pickers || []).length} 次`)
    }

    const myBottles = async (msg) => {
      const uid = String(msg.userId)
      const mine = load().bottles.filter((b) => String(b.uid) === uid).sort((a, b) => b.id - a.id)
      if (!mine.length) return reply(msg, '你还没扔过瓶子，试试：扔瓶子 今天也要好好吃饭')
      const lines = mine.slice(0, 10).map((b) => `#${b.id} ${b.removed ? '[已下架]' : b.anon ? '[匿名]' : '[漂流中]'} 被捞${(b.pickers || []).length}次  ${short(b.text)}`)
      return reply(msg, `你扔过的瓶子（共 ${mine.length} 个）：\n` + lines.join('\n') + (mine.length > 10 ? '\n只列最近 10 个' : ''))
    }

    const reportBottle = async (msg, id, reason) => {
      const uid = String(msg.userId)
      const db = load()
      const b = db.bottles.find((x) => Number(x.id) === Number(id))
      if (!b) return reply(msg, `没找到瓶子 #${id}`)
      if (b.removed) return reply(msg, `瓶子 #${id} 已经被下架了`)
      if (String(b.uid) === uid) return reply(msg, '不能举报自己的瓶子')
      b.reports = b.reports || []
      if (b.reports.some((r) => String(r.uid) === uid)) return reply(msg, `你已经举报过瓶子 #${id} 了`)
      b.reports.push({ uid, nick: nickOf(msg), at: Date.now(), reason: String(reason || '').slice(0, 100) })
      const need = Math.max(1, Number(settings().reportThreshold) || 3)
      const n = b.reports.length
      if (n >= need) {
        b.removed = true
        b.removedAt = Date.now()
        save(db)
        api.log.warn(`漂流瓶 #${id} 被举报 ${n} 次，已下架：${short(b.text, 60)}`)
        return reply(msg, `收到举报，瓶子 #${id} 已经被下架了`)
      }
      save(db)
      api.log.info(`漂流瓶 #${id} 被举报（${n}/${need}）`)
      return reply(msg, `已收到举报（${n}/${need}），攒够 ${need} 个举报就下架`)
    }

    const info = async (msg) => {
      const all = load().bottles
      const alive = all.filter((b) => !b.removed)
      const removed = all.filter((b) => b.removed)
      const picks = all.reduce((n, b) => n + (b.pickers || []).length, 0)
      const users = new Set(all.map((b) => String(b.uid)))
      const day = new Date()
      day.setHours(0, 0, 0, 0)
      const today = all.filter((b) => Number(b.at) >= day.getTime()).length
      return reply(msg, `漂流瓶运行信息\n海里漂流：${alive.length} 个\n总共扔过：${all.length} 个（今天 ${today} 个）\n被捞起：${picks} 次\n被举报下架：${removed.length} 个\n扔过瓶子的鱼：${users.size} 位`)
    }

    const rank = async (msg) => {
      const alive = load().bottles.filter((b) => !b.removed)
      if (!alive.length) return reply(msg, '海里还没有瓶子，排行榜是空的')
      const topBottles = [...alive].filter((b) => (b.pickers || []).length > 0).sort((a, b) => (b.pickers || []).length - (a.pickers || []).length).slice(0, 5)
      const pickMap = new Map()
      for (const b of alive) for (const p of b.pickers || []) {
        const k = String(p.uid)
        const v = pickMap.get(k) || { nick: p.nick || k, n: 0 }
        v.n++
        v.nick = p.nick || v.nick
        pickMap.set(k, v)
      }
      const throwMap = new Map()
      for (const b of alive) {
        const k = b.anon ? 'anon' : String(b.uid)
        const v = throwMap.get(k) || { nick: b.anon ? '匿名鱼' : b.nick || k, n: 0 }
        v.n++
        throwMap.set(k, v)
      }
      const top = (m) => [...m.values()].sort((a, b) => b.n - a.n).slice(0, 5)
      const lines = ['瓶子排行榜']
      lines.push(topBottles.length ? '最受欢迎的瓶子：\n' + topBottles.map((b, i) => `  ${i + 1}. #${b.id} 被捞 ${(b.pickers || []).length} 次 · ${short(b.text, 16)}`).join('\n') : '最受欢迎的瓶子：还没有瓶子被捞过')
      const tp = top(pickMap)
      lines.push(tp.length ? '捞瓶子最多：\n' + tp.map((x, i) => `  ${i + 1}. ${x.nick} ${x.n} 次`).join('\n') : '捞瓶子最多：还没人捞过')
      const tt = top(throwMap)
      lines.push(tt.length ? '投放最多：\n' + tt.map((x, i) => `  ${i + 1}. ${x.nick} ${x.n} 个`).join('\n') : '投放最多：还没人扔过')
      return reply(msg, lines.join('\n'))
    }

    const handle = async (msg) => {
      if (!msg || !msg.text) return false
      const raw = String(msg.text).trim().replace(/^[/／]\s*/, '').trim()
      if (!raw || raw.length > 400) return false
      let m
      if (/^(漂流瓶(帮助)?|瓶子帮助|漂流瓶玩法)$/.test(raw)) { await reply(msg, HELP); return true }
      if ((m = raw.match(/^匿名(?:扔|丢|投放)?瓶子[\s:：]*([\s\S]*)$/))) { await throwBottle(msg, m[1], true); return true }
      if ((m = raw.match(/^(?:扔|丢|投放)瓶子[\s:：]*([\s\S]*)$/))) { await throwBottle(msg, m[1], false); return true }
      if (/^(捡|捞)瓶子$/.test(raw)) { await pickBottle(msg); return true }
      if ((m = raw.match(/^举报瓶子\s*[#＃]?\s*(\d+)\s*(.*)$/))) { await reportBottle(msg, Number(m[1]), m[2]); return true }
      if ((m = raw.match(/^查看瓶子\s*[#＃]?\s*(\d+)$/))) { await viewBottle(msg, Number(m[1])); return true }
      if (/^(我的瓶子|我的漂流瓶)$/.test(raw)) { await myBottles(msg); return true }
      if (/^(瓶子信息|漂流瓶信息|漂流瓶运行信息)$/.test(raw)) { await info(msg); return true }
      if (/^(瓶子排行榜|瓶子排行|漂流瓶排行榜)$/.test(raw)) { await rank(msg); return true }
      return false
    }

    api.on('message', async (msg) => {
      try {
        return await handle(msg)
      } catch (error) {
        api.log.warn('漂流瓶处理出错：', error && error.message ? error.message : String(error))
        try { await reply(msg, '漂流瓶卡了一下，过会儿再试试') } catch (e) {}
        return true
      }
    })

    // 主人发 /漂流瓶 或 /瓶子 看玩法（也会出现在 /help 的扩展模块里）
    api.command({ name: '漂流瓶', aliases: ['瓶子'], desc: '漂流瓶玩法：扔瓶子 内容 / 匿名瓶子 内容 / 捡瓶子 / 查看瓶子 ID / 我的瓶子 / 举报瓶子 ID / 瓶子信息 / 瓶子排行榜', run: () => HELP })

    return { handle, load }
  },
}
