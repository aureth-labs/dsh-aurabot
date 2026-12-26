import { DatabaseSync } from 'node:sqlite'
import { dataDir } from '../../../src/core/store/index.ts'
import type { PluginContext } from '../../../src/types/plugin/ctx.ts'

export const name = '数据库 · SQLite'
export const usage =
  'SQLite 在本机保存数据。插件通过 database 读写数据，切换存储驱动时会先迁移并校验数据。'
export const description = '将插件数据保存在本机 SQLite 文件中。切换存储驱动时迁移并校验当前数据。'
export const kind = 'service'
export const openDatabaseBackend = () => ({ path: dataDir('database.sqlite') })
export function apply(ctx: PluginContext) {
  const { path } = openDatabaseBackend()
  ctx.provide('database-backend', { path })
  return {
    testService() {
      const connection = new DatabaseSync(path)
      try {
        connection.prepare('SELECT count(*) FROM sqlite_schema').get()
      } finally {
        connection.close()
      }
      return { ok: true, message: 'SQLite 数据库可打开并查询' }
    },
  }
}
