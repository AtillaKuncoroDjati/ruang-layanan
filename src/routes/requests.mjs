import { db } from '../database.mjs';

const categories = new Set(['IT & Perangkat', 'Fasilitas', 'Administrasi', 'Lainnya']);
const urgencies = new Set(['normal', 'urgent']);
const statuses = new Set(['submitted', 'approved', 'rejected', 'cancelled']);
const statusLabels = { submitted: 'Menunggu', approved: 'Disetujui', rejected: 'Ditolak', cancelled: 'Dibatalkan' };
const statusCounts = () => ({ submitted: 0, approved: 0, rejected: 0, cancelled: 0 });
const requestSelect = `SELECT r.*, c.created_at AS cancelled_at, requester.display_name AS requester_name, reviewer.display_name AS reviewer_name
  FROM service_requests r JOIN users requester ON requester.id = r.requester_id
  LEFT JOIN users reviewer ON reviewer.id = r.reviewer_id
  LEFT JOIN request_cancellations c ON c.request_id = r.id`;

function requestView(row) {
  return {
    id: row.id,
    title: row.title,
    category: row.category_label || (row.category === 'Teknologi' ? 'IT & Perangkat' : row.category),
    urgency: row.urgency || 'normal',
    description: row.description,
    status: row.cancelled_at ? 'cancelled' : row.status,
    decisionNote: row.decision_note,
    requester: { id: row.requester_id, displayName: row.requester_name },
    reviewer: row.reviewer_id ? { id: row.reviewer_id, displayName: row.reviewer_name } : null,
    createdAt: row.created_at,
    updatedAt: row.cancelled_at || row.updated_at
  };
}

function requestFilter(url, session, clean) {
  const clauses = [];
  const params = [];
  const status = clean(url.searchParams.get('status'), 20);
  const query = clean(url.searchParams.get('q'), 120);
  const category = clean(url.searchParams.get('category'), 30);
  const urgency = clean(url.searchParams.get('urgency'), 20);
  if (session.user.role === 'requester') { clauses.push('r.requester_id = ?'); params.push(session.user.id); }
  if (status && statuses.has(status)) {
    clauses.push(status === 'cancelled' ? 'c.request_id IS NOT NULL' : 'c.request_id IS NULL AND r.status = ?');
    if (status !== 'cancelled') params.push(status);
  }
  if (category && categories.has(category)) { clauses.push('r.category_label = ?'); params.push(category); }
  if (urgency && urgencies.has(urgency)) { clauses.push('r.urgency = ?'); params.push(urgency); }
  if (query) {
    clauses.push('(r.title LIKE ? OR r.category_label LIKE ? OR r.description LIKE ? OR CAST(r.id AS TEXT) LIKE ?)');
    const term = `%${query}%`;
    params.push(term, term, term, term);
  }
  return { where: clauses.length ? `WHERE ${clauses.join(' AND ')}` : '', params };
}

function csvCell(value) {
  let text = String(value ?? '');
  if (/^[\s\u0000-\u001f]*[=+\-@]/.test(text)) text = `'${text}`;
  return `"${text.replaceAll('"', '""')}"`;
}

