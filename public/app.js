const $ = (sel) => document.querySelector(sel);
const els = { sessions: $('#sessions'), detail: $('#detail'), health: $('#health') };

let selectedId = null;
let notice = null; // { kind: 'ok' | 'err', text, raw }

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* empty body */ }
  return { ok: res.ok, status: res.status, method, path, body, data };
}

function esc(value) {
  return String(value).replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function placesText(s) {
  if (s.remaining <= 0) return 'Full';
  return `${s.remaining} of ${s.capacity} place${s.capacity === 1 ? '' : 's'} left`;
}

function meter(s) {
  const pct = Math.min(100, Math.round((s.booked / s.capacity) * 100));
  return `<div class="meter ${s.full ? 'is-full' : ''}" role="img" aria-label="${s.booked} of ${s.capacity} places booked"><span style="width:${pct}%"></span></div>`;
}

async function checkHealth() {
  try {
    const r = await api('GET', '/health');
    els.health.textContent = r.ok ? 'API healthy' : `API problem (${r.status})`;
    els.health.className = `health ${r.ok ? 'up' : 'down'}`;
  } catch {
    els.health.textContent = 'API unreachable';
    els.health.className = 'health down';
  }
}

async function loadSessions() {
  const r = await api('GET', '/sessions');
  if (!r.ok) {
    els.sessions.innerHTML = `<li class="error">Could not load sessions (${r.status}).</li>`;
    return;
  }
  if (r.data.sessions.length === 0) {
    els.sessions.innerHTML = '<li class="muted">No sessions yet. Run <code>npm run seed</code>.</li>';
    return;
  }
  els.sessions.innerHTML = r.data.sessions.map((s) => `
    <li>
      <button type="button" class="session ${s.id === selectedId ? 'active' : ''}" data-id="${esc(s.id)}">
        <span class="session-head"><span class="sid">${esc(s.id)}</span><span class="title">${esc(s.title)}</span></span>
        <span class="start">${esc(s.start)} · capacity ${s.capacity}</span>
        ${meter(s)}
        <span class="places ${s.full ? 'full' : ''}">${placesText(s)}</span>
      </button>
    </li>`).join('');
}

function noticeHtml() {
  if (!notice) return '';
  const raw = notice.raw;
  const req = `${raw.method} ${raw.path}${raw.body ? `\n${JSON.stringify(raw.body, null, 2)}` : ''}`;
  const res = `HTTP ${raw.status}\n${JSON.stringify(raw.data, null, 2)}`;
  return `
    <div class="notice ${notice.kind}" role="status">
      <p>${esc(notice.text)}</p>
      <details><summary>Show API request and response</summary>
        <pre>${esc(req)}\n\n${esc(res)}</pre>
      </details>
    </div>`;
}

function renderDetail({ session: s, bookings }) {
  els.detail.innerHTML = `
    <h2>${esc(s.title)}</h2>
    <p class="muted">${esc(s.id)} · ${esc(s.start)} · capacity ${s.capacity}</p>
    ${meter(s)}
    <p class="places ${s.full ? 'full' : ''}">${s.booked} booked · ${placesText(s)}</p>

    <form id="book-form" class="book" novalidate>
      <label for="alias">Your alias</label>
      <div class="row">
        <input id="alias" name="alias" autocomplete="off" placeholder="e.g. owl42" maxlength="30">
        <button type="submit">Book a place</button>
      </div>
      <p class="hint">${s.full
        ? 'No places left. The server will refuse new bookings until someone cancels.'
        : 'Use 2–30 letters, numbers, - or _. Fictional aliases only. One booking per alias per session.'}</p>
    </form>

    ${noticeHtml()}

    <h3>Confirmed bookings (${bookings.length})</h3>
    ${bookings.length ? `<ul class="bookings">${bookings.map((b) => `
      <li>
        <span><strong>${esc(b.alias)}</strong> <span class="muted">booking #${b.id}</span></span>
        <button type="button" class="ghost" data-cancel="${b.id}" data-alias="${esc(b.alias)}">Cancel</button>
      </li>`).join('')}</ul>` : '<p class="muted">No bookings yet.</p>'}`;
}

async function select(id, { keepNotice = false } = {}) {
  selectedId = id;
  if (location.hash.slice(1) !== encodeURIComponent(id)) history.replaceState(null, '', `#${encodeURIComponent(id)}`);
  if (!keepNotice) notice = null;
  const [r] = await Promise.all([api('GET', `/sessions/${encodeURIComponent(id)}`), loadSessions()]);
  if (!r.ok) {
    els.detail.innerHTML = `<p class="error">${esc(r.data?.message ?? `Could not load session (${r.status}).`)}</p>`;
    return;
  }
  renderDetail(r.data);
}

els.sessions.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-id]');
  if (btn) select(btn.dataset.id);
});

els.detail.addEventListener('submit', async (e) => {
  if (e.target.id !== 'book-form') return;
  e.preventDefault();
  const alias = e.target.alias.value.trim();
  const r = await api('POST', '/bookings', { sessionId: selectedId, alias });
  notice = r.ok
    ? { kind: 'ok', text: `Booked. ${r.data.booking.alias} has booking #${r.data.booking.id}. Keep that number to cancel later.`, raw: r }
    : { kind: 'err', text: `Refused (${r.status} ${r.data?.error ?? 'error'}): ${r.data?.message ?? 'No reason given.'}`, raw: r };
  await select(selectedId, { keepNotice: true });
  if (!r.ok) { const input = $('#alias'); input.value = alias; input.focus(); }
});

els.detail.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-cancel]');
  if (!btn) return;
  const id = btn.dataset.cancel;
  if (!window.confirm(`Cancel booking #${id} for ${btn.dataset.alias}?`)) return;
  const r = await api('DELETE', `/bookings/${id}`);
  notice = r.ok
    ? { kind: 'ok', text: `Cancelled booking #${id}. The place is back in the pool.`, raw: r }
    : { kind: 'err', text: `Could not cancel (${r.status} ${r.data?.error ?? 'error'}): ${r.data?.message ?? ''}`, raw: r };
  await select(selectedId, { keepNotice: true });
});

window.addEventListener('hashchange', () => {
  const id = decodeURIComponent(location.hash.slice(1));
  if (id && id !== selectedId) select(id);
});

checkHealth();
const initial = decodeURIComponent(location.hash.slice(1));
if (initial) select(initial); else loadSessions();
