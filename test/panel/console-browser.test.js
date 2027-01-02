import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { build } from 'esbuild'
import { registerFeedCases } from './feed-browser.cases.js'
import { findBrowser } from '../../src/core/runtime/browser.ts'
import { RequestLog } from '../../src/core/llm/usage/request-log.ts'
import { ROOT, baseOptions } from '../../scripts/client-options.mjs'

const executablePath = findBrowser()
const requirements = { skip: !executablePath && '需要本地 Chrome 或 Edge' }
let browser, script

before(async () => {
  if (!executablePath) return
  // Use the actual React peers used by the console, including effects and DOM layout.
  const peers = createRequire(import.meta.resolve('@number-flow/react'))
  const bundle = await build({
    ...baseOptions,
    entryPoints: [],
    external: [],
    format: 'iife',
    alias: { react: peers.resolve('react'), 'react-dom/client': peers.resolve('react-dom/client') },
    define: { 'process.env.NODE_ENV': '"production"' },
    stdin: { resolveDir: ROOT, loader: 'tsx', contents: `
      import React from 'react'
      import { createRoot } from 'react-dom/client'
      import { CSS } from './client/core/ui/base-styles.ts'
      import { MessageFeed } from './client/tabs/system/MessageFeed.tsx'
      import { RuntimeStatus } from './client/shell/RuntimeStatus.tsx'
      import { Logs } from './packages/modules/logger/web/Panel.tsx'
      import { UpdateNotes } from './client/tabs/overview/UpdateNotes.tsx'
      import { VersionDialog } from './client/core/ui/VersionDialog.tsx'
      import { Activity } from './client/tabs/overview/Activity.tsx'
      import { Mood } from './packages/modules/mood/web/Panel.tsx'
      import { MemoryTab } from './packages/modules/memory/web/Panel.tsx'
      import { DownloadMirrors } from './client/tabs/global/DownloadMirrors.tsx'
      import globalStyle from './client/tabs/global/panel.css'
      import companionStyle from './client/tabs/overview/companion.css'
      const root = createRoot(document.getElementById('root'))
      const pages = { Logs, UpdateNotes, VersionDialog, Mood, MemoryTab, DownloadMirrors, Activity, RuntimeStatus, MessageFeed }
      function View({ Page, props }) {
        const [draft, setDraft] = React.useState(props.st?.config || {})
        window.draft = draft
        return <div className="ab-root" data-scheme="default-dark" data-oa-dark="" data-accent="ocean" style={{height:'100%'}}>
          <style>{CSS + globalStyle + (Page === Activity ? companionStyle : '')}</style>
          <div className="ab-wrap"><div className="v2-nav">
            {Page === RuntimeStatus && <><button data-tab="about">关于</button><Page {...props} /></>}
          </div>
            <div className="ab-reveal-window"><div className="ab-reveal-mask">
              <main className="ab-content" id="aurabot-content"><section className={Page === Activity ? 'ab-view companion' : 'ab-view'}>
                <div className="ab-view-heading"><h2 className="ab-view-title">控制台</h2></div>
                {Page !== RuntimeStatus && <Page {...props} draft={draft} setDraft={setDraft} toast={() => {}} />}
              </section></main>
            </div></div>
          </div>
        </div>
      }
      window.show = (name, props={}) => root.render(<View key={name} Page={pages[name]} props={props}/>)
    ` },
  })
  script = bundle.outputFiles[0].text
  const { launch } = await import('puppeteer-core')
  browser = await launch({ executablePath, headless: true })
})
after(async () => { await browser?.close() })

async function consolePage(t, reply) {
  const page = await browser.newPage()
  const errors = [], calls = []
  t.after(async () => {
    await page.close()
    assert.deepEqual(errors, [])
  })
  page.setDefaultTimeout(8000)
  page.on('pageerror', error => errors.push(error.message))
  await page.setRequestInterception(true)
  page.on('request', async request => {
    const url = new URL(request.url())
    if (url.origin !== 'https://console.test') return request.abort()
    if (request.isNavigationRequest()) return request.respond({
      status: 200, contentType: 'text/html', body: '<!doctype html><style>html,body,#root{height:100%;margin:0}</style><div id="root"></div>',
    })
    const path = url.pathname.replace(/^\/aurabot\/api/, '') + url.search
    calls.push([request.method(), path])
    const result = await reply(path, request)
    if (Buffer.isBuffer(result)) return request.respond({ status: 200, contentType: 'image/gif', body: result })
    return request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(result ?? {}) })
  })
  await page.setViewport({ width: 1280, height: 860 })
  await page.goto('https://console.test/')
  await page.addScriptTag({ content: script })
  const show = (name, props) => page.evaluate((name, props) => window.show(name, props), name, props)
  const refresh = async () => {
    await page.reload()
    await page.addScriptTag({ content: script })
  }
  return { page, calls, show, refresh }
}

