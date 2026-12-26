import test from 'node:test'
import assert from 'node:assert/strict'
import { trackPointerLight } from '../../client/core/ui/pointer-light.ts'

test('光晕合并同帧定位，左键按下和释放后保持可见，触屏及卸载后不追踪', t => {
  const root = new EventTarget()
  let pending
  const view = Object.assign(new EventTarget(), {
    requestAnimationFrame(fn) {
      assert.equal(pending, undefined)
      pending = fn
      return 1
    },
    cancelAnimationFrame() { pending = undefined },
  })
  let reads = 0
  const layer = { parentElement: root, getBoundingClientRect() { reads++; return { left: 40, top: 90 } } }
  const light = { parentElement: layer, style: {}, ownerDocument: { defaultView: view } }
  const prev = globalThis.ResizeObserver
  globalThis.ResizeObserver = class { observe() {} disconnect() {} }
  t.after(() => {
    if (prev) globalThis.ResizeObserver = prev
    else delete globalThis.ResizeObserver
  })
  const release = trackPointerLight(light)
  const move = (x, pointerType = 'mouse', buttons = 0) => root.dispatchEvent(Object.assign(
    new Event('pointermove'), { clientX: x, clientY: 120, pointerType, buttons }))
  const flush = () => { const paint = pending; pending = undefined; paint() }
  move(50)
  move(110)
  flush()
  assert.equal(light.style.transform, 'translate3d(70px,30px,0)')
  assert.equal(pending, undefined)
  move(90)
  flush()
  assert.equal(reads, 1)
  move(80)
  const press = (type, buttons, pointerType = 'mouse') => root.dispatchEvent(Object.assign(
    new Event(type), { clientX: 80, clientY: 120, pointerType, buttons, button: 0 }))
  press('pointerdown', 1)
  flush()
  assert.equal(light.style.opacity, '1')
  press('pointerup', 0)
  flush()
  assert.equal(light.style.opacity, '1')
  assert.equal(light.style.transform, 'translate3d(40px,30px,0)')
  press('pointerdown', 1, 'touch')
  assert.equal(light.style.opacity, '0')
  move(60, 'touch')
  move(70, 'mouse', 1)
  assert.equal(pending, undefined)
  move(80)
  release()
  move(90)
  assert.equal(pending, undefined)
})
