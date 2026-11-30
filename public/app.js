const $ = (selector, root = document) => root.querySelector(selector);
const loginScreen = $('#login-screen');
const appScreen = $('#app-screen');
const rows = $('#request-rows');
const filters = [...document.querySelectorAll('[data-filter]')];
let currentUser = null;
let csrfToken = '';
let activeFilter = 'all';
let activeRequestId = null;
let searchTimer = null;
let toastTimer = null;
let requestLoadId = 0;
let requestLoadController = null;

const statusLabels = { submitted: 'Menunggu', approved: 'Disetujui', rejected: 'Ditolak', cancelled: 'Dibatalkan' };
const roleLabels = { requester: 'Pemohon', reviewer: 'Petugas' };
const eventLabels = { submitted: 'Permintaan dikirim', approved: 'Permintaan disetujui', rejected: 'Permintaan ditolak', cancelled: 'Permintaan dibatalkan' };

async function api(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (options.body) headers.set('Content-Type', 'application/json');
  if (options.method && options.method !== 'GET' && csrfToken) headers.set('X-CSRF-Token', csrfToken);
  const response = await fetch(path, { ...options, headers, credentials: 'same-origin' });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) showLogin();
  if (!response.ok) throw new Error(data.error || 'Permintaan tidak dapat diproses.');
  return data;
}

function showLogin() {
  requestLoadController?.abort();
  currentUser = null;
  csrfToken = '';
  $('#loading-screen').hidden = true;
  appScreen.hidden = true;
  loginScreen.hidden = false;
}

function setActiveFilter(value) {
  activeFilter = value;
  filters.forEach(button => {
    const selected = button.dataset.filter === value;
    button.classList.toggle('active', selected);
    button.setAttribute('aria-pressed', String(selected));
  });
}

async function showApp(session) {
  currentUser = session.user;
  csrfToken = session.csrfToken;
  $('#loading-screen').hidden = true;
  loginScreen.hidden = true;
  appScreen.hidden = false;
  const isReviewer = currentUser.role === 'reviewer';
  document.body.classList.toggle('is-requester', !isReviewer);
  $('#user-name').textContent = currentUser.displayName;
  $('#user-avatar').textContent = currentUser.displayName.slice(0, 1).toUpperCase();
  $('#user-role').textContent = roleLabels[currentUser.role] || currentUser.role;
  $('#welcome-title').textContent = isReviewer ? 'Tinjau permintaan layanan' : 'Permintaan layanan';
  $('#welcome-copy').textContent = isReviewer
    ? 'Periksa pengajuan yang masuk dan catat keputusanmu.'
    : 'Ajukan kebutuhan dan ikuti perkembangannya.';
  $('#new-request-button').hidden = isReviewer;
  $('#export-button').hidden = !isReviewer;
  $('#pending-label').textContent = isReviewer ? 'Menunggu keputusan' : 'Sedang diproses';
  $('#pending-detail').textContent = isReviewer ? 'Perlu tindak lanjut' : 'Menunggu keputusan petugas';
  $('#list-caption').textContent = isReviewer ? 'Daftar pengajuan yang perlu ditindaklanjuti.' : 'Permintaan yang kamu kirim dan statusnya.';
  await loadRequests();
}

function displayDate(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '—';
  return new Intl.DateTimeFormat('id-ID', { day: 'numeric', month: 'short', year: 'numeric' }).format(date);
}

function showToast(message) {
  const toast = $('#toast');
  toast.textContent = message;
  toast.classList.add('visible');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('visible'), 3000);
}

function statusBadge(status) {
  const badge = document.createElement('span');
  badge.className = `status-pill status-${status}`;
  badge.textContent = statusLabels[status] || status;
  return badge;
}

