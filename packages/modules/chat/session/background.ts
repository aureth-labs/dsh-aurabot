import { readJson, writeJson } from '../../../../src/core/store/index.ts'
import { sessionKey } from '../context/context.ts'

interface OpenJob {
  owner: string
  room: string
  label: string
  // Cut off by a restart; the chat has not been told yet.
  lost?: boolean
}

// Background commands that chat sessions leave running. DSH tells the session when one
// settles, but a job cut off by a restart never reports. On the next start each chat hears
// once that the result is unknown, and nothing is run again.
export function createBackgroundLedger({ dsh, file, chatOfSession, log }) {
  const jobs: Record<string, OpenJob> = {}
  for (const [id, job] of Object.entries<OpenJob>(readJson(file, {})))
    if (job?.room) jobs[id] = { ...job, lost: true }

  const save = () => {
    try {
      writeJson(file, jobs)
    } catch (error) {
      log.warn('后台作业记录写入失败：', error?.message)
    }
  }
  save()

  function watch() {
    let registry
    try {
      registry = dsh.get?.('jobs') ?? dsh.jobs
    } catch {}
    if (!registry?.events?.subscribe) return () => {}
    return registry.events.subscribe({ owners: 'all' }, (event) => {
      const job = event?.job
      const owner = sessionKey(job?.owner)
      if (!job?.id || !owner) return
      if (event.type === 'registered') {
        const room = chatOfSession(owner)
        if (!room || room.startsWith('system:')) return
        jobs[job.id] = { owner, room, label: String(job.label || job.id).slice(0, 80) }
        save()
      } else if (event.type === 'settled' && event.cause !== 'teardown' && jobs[job.id] && !jobs[job.id].lost) {
        // A teardown means the process or session is going away: the outcome stays unknown.
        delete jobs[job.id]
        save()
      }
    })
  }

  // Tells each chat about jobs the last run never finished. A chat stays on record until told.
  function reportLeftover(notify: (room: string, text: string) => unknown) {
    const rooms = new Map<string, string[]>()
    for (const [id, job] of Object.entries(jobs))
      if (job.lost) rooms.set(job.room, [...(rooms.get(job.room) || []), id])
    for (const [room, ids] of rooms) {
      const labels = ids.map((id) => jobs[id].label)
      void Promise.resolve(notify(room,
        `重启前在后台运行的命令（${labels.join('、')}）已中断，结果未知，没有自动重跑。需要的话请再说一次。`,
      )).then((sent) => {
        // sendText gives null when the message neither went out nor reached the outbox.
        if (sent == null || sent === false) return
        for (const id of ids) delete jobs[id]
        save()
      }, () => {})
    }
  }

  return { watch, reportLeftover }
}