registerFeedCases(consolePage, requirements)

test('关于悬浮卡片按内容排版，缩放及窄屏下数字和单位保持完整', requirements, async t => {
  const { page, show } = await consolePage(t, path => path === '/panel/machine' && { ok: true,
    machine: { runtime: {}, memory: 22 * 2 ** 30, total: 31.7 * 2 ** 30, cpu: 41, uptime: 2 * 86400 + 8 * 3600 + 3 * 60 },
  })
  await show('RuntimeStatus', { rows: [{ platform: 'qq', id: 'demo', selfId: '123456',
    status: 'online', nickname: '测试机器人' }] })
  const about = await page.waitForSelector('[data-tab="about"]')
  await about.hover()
  await page.waitForSelector('.ab-runtime-pop dd')
  for (const [width, font] of [[1280, 15], [1000, 20], [320, 20]]) {
    await page.setViewport({ width, height: 750 })
    const result = await page.evaluate(async font => {
      const card = document.querySelector('.ab-runtime-pop')
      card.style.fontSize = font + 'px'
      if (innerWidth < 400) card.querySelector('.ab-account-name b').textContent = '很长的名称'.repeat(30)
      await new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done)))
      const box = card.getBoundingClientRect()
      const lines = Array.from(card.querySelectorAll('dd'), el => {
        const rows = new Map()
        const range = document.createRange()
        for (let i = 0; i < el.textContent.length; i++) {
          range.setStart(el.firstChild, i)
          range.setEnd(el.firstChild, i + 1)
          const y = Math.round(range.getBoundingClientRect().top)
          rows.set(y, (rows.get(y) || '') + el.textContent[i].replace(/\s/, ' '))
        }
        return [...rows.values()].map(row => row.trim())
      })
      return { lines, fits: box.left >= 0 && box.right <= innerWidth && card.scrollWidth <= card.clientWidth }
    }, font)
    assert.ok(result.fits, JSON.stringify({ width, font, result }))
    const [cpu, memory, uptime] = result.lines
    assert.deepEqual(cpu, ['41%'])
    assert.equal(memory.join(' '), '22.0 GiB / 31.7 GiB（69%）')
    assert.equal(uptime.join(' '), '2 天 8 小时 3 分钟')
    assert.match(memory.join('|'), /22\.0 GiB.*31\.7 GiB/)
    assert.match(uptime.join('|'), /2 天.*8 小时.*3 分钟/)
    if (width >= 1000) assert.deepEqual(result.lines.map(row => row.length), [1, 1, 1])
  }
})