function renderRows(items, counts, metrics) {
  rows.replaceChildren();
  $('#list-loading').hidden = true;
  $('#table-wrap').setAttribute('aria-busy', 'false');
  const allCount = Number(metrics?.total ?? Object.values(counts).reduce((sum, number) => sum + Number(number), 0));
  $('#count-all').textContent = String(allCount);
  $('#count-pending').textContent = String(counts.submitted || 0);
  $('#count-approved').textContent = String(counts.approved || 0);
  $('#count-rejected').textContent = String(counts.rejected || 0);
  $('#tab-all').textContent = String(allCount);
  $('#tab-submitted').textContent = String(counts.submitted || 0);
  $('#tab-approved').textContent = String(counts.approved || 0);
  $('#tab-rejected').textContent = String(counts.rejected || 0);
  $('#tab-cancelled').textContent = String(counts.cancelled || 0);
  const empty = items.length === 0;
  const hasSearchOrFilter = Boolean($('#search-input').value.trim()) || activeFilter !== 'all'
    || Boolean($('#category-filter').value) || Boolean($('#urgency-filter').value);
  $('#empty-state').hidden = !empty;
  $('#empty-title').textContent = hasSearchOrFilter ? 'Tidak ada hasil yang cocok' : 'Belum ada permintaan';
  $('#empty-copy').textContent = hasSearchOrFilter
    ? 'Coba kata pencarian lain atau tampilkan semua permintaan.'
    : currentUser?.role === 'requester' ? 'Mulai dengan mengirim permintaan layanan pertamamu.' : 'Permintaan baru dari pengguna akan muncul di sini.';
  $('#empty-reset').hidden = !hasSearchOrFilter;

  for (const item of items) {
    const row = document.createElement('tr');
    const nameCell = document.createElement('td');
    const cardHead = document.createElement('span');
    cardHead.className = 'request-card-head';
    const requestCode = document.createElement('span');
    requestCode.className = 'request-id';
    requestCode.textContent = `REQ-${String(item.id).padStart(4, '0')}`;
    cardHead.append(requestCode, statusBadge(item.status));
    const open = document.createElement('button');
    open.type = 'button';
    open.className = 'request-open';
    open.setAttribute('aria-label', `Buka detail permintaan: ${item.title}`);
    open.textContent = item.title;
    open.addEventListener('click', () => openDetail(item.id));
    const subtitle = document.createElement('span');
    subtitle.className = 'request-subtitle';
    const urgencyLabel = item.urgency === 'urgent' ? 'Mendesak' : 'Normal';
    subtitle.textContent = item.category;
    nameCell.dataset.label = 'Permintaan';
    nameCell.append(cardHead, open, subtitle);

    const requesterCell = document.createElement('td');
    requesterCell.className = 'requester-column';
    requesterCell.dataset.label = 'Pemohon';
    requesterCell.textContent = item.requester.displayName;
    const dateCell = document.createElement('td');
    dateCell.dataset.label = 'Dibuat';
    dateCell.textContent = displayDate(item.createdAt);
    if (item.status === 'submitted' && Date.now() - new Date(item.createdAt).getTime() > 24 * 60 * 60 * 1000) {
      const aging = document.createElement('span');
      aging.className = 'aging-pill';
      aging.textContent = 'Antrean > 24j';
      dateCell.append(aging);
    }
    const urgencyCell = document.createElement('td');
    urgencyCell.dataset.label = 'Urgensi';
    const urgencyBadge = document.createElement('span');
    urgencyBadge.className = `urgency-pill${item.urgency === 'urgent' ? ' urgency-high' : ''}`;
    urgencyBadge.textContent = urgencyLabel;
    urgencyCell.append(urgencyBadge);
    const statusCell = document.createElement('td');
    statusCell.className = 'status-cell';
    statusCell.dataset.label = 'Status';
    statusCell.append(statusBadge(item.status));
    const actionCell = document.createElement('td');
    actionCell.dataset.label = 'Detail';
    const action = document.createElement('button');
    action.type = 'button';
    action.className = 'open-detail';
    action.setAttribute('aria-label', `Lihat detail ${item.title}`);
    action.textContent = 'Detail';
    action.addEventListener('click', () => openDetail(item.id));
    actionCell.append(action);
    row.append(nameCell, requesterCell, dateCell, urgencyCell, statusCell, actionCell);
    rows.append(row);
  }
}

