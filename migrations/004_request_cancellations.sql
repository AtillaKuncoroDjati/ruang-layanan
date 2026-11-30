CREATE TABLE IF NOT EXISTS request_cancellations (
  request_id INTEGER PRIMARY KEY REFERENCES service_requests(id) ON DELETE CASCADE,
  actor_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  note TEXT NOT NULL DEFAULT 'Dibatalkan oleh pemohon.',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_cancellations_created
  ON request_cancellations(created_at DESC);