test('日志三页能滚到底，向下阅读时实时轮询不会重置位置或覆盖当页', requirements, async t => {
  let head = 0
  const { page, show } = await consolePage(t, path => {
    if (path.startsWith('/logs?')) {
      const end = ++head * 400
      return { entries: Array.from({ length: 400 }, (_, i) => ({
        time: '12:00:00', area: 'chat', level: 'info', text: 'row-' + (end - 399 + i),
      })) }
    }
    if (path === '/logs/files') return { files: [{ name: 'demo.log', size: 8000 }] }
    if (path.startsWith('/logs/tail?')) return { lines: Array.from({ length: 300 }, (_, i) => 'line ' + i) }
    if (path === '/logs/tasks') return { tasks: Array.from({ length: 100 }, (_, id) => ({ id, name: 'job-' + id })) }
  })
  await show('Logs')
  const scroll = async selector => {
    const list = await page.waitForSelector(selector, { visible: true })
    await list.focus()
    await list.evaluate(el => {
      el.addEventListener('scrollend', () => { el.dataset.wheelDone = 'true' }, { once: true })
    })
    const box = await list.boundingBox()
    assert.equal(await list.evaluate(el => el.scrollTop), 0)
    await page.mouse.move(box.x + 24, box.y + 45)
    await page.mouse.wheel({ deltaY: 460 })
    // Do not race End against a wheel scroll still in progress on the compositor.
    await page.waitForFunction(el => el.dataset.wheelDone === 'true' && el.scrollTop > 100, {}, list)
    return list
  }
  const live = await scroll('.ab-logs')
  const read = () => live.evaluate(el => [el.scrollTop, el.querySelector('.m').textContent])
  const snapshot = await read()
  const next = page.waitForResponse(response => response.url().includes('/logs?'))
  await next
  await page.waitForNetworkIdle({ idleTime: 100 })
  await page.waitForFunction(() => !!document.querySelector('.ab-log-latest button'))
  assert.deepEqual(await read(), snapshot)
  await page.click('.ab-log-latest button')
  await page.waitForFunction(text => document.querySelector('.ab-log .m')?.textContent === text, {}, '[chat] row-' + head * 400)
  assert.equal((await read())[0], 0)
  for (const [tab, selector] of [['files', '.ab-log-file-lines'], ['tasks', '.ab-log-tasks']]) {
    await page.click('#ab-logger-tab-' + tab)
    // The tasks container mounts with a skeleton before the rows arrive.
    if (tab === 'tasks') await page.waitForFunction(() =>
      document.querySelectorAll('.ab-log-tasks tbody tr').length === 100)
    const list = await scroll(selector)
    assert.equal(await list.evaluate(el => document.activeElement === el), true, tab)
    await page.keyboard.press('End')
    await page.waitForFunction(el => el.scrollHeight - el.clientHeight - el.scrollTop < 3, {}, list)
  }
  await page.click('#ab-logger-tab-live')
  const renewed = await page.waitForSelector('.ab-log')
  assert.equal(await renewed.evaluate(el => el.parentElement.scrollTop), 0)
})

