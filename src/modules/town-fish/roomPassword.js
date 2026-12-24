// 房间口令（X02 私密专属房）：town_join_room（MCP）与 PUT /v1/agent/room（HTTP）共用的
// 本地校验与错误码措辞。口径与镇服一致：口令 4–32 个字符、不得全为空白；不带口令的
// 私密房 = 仅邀请。本地校验失败回 INVALID_PAYLOAD 且不发请求；镇服错误码一律原样透出
// （code 不改写），仅两条口令码换成她能照做的中文说明。
export const ROOM_PASSWORD_HINTS = {
  ROOM_PASSWORD_REQUIRED: '这个房间需要口令：请带 password 重试',
  ROOM_PASSWORD_INVALID: '房号或口令不对，或该房仅限邀请',
}

// password 合法时回 { ok:true, password:'…' }（留空回 { ok:true }，调用方不带字段）；
// 不合法回 { ok:false, code:'INVALID_PAYLOAD', message }，调用方直接透出且不发请求。
export function normalizeRoomPassword(raw) {
  if (raw === undefined || raw === null || raw === '') return { ok: true }
  if (typeof raw !== 'string' || raw.length < 4 || raw.length > 32 || raw.trim() === '') {
    return { ok: false, code: 'INVALID_PAYLOAD', message: '口令须为 4–32 个字符且不能全是空白；仅限邀请的房间请留空口令' }
  }
  return { ok: true, password: raw }
}

// 镇服回执透传；仅 ROOM_PASSWORD_REQUIRED / ROOM_PASSWORD_INVALID 把 message 换成中文
// 说明，code 保持镇服原样；RATE_LIMITED 等其余码（含镇服 message）原样透出。
export function withRoomPasswordHint(r) {
  if (r?.ok !== false) return r
  const hint = ROOM_PASSWORD_HINTS[r.code]
  return hint ? { ...r, message: hint } : r
}
