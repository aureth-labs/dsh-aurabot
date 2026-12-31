import { purposeFailureCode, purposeRunResult } from '../../src/chat/proactive-results.ts'

type Status = {
  id: string
  name?: string
  key?: string
  enabled?: boolean
  error?: string
  errors?: { label: string; message: string }[]
  serviceState?: string
  serviceError?: string
  instances?: Status[]
}

export function moduleFailures(modules: Status[]) {
  const failures = new Map<string, string>()
  for (const mod of modules) {
    if (!mod || mod.enabled === false) continue
    for (const row of [mod, ...(mod.instances || [])]) {
      if (row.enabled === false) continue
      const recent = row.errors?.[0]
      const reason = row.error || (row.serviceState === 'failed' && (row.serviceError || '服务检测失败')) ||
        (recent?.message && (recent.label + '出错，' + recent.message))
      if (!reason) continue
      const label = (mod.name || mod.id) + (row === mod ? '' : ' · ' + row.id)
      const hint = /Cannot find module .*public-api\.[jt]s/i.test(reason)
        ? '请完全退出 DSH（含托盘）后重新启动。' : ''
      // Provider payloads can contain private text and a changing request ID. A
      // repeated account failure should not reset the alert's dismissal timer.
      const failureCode = purposeFailureCode(reason)
      const detail = failureCode === 'account' || failureCode === 'account-403'
        ? purposeRunResult({ outcome: 'failed', failureCode }).message
        : hint + reason
      failures.set(row.key || (row === mod ? mod.id : mod.id + '@' + row.id), label + '：' + detail)
    }
  }
  return failures
}

export function groupedFailures(messages: string[]) {
  const sources = new Map<string, Set<string>>()
  for (const message of messages) {
    const split = message.indexOf('：')
    const cause = message.slice(split + 1)
    if (!sources.has(cause)) sources.set(cause, new Set())
    sources.get(cause).add(message.slice(0, split))
  }
  return [...sources].map(([cause, labels]) => {
    const summary = [...labels].slice(0, 3).join('、') + (labels.size > 3 ? '等' : '')
    return summary + '：' + cause
  })
}