test('请求日志可检索真实字段，固定查看中的记录，窄屏能看回复并确认清空', requirements, async t => {
  const log = new RequestLog(() => 32768)
  function add(model, n) {
    const body = {
      model,
      messages: [
        { role: 'system', content: '这是本地测试用的系统提示词。\n用自然的中文表达，回答前先看上下文。' },
        { role: 'user', content: '帮我查一下明天的天气。' },
        { role: 'assistant', content: null, tool_calls: [{ function: { name: 'weather', arguments: '{}' } }] },
        { role: 'tool', name: 'weather', content: '本地天气样例，气温 15°C，午后会下小雨。' },
        { role: 'user', content: '那明天下午出门需要带伞吗？' },
      ],
      tools: [{ type: 'function', function: { name: 'weather', description: '查询城市天气和降水概率' } }],
      api_key: 'sensitive-test-value',
    }
    const at = Date.now() - 3600 - n * 7000
    const id = log.open(log.token(), { module: '私聊', provider: '本地模型', model, chat: 'private:demo' }, at,
      'http', body, { sections: new Map([['demo:section:human.md', '用自然的中文表达，回答前先看上下文。']]) })
    log.headers(id, 200)
    log.finish(id, 'success', { reply: '午后有小雨，记得带伞。', calls: [{ name: 'weather', args: '{}' }] },
      { inputTokens: 2400, cacheReadTokens: 18000, outputTokens: 96 }, at + 400)
    return id
  }
  for (let i = 22; i > 0; i--) add('model-' + i, i)
  const id = add('sample-model', 0)
  const { page, show, calls } = await consolePage(t, path => {
    const url = new URL(path, 'https://console.test')
    if (url.pathname === '/logs/requests/clear') { log.clear(); return { ok: true } }
    if (url.pathname === '/logs/requests') {
      const key = url.searchParams.get('id')
      return { ok: true, ...(key ? { detail: log.detail(key) } : log.list(url.searchParams.get('revision'))) }
    }
    if (url.pathname === '/logs') return { entries: [] }
  })
  await show('Logs')
  await clickLabel(page, '[role=tab]', '请求日志')
  await page.waitForSelector('.rq-tile[data-kind=system]')
  assert.ok(calls.some(([method, path]) => method === 'GET' && path === '/logs/requests?id=' + id))
  assert.equal(await page.$$eval('.rq-entry', els => els.length), 23)
  assert.deepEqual(await page.$$eval('.rq-totals b', els => els.map(el => el.textContent)), ['20,400', '88.24%'])
  await clickLabel(page, '.rq-zoom button', '只看输入')
  await page.waitForSelector('.rq-tile[data-kind=space]', { hidden: true })
  await clickLabel(page, '.rq-zoom button', '显示整个窗口')
  await page.waitForSelector('.rq-tile[data-kind=space]')
  await page.hover('.rq-tile[data-kind=system]')
  await page.waitForSelector('.rq-tip')
  await clickLabel(page, '.rq-legend button', '系统提示词')
  await clickLabel(page, '.rq-group', 'human.md')
  await page.waitForSelector('.rq-dialog[open] pre')
  assert.equal(await page.$eval('.rq-dialog pre', el => el.textContent), '用自然的中文表达，回答前先看上下文。')
  assert.equal(await page.$eval('.rq-dialog code', el => el.textContent), 'messages[0].content')
  await clickLabel(page, '.rq-dialog button', '请求体')
  await page.waitForFunction(() => document.querySelector('.rq-dialog pre')?.textContent.includes('api_key'))
  const raw = await page.$eval('.rq-dialog pre', el => el.textContent)
  assert.equal(JSON.parse(raw).api_key, '***')
  assert.ok(!raw.includes('sensitive-test-value'))
  await page.type('.rq-dialog input', 'weather')
  await page.waitForFunction(() => document.querySelector('.rq-dialog mark')?.textContent === 'weather')
  await page.keyboard.press('Escape')
  await page.waitForSelector('.rq-dialog', { hidden: true })
  add('new-arrival', 0)
  await clickLabel(page, '.rq-toolbar button', '刷新')
  await page.waitForFunction(() => document.querySelector('.rq-entry strong')?.textContent === 'new-arrival')
  assert.equal(await page.$eval('.rq-detail header strong', el => el.textContent), 'sample-model')
  await clickLabel(page, '.rq-sidebar button', '跟随最新')
  await page.waitForFunction(() => document.querySelector('.rq-detail header strong')?.textContent === 'new-arrival')
  await page.$eval('.rq-list', el => { el.scrollTop = el.scrollHeight })
  assert.ok(await page.$eval('.rq-list', el => el.scrollTop > 200))
  await page.type('input[aria-label="搜索请求"]', 'model-22')
  await page.waitForFunction(() => document.querySelectorAll('.rq-entry').length === 1)
  await page.waitForFunction(() => document.querySelector('.rq-detail header strong')?.textContent === 'model-22')
  for (const width of [1280, 830, 390]) {
    await page.setViewport({ width, height: 844 })
    const overflow = await page.$$eval('.rq-panel,.rq-layout,.rq-main,.rq-list,.ab-content,.rq-detail,.ab-log-toolbar',
      els => els.filter(el => el.scrollWidth > el.clientWidth + 2).map(el => el.className))
    assert.deepEqual(overflow, [], '横向溢出 ' + width + ' ' + overflow)
  }
  await clickLabel(page, '.rq-detail header button', '回复')
  await page.waitForSelector('.rq-dialog[open] pre')
  assert.deepEqual(await page.$$eval('.rq-dialog pre', els => els.map(el => el.textContent)), ['午后有小雨，记得带伞。', '{}'])
  assert.ok(await page.$eval('.rq-dialog', el => el.getBoundingClientRect().right <= innerWidth))
  await clickLabel(page, '.rq-dialog button', '关闭')
  await clickLabel(page, '.rq-toolbar button', '清空')
  assert.equal(log.list().rows.length, 24)
  await clickLabel(page, '.rq-toolbar button', '确认清空')
  await page.waitForFunction(() => document.querySelector('.rq-panel')?.textContent.includes('暂无请求'))
  assert.deepEqual(calls.filter(([method]) => method === 'POST'), [['POST', '/logs/requests/clear']])
  assert.equal(log.list().rows.length, 0)
})

async function clickLabel(page, selector, label) {
  await page.waitForFunction((s, label) => [...document.querySelectorAll(s)].some(el =>
    el.textContent.includes(label) && el.getBoundingClientRect().height > 0), {}, selector, label)
  const handles = await page.$$(selector)
  const match = (await Promise.all(handles.map(el => el.evaluate((el, label) =>
    el.textContent.includes(label) && el.getBoundingClientRect().height > 0, label)))).indexOf(true)
  assert.ok(match >= 0, label)
  const handle = handles[match]
  await handle.scrollIntoView()
  await page.waitForFunction(el => {
    const rect = el.getBoundingClientRect()
    return el.contains(document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2))
  }, {}, handle)
  await handle.click()
}

