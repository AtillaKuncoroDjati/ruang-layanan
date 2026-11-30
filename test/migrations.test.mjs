import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const migration = name => readFileSync(path.join(root, 'migrations', `${name}.sql`), 'utf8');

test('migrasi menambah sesi dan metadata tanpa menghilangkan pengajuan lama', () => {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`CREATE TABLE schema_migrations (version TEXT PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`);
  db.exec(migration('001_initial'));
  const user = db.prepare(`INSERT INTO users(username, display_name, password_hash, role)
    VALUES ('uji', 'Pemohon Uji', 'salt:hash', 'requester')`).run();
  const oldRequest = db.prepare(`INSERT INTO service_requests(requester_id, title, category, description, status)
    VALUES (?, 'Permintaan lama', 'Teknologi', 'Data lama harus tetap ada setelah migrasi.', 'submitted')`).run(user.lastInsertRowid);
  db.prepare(`INSERT INTO request_events(request_id, actor_id, event_type) VALUES (?, ?, 'submitted')`)
    .run(oldRequest.lastInsertRowid, user.lastInsertRowid);

  db.exec(migration('002_persistent_sessions'));
  db.exec(migration('003_request_metadata'));
  db.exec(migration('004_request_cancellations'));

  const saved = db.prepare('SELECT * FROM service_requests WHERE id = ?').get(oldRequest.lastInsertRowid);
  assert.equal(saved.title, 'Permintaan lama');
  assert.equal(saved.category, 'Teknologi');
  assert.equal(saved.category_label, 'IT & Perangkat');
  assert.equal(saved.urgency, 'normal');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM request_events WHERE request_id = ?').get(saved.id).n, 1);
  assert.equal(db.prepare('SELECT name FROM sqlite_master WHERE type = ? AND name = ?').get('table', 'user_sessions').name, 'user_sessions');
  assert.equal(db.prepare('SELECT name FROM sqlite_master WHERE type = ? AND name = ?').get('table', 'request_cancellations').name, 'request_cancellations');
  assert.deepEqual(db.prepare('PRAGMA foreign_key_check').all(), []);

  assert.throws(() => db.prepare(`INSERT INTO service_requests(requester_id, title, category, description, category_label, urgency)
    VALUES (?, 'Pilihan tidak valid', 'Administrasi', 'Contoh isi yang cukup panjang.', 'Lainnya', 'segera')`).run(user.lastInsertRowid));
  db.close();
});
