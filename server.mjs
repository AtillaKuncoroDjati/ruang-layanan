import http from 'node:http';
import { createReadStream, existsSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import path from 'node:path';
import { checkPassword } from './src/security.mjs';
import { handleRequestRoutes } from './src/routes/requests.mjs';
import { db, root } from './src/database.mjs';

const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 4177);
const SESSION_TTL_MS = 24 * 60 * 60 * 1000;

const loginAttempts = new Map();
const categories = new Set(['IT & Perangkat', 'Fasilitas', 'Administrasi', 'Lainnya']);
const urgencies = new Set(['normal', 'urgent']);
const statuses = new Set(['submitted', 'approved', 'rejected', 'cancelled']);
const usernameAliases = new Map([['nadia.pemohon', 'demo-user']]);
const statusLabelsForCsv = { submitted: 'Menunggu', approved: 'Disetujui', rejected: 'Ditolak', cancelled: 'Dibatalkan' };
const allStatusCounts = () => ({ submitted: 0, approved: 0, rejected: 0, cancelled: 0 });
const publicDirectory = path.join(root, 'public');

function securityHeaders(res) {
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'same-origin');
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
}
function send(res, status, value) {
  securityHeaders(res);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(value));
}
function currentSession(req) {
  const token = (req.headers.cookie || '').split(';').map(v => v.trim()).find(v => v.startsWith('rl_session='))?.slice('rl_session='.length);
  if (!token) return null;
  const tokenHash = createHash('sha256').update(token).digest('hex');
  const now = Date.now();
  const session = db.prepare(`SELECT s.csrf_token, u.id, u.username, u.display_name, u.role
    FROM user_sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ? AND s.expires_at > ?`).get(tokenHash, now);
  if (!session) {
    db.prepare('DELETE FROM user_sessions WHERE token_hash = ? AND expires_at <= ?').run(tokenHash, now);
    return null;
  }
  const expiresAt = now + SESSION_TTL_MS;
  db.prepare('UPDATE user_sessions SET expires_at = ? WHERE token_hash = ?').run(expiresAt, tokenHash);
  return {
    token,
    csrfToken: session.csrf_token,
    expiresAt,
    user: { id: session.id, username: session.username, display_name: session.display_name, role: session.role }
  };
}
function safeUser(user) {
  return { id: user.id, username: user.username, displayName: user.display_name, role: user.role };
}
function requireCsrf(req, session) {
  return Boolean(session && req.headers['x-csrf-token'] && req.headers['x-csrf-token'] === session.csrfToken);
}
async function readJson(req, maxBytes = 32_000) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (Buffer.byteLength(body) > maxBytes) throw Object.assign(new Error('Isi permintaan terlalu besar.'), { status: 413 });
  }
  try { return JSON.parse(body || '{}'); }
  catch { throw Object.assign(new Error('Format data tidak valid.'), { status: 400 }); }
}
function clean(value, maxLength) {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}
const server = http.createServer(async (req, res) => {
  securityHeaders(res);
  const url = new URL(req.url || '/', `http://${req.headers.host || `${host}:${port}`}`);
  const session = currentSession(req);

  try {
    if (req.method === 'GET' && url.pathname === '/api/health') return send(res, 200, { ok: true });
    if (req.method === 'GET' && url.pathname === '/api/session') {
      return send(res, 200, session ? { user: safeUser(session.user), csrfToken: session.csrfToken } : { user: null });
    }
    if (req.method === 'POST' && url.pathname === '/api/login') {
      const ip = req.socket.remoteAddress || 'local';
      const attempts = loginAttempts.get(ip) || { count: 0, resetAt: Date.now() + 10 * 60_000 };
      if (attempts.resetAt < Date.now()) { attempts.count = 0; attempts.resetAt = Date.now() + 10 * 60_000; }
      if (attempts.count >= 8) return send(res, 429, { error: 'Terlalu banyak percobaan. Coba lagi beberapa menit.' });
      const body = await readJson(req);
      const username = clean(body.username, 80);
      const password = typeof body.password === 'string' ? body.password.slice(0, 128) : '';
      const loginUsername = usernameAliases.get(username.toLowerCase()) || username;
      const user = db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').get(loginUsername);
      if (!user || !checkPassword(password, user.password_hash)) {
        attempts.count++;
        loginAttempts.set(ip, attempts);
        return send(res, 401, { error: 'Username atau password tidak cocok.' });
      }
      loginAttempts.delete(ip);
      if (session) db.prepare('DELETE FROM user_sessions WHERE token_hash = ?').run(createHash('sha256').update(session.token).digest('hex'));
      const token = randomBytes(32).toString('base64url');
      const csrfToken = randomBytes(24).toString('base64url');
      const now = Date.now();
      db.prepare('DELETE FROM user_sessions WHERE expires_at <= ?').run(now);
      db.prepare(`INSERT INTO user_sessions(token_hash, user_id, csrf_token, created_at, expires_at)
        VALUES (?, ?, ?, ?, ?)`).run(
        createHash('sha256').update(token).digest('hex'),
        user.id,
        csrfToken,
        now,
        now + SESSION_TTL_MS
      );
      securityHeaders(res);
      res.setHeader('Set-Cookie', `rl_session=${token}; Path=/; HttpOnly; SameSite=Strict; Max-Age=2592000`);
      res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      return res.end(JSON.stringify({ user: safeUser(user), csrfToken }));
    }

    if (url.pathname.startsWith('/api/')) {
      if (!session) return send(res, 401, { error: 'Silakan masuk terlebih dahulu.' });
      if (['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method) && !requireCsrf(req, session)) {
        return send(res, 403, { error: 'Token keamanan tidak valid. Muat ulang halaman dan coba lagi.' });
      }

      if (req.method === 'POST' && url.pathname === '/api/logout') {
        db.prepare('DELETE FROM user_sessions WHERE token_hash = ?').run(createHash('sha256').update(session.token).digest('hex'));
        res.setHeader('Set-Cookie', 'rl_session=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
        return send(res, 200, { ok: true });
      }

      const handled = await handleRequestRoutes({ req, res, url, session, send, clean, readJson, securityHeaders });
      if (handled) return;
      return send(res, 404, { error: 'Endpoint tidak ditemukan.' });
    }

    const files = new Map([
      ['/', ['index.html', 'text/html; charset=utf-8']],
      ['/styles.css', ['styles.css', 'text/css; charset=utf-8']],
      ['/app.js', ['app.js', 'text/javascript; charset=utf-8']]
    ]);
    const asset = files.get(url.pathname);
    if (!asset || req.method !== 'GET') return send(res, 404, { error: 'Halaman tidak ditemukan.' });
    const file = path.join(publicDirectory, asset[0]);
    if (!existsSync(file)) return send(res, 500, { error: 'File tampilan belum tersedia.' });
    res.writeHead(200, { 'Content-Type': asset[1], 'Cache-Control': 'no-cache' });
    return createReadStream(file).pipe(res);
  } catch (error) {
    if (error.status) return send(res, error.status, { error: error.message });
    console.error('Request gagal:', error.message);
    return send(res, 500, { error: 'Terjadi kendala di server. Coba lagi.' });
  }
});

server.listen(port, host, () => console.log(`Ruang Layanan aktif di http://${host}:${port}`));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => {
  server.close(() => { db.close(); process.exit(0); });
  setTimeout(() => process.exit(1), 3000).unref();
});
