/** 只在本次长按已拾取项目后拦截单指滑动。轻扫和双指缩放继续交给浏览器。 */
export function watchTouchDrag(row: HTMLElement, dragging: () => boolean) {
  const move = (event: TouchEvent) => {
    if (event.cancelable && event.touches.length === 1 && dragging()) event.preventDefault()
  }
  row.addEventListener('touchmove', move, { passive: false })
  return () => row.removeEventListener('touchmove', move)
}