async function loadRequests() {
  const loadId = ++requestLoadId;
  requestLoadController?.abort();
  const controller = new AbortController();
  requestLoadController = controller;
  const errorBox = $('#app-error');
  errorBox.hidden = true;
  $('#list-loading').hidden = false;
  $('#table-wrap').setAttribute('aria-busy', 'true');
  const params = new URLSearchParams();
  if (activeFilter !== 'all') params.set('status', activeFilter);
  if ($('#category-filter').value) params.set('category', $('#category-filter').value);
  if ($('#urgency-filter').value) params.set('urgency', $('#urgency-filter').value);
  const query = $('#search-input').value.trim();
  if (query) params.set('q', query);
  try {
    const data = await api(`/api/requests?${params}`, { signal: controller.signal });
    if (loadId !== requestLoadId) return;
    renderRows(data.items, data.counts, data.metrics);
  } catch (error) {
    if (controller.signal.aborted || loadId !== requestLoadId) return;
    $('#list-loading').hidden = true;
    $('#table-wrap').setAttribute('aria-busy', 'false');
    $('#app-error-message').textContent = error.message;
    errorBox.hidden = false;
  }
}

function renderTimeline(events) {
  const list = $('#event-list');
  list.replaceChildren();
  for (const event of events) {
    const item = document.createElement('li');
    item.dataset.type = event.type;
    const title = document.createElement('strong');
    title.textContent = eventLabels[event.type] || event.type;
    const actorRole = roleLabels[event.actorRole] || 'Pengguna';
    const actor = document.createElement('span');
    actor.className = 'timeline-actor';
    actor.textContent = `${event.actor} · ${actorRole}`;
    const date = document.createElement('time');
    date.dateTime = event.createdAt;
    date.textContent = displayDate(event.createdAt);
    const heading = document.createElement('div');
    heading.className = 'timeline-heading';
    heading.append(title, date);
    item.append(heading, actor);
    if (event.note) {
      const note = document.createElement('div');
      note.className = 'timeline-note';
      note.textContent = event.note;
      item.append(note);
    }
    list.append(item);
  }
}

async function openDetail(id) {
  $('#decision-error').hidden = true;
  $('#decision-form').hidden = true;
  $('#decision-form').reset();
  $('#decision-note-count').textContent = '0/10 karakter';
  $('[data-decision="rejected"]').disabled = true;
  $('[data-decision="rejected"]').hidden = true;
  $('#reject-intent').hidden = false;
  $('#reject-cancel').hidden = true;
  $('#decision-note').hidden = true;
  activeRequestId = id;
  try {
    const data = await api(`/api/requests/${id}`);
    const item = data.item;
    $('#detail-title').textContent = item.title;
    const meta = $('#detail-meta');
    meta.replaceChildren(statusBadge(item.status));
    const urgencyLabel = item.urgency === 'urgent' ? 'Mendesak' : 'Normal';
    for (const text of [item.category, urgencyLabel, `Diajukan oleh ${item.requester.displayName}`, displayDate(item.createdAt)]) {
      const span = document.createElement('span');
      span.textContent = text;
      meta.append(span);
    }
    $('#detail-description').textContent = item.description;
    renderTimeline(data.events);
    if (item.decisionNote) {
      const note = $('#decision-note');
      note.textContent = `Catatan keputusan: ${item.decisionNote}`;
      note.hidden = false;
    }
    if (currentUser.role === 'reviewer' && item.status === 'submitted') $('#decision-form').hidden = false;
    $('#requester-actions').hidden = currentUser.role !== 'requester' || !['submitted', 'rejected'].includes(item.status);
    $('#cancel-request-button').hidden = item.status !== 'submitted';
    $('#resubmit-request-button').hidden = item.status !== 'rejected';
    $('#cancel-request-button').dataset.requestId = String(item.id);
    $('#resubmit-request-button').dataset.requestId = String(item.id);
    $('#detail-dialog').showModal();
  } catch (error) { showToast(error.message); }
}

$('#login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  const errorBox = $('#login-error');
  button.disabled = true;
  errorBox.hidden = true;
  try {
    const data = await api('/api/login', { method: 'POST', body: JSON.stringify({
      username: form.elements.username.value,
      password: form.elements.password.value
    }) });
    await showApp(data);
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
  } finally { button.disabled = false; }
});

