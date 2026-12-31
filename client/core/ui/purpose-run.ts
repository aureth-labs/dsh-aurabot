import { post } from '../api/api.ts'

export const purposeOwnerPreference = 'purpose.owner'

export function storedPurposeOwner(selected: string, row: { platform: string; botId: string }) {
  if (!selected) return ''
  try {
    const saved = JSON.parse(selected)
    // Keep a stale choice for this instance unmatched, so a different login requires confirmation.
    return saved?.platform === row.platform && saved?.botId === row.botId ? selected : ''
  } catch {
    return ''
  }
}

export function purposeChoiceKey(choices: { value: string; primary?: boolean }[], selected: string) {
  if (!selected) {
    if (choices.length === 1) return choices[0].value
    // A single owner with delegated admins retains the existing owner default.
    const primary = choices.filter(option => option.primary)
    return primary.length === 1 ? primary[0].value : ''
  }
  // The value includes the platform, adapter instance, logged-in bot and recipient.
  // Never silently switch to a different account when the selected bot goes offline.
  return choices.find(option => option.value === selected)?.value || ''
}

export async function runPurpose(path: '/purpose/fire' | '/panel/purpose/run', target, toast, go) {
  const logs = go ? { label: '查看日志', run: () => go('logs') } : undefined
  try {
    const result = await post(path, { target })
    const ok = result?.ok === true
    const message = result?.message || '没有收到有效的执行结果'
    const style = ok ? result.outcome === 'silent' ? 'info' : 'ok' : result?.investigate === false ? 'warn' : 'err'
    toast('主动私聊 · ' + message, style, style === 'err' ? logs : undefined)
  } catch {
    toast('主动私聊 · 未能获取执行结果，请先核对聊天记录', 'err', logs)
  }
}
