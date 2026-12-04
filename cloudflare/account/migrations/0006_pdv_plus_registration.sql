CREATE TABLE IF NOT EXISTS plus_challenges(
  installation_id TEXT PRIMARY KEY, email TEXT NOT NULL, digest TEXT NOT NULL,
  issued_at TEXT NOT NULL, expires_at TEXT NOT NULL, attempts INTEGER NOT NULL, mailed INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS plus_rate(
  subject TEXT NOT NULL, bucket TEXT NOT NULL, hits INTEGER NOT NULL, PRIMARY KEY(subject,bucket)
);
CREATE TABLE IF NOT EXISTS plus_seen(
  installation_id TEXT PRIMARY KEY, version TEXT, seen_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS plus_seen_date ON plus_seen(seen_at DESC);
CREATE INDEX IF NOT EXISTS plus_challenges_expiry ON plus_challenges(expires_at);
CREATE INDEX IF NOT EXISTS plus_rate_bucket ON plus_rate(bucket);