const demoAccounts = {
  nadia: { username: 'nadia.pemohon', password: 'User123!' },
  budi: { username: 'budi.pemohon', password: 'Budi123!' },
  reviewer: { username: 'petugas', password: 'petugas123' }
};
document.querySelectorAll('[data-demo]').forEach(button => button.addEventListener('click', () => {
  const account = demoAccounts[button.dataset.demo];
  if (!account) return;
  $('#login-form').elements.username.value = account.username;
  $('#login-form').elements.password.value = account.password;
  $('#login-error').hidden = true;
  document.querySelectorAll('[data-demo]').forEach(option => {
    const selected = option === button;
    option.classList.toggle('selected', selected);
    option.setAttribute('aria-pressed', String(selected));
  });
}));

$('#password-toggle').addEventListener('click', event => {
  const input = $('#password-input');
  const button = event.currentTarget;
  const reveal = input.type === 'password';
  input.type = reveal ? 'text' : 'password';
  button.textContent = reveal ? 'Sembunyikan' : 'Lihat';
  button.setAttribute('aria-label', reveal ? 'Sembunyikan password' : 'Tampilkan password');
  button.setAttribute('aria-pressed', String(reveal));
});

$('#login-form').addEventListener('input', event => {
  if (event.target.name !== 'username' && event.target.name !== 'password') return;
  document.querySelectorAll('[data-demo]').forEach(option => {
    option.classList.remove('selected');
    option.setAttribute('aria-pressed', 'false');
  });
});

$('#logout-button').addEventListener('click', async () => {
  try { await api('/api/logout', { method: 'POST', body: '{}' }); }
  finally { showLogin(); }
});

$('#new-request-button').addEventListener('click', () => {
  $('#request-error').hidden = true;
  $('#request-form').reset();
  $('#request-form').dataset.resubmitFrom = '';
  $('#request-dialog').showModal();
});

$('#cancel-request-button').addEventListener('click', async event => {
  const button = event.currentTarget;
  const requestId = button.dataset.requestId;
  if (!requestId || !window.confirm('Batalkan permintaan ini? Permintaan yang dibatalkan tidak dapat diproses lagi.')) return;
  button.disabled = true;
  try {
    await api(`/api/requests/${requestId}/cancel`, { method: 'POST', body: '{}' });
    $('#detail-dialog').close();
    await loadRequests();
    showToast('Permintaan berhasil dibatalkan.');
  } catch (error) { showToast(error.message); }
  finally { button.disabled = false; }
});

$('#resubmit-request-button').addEventListener('click', async event => {
  const requestId = event.currentTarget.dataset.requestId;
  if (!requestId) return;
  try {
    const { item } = await api(`/api/requests/${requestId}`);
    const form = $('#request-form');
    form.reset();
    form.elements.title.value = item.title;
    form.elements.category.value = item.category;
    form.elements.urgency.value = item.urgency;
    form.elements.description.value = item.description;
    form.dataset.resubmitFrom = String(item.id);
    $('#request-error').hidden = true;
    $('#detail-dialog').close();
    $('#request-dialog').showModal();
    showToast('Formulir baru sudah diisi dari permintaan sebelumnya.');
  } catch (error) { showToast(error.message); }
});

$('#request-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('[type="submit"]');
  const errorBox = $('#request-error');
  submit.disabled = true;
  errorBox.hidden = true;
  try {
    await api('/api/requests', { method: 'POST', body: JSON.stringify({
      title: form.elements.title.value,
      category: form.elements.category.value,
      urgency: form.elements.urgency.value,
      description: form.elements.description.value
    }) });
    $('#request-dialog').close();
    form.dataset.resubmitFrom = '';
    setActiveFilter('all');
    await loadRequests();
    showToast('Permintaan berhasil dikirim.');
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
  } finally { submit.disabled = false; }
});

