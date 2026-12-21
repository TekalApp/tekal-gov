export interface Database {
  prepare(sql:string):{
    bind(...args:unknown[]):{
      run():Promise<{meta:{changes:number}}>
      first<T>(column:string):Promise<T|null>
    }
  }
}

export function ledger(db:Database,repo:number,number:number) {
  return async (repositoryId:number,pr:number,observedAt:number):Promise<number>=>{
    if (repositoryId!==repo || pr!==number ||
        ![repo,pr].every(n=>Number.isSafeInteger(n)&&n>0) ||
        !Number.isSafeInteger(observedAt) || observedAt<0) throw Error("Revocation scope")
    // Default D1 reads use the primary. A missing row is distinct from a failed query.
    if(observedAt>0) {
      await db.prepare(`INSERT INTO revocations(repository_id,pr,revoked_at) VALUES(?,?,?)
        ON CONFLICT(repository_id,pr) DO UPDATE SET revoked_at=excluded.revoked_at
        WHERE revoked_at<excluded.revoked_at`).bind(repo,pr,observedAt).run()
    }
    const value=await db.prepare("SELECT revoked_at FROM revocations WHERE repository_id=? AND pr=?")
      .bind(repo,pr).first<number>("revoked_at")
    if(value===null && observedAt===0) return 0
    if(value===null || !Number.isSafeInteger(value) || value<=0 || value<observedAt) throw Error("Revocation read")
    return value
  }
}
