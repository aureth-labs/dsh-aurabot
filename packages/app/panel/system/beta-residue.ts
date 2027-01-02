import { isHostOwner } from '../../../../src/core/runtime/host-owner.ts'
import { inspectBetaData } from '../../backup/beta-residue.ts'

export function registerBetaResidue({ http, ctx }) {
  http.route('/data/v2-beta', req => {
    if (!isHostOwner(ctx, req)) return { ok: false, message: '请使用 DSH 所有者会话检查测试版数据。' }
    if (req.method !== 'GET') return { ok: false, message: 'v2 目录已用于统一存储，不能移出。' }
    return { ok: true, ...inspectBetaData() }
  })
}
