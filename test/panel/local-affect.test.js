import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { buildSync } from 'esbuild'
import { ROOT, AFFECT_ENTRY, baseOptions, wrapAffect } from '../../scripts/client-options.mjs'
import { clientBundleText } from '../helpers/client-bundle.js'
import { loadPanel } from '../helpers/panel-render.js'

test('本地组件包独立加载，沿用宿主 React 和主题，首页没有打入整套组件', async () => {
  const { outputFiles, metafile, warnings } = buildSync({
    ...baseOptions, absWorkingDir: ROOT, entryPoints: [AFFECT_ENTRY], metafile: true,
  })
  assert.deepEqual(warnings, [])
  const inputs = new Set(Object.keys(metafile.inputs))
  for (const name of readdirSync(join(ROOT, 'client/openaffectui/ui'))) {
    if (name.endsWith('.tsx')) assert.ok(inputs.has('client/openaffectui/ui/' + name), name)
  }
  const src = wrapAffect(outputFiles[0].text)
  const host = clientBundleText()
  assert.doesNotMatch(host, /function QuizQuestion\(|function BookCard\(|function Certificate\(/)
  assert.match(host, /\/modules\/affect\.js\?v=/)
  const { default: create } = await import('data:text/javascript;base64,' + Buffer.from(src).toString('base64'))
  const React = {
    createElement: (type, props, ...children) => ({ type, props, children }),
    createContext: value => ({ value }), forwardRef: f => f, memo: f => f,
    useRef: current => ({ current }), useState: value => [value, () => {}],
    useEffect() {}, useLayoutEffect() {}, isValidElement: node => !!node?.type,
  }
  const kit = create(React)
  for (const name of ['ChatBar', 'ChatBubble', 'Button', 'Switch', 'Disclosure', 'FlashCard', 'BookCard', 'Meter']) {
    assert.equal(typeof kit[name], 'function', name)
  }
  const wrapped = kit.Button({ children: '保存' })
  assert.equal(typeof wrapped.type, 'function')
  const result = wrapped.type({ ...wrapped.props, children: wrapped.children[0] })
  assert.equal(result.type, 'button')
  assert.ok(result.children.some(child => child?.children?.includes('保存')))
  assert.match(kit.panelStyles, /:where\(:scope\) \.chb/)
  assert.doesNotMatch(kit.panelStyles, /@import\s|url\(\s*['"]?https?:/i)
  const baseFiles = new Set(['accordion', 'choice', 'states', 'ui', 'flash-card', 'shimmer'])
  for (const name of readdirSync(join(ROOT, 'client/openaffectui/styles'))) {
    if (name.endsWith('.css') && !baseFiles.has(name.slice(0, -4))) {
      assert.ok(inputs.has('client/openaffectui/styles/' + name), name)
    }
  }
})

test('扩展面板共享加载中的组件包，失败后换地址重试，成功后不重复请求', async () => {
  const { createAffectLoader } = loadPanel(['createAffectLoader']).panelTest
  const attempts = []
  const kit = { Button() {}, panelStyles: 'test' }
  const loader = createAffectLoader(async url => {
    attempts.push(url)
    if (attempts.length === 1) throw Error('offline')
    return { default: () => kit }
  })
  assert.equal(loader.current(), undefined)
  assert.equal(attempts.length, 0)
  const first = loader.load()
  assert.equal(first, loader.load())
  await assert.rejects(first, /offline/)
  assert.equal(await loader.load(), kit)
  assert.equal(loader.current(), kit)
  assert.equal(await loader.load(), kit)
  assert.equal(attempts.length, 2)
  assert.notEqual(attempts[0], attempts[1])
  for (const url of attempts) assert.match(url, /^\/aurabot\/api\/modules\/affect\.js\?v=/)
})
