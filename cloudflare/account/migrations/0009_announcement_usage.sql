CREATE TABLE IF NOT EXISTS announcement_usage (
  day TEXT NOT NULL, product TEXT NOT NULL, version TEXT NOT NULL,
  queries INTEGER NOT NULL DEFAULT 0, computers INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(day,product,version)
);
