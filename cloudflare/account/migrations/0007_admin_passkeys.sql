CREATE TABLE IF NOT EXISTS admin_passkey_credentials (
  id TEXT PRIMARY KEY, scope TEXT NOT NULL, public_key TEXT NOT NULL,
  counter INTEGER NOT NULL, label TEXT NOT NULL, created_at TEXT NOT NULL, last_used_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_passkey_scope ON admin_passkey_credentials(scope, created_at);
CREATE TABLE IF NOT EXISTS admin_passkey_challenges (
  id TEXT PRIMARY KEY, scope TEXT NOT NULL, purpose TEXT NOT NULL,
  challenge TEXT NOT NULL, session_digest TEXT NOT NULL, expires_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_passkey_challenge_expiry ON admin_passkey_challenges(expires_at);
CREATE TABLE IF NOT EXISTS admin_passkey_rate (
  subject TEXT NOT NULL, bucket INTEGER NOT NULL, hits INTEGER NOT NULL, PRIMARY KEY(subject,bucket)
);
CREATE INDEX IF NOT EXISTS idx_passkey_rate_bucket ON admin_passkey_rate(bucket);
CREATE TABLE IF NOT EXISTS admin_passkey_sessions (
  session_digest TEXT PRIMARY KEY, credential_id TEXT NOT NULL,
  FOREIGN KEY(session_digest) REFERENCES admin_sessions(token_digest) ON DELETE CASCADE,
  FOREIGN KEY(credential_id) REFERENCES admin_passkey_credentials(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS idx_passkey_session_key ON admin_passkey_sessions(credential_id);