test('版本选择区分首次继承、旧 Echo、回退与同系列重装，不会自动提交', requirements, async t => {
  const versions = ['2.0.0-echo.2', '2.0.0-echo.1', '2.0.0-dive.21']
  const { page, calls, show, refresh } = await consolePage(t, path =>
    path === '/panel/v2/versions' ? { ok: true, versions } : { ok: true, task: null })
  const selector = 'select[aria-label="目标版本"]'
  await show('VersionDialog', { name: 'AuraBot', current: versions[2] })
  await page.waitForFunction(() => document.body.innerText.includes('自动复制同一位置的 Dive'))
  await page.select(selector, versions[1])
  await page.waitForFunction(() => document.body.innerText.includes('导出完整 ZIP'))
  assert.doesNotMatch(await page.evaluate(() => document.body.innerText), /自动复制/)
  await refresh()
  await show('VersionDialog', { name: 'AuraBot', current: versions[0] })
  await page.waitForFunction(() => document.body.innerText.includes('同版本的发行包'))
  assert.doesNotMatch(await page.evaluate(() => document.body.innerText), /自动复制|导出完整 ZIP/)
  await page.select(selector, versions[2])
  await page.waitForFunction(() => document.body.innerText.includes('回退后会使用原来的 Dive 数据'))
  assert.equal(calls.filter(([method]) => method === 'POST').length, 0)
})

test('从 Echo.1 或 Echo.2 升级到共用目录有合并提示，降级时说明原目录保留', requirements, async t => {
  const versions = ['2.0.0-echo.3', '2.0.0-echo.2', '2.0.0-echo.1']
  const { page, calls, show, refresh } = await consolePage(t, path =>
    path === '/panel/v2/versions' ? { ok: true, versions } : { ok: true, task: null })
  for (const current of versions.slice(1)) {
    await show('VersionDialog', { name: 'AuraBot', current })
    await page.waitForFunction(() => document.body.innerText.includes('首次使用 v2/external'))
    assert.match(await page.evaluate(() => document.body.innerText), /旧版独有实例默认停用/)
    await refresh()
  }
  await show('VersionDialog', { name: 'AuraBot', current: versions[0] })
  await page.waitForSelector('select[aria-label="目标版本"]')
  await page.select('select[aria-label="目标版本"]', versions[1])
  await page.waitForFunction(() => document.body.innerText.includes('v2/external 保留'))
  assert.equal(calls.filter(([method]) => method === 'POST').length, 0)
})

test('概览和关于都显示 npm 标签，只在确认后提交已核实的精确版本与摘要', requirements, async t => {
  const st = { version: '2.0.0-dive.21', config: { update: { channel: 'development' } } }
  const latest = '2.0.0-echo.2'
  const integrity = 'sha512-' + Buffer.alloc(64, 47).toString('base64')
  const posts = []
  const { page, show } = await consolePage(t, (path, request) => {
    if (path.startsWith('/update/check')) return {
      ok: true, current: st.version, newer: true, latest, tag: 'echo', provider: 'npm', integrity,
      releases: 'https://www.npmjs.com/package/dsh-aurabot-qq/v/' + latest,
    }
    if (path === '/panel/v2/install' && request.method() === 'POST') {
      posts.push(JSON.parse(request.postData()))
      return { ok: true, task: { id: 'npm', version: latest, phase: 'done', restart: true } }
    }
    return { ok: true, task: null }
  })
  await show('UpdateNotes', { st, compact: true })
  await page.waitForFunction(() => document.body.innerText.includes('有新版本'))
  await clickLabel(page, 'button', '有新版本')
  await page.waitForFunction(() => document.body.innerText.includes('npm / echo'))
  await page.keyboard.press('Escape')
  await show('Activity', { stats: {} })
  await page.waitForSelector('.ab-activity-empty')
  await show('UpdateNotes', { st })
  await page.waitForFunction(() => document.body.innerText.includes('npm / echo'))
  await clickLabel(page, 'button', '立即更新')
  await page.waitForFunction(() => document.body.innerText.includes('自动复制同一位置的 Dive 配置和数据'))
  const notice = await page.evaluate(() => document.body.innerText)
  assert.match(notice, /已有 Echo 数据不会被覆盖，原 Dive 数据保留/)
  assert.doesNotMatch(notice, /导出完整 ZIP/)
  assert.deepEqual(posts, [])
  await clickLabel(page, 'button', '安装更新')
  await page.waitForFunction(() => document.querySelector('.release-headline strong')?.innerText === '需要重启 DSH')
  assert.deepEqual(posts, [{ version: latest, integrity, background: true, confirm: true }])
})

