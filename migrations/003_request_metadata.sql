ALTER TABLE service_requests
  ADD COLUMN category_label TEXT NOT NULL DEFAULT 'IT & Perangkat'
  CHECK (category_label IN ('IT & Perangkat', 'Fasilitas', 'Administrasi', 'Lainnya'));

ALTER TABLE service_requests
  ADD COLUMN urgency TEXT NOT NULL DEFAULT 'normal'
  CHECK (urgency IN ('normal', 'urgent'));

UPDATE service_requests
SET category_label = CASE category
  WHEN 'Teknologi' THEN 'IT & Perangkat'
  ELSE category
END;

CREATE INDEX IF NOT EXISTS idx_requests_category_urgency_created
  ON service_requests(category_label, urgency, created_at DESC);
