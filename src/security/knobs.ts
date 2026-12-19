// Pins one DSH session's sandbox mode and approval policy, then reads them back.
// Both setters are plain session events (DSH: setSandboxMode, setApprovalPolicy).
// Returns false when the host cannot confirm the result, so callers fail closed.
export function pinSessionKnobs(
  session: any,
  want: { sandbox: string; approval: string },
  service: (name: string) => any,
): boolean {
  const sandbox = service('sandboxPolicy')
  const approval = service('approval')
  if (typeof session?.append !== 'function' || typeof sandbox?.overrideOf !== 'function' ||
      typeof approval?.overrideOf !== 'function') return false
  try {
    if (sandbox.overrideOf(session) !== want.sandbox) session.append('sandbox/mode', { mode: want.sandbox })
    if (approval.overrideOf(session) !== want.approval) session.append('approval/policy', { policy: want.approval })
    return sandbox.overrideOf(session) === want.sandbox && approval.overrideOf(session) === want.approval
  } catch {
    return false
  }
}
