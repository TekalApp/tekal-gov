import {DatabaseSync} from 'node:sqlite'
import {readFileSync} from 'node:fs'
export function database() {
  const db=new DatabaseSync(':memory:')
  db.exec(readFileSync(new URL('./schema.sql',import.meta.url),'utf8'))
  return {prepare:q=>({bind:(...args)=>({
    run:()=>({meta:db.prepare(q).run(...args)}),
    first:column=>db.prepare(q).get(...args)?.[column]??null
  })})}
}
