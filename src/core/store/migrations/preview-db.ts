import { closeSync, openSync, readSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const quote = (name: string) => '"' + name.replaceAll('"', '""') + '"'

function sqlite(file: string) {
  const header = Buffer.alloc(16)
  const fd = openSync(file, 'r')
  try {
    readSync(fd, header)
    return header.toString() === 'SQLite format 3\0'
  } finally {
    closeSync(fd)
  }
}

// Work only on closed copies, with their own WAL. Never mix sidecars from
// different versions. Let the newer schema and primary/unique keys win.
export function mergeDatabase(current: string, older: string) {
  if (!sqlite(current) || !sqlite(older)) return
  const db = new DatabaseSync(current)
  try {
    db.exec('PRAGMA trusted_schema=OFF')
    db.prepare('ATTACH DATABASE ? AS older').run(older)
    const tables = (schema: string) => new Set(db.prepare('PRAGMA ' + schema + '.table_list').all()
      .filter(row => row.type === 'table' && !String(row.name).startsWith('sqlite_'))
      .map(row => String(row.name)))
    const columns = (schema: string, name: string) => db.prepare('PRAGMA ' + schema + '.table_info(' + quote(name) + ')').all()
    const present = tables('main')
    const occupied = db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type IN ('table','index','view') AND name=? COLLATE NOCASE")
    db.exec('BEGIN IMMEDIATE; PRAGMA defer_foreign_keys=ON')
    for (const name of tables('older')) {
      const table = quote(name)
      if (!present.has(name)) {
        // A newer plugin may have replaced an old table with a view or reused
        // its index name. Do not drop that object or abort unrelated imports.
        if (occupied.get(name)) continue
        // sqlite_schema stores the original, normalized CREATE statement.
        // prepare runs just this one statement. Never restore triggers/views.
        const sql = db.prepare("SELECT sql FROM older.sqlite_schema WHERE type='table' AND name=?").get(name)?.sql
        if (typeof sql !== 'string' || !/^CREATE TABLE /i.test(sql)) continue
        db.prepare(sql).run()
        for (const row of db.prepare("SELECT name, sql FROM older.sqlite_schema WHERE type='index' AND tbl_name=?").all(name))
          if (typeof row.sql === 'string' && /^CREATE (?:UNIQUE )?INDEX /i.test(row.sql) && !occupied.get(row.name))
            db.prepare(row.sql).run()
      } else if (db.prepare("SELECT 1 FROM main.sqlite_schema WHERE type='trigger' AND tbl_name=?").get(name)) continue
      const source = new Set(columns('older', name).map(row => String(row.name)))
      const dest = columns('main', name)
      if (dest.some(row => row.pk && !source.has(String(row.name)))) continue
      const shared = dest.map(row => String(row.name)).filter(col => source.has(col))
      if (!shared.length) continue
      if (name === 'chat_journal' && ['scope', 'day', 'at', 'payload'].every(col => source.has(col) && shared.includes(col))) {
        // The row number is local to a database. Two unrelated messages can
        // both be #1; the same copied message should be imported only once.
        db.exec('CREATE TEMP TABLE seen_messages AS SELECT scope, day, at, payload FROM main.chat_journal')
        db.exec('CREATE INDEX temp.seen_time ON seen_messages(scope, day, at)')
        db.exec(`INSERT INTO main.chat_journal(scope,day,at,payload)
          SELECT scope,day,at,payload FROM older.chat_journal o WHERE NOT EXISTS
          (SELECT 1 FROM seen_messages m WHERE m.scope=o.scope AND m.day=o.day AND m.at=o.at AND m.payload=o.payload)`)
        db.exec('DROP TABLE temp.seen_messages')
        continue
      }
      const fields = shared.map(quote).join(',')
      const identity = name === 'identity_subject' || name === '_aurabot_profile_user'
      const values = shared.map(col => identity && ['level', 'auth'].includes(col)
        ? 'CASE WHEN ' + quote(col) + ' > 1 THEN 1 ELSE ' + quote(col) + ' END' : quote(col)).join(',')
      // No primary key: avoid re-appending identical rows after Dive → Echo.2.
      const unique = dest.some(row => row.pk) ? '' : ' EXCEPT SELECT ' + fields + ' FROM main.' + table
      db.exec(`INSERT OR IGNORE INTO main.${table} (${fields}) SELECT ${values} FROM older.${table}${unique}`)
    }
    db.exec('COMMIT')
  } finally {
    db.close()
  }
}
