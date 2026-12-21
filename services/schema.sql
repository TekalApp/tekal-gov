CREATE TABLE IF NOT EXISTS deliveries (
 id TEXT PRIMARY KEY,
 state TEXT NOT NULL CHECK(state IN ('running','failed','done')),
 updated INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS expiry ON deliveries(updated);

-- Cross-instance lease for repository onboarding/inspection. Owners never reuse
-- an identifier; expired leases can be recovered by a later worker.
CREATE TABLE IF NOT EXISTS repository_leases (
  repository_id INTEGER PRIMARY KEY CHECK(repository_id > 0),
  owner TEXT NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at > 0)
);

-- Security state, never expire with delivery deduplication records.
CREATE TABLE IF NOT EXISTS revocations (
  repository_id INTEGER NOT NULL,
  pr INTEGER NOT NULL,
  revoked_at INTEGER NOT NULL CHECK (revoked_at > 0),
  PRIMARY KEY (repository_id, pr)
) WITHOUT ROWID;
