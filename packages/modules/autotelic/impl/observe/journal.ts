import { parseClock } from '../../../../../src/core/support/time/clock.ts'
import { JOURNAL_DEFAULTS } from '../../journal-settings.ts'
import { readAuditDay } from './audit.ts'
import { buildDailyPage, dayKey, distillDream, dreamDue, reviewDue } from './reflect.ts'

// 账本按末次活动归日。凌晨做梦回看前一个自然日的同一时刻至今，不被零点截断。
export async function writeDueJournal({
  tasks, settings, journal, auditDir, active, note, at = Date.now(),
}) {
  if (!tasks.length) return
  const yesterday = new Date(at)
  yesterday.setDate(yesterday.getDate() - 1)
  const today = dayKey(at)
  const previous = dayKey(yesterday.getTime())
  const updated = (t) => Number(t.updatedAt || t.createdAt)
  const recent = tasks.filter(t => updated(t) <= at && updated(t) >= yesterday.getTime())
  const audits = new Map<string, any[]>()
  async function toolCount(days: string[], since = 0) {
    let count = 0
    for (const day of days) {
      if (!audits.has(day)) audits.set(day, await readAuditDay(auditDir, day))
      count += audits.get(day).filter(row =>
        (row.kind === 'tool/call' || row.kind === 'tool/intent') &&
        (!since || Date.parse(row.at) >= since),
      ).length
    }
    return count
  }
  function save(sub: string, day: string, text: string) {
    // 读取审计期间可能切换人格或重载插件。独占创建同时保护旧日志和手工编辑。
    if (!active()) return
    if (journal.write(sub, day, text, true)) {
      const kind = sub === 'daily' ? 'autotelic/daily' : 'autotelic/dream'
      note({ kind, args: { day }, outcome: '已写入' })
    } else if (!journal.exists(sub, day)) {
      throw Error('无法写入 ' + sub + '/' + day + '.md，请检查数据目录权限和剩余空间')
    }
  }

  // 只补昨天缺失的一页，避免升级时反复扫描整个历史账本。
  for (const day of [today, previous]) {
    const rows = tasks.filter(t => updated(t) <= at && dayKey(updated(t)) === day)
    if (!rows.length || journal.exists('daily', day)) continue
    const closedToday = rows.filter(t => t.status !== 'active').length
    const checkAt = day === today ? at : new Date(at).setHours(0, 0, 0, 0) - 1
    if (!reviewDue({ settings, tasks: rows, closedToday, at: checkAt }).due) continue
    const actionsToday = await toolCount([day])
    save('daily', day, buildDailyPage({ date: day, tasks: rows, actionsToday }))
  }
  if (!recent.length || !dreamDue({ settings, at })) return
  const from = parseClock(settings.dreamFrom, JOURNAL_DEFAULTS.dreamFrom)
  // 跨午夜的同一个时段只写一次，以开始日期为准。
  const day = at < new Date(at).setHours(from.hh, from.mm, 0, 0) ? previous : today
  if (journal.exists('dreams', day)) return
  const auditToday = await toolCount([previous, today], yesterday.getTime())
  const lines = distillDream({ tasks: recent, auditToday })
  save('dreams', day, lines.map(line => '- ' + line).join('\n'))
}