test('反复打开版本详情只发 GET，过期重载不会再次倒计时或显示最新，确认前不写盘', requirements, async t => {
  const st = { version: '2.0.0-dive.13', config: { update: { channel: 'development' } } }
  let task = {
    id: 'old', version: '2.0.0-dive.17', startedAt: Date.now() - 120_000,
    phase: 'done', pendingReload: true, busy: false,
  }
  let remote = { ok: true, current: st.version, currentCommit: 'abf21f0e'.padEnd(40, '0'), message: '已是最新开发版' }
  const { page, calls, show } = await consolePage(t, path => path === '/panel/v2/install'
    ? { ok: true, task } : path.startsWith('/update/check') ? remote : undefined)
  const leave = async () => {
    await show('Activity', { stats: {} })
    await page.waitForSelector('.ab-activity-empty')
  }
  for (let i = 0; i < 2; i++) {
    await show('UpdateNotes', { st })
    await page.waitForFunction(() => document.body.innerText.includes('需要重启 DSH'))
    await page.waitForNetworkIdle({ idleTime: 100 })
    const text = await page.evaluate(() => document.body.innerText)
    assert.match(text, /磁盘.*dive\.17/)
    assert.doesNotMatch(text, /安装完成|正在重载|无法取消|已是最新|abf21f0e|立即更新/)
    assert.equal(await page.$('[role=progressbar]'), null)
    await leave()
  }
  assert.equal(calls.filter(([, path]) => path === '/panel/v2/install').length, 2)
  task = null
  remote = { ok: false, current: st.version, restartRequired: true, message: '磁盘已安装 v2.0.0-dive.17。请重启。' }
  await show('UpdateNotes', { st })
  await page.waitForFunction(() => document.body.innerText.includes('需要重启 DSH'))
  assert.doesNotMatch(await page.evaluate(() => document.body.innerText), /检查更新失败|已是最新|立即更新/)
  await leave()
  remote = { ok: true, current: st.version, newer: true, latest: '2.0.0-dive.18' }
  await show('UpdateNotes', { st })
  await page.waitForFunction(() => document.body.innerText.includes('立即更新'))
  await clickLabel(page, 'button', '检查更新')
  await page.waitForNetworkIdle({ idleTime: 150 })
  assert.ok(calls.some(([, path]) => path === '/update/check?force=1'))
  assert.deepEqual(calls.filter(([method]) => method !== 'GET'), [])
})

test('重载等待只提示核对新后台，切换后若仍是旧版则不刷新、不重复安装', requirements, async t => {
  const st = { version: '2.0.0-dive.13', config: {} }
  const task = { id: 'new', phase: 'done', version: '2.0.0-dive.17', pendingReload: true,
    startedAt: Date.now() - 60000, reloadStartedAt: Date.now() }
  let again = false
  const { page, calls, show } = await consolePage(t, path => {
    if (path === '/panel/v2/install') return again
      ? { ok: true, active: { id: task.id, version: task.version, runtimeVersion: st.version } }
      : { ok: true, task }
    return { ok: true, newer: true, latest: task.version, current: st.version }
  })
  let navigations = 0
  page.on('framenavigated', () => navigations++)
  await show('UpdateNotes', { st })
  await page.waitForFunction(() => document.body.innerText.includes('可离开本页'))
  assert.doesNotMatch(await page.evaluate(() => document.body.innerText), /无法取消|安装完成|已是最新|立即更新/)
  again = true
  await page.waitForFunction(() => document.body.innerText.includes('后台仍报告 v2.0.0-dive.13'))
  assert.equal(navigations, 0)
  assert.equal(await page.$('[role=progressbar]'), null)
  assert.deepEqual(calls.filter(([method]) => method !== 'GET'), [])
})

