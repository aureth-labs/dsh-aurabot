// Skip detached targets when a page unmounts during an interaction.
export function motionAllowed(element: Element | null) {
  return !!element && element.isConnected !== false
}

// Wait for the *current* collapse, including its cancellation. No listener or
// timeout is needed when the theme disables transitions or the page is hidden.
export function afterTransition(element: HTMLElement, property: string, done: () => void) {
  const transition = element.getAnimations?.().find(animation =>
    'transitionProperty' in animation && animation.transitionProperty === property)
  if (!transition) {
    done()
    return
  }
  let active = true
  const finish = () => { if (active) done() }
  void transition.finished.then(finish, finish)
  return () => { active = false }
}

export function playMotion(element: HTMLElement | null, frames: Keyframe[], options: KeyframeAnimationOptions) {
  if (!element?.animate || !motionAllowed(element)) return
  return element.animate(frames, { easing: 'cubic-bezier(.19,.83,.24,1)', ...options })
}
