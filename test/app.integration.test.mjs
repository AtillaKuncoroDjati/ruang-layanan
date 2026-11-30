import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer as createSocketServer } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function unusedPort() {
  const socket = createSocketServer();
  await new Promise((resolve, reject) => socket.once('error', reject).listen(0, '127.0.0.1', resolve));
  const { port } = socket.address();
  await new Promise(resolve => socket.close(resolve));
  return port;
}

async function startServer(port, dataDirectory, databasePath) {
  const child = spawn(process.execPath, ['server.mjs'], {
    cwd: root,
    env: { ...process.env, HOST: '127.0.0.1', PORT: String(port), RL_DATA_DIRECTORY: dataDirectory,
      ...(databasePath ? { RL_DATABASE_PATH: databasePath } : {}) },
    stdio: 'ignore'
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  const startedAt = Date.now();
  while (Date.now() - startedAt < 8000) {
    if (child.exitCode !== null) throw new Error(`Server keluar saat mulai (kode ${child.exitCode}).`);
    try {
      const response = await fetch(`${baseUrl}/api/health`);
      if (response.ok) return { child, baseUrl };
    } catch { /* Tunggu server siap di alamat lokal sementara. */ }
    await delay(100);
  }
  child.kill();
  throw new Error('Server uji tidak siap dalam waktu yang diharapkan.');
}

async function stopServer(child) {
  if (child.exitCode !== null) return;
  child.kill('SIGTERM');
  await Promise.race([
    new Promise(resolve => child.once('exit', resolve)),
    delay(4000).then(() => { if (child.exitCode === null) child.kill(); })
  ]);
}

async function login(baseUrl, username, password) {
  const response = await fetch(`${baseUrl}/api/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password })
  });
  const data = await response.json();
  assert.equal(response.status, 200);
  return { cookie: response.headers.get('set-cookie').split(';', 1)[0], csrf: data.csrfToken, user: data.user };
}

function authorizedHeaders(session, json = false) {
  return {
    Cookie: session.cookie,
    ...(json ? { 'Content-Type': 'application/json' } : {}),
    ...(session.csrf ? { 'X-CSRF-Token': session.csrf } : {})
  };
}

test('alur REST, ekspor CSV, otorisasi, dan sesi tetap hidup sesudah server restart', async t => {
  const dataDirectory = mkdtempSync(path.join(os.tmpdir(), 'ruang-layanan-test-'));
  const port = await unusedPort();
  let running = await startServer(port, dataDirectory);
  t.after(async () => {
    await stopServer(running.child);
    rmSync(dataDirectory, { recursive: true, force: true });
  });

  const requester = await login(running.baseUrl, 'demo-user', 'User123!');
  const budi = await login(running.baseUrl, 'budi.pemohon', 'Budi123!');
  const created = await fetch(`${running.baseUrl}/api/requests`, {
    method: 'POST',
    headers: authorizedHeaders(requester, true),
    body: JSON.stringify({
      title: '=SUM(2,3) permintaan uji',
      category: 'Lainnya',
      urgency: 'urgent',
      description: 'Permintaan ini hanya untuk alur uji otomatis.'
    })
  });
  assert.equal(created.status, 201);
  const createdItem = (await created.json()).item;
  assert.equal(createdItem.category, 'Lainnya');
  assert.equal(createdItem.urgency, 'urgent');

  const budiList = await fetch(`${running.baseUrl}/api/requests`, { headers: authorizedHeaders(budi) });
  const budiItems = (await budiList.json()).items;
  assert.equal(budiItems.some(item => item.id === createdItem.id), false);
  assert.equal(budiItems.some(item => item.title === 'Wi-Fi ruang rapat sering terputus' && item.urgency === 'urgent'), true);
  assert.equal(budiItems.some(item => item.title === 'Akses arsip proyek sebelumnya' && item.status === 'rejected'), true);
  const budiDetail = await fetch(`${running.baseUrl}/api/requests/${createdItem.id}`, { headers: authorizedHeaders(budi) });
  assert.equal(budiDetail.status, 404);

  const requesterExport = await fetch(`${running.baseUrl}/api/requests/export.csv`, { headers: authorizedHeaders(requester) });
  assert.equal(requesterExport.status, 403);

  const reviewer = await login(running.baseUrl, 'petugas', 'petugas123');
  const filteredUrl = new URL('/api/requests', running.baseUrl);
  filteredUrl.searchParams.set('category', 'Lainnya');
  filteredUrl.searchParams.set('urgency', 'urgent');
  const filtered = await fetch(filteredUrl, { headers: authorizedHeaders(reviewer) });
  assert.equal(filtered.status, 200);
  assert.equal((await filtered.json()).items.some(item => item.id === createdItem.id), true);

  const invalidDecision = await fetch(`${running.baseUrl}/api/requests/${createdItem.id}/status`, {
    method: 'PATCH',
    headers: authorizedHeaders(reviewer, true),
    body: JSON.stringify({ status: 'rejected', note: 'kurang' })
  });
  assert.equal(invalidDecision.status, 422);
  assert.match((await invalidDecision.json()).error, /10 karakter/);

  const csvUrl = new URL('/api/requests/export.csv', running.baseUrl);
  csvUrl.searchParams.set('category', 'Lainnya');
  const exported = await fetch(csvUrl, { headers: authorizedHeaders(reviewer) });
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get('content-type'), /text\/csv/);
  const csv = await exported.text();
  assert.match(csv, /Lainnya/);
  assert.match(csv, /"'=SUM\(2,3\) permintaan uji"/);

  const decision = await fetch(`${running.baseUrl}/api/requests/${createdItem.id}/status`, {
    method: 'PATCH',
    headers: authorizedHeaders(reviewer, true),
    body: JSON.stringify({ status: 'rejected', note: 'Permintaan belum memenuhi syarat.' })
  });
  assert.equal(decision.status, 200);

  const pending = await fetch(`${running.baseUrl}/api/requests`, {
    method: 'POST',
    headers: authorizedHeaders(requester, true),
    body: JSON.stringify({
      title: 'Permintaan untuk uji pembatalan',
      category: 'Fasilitas',
      urgency: 'normal',
      description: 'Tiket contoh untuk memastikan pembatalan hanya oleh pemilik.'
    })
  });
  assert.equal(pending.status, 201);
  const pendingItem = (await pending.json()).item;
  const forbiddenCancel = await fetch(`${running.baseUrl}/api/requests/${pendingItem.id}/cancel`, {
    method: 'POST', headers: authorizedHeaders(reviewer, true), body: '{}'
  });
  assert.equal(forbiddenCancel.status, 403);
  const budiCancelOtherOwner = await fetch(`${running.baseUrl}/api/requests/${pendingItem.id}/cancel`, {
    method: 'POST', headers: authorizedHeaders(budi, true), body: '{}'
  });
  assert.equal(budiCancelOtherOwner.status, 404);
  const cancelled = await fetch(`${running.baseUrl}/api/requests/${pendingItem.id}/cancel`, {
    method: 'POST', headers: authorizedHeaders(requester, true), body: '{}'
  });
  assert.equal(cancelled.status, 200);
  assert.equal((await cancelled.json()).item.status, 'cancelled');
  const repeatedCancel = await fetch(`${running.baseUrl}/api/requests/${pendingItem.id}/cancel`, {
    method: 'POST', headers: authorizedHeaders(requester, true), body: '{}'
  });
  assert.equal(repeatedCancel.status, 409);
  const cancelledDetail = await fetch(`${running.baseUrl}/api/requests/${pendingItem.id}`, { headers: authorizedHeaders(requester) });
  assert.equal((await cancelledDetail.json()).events.at(-1).type, 'cancelled');
  const cancelledFilter = new URL('/api/requests', running.baseUrl);
  cancelledFilter.searchParams.set('status', 'cancelled');
  assert.equal((await (await fetch(cancelledFilter, { headers: authorizedHeaders(requester) })).json()).items[0].id, pendingItem.id);

  await stopServer(running.child);
  running = await startServer(port, dataDirectory);
  const restored = await fetch(`${running.baseUrl}/api/session`, { headers: { Cookie: requester.cookie } });
  assert.equal(restored.status, 200);
  assert.equal((await restored.json()).user.username, 'demo-user');
  const savedRequests = await fetch(`${running.baseUrl}/api/requests`, { headers: authorizedHeaders(requester) });
  assert.equal(savedRequests.status, 200);
  const savedItems = (await savedRequests.json()).items;
  assert.equal(savedItems.some(item => item.id === createdItem.id && item.status === 'rejected'), true);
  assert.equal(savedItems.some(item => item.id === pendingItem.id && item.status === 'cancelled'), true);
});

test('alur inti dan isolasi antar-pemohon berjalan dengan SQLite dalam memori', async t => {
  const dataDirectory = mkdtempSync(path.join(os.tmpdir(), 'ruang-layanan-memory-test-'));
  const port = await unusedPort();
  const running = await startServer(port, dataDirectory, ':memory:');
  t.after(async () => {
    await stopServer(running.child);
    rmSync(dataDirectory, { recursive: true, force: true });
  });

  const nadia = await login(running.baseUrl, 'nadia.pemohon', 'User123!');
  const budi = await login(running.baseUrl, 'budi.pemohon', 'Budi123!');
  const reviewer = await login(running.baseUrl, 'petugas', 'petugas123');
  const nadiaList = await fetch(`${running.baseUrl}/api/requests`, { headers: authorizedHeaders(nadia) });
  const nadiaItems = (await nadiaList.json()).items;
  assert.ok(nadiaItems.length > 0);
  const budiList = await fetch(`${running.baseUrl}/api/requests`, { headers: authorizedHeaders(budi) });
  const budiItems = (await budiList.json()).items;
  assert.ok(budiItems.length > 0);
  assert.equal(budiItems.some(item => nadiaItems.some(nadiaItem => nadiaItem.id === item.id)), false);

  const foreignDetail = await fetch(`${running.baseUrl}/api/requests/${nadiaItems[0].id}`, { headers: authorizedHeaders(budi) });
  assert.equal(foreignDetail.status, 404);
  const reviewerList = await fetch(`${running.baseUrl}/api/requests`, { headers: authorizedHeaders(reviewer) });
  assert.equal((await reviewerList.json()).items.length, nadiaItems.length + budiItems.length);
});