document.querySelectorAll('[data-decision]').forEach(button => button.addEventListener('click', async () => {
  const status = button.dataset.decision;
  const note = $('#decision-form').elements.note.value.trim();
  const errorBox = $('#decision-error');
  errorBox.hidden = true;
  if (status === 'rejected' && note.length < 10) {
    errorBox.textContent = 'Tulis alasan penolakan minimal 10 karakter.';
    errorBox.hidden = false;
    $('#decision-form').elements.note.focus();
    return;
  }
  document.querySelectorAll('[data-decision]').forEach(action => action.disabled = true);
  try {
    await api(`/api/requests/${activeRequestId}/status`, { method: 'PATCH', body: JSON.stringify({ status, note }) });
    $('#detail-dialog').close();
    await loadRequests();
    showToast(status === 'approved' ? 'Permintaan disetujui.' : 'Permintaan ditolak.');
  } catch (error) {
    errorBox.textContent = error.message;
    errorBox.hidden = false;
  } finally {
    document.querySelectorAll('[data-decision]').forEach(action => {
      action.disabled = action.dataset.decision === 'rejected' && note.length < 10;
    });
  }
}));

$('#reject-intent').addEventListener('click', () => {
  $('#decision-error').hidden = true;
  $('#reject-intent').hidden = true;
  $('[data-decision="rejected"]').hidden = false;
  $('#reject-cancel').hidden = false;
  $('#decision-form').elements.note.focus();
});

$('#reject-cancel').addEventListener('click', () => {
  $('#decision-error').hidden = true;
  $('#reject-intent').hidden = false;
  $('[data-decision="rejected"]').hidden = true;
  $('[data-decision="rejected"]').disabled = true;
  $('#reject-cancel').hidden = true;
});

filters.forEach(button => button.addEventListener('click', async () => {
  setActiveFilter(button.dataset.filter);
  await loadRequests();
}));

$('#retry-load').addEventListener('click', loadRequests);

$('#search-input').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(loadRequests, 220);
});

$('#category-filter').addEventListener('change', loadRequests);
$('#urgency-filter').addEventListener('change', loadRequests);
$('#decision-form').elements.note.addEventListener('input', event => {
  const length = event.currentTarget.value.trim().length;
  $('#decision-note-count').textContent = `${length}/10 karakter${length >= 10 ? ' · cukup' : ''}`;
  const rejectButton = $('[data-decision="rejected"]');
  rejectButton.disabled = length < 10;
});

function currentListParams() {
  const params = new URLSearchParams();
  if (activeFilter !== 'all') params.set('status', activeFilter);
  if ($('#category-filter').value) params.set('category', $('#category-filter').value);
  if ($('#urgency-filter').value) params.set('urgency', $('#urgency-filter').value);
  const query = $('#search-input').value.trim();
  if (query) params.set('q', query);
  return params;
}

$('#export-button').addEventListener('click', async () => {
  const button = $('#export-button');
  button.disabled = true;
  try {
    const response = await fetch(`/api/requests/export.csv?${currentListParams()}`, { credentials: 'same-origin' });
    if (response.status === 401) showLogin();
    if (!response.ok) {
      const error = await response.json().catch(() => ({}));
      throw new Error(error.error || 'File belum bisa dibuat. Coba lagi.');
    }
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement('a');
    link.href = url;
    link.download = 'ruang-layanan.csv';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast('File CSV berhasil diunduh.');
  } catch (error) {
    showToast(error.message);
  } finally { button.disabled = false; }
});

document.addEventListener('keydown', event => {
  const target = event.target;
  const editing = target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));
  if (event.key === '/' && !editing && !document.querySelector('dialog[open]') && !appScreen.hidden) {
    event.preventDefault();
    $('#search-input').focus();
  }
});

document.querySelectorAll('[data-close]').forEach(button => button.addEventListener('click', () => $(`#${button.dataset.close}`).close()));
$('#empty-reset').addEventListener('click', async () => {
  $('#search-input').value = '';
  $('#category-filter').value = '';
  $('#urgency-filter').value = '';
  setActiveFilter('all');
  await loadRequests();
});
document.querySelectorAll('dialog').forEach(dialog => dialog.addEventListener('click', event => {
  if (event.target === dialog) dialog.close();
}));

async function initializeApp() {
  try {
    const session = await api('/api/session');
    if (session.user) await showApp(session);
    else showLogin();
  } catch {
    showLogin();
  }
}

initializeApp();
