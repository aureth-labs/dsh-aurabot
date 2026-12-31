// The host can move or scale the whole panel without resizing its headings.
// Measure in the positioned panel's own layout coordinates, just like the stack.
export function observeFeedbackHeader(stack: HTMLElement | null) {
  const root = stack?.closest<HTMLElement>('.ab-root')
  if (!root) return
  const headings = Array.from(root.querySelectorAll<HTMLElement>('.ab-topbar, .ab-view-heading'))
  const position = () => {
    let bottom = 0
    for (const heading of headings) {
      let edge = heading.offsetHeight
      if (!edge) continue
      let node: HTMLElement | null = heading
      while (node && node !== root) {
        edge += node.offsetTop
        node = node.offsetParent as HTMLElement | null
        if (node && node !== root) edge += node.clientTop
      }
      if (node === root) bottom = Math.max(bottom, edge)
    }
    if (bottom) stack.style.setProperty('--feedback-header', bottom + 8 + 'px')
    else stack.style.removeProperty('--feedback-header')
  }
  position()
  if (typeof ResizeObserver === 'undefined') return
  const observer = new ResizeObserver(position)
  observer.observe(root)
  for (const heading of headings) observer.observe(heading)
  return () => observer.disconnect()
}
