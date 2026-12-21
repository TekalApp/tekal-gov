import { DatabaseSync } from 'node:sqlite'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

export function createD1(repo, options = {}) {
  const db = new DatabaseSync(':memory:')
  db.exec(readFileSync(join(repo, 'services/schema.sql'), 'utf8'))
  const queries = []
  let failDone = 0
  return {
    queries,
    failNextDoneUpdate(count = 1) { failDone = count },
    rows(table) { return db.prepare(`SELECT * FROM ${table}`).all() },
    prepare(sql) {
      queries.push(sql)
      return { bind: (...args) => ({
        async run() {
          if (/UPDATE deliveries SET state='done'/.test(sql) && failDone > 0) {
            failDone--
            throw Error('Injected crash after GitHub writes, before delivery completion')
          }
          return { meta: db.prepare(sql).run(...args) }
        },
        async first(column) {
          const row = db.prepare(sql).get(...args)
          return row?.[column] ?? null
        }
      }) }
    }
  }
}