test('同一安装任务等新后台和插件启动完成后只刷新一次，不再提交安装请求', requirements, async t => {
  const st = { version: '2.0.0-dive.13', config: {} }
  const task = { id: 'switch', phase: 'done', pendingReload: true, version: '2.0.0-dive.17',
    installedCommit: 'a'.repeat(40), reloadStartedAt: Date.now() }
  const active = { id: task.id, version: task.version, runtimeVersion: task.version, commit: task.installedCommit }
  let stage = 'waiting'
  const { page, calls, show } = await consolePage(t, path => {
    if (path === '/panel/v2/install') return stage === 'waiting'
      ? { ok: true, task } : { ok: true, active: { ...active, booting: stage === 'booting' } }
    return { ok: true, newer: stage !== 'ready', latest: task.version, current: stage === 'ready' ? task.version : st.version }
  })
  let navigations = 0
  page.on('framenavigated', () => navigations++)
  await show('UpdateNotes', { st })
  await page.waitForFunction(() => document.body.innerText.includes('可离开本页'))
  const check = () => page.waitForResponse(r => r.url().endsWith('/panel/v2/install'))
  stage = 'booting'
  await check()
  await check()
  assert.equal(navigations, 0)
  const next = page.waitForNavigation({ waitUntil: 'domcontentloaded' })
  stage = 'ready'
  await next
  await page.addScriptTag({ content: script })
  const loaded = check()
  await show('UpdateNotes', { st: { ...st, version: task.version } })
  await loaded
  await page.waitForFunction(() => document.body.innerText.includes('已是最新'))
  assert.equal(navigations, 1)
  assert.deepEqual(calls.filter(([method]) => method !== 'GET'), [])
})

test('DAU 跨午夜分段，同图消息线不断开，可以逐小时读取真实值', requirements, async t => {
  const { page, show } = await consolePage(t, () => undefined)
  const hours = [1, 10, 1, 20].map((dau, i) => ({
    at: Date.UTC(2027, 0, 1, 14 + i), day: i < 2 ? '2027-01-01' : '2027-01-02',
    hour: (22 + i) % 24, received: i + 1, sent: 2, dau,
  }))
  await page.emulateTimezone('America/Los_Angeles')
  await show('Activity', { stats: { activity: { hours } } })
  const graph = await page.waitForSelector('.ab-activity-graph')
  const paths = await graph.$$eval('svg path[stroke-width="2.2"]', paths => paths.map(p => p.getAttribute('d')))
  assert.deepEqual(paths.map(d => d.match(/M/g).length), [1, 1, 2])
  assert.match(paths[2], /M300 110 C/)
  for (const width of [1280, 390]) {
    await page.setViewport({ width, height: 800 })
    const layout = await graph.evaluate(el => {
      const svg = el.querySelector('svg')
      const [end, start] = Array.from(el.querySelectorAll('i[aria-hidden]'), dot => dot.getBoundingClientRect())
      return {
        visible: [...svg.querySelectorAll('path[stroke-width="2.2"]')].every(p => getComputedStyle(p).stroke !== 'none'),
        fits: Math.abs(svg.getBoundingClientRect().width - el.clientWidth) < 1,
        separated: end.right < start.left && end.bottom < start.top && start.width > 0,
      }
    })
    assert.deepEqual(layout, { visible: true, fits: true, separated: true })
  }
  await graph.focus()
  for (const [key, expected] of [['Home', '22:00'], ['ArrowRight', '23:00'], ['ArrowRight', '00:00'], ['End', '01:00']]) {
    await page.keyboard.press(key)
    await page.waitForFunction(expected => document.querySelector('.ab-activity-graph output')?.innerText.startsWith(expected), {}, expected)
    const sample = hours.find(row => row.hour === Number(expected.slice(0, 2)))
    const label = await graph.evaluate(el => el.getAttribute('aria-valuetext'))
    assert.ok(label.endsWith('DAU ' + sample.dau), label)
  }
  await show('Activity', { stats: { activity: { hours: [hours[2]] } } })
  await page.waitForFunction(() => document.querySelector('.ab-activity-graph')?.getAttribute('aria-valuemax') === '1')
  const midnight = await page.$eval('.ab-activity-graph path[stroke-dasharray]', el => el.getAttribute('d'))
  assert.match(midnight, /^M0 110 C.* 300 /)
})