export async function handleRequestRoutes({ req, res, url, session, send, clean, readJson, securityHeaders }) {
  const respond = (status, value) => { send(res, status, value); return true; };

  if (req.method === 'GET' && url.pathname === '/api/requests/export.csv') {
    if (session.user.role !== 'reviewer') return respond(403, { error: 'Ekspor hanya tersedia untuk petugas.' });
    const category = clean(url.searchParams.get('category'), 30);
    const urgency = clean(url.searchParams.get('urgency'), 20);
    const status = clean(url.searchParams.get('status'), 20);
    if (category && !categories.has(category)) return respond(422, { error: 'Filter kategori tidak dikenal.' });
    if (urgency && !urgencies.has(urgency)) return respond(422, { error: 'Filter urgensi tidak dikenal.' });
    if (status && !statuses.has(status)) return respond(422, { error: 'Filter status tidak dikenal.' });
    const { where, params } = requestFilter(url, session, clean);
    const rows = db.prepare(`${requestSelect} ${where} ORDER BY r.created_at DESC, r.id DESC LIMIT 5000`).all(...params);
    const header = ['ID', 'Judul', 'Kategori', 'Urgensi', 'Status', 'Pemohon', 'Dibuat', 'Diperbarui', 'Catatan keputusan'];
    const records = rows.map(row => [
      `REQ-${String(row.id).padStart(4, '0')}`,
      row.title,
      row.category_label || row.category,
      row.urgency === 'urgent' ? 'Mendesak' : 'Normal',
      statusLabels[requestView(row).status],
      row.requester_name,
      row.created_at,
      row.cancelled_at || row.updated_at,
      row.decision_note
    ]);
    const csv = '\uFEFF' + [header, ...records].map(record => record.map(csvCell).join(',')).join('\r\n');
    securityHeaders(res);
    res.writeHead(200, {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="ruang-layanan.csv"',
      'Cache-Control': 'no-store'
    });
    res.end(csv);
    return true;
  }

  if (req.method === 'GET' && url.pathname === '/api/requests') {
    const category = clean(url.searchParams.get('category'), 30);
    const urgency = clean(url.searchParams.get('urgency'), 20);
    if (category && !categories.has(category)) return respond(422, { error: 'Filter kategori tidak dikenal.' });
    if (urgency && !urgencies.has(urgency)) return respond(422, { error: 'Filter urgensi tidak dikenal.' });
    const { where, params } = requestFilter(url, session, clean);
    const rows = db.prepare(`${requestSelect} ${where} ORDER BY r.created_at DESC, r.id DESC LIMIT 200`).all(...params);
    const countScope = session.user.role === 'reviewer' ? '' : 'WHERE r.requester_id = ?';
    const countParams = session.user.role === 'reviewer' ? [] : [session.user.id];
    const countRows = db.prepare(`SELECT CASE WHEN c.request_id IS NOT NULL THEN 'cancelled' ELSE r.status END AS status, COUNT(*) AS count
      FROM service_requests r LEFT JOIN request_cancellations c ON c.request_id = r.id ${countScope}
      GROUP BY status`).all(...countParams);
    const counts = { ...statusCounts(), ...Object.fromEntries(countRows.map(row => [row.status, row.count])) };
    const averageWhere = session.user.role === 'reviewer' ? '' : 'AND r.requester_id = ?';
    const averageParams = session.user.role === 'reviewer' ? [] : [session.user.id];
    const average = db.prepare(`SELECT AVG((julianday(r.updated_at) - julianday(r.created_at)) * 24) AS hours
      FROM service_requests r LEFT JOIN request_cancellations c ON c.request_id = r.id
      WHERE r.status <> 'submitted' AND c.request_id IS NULL ${averageWhere}`).get(...averageParams).hours;
    return respond(200, {
      items: rows.map(requestView),
      counts,
      metrics: {
        total: Object.values(counts).reduce((sum, count) => sum + Number(count), 0),
        averageResolutionHours: average == null ? null : Math.max(0, Number(average))
      }
    });
  }

  if (req.method === 'POST' && url.pathname === '/api/requests') {
    if (session.user.role !== 'requester') return respond(403, { error: 'Hanya pemohon yang dapat membuat permintaan.' });
    const body = await readJson(req);
    const title = clean(body.title, 120);
    const category = clean(body.category, 30);
    const urgency = clean(body.urgency, 20) || 'normal';
    const description = clean(body.description, 2000);
    if (title.length < 5) return respond(422, { error: 'Judul harus berisi minimal 5 karakter.' });
    if (!categories.has(category)) return respond(422, { error: 'Pilih kategori permintaan yang tersedia.' });
    if (!urgencies.has(urgency)) return respond(422, { error: 'Pilih tingkat urgensi yang tersedia.' });
    if (description.length < 10) return respond(422, { error: 'Jelaskan kebutuhan minimal 10 karakter.' });

    const legacyCategory = category === 'IT & Perangkat' ? 'Teknologi' : category === 'Lainnya' ? 'Administrasi' : category;
    db.exec('BEGIN IMMEDIATE');
    try {
      const createdAt = new Date().toISOString();
      const result = db.prepare(`INSERT INTO service_requests(requester_id, title, category, description, status, created_at, updated_at, category_label, urgency)
        VALUES (?, ?, ?, ?, 'submitted', ?, ?, ?, ?)`).run(session.user.id, title, legacyCategory, description, createdAt, createdAt, category, urgency);
      db.prepare(`INSERT INTO request_events(request_id, actor_id, event_type, note) VALUES (?, ?, 'submitted', NULL)`).run(result.lastInsertRowid, session.user.id);
      db.exec('COMMIT');
      return respond(201, { item: requestView(db.prepare(`${requestSelect} WHERE r.id = ?`).get(result.lastInsertRowid)) });
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  const detailMatch = url.pathname.match(/^\/api\/requests\/(\d+)$/);
  if (req.method === 'GET' && detailMatch) {
    const row = db.prepare(`${requestSelect} WHERE r.id = ?`).get(Number(detailMatch[1]));
    if (!row || (session.user.role === 'requester' && row.requester_id !== session.user.id)) return respond(404, { error: 'Permintaan tidak ditemukan.' });
    const events = db.prepare(`SELECT e.id, e.event_type AS type, e.note, e.created_at AS createdAt,
      u.display_name AS actor, u.role AS actorRole
      FROM request_events e JOIN users u ON u.id = e.actor_id WHERE e.request_id = ? ORDER BY e.id ASC`).all(row.id);
    if (row.cancelled_at) {
      events.push({
        id: `cancel-${row.id}`,
        type: 'cancelled',
        note: db.prepare('SELECT note FROM request_cancellations WHERE request_id = ?').get(row.id)?.note || null,
        createdAt: row.cancelled_at,
        actor: row.requester_name,
        actorRole: 'requester'
      });
      events.sort((first, second) => Date.parse(first.createdAt) - Date.parse(second.createdAt));
    }
    return respond(200, { item: requestView(row), events });
  }

  const cancelMatch = url.pathname.match(/^\/api\/requests\/(\d+)\/cancel$/);
  if (req.method === 'POST' && cancelMatch) {
    if (session.user.role !== 'requester') return respond(403, { error: 'Hanya pemohon yang dapat membatalkan permintaan.' });
    const requestId = Number(cancelMatch[1]);
    db.exec('BEGIN IMMEDIATE');
    try {
      const createdAt = new Date().toISOString();
      const result = db.prepare(`INSERT INTO request_cancellations(request_id, actor_id, created_at)
        SELECT r.id, ?, ? FROM service_requests r
        WHERE r.id = ? AND r.requester_id = ? AND r.status = 'submitted'
          AND NOT EXISTS (SELECT 1 FROM request_cancellations c WHERE c.request_id = r.id)`)
        .run(session.user.id, createdAt, requestId, session.user.id);
      if (result.changes !== 1) {
        db.exec('ROLLBACK');
        const exists = db.prepare('SELECT id FROM service_requests WHERE id = ? AND requester_id = ?').get(requestId, session.user.id);
        return respond(exists ? 409 : 404, { error: exists ? 'Permintaan sudah diproses atau sudah dibatalkan.' : 'Permintaan tidak ditemukan.' });
      }
      db.exec('COMMIT');
      return respond(200, { item: requestView(db.prepare(`${requestSelect} WHERE r.id = ?`).get(requestId)) });
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  const decisionMatch = url.pathname.match(/^\/api\/requests\/(\d+)\/status$/);
  if (req.method === 'PATCH' && decisionMatch) {
    if (session.user.role !== 'reviewer') return respond(403, { error: 'Hanya petugas yang dapat memutuskan permintaan.' });
    const body = await readJson(req);
    const nextStatus = clean(body.status, 20);
    const note = clean(body.note, 500);
    if (!['approved', 'rejected'].includes(nextStatus)) return respond(422, { error: 'Pilih keputusan setujui atau tolak.' });
    if (nextStatus === 'rejected' && note.length < 10) return respond(422, { error: 'Alasan penolakan minimal 10 karakter.' });
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = db.prepare(`UPDATE service_requests SET status = ?, reviewer_id = ?, decision_note = ?, updated_at = ?
        WHERE id = ? AND status = 'submitted'
          AND NOT EXISTS (SELECT 1 FROM request_cancellations c WHERE c.request_id = service_requests.id)`)
        .run(nextStatus, session.user.id, note || null, new Date().toISOString(), Number(decisionMatch[1]));
      if (result.changes !== 1) {
        db.exec('ROLLBACK');
        return respond(409, { error: 'Permintaan tidak lagi menunggu keputusan atau tidak ditemukan.' });
      }
      db.prepare('INSERT INTO request_events(request_id, actor_id, event_type, note) VALUES (?, ?, ?, ?)').run(Number(decisionMatch[1]), session.user.id, nextStatus, note || null);
      db.exec('COMMIT');
      return respond(200, { item: requestView(db.prepare(`${requestSelect} WHERE r.id = ?`).get(Number(decisionMatch[1]))) });
    } catch (error) { db.exec('ROLLBACK'); throw error; }
  }

  return false;
}
