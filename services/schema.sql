CREATE TABLE IF NOT EXISTS deliveries (
 id TEXT PRIMARY KEY,
 state TEXT NOT NULL CHECK(state IN ('running','failed','done')),
 updated INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS expiry ON deliveries(updated);

-- Security state, never expire with delivery deduplication records.
CREATE TABLE IF NOT EXISTS revocations (
  repository_id INTEGER NOT NULL,
  pr INTEGER NOT NULL,
  revoked_at INTEGER NOT NULL CHECK (revoked_at > 0),
  PRIMARY KEY (repository_id, pr)
) WITHOUT ROWID;
