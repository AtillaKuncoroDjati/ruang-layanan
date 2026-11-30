import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword } from './security.mjs';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dataDirectory = process.env.RL_DATA_DIRECTORY || path.join(root, 'data');
mkdirSync(dataDirectory, { recursive: true });

const databasePath = process.env.RL_DATABASE_PATH || path.join(dataDirectory, 'ruang-layanan.sqlite');
export const db = new DatabaseSync(databasePath);
db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
  version TEXT PRIMARY KEY,
  applied_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);

for (const version of ['001_initial', '002_persistent_sessions', '003_request_metadata', '004_request_cancellations']) {
  if (db.prepare('SELECT version FROM schema_migrations WHERE version = ?').get(version)) continue;
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(readFileSync(path.join(root, 'migrations', `${version}.sql`), 'utf8'));
    db.prepare('INSERT INTO schema_migrations(version) VALUES (?)').run(version);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

const insertUser = db.prepare('INSERT OR IGNORE INTO users(username, display_name, password_hash, role) VALUES (?, ?, ?, ?)');
insertUser.run('demo-user', 'Nadia Pemohon', hashPassword(process.env.DEMO_USER_PASSWORD || 'User123!'), 'requester');
insertUser.run('budi.pemohon', 'Budi Pemohon', hashPassword(process.env.DEMO_BUDI_PASSWORD || 'Budi123!'), 'requester');
insertUser.run('petugas', 'Raka Petugas', hashPassword(process.env.DEMO_REVIEWER_PASSWORD || 'petugas123'), 'reviewer');

if (db.prepare('SELECT COUNT(*) AS count FROM service_requests').get().count === 0) {
  const requester = db.prepare('SELECT id FROM users WHERE username = ?').get('demo-user').id;
  const reviewer = db.prepare('SELECT id FROM users WHERE username = ?').get('petugas').id;
  const examples = [
    ['Akses aplikasi laporan bulanan', 'Teknologi', 'Saya perlu akses ke aplikasi laporan bulanan untuk menyelesaikan rekap tim minggu ini.'],
    ['Perbaikan lampu ruang rapat', 'Fasilitas', 'Lampu di ruang rapat lantai dua berkedip sejak kemarin. Mohon diperiksa sebelum jadwal rapat berikutnya.'],
    ['Surat keterangan kegiatan', 'Administrasi', 'Saya memerlukan surat keterangan untuk kegiatan kantor pada minggu depan.']
  ];
  const insertRequest = db.prepare(`INSERT INTO service_requests(requester_id, reviewer_id, title, category, description, status, decision_note)
    VALUES (?, ?, ?, ?, ?, ?, ?)`);
  const insertEvent = db.prepare('INSERT INTO request_events(request_id, actor_id, event_type, note) VALUES (?, ?, ?, ?)');
  for (const [index, [title, category, description]] of examples.entries()) {
    const approved = index === 2;
    const decisionNote = approved ? 'Akses tersedia dan dapat digunakan.' : null;
    const result = insertRequest.run(requester, approved ? reviewer : null, title, category, description, approved ? 'approved' : 'submitted', decisionNote);
    insertEvent.run(result.lastInsertRowid, requester, 'submitted', null);
    if (approved) insertEvent.run(result.lastInsertRowid, reviewer, 'approved', decisionNote);
  }
}

// Add demo examples only when their specific owner/title pair is missing.
// Existing requests and their history are never rewritten.
const budi = db.prepare('SELECT id FROM users WHERE username = ?').get('budi.pemohon').id;
const reviewer = db.prepare('SELECT id FROM users WHERE username = ?').get('petugas').id;
const exampleRequests = [
  {
    title: 'Wi-Fi ruang rapat sering terputus',
    category: 'Teknologi',
    categoryLabel: 'IT & Perangkat',
    urgency: 'urgent',
    description: 'Koneksi Wi-Fi di ruang rapat sering terputus saat presentasi tim berlangsung.',
    status: 'submitted',
    decisionNote: null
  },
  {
    title: 'Akses arsip proyek sebelumnya',
    category: 'Teknologi',
    categoryLabel: 'IT & Perangkat',
    urgency: 'normal',
    description: 'Saya memerlukan akses arsip proyek lama untuk menyusun ringkasan pekerjaan.',
    status: 'rejected',
    decisionNote: 'Mohon lampirkan persetujuan pemilik arsip terlebih dahulu.'
  }
];

for (const example of exampleRequests) {
  if (db.prepare('SELECT id FROM service_requests WHERE requester_id = ? AND title = ?').get(budi, example.title)) continue;
  db.exec('BEGIN IMMEDIATE');
  try {
    const createdAt = new Date().toISOString();
    const result = db.prepare(`INSERT INTO service_requests(
      requester_id, reviewer_id, title, category, description, status, decision_note,
      created_at, updated_at, category_label, urgency
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(budi, example.status === 'rejected' ? reviewer : null, example.title, example.category,
        example.description, example.status, example.decisionNote, createdAt, createdAt,
        example.categoryLabel, example.urgency);
    db.prepare(`INSERT INTO request_events(request_id, actor_id, event_type, note)
      VALUES (?, ?, 'submitted', NULL)`).run(result.lastInsertRowid, budi);
    if (example.status === 'rejected') {
      db.prepare(`INSERT INTO request_events(request_id, actor_id, event_type, note)
        VALUES (?, ?, 'rejected', ?)`).run(result.lastInsertRowid, reviewer, example.decisionNote);
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function hashSessionToken(token) {
  return createHash('sha256').update(token).digest('hex');
}