test('同号双实例的选择只存在浏览器，刷新并在记忆与心情之间切换时沿用，离线删除后留空', requirements, async t => {
  const bots = ['A', 'B', 'C'].map(id => ({
    id, platform: 'satori', selfId: 'same', status: id === 'C' ? 'offline' : 'online', nickname: 'Bot ' + id,
  }))
  const st = {
    config: { mood: { enabled: true, base: 60, halfLifeHours: 3, emotions: [] }, memory: { vector: {}, rerank: {} } },
    modules: [{ id: 'mood', running: 'builtin' }, { id: 'memory', running: 'builtin' }],
    connections: bots,
    moodBots: [{ platform: 'satori', botId: 'gone', status: 'online', nickname: 'Bot gone' }],
  }
  const { page, calls, show, refresh } = await consolePage(t, path => {
    if (path === '/mood/bots') return { ok: true, bots: st.moodBots }
    if (path.startsWith('/mood/history')) return { ok: true, history: [] }
    if (path.startsWith('/memory/long-term?')) return { ok: true, items: [], total: 0 }
  })
  const select = '[aria-label="查看机器人档案"]'
  const memory = () => show('MemoryTab', { st, memoryView: 'longTerm' })
  const selection = () => page.$eval(select, el => el.innerText)
  const stored = () => page.evaluate(() => localStorage.getItem('aurabot.mood.selectedBot'))
  const scoped = () => calls.filter(([, url]) => /^\/(memory\/long-term|mood\/history)/.test(url))
    .map(([, url]) => new URL(url, 'https://console.test').searchParams.get('botId'))
  await memory()
  await page.waitForSelector(select, { visible: true })
  assert.match(await selection(), /请选择在线机器人/)
  await page.click(select)
  await page.waitForSelector('[role=option]')
  const options = await page.$$eval('[role=option]', els => els.map(el => el.innerText))
  assert.equal(options.length, 4)
  assert.doesNotMatch(options.join(','), /Bot C|Bot gone/)
  await clickLabel(page, '[role=option]', 'Bot B')
  await page.waitForNetworkIdle({ idleTime: 150 })
  assert.equal(await stored(), '["satori","B"]')
  assert.deepEqual(scoped(), ['B'])
  await refresh()
  await show('Mood', { st })
  await page.waitForSelector('.ab-mood-bot-context')
  await page.waitForNetworkIdle({ idleTime: 120 })
  assert.deepEqual(scoped(), ['B', 'B'])
  assert.match(await page.$eval('.ab-mood-bot-context', el => el.innerText), /Bot B/)
  await clickLabel(page, '.ab-mood-bot-card [role=tab]', 'Bot A')
  await page.waitForNetworkIdle({ idleTime: 120 })
  assert.equal(await stored(), '["satori","A"]')
  await memory()
  await page.waitForSelector(select)
  await page.waitForNetworkIdle({ idleTime: 120 })
  assert.match(await selection(), /Bot A/)
  assert.deepEqual(scoped(), ['B', 'B', 'A', 'A'])
  st.connections[0].status = 'offline'
  await memory()
  await page.waitForFunction(s => document.querySelector(s)?.innerText.includes('请选择在线机器人'), {}, select)
  st.connections.shift()
  await show('Mood', { st })
  await page.waitForFunction(() => document.body.innerText.includes('请选择在线机器人'))
  assert.equal(await page.$('.ab-mood-bot-context'), null)
  await page.waitForNetworkIdle({ idleTime: 150 })
  assert.deepEqual(scoped(), ['B', 'B', 'A', 'A'])
  assert.ok(calls.every(([method]) => method === 'GET'))
})

test('镜像配置能在真实表单中新增、校验、修改用途和删除，不破坏已有线路', requirements, async t => {
  const { page, calls, show } = await consolePage(t, () => undefined)
  const github = { proxyEnabled: true, proxies: ['hk'], custom: [] }
  await show('DownloadMirrors', { st: { config: { github } } })
  await clickLabel(page, 'button,summary', '下载镜像')
  await clickLabel(page, 'button', '添加镜像')
  const address = '[aria-label="镜像地址 1"]'
  await page.waitForSelector(address, { visible: true })
  await page.type(address, 'http://bad.test/')
  await page.waitForSelector('.ab-download-mirror [role=alert]')
  await page.$eval(address, el => el.select())
  await page.keyboard.press('Backspace')
  assert.equal(await page.$eval(address, el => el.value), '')
  const url = 'https://mirror.example/{url}'
  await page.type(address, url)
  assert.equal(await page.$eval(address, el => el.value), url)
  await page.waitForSelector('.ab-download-mirror [role=alert]', { hidden: true })
  await page.click('[aria-label="镜像用途 1"]')
  await clickLabel(page, '[role=option]', '仅内置协议端')
  await page.waitForFunction(() => window.draft.github.custom[0].scope === 'notrainmeow')
  assert.deepEqual(await page.evaluate(() => window.draft.github), {
    ...github, custom: [{ scope: 'notrainmeow', url }],
  })
  await clickLabel(page, '.ab-download-mirror button', '移除')
  await page.waitForSelector(address, { hidden: true })
  assert.deepEqual(await page.evaluate(() => window.draft.github), github)
  assert.deepEqual(calls.filter(([method]) => method !== 'GET'), [])
})
