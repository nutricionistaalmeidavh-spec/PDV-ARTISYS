CREATE TABLE IF NOT EXISTS announcements (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
  whatsapp_text TEXT, products_json TEXT NOT NULL, min_version TEXT,
  popup INTEGER NOT NULL DEFAULT 1, status TEXT NOT NULL DEFAULT 'DRAFT',
  created_at TEXT NOT NULL, published_at TEXT, ends_at TEXT
);
CREATE TABLE IF NOT EXISTS announcement_receipts (
  announcement_id TEXT NOT NULL, receipt_id TEXT NOT NULL, event TEXT NOT NULL,
  product TEXT NOT NULL, app_version TEXT, created_at TEXT NOT NULL,
  PRIMARY KEY(announcement_id,receipt_id,event)
);
CREATE INDEX IF NOT EXISTS idx_announcements_status ON announcements(status,published_at);
