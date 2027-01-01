// Only pass classification codes across the panel boundary. Provider errors may include
// the request, credentials or private conversation text.
export function purposeFailureCode(error: unknown) {
  const e = error as { status?: number; code?: string; message?: string }
  const text = [e?.status, e?.code, e?.message ?? error].join(' ')
  if (/account_unavailable|session account unavailable|模型.{0,12}403.{0,12}账号(?:暂时)?不可用/i.test(text))
    return /\b403\b/.test(text) ? 'account-403' : 'account'
  if (/\b403\b/.test(text)) return 'forbidden'
  if (/\b401\b/.test(text)) return 'unauthorized'
  if (/\b429\b/.test(text)) return 'busy'
  if (/timed?\s*out|etimedout|超时/i.test(text)) return 'timeout'
  if (/fetch failed|econnreset|econnrefused|enotfound|网络/i.test(text)) return 'network'
  return 'unknown'
}

// The legacy chat hub reports the rendered text, plus any failed/queued segments.
// A non-empty `sent` cannot by itself mean that the full turn was delivered.
export function purposeDeliveryOutcome(result: any) {
  const sent = typeof result?.sent === 'string' ? Boolean(result.sent.trim()) : result?.sent === true
  if (result?.partial) return 'delivery-partial'
  if (result?.failed || result?.ok === false || result?.queued || result?.queuedTypes?.length)
    return sent ? 'delivery-partial' : 'delivery-failed'
  if (sent) return 'sent'
  return result?.silent || (result?.sent === '' && result?.failed === 0) ? 'silent' : 'delivery-failed'
}

const failures = new Map([
  ['account-403', '模型账号不可用（403），请检查模型服务的会话绑定和账号池'],
  ['account', '模型账号不可用，请检查模型服务的会话绑定和账号池'],
  ['forbidden', '模型服务拒绝访问（403），请检查账号权限'],
  ['unauthorized', '模型服务认证失败（401），请检查凭据'],
  ['busy', '模型服务请求过于频繁（429），请稍后再试'],
  ['timeout', '模型请求超时'],
  ['network', '无法连接模型服务'],
])
const messages = new Map([
  ['sent', '已经去找你了'],
  ['silent', '本轮没有发送消息'],
  ['disabled', '主动私聊开关已关闭'],
  ['muted', '主人已在私聊中要求暂停联系'],
  ['disliked', '当前关系设置不允许主动联系'],
  ['select-owner', '请重新选择在线机器人和主人账号'],
  ['no-owner', '没有在线的主人私聊连接'],
  ['unavailable', '账号已离线或配置已变更'],
  ['delivery-partial', '仅部分消息收到回执，未重复发送，请核对聊天记录'],
  ['delivery-skipped', '会话或草稿已失效，发送前已跳过'],
  ['delivery-unknown', '已尝试发送，回执不明，未自动重发，请核对聊天记录'],
  ['delivery-failed', '发送失败，请查看日志'],
  ['skipped-busy', '会话正在处理中，请稍后再试'],
  ['skipped-cooldown', '会话仍在冷却，请稍后再试'],
  ['skipped-materials', '暂时没有足够的聊天素材'],
  ['skipped-no-candidate', '暂时没有合适的话题'],
  ['skipped-topic-closed', '当前话题已结束'],
  ['waiting-inbound', '正在等待对方回复'],
])

export function purposeRunResult(run?: { outcome?: string; failureCode?: string } | null) {
  const outcome = run?.outcome || 'unknown'
  const failure = outcome === 'failed' ? failures.get(run?.failureCode) : undefined
  const message = outcome === 'failed'
    ? '生成失败' + (failure ? '，' + failure : '')
    : messages.get(outcome)
  const ok = outcome === 'sent' || outcome === 'silent'
  const investigate = !message || outcome === 'failed' || ['delivery-failed', 'delivery-partial', 'delivery-unknown'].includes(outcome)
  return {
    ok, outcome, investigate,
    message: message || '没有收到有效的执行结果',
  }
}
