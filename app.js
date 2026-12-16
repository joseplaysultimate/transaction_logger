'use strict';

/* Shown in Settings and on the Manage page. Bump together with VERSION in sw.js. */
const APP_VERSION = 18;

/* Conditional UI pieces are written as `cond ? el(...) : null`; never render those nulls as the text "null". */
for (const proto of [Element.prototype, DocumentFragment.prototype]) {
  for (const fn of ['append', 'prepend', 'replaceChildren']) {
    const orig = proto[fn];
    proto[fn] = function (...kids) { return orig.apply(this, kids.filter((k) => k !== null && k !== undefined && k !== false)); };
  }
}

/* Every press should look pressed: iOS only shows :active styles when a touch listener exists. */
document.addEventListener('touchstart', () => {}, { passive: true });

/** Show a busy label on a button while an async action runs, then restore it. */
async function withBusy(btn, label, fn) {
  if (!btn || btn.dataset.busy) return;
  const old = btn.textContent;
  btn.dataset.busy = '1'; btn.disabled = true; btn.classList.add('busy'); btn.textContent = label;
  try { return await fn(); } finally {
    btn.textContent = old; btn.disabled = false; btn.classList.remove('busy'); delete btn.dataset.busy;
  }
}

/** Turn known Google errors into steps a person can follow. */
function friendlyError(msg) {
  const m = /Permission denied while enabling APIs: ([\w,\s]+?) for GCP project (\d+)/i.exec(msg || '');
  if (m) {
    return `Google needs the ${m[1].trim()} API turned on for your Google Cloud project (${m[2]}). The Sheet owner can enable it at console.cloud.google.com → APIs & Services → Library, then try again. Your entry is still here.`;
  }
  return msg;
}

/* The Google script reports SCRIPT_VERSION. Raise MIN only when this app needs a newer script;
   raise LATEST whenever a new Code.gs is published. */
const MIN_SCRIPT_VERSION = 9;
const LATEST_SCRIPT_VERSION = 14;
const UPDATE_HELP_URL = 'https://github.com/joseplaysultimate/transaction_logger/blob/main/INSTALL.md#updating-the-script';

/* ═════════════ Utilities ═════════════ */
const $ = (id) => document.getElementById(id);

const LS = {
  get(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* storage unavailable */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* ignore */ } },
};

function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'value') e.value = v;
    else if (v === true) e.setAttribute(k, '');
    else e.setAttribute(k, v);
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    e.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return e;
}

function uuid() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

const pad2 = (n) => String(n).padStart(2, '0');
function todayStr() { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
function nowStr() { const d = new Date(); return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`; }
const money = (n) => '$' + Number(n).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

let toastTimer;
function toast(msg, ms = 2600) {
  const t = $('toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, ms);
}

const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent) ||
  (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isStandalone = () => navigator.standalone === true ||
  (window.matchMedia && matchMedia('(display-mode: standalone)').matches);

/* ═════════════ Name matching (typo guard) ═════════════ */
function norm(s) {
  return String(s || '').toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9 ]+/g, '').replace(/\s+/g, ' ').trim();
}
function cleanName(s) { return String(s || '').replace(/\s+/g, ' ').trim(); }

function lev(a, b) {
  if (a === b) return 0;
  const m = a.length, n = b.length;
  if (!m) return n; if (!n) return m;
  let prev = Array.from({ length: n + 1 }, (_, i) => i);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    prev = cur;
  }
  return prev[n];
}

/** Returns {exact: name} when the same after normalizing, {close: name} for a likely typo, or {}. */
function matchName(name, list) {
  const n = norm(name);
  if (!n) return {};
  let best = null, bestD = Infinity;
  for (const c of list) {
    const cn = norm(c);
    if (!cn) continue;
    if (cn === n) return { exact: c };
    const d = lev(n, cn);
    const limit = Math.max(2, Math.floor(Math.max(n.length, cn.length) * 0.2));
    const contains = (cn.length >= 4 && n.length >= 4) && (cn.includes(n) || n.includes(cn));
    if ((d <= limit || contains) && d < bestD) { best = c; bestD = d; }
  }
  return best ? { close: best } : {};
}

/* ═════════════ IndexedDB (drafts + unsent queue) ═════════════ */
const idb = (() => {
  let dbp;
  const open = () => dbp || (dbp = new Promise((res, rej) => {
    const r = indexedDB.open('txlogger', 1);
    r.onupgradeneeded = () => {
      r.result.createObjectStore('drafts', { keyPath: 'id' });
      r.result.createObjectStore('queue', { keyPath: 'id' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  }));
  const tx = async (store, mode, fn) => {
    const db = await open();
    return new Promise((res, rej) => {
      const t = db.transaction(store, mode);
      const req = fn(t.objectStore(store));
      t.oncomplete = () => res(req ? req.result : undefined);
      t.onerror = () => rej(t.error);
    });
  };
  return {
    all: (s) => tx(s, 'readonly', (st) => st.getAll()).catch(() => []),
    put: (s, v) => tx(s, 'readwrite', (st) => st.put(v)),
    del: (s, k) => tx(s, 'readwrite', (st) => st.delete(k)),
  };
})();

/* ═════════════ State ═════════════ */
const state = {
  settings: LS.get('txl.settings', null), // {url, token}
  config: LS.get('txl.config', null),     // {properties, categories, accounts, contacts, user}
  configAt: LS.get('txl.configAt', null),
  image: null,     // {dataUrl, b64, mime}
  note: '',
  draftId: null,
  fields: null,
  clientId: null,
  open: new Set(),
  missingAtStart: new Set(),
  confirmedNew: new Set(),
  newItems: {},   // property / category / account created with "+ New", sent with the save
  screen: null,
  inviteCode: null,
  syncing: false,
};

/* ═════════════ Server API ═════════════ */
class NetError extends Error {}

async function api(method, payload, settings = state.settings) {
  if (!settings) throw new Error('Not connected');
  let res;
  try {
    if (method === 'GET') {
      const sep = settings.url.includes('?') ? '&' : '?';
      res = await fetch(`${settings.url}${sep}token=${encodeURIComponent(settings.token)}`, { cache: 'no-store' });
    } else {
      res = await fetch(settings.url, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' }, // avoids a CORS preflight Apps Script can't answer
        body: JSON.stringify({ ...payload, token: settings.token }),
      });
    }
  } catch {
    throw new NetError('No connection');
  }
  let data;
  try { data = await res.json(); } catch {
    throw new Error(`Unexpected response from the server (HTTP ${res.status}). Check the Web App URL and that it is deployed with access "Anyone".`);
  }
  if (!data.ok) throw new Error(data.error || 'Server error');
  return data;
}

async function loadConfig(settings = state.settings) {
  const d = await api('GET', null, settings);
  const cfg = {
    properties: d.properties || [], categories: d.categories || [], accounts: d.accounts || [],
    contacts: d.contacts || [], user: d.user || '', scriptVersion: Number(d.scriptVersion) || 0, role: d.role || 'User',
  };
  return cfg;
}

function saveConfig(cfg) {
  state.config = cfg; state.configAt = Date.now();
  LS.set('txl.config', cfg); LS.set('txl.configAt', state.configAt);
}

async function refreshConfig(silent) {
  try {
    saveConfig(await loadConfig());
    if (state.screen === 'home') renderHome();
    if (!silent) toast('Lists updated');
  } catch (e) {
    if (e instanceof NetError) { if (!silent) toast('Offline: using saved lists'); }
    else toast(e.message, 5000);
  }
}

/* ═════════════ Navigation ═════════════ */
const TITLES = {
  setup: 'Settings', invite: 'Set up', home: 'Transaction Logger', context: 'Details', loading: 'Processing',
  scan: 'Scan', error: 'Problem', review: 'Review', done: 'Saved', drafts: 'Drafts', manage: 'Manage',
};
const BACK = { scan: 'home', manage: 'home', setup: 'home', context: 'home', error: 'context', review: 'context', drafts: 'home', done: 'home' };

function show(name) {
  document.querySelectorAll('.screen').forEach((s) => { s.hidden = s.id !== 'screen-' + name; });
  state.screen = name;
  $('title').textContent = TITLES[name] || 'Transaction Logger';
  const back = BACK[name];
  $('btn-back').hidden = !back || (name === 'setup' && !state.settings) || name === 'done';
  $('btn-settings').hidden = name === 'setup' || name === 'invite';
  window.scrollTo(0, 0);
  if (name === 'home') renderHome();
}

$('btn-back').addEventListener('click', () => {
  if (state.screen === 'manage' && state.manage.view !== 'menu') return renderManage('menu');
  const target = BACK[state.screen];
  if (target === 'home') resetFlow();
  show(target || 'home');
});
$('btn-settings').addEventListener('click', () => openSettings());

/* ═════════════ Setup / invite ═════════════ */
function decodeCode(raw) {
  raw = String(raw || '').trim();
  const m = raw.match(/#join=([A-Za-z0-9_\-+/=]+)/);
  const code = (m ? m[1] : raw).replace(/\s+/g, '');
  const b64 = code.replace(/-/g, '+').replace(/_/g, '/').replace(/=+$/, '');
  const padded = b64 + '==='.slice((b64.length + 3) % 4);
  const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0));
  const o = JSON.parse(new TextDecoder().decode(bytes));
  if (!o.u || !o.t) throw new Error('bad code');
  return { url: o.u, token: o.t };
}

function setStatus(id, msg, kind) {
  const s = $(id);
  s.textContent = msg; s.hidden = !msg;
  s.className = 'status' + (kind ? ' ' + kind : '');
}

async function connect(settings) {
  setStatus('setup-status', 'Connecting…');
  if (state.screen !== 'setup') show('setup');
  try {
    const cfg = await loadConfig(settings);
    state.settings = settings; LS.set('txl.settings', settings);
    saveConfig(cfg);
    setStatus('setup-status', `Connected. Signed in as ${cfg.user}.`, 'ok');
    setTimeout(() => { if (state.screen === 'setup') show('home'); }, 900);
    syncQueue();
  } catch (e) {
    setStatus('setup-status', e instanceof NetError
      ? 'No connection. Try again when you are online.'
      : `Could not connect: ${e.message}`, 'error');
  }
}

function openSettings() {
  show('setup');
  const s = state.settings;
  $('settings-extra').hidden = !s;
  $('set-url').value = s ? s.url : '';
  $('set-token').value = s ? s.token : '';
  setStatus('setup-status', '');
  if (s && state.config) {
    $('signed-in').textContent = `Signed in as ${state.config.user || '?'}`;
    $('lists-updated').textContent = state.configAt
      ? `Lists last updated ${new Date(state.configAt).toLocaleString()}` : '';
    const v = state.config.scriptVersion || 0;
    $('app-version').textContent = `App version ${APP_VERSION}`;
    $('script-version').textContent = scriptTooOld()
      ? `Sheet script version ${v || 'unknown'}: too old (needs ${MIN_SCRIPT_VERSION}). Ask the Sheet owner to update it.`
      : v < LATEST_SCRIPT_VERSION ? `Sheet script version ${v}. Update available (version ${LATEST_SCRIPT_VERSION}).`
        : `Sheet script version ${v} (up to date).`;
  }
}

/** True when the connected Sheet's script is older than this app needs. */
const plural = (n, one, many) => `${n} ${n === 1 ? one : many || one + 's'}`;

function versionText() {
  const v = state.config ? state.config.scriptVersion || 0 : 0;
  const latest = (state.manage && state.manage.info && state.manage.info.latestVersion) || LATEST_SCRIPT_VERSION;
  return `App version ${APP_VERSION} · Sheet script version ${v || '?'}` + (v && v < latest ? ` (update ${latest} available)` : ' (up to date)');
}

function scriptTooOld() {
  return !!(state.config && (state.config.scriptVersion || 0) < MIN_SCRIPT_VERSION);
}
function blockIfTooOld() {
  if (!scriptTooOld()) return false;
  toast('The Sheet’s script needs updating before entries can be processed or saved. You can still save drafts.', 5000);
  return true;
}

$('btn-paste-code').addEventListener('click', async () => {
  try {
    const t = await navigator.clipboard.readText();
    if (t) { $('setup-code').value = t.trim(); toast('Pasted. Now tap Connect.'); } else toast('The clipboard is empty');
  } catch {
    toast('Long-press the box and tap Paste');
    $('setup-code').focus();
  }
});
$('btn-use-code').addEventListener('click', () => {
  let s;
  try { s = decodeCode($('setup-code').value); } catch {
    return setStatus('setup-status', 'That setup code is not valid. Copy it again from the invite link.', 'error');
  }
  connect(s);
});
$('btn-save-manual').addEventListener('click', () => {
  const url = $('set-url').value.trim(), token = $('set-token').value.trim();
  if (!/^https:\/\/script\.google(usercontent)?\.com\/.+/.test(url)) {
    return setStatus('setup-status', 'The Web App URL should start with https://script.google.com/', 'error');
  }
  if (!token) return setStatus('setup-status', 'Enter your token.', 'error');
  connect({ url, token });
});
$('btn-app-update').addEventListener('click', (e) => withBusy(e.currentTarget, 'Checking…', async () => {
  const reg = 'serviceWorker' in navigator ? await navigator.serviceWorker.getRegistration() : null;
  if (reg) { try { await reg.update(); } catch { /* offline */ } }
  if (reg && (reg.installing || reg.waiting)) { toast('Updating…'); setTimeout(() => location.reload(), 1500); return; }
  toast(`You have the latest app (version ${APP_VERSION})`);
}));
$('btn-refresh').addEventListener('click', (e) => withBusy(e.currentTarget, 'Refreshing…', async () => {
  await refreshConfig(false);
  openSettings();
}));
$('btn-disconnect').addEventListener('click', () => {
  if (!confirm('Disconnect this phone? Drafts and unsent items stay on the phone.')) return;
  state.settings = null; state.config = null;
  LS.del('txl.settings'); LS.del('txl.config'); LS.del('txl.configAt');
  openSettings();
});

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {
    const ta = el('textarea', { value: text, readonly: true, style: 'position:fixed;top:-100px' });
    document.body.append(ta); ta.select(); ta.setSelectionRange(0, text.length);
    let ok = false; try { ok = document.execCommand('copy'); } catch { /* ignore */ }
    ta.remove(); return ok;
  }
}

function showInvite(settings, code) {
  state.inviteCode = code;
  show('invite');
  $('invite-who').textContent = 'Checking invite…';
  loadConfig(settings).then((cfg) => {
    $('invite-who').textContent = `This invite signs you in as ${cfg.user}.`;
  }).catch((e) => {
    $('invite-who').textContent = e instanceof NetError ? 'You appear to be offline.' : `Problem with this invite: ${e.message}`;
  });
  $('btn-invite-continue').onclick = () => connect(settings);
}
$('btn-copy-code').addEventListener('click', async () => {
  const ok = await copyText(state.inviteCode || '');
  setStatus('invite-status', ok ? 'Setup code copied. Now add the app to your Home Screen.' : `Copy failed. Setup code: ${state.inviteCode}`, ok ? 'ok' : 'error');
});

/* ═════════════ Home ═════════════ */
async function updateCounts() {
  const [drafts, queue] = await Promise.all([idb.all('drafts'), idb.all('queue')]);
  $('count-drafts').textContent = drafts.length;
  $('count-queue').textContent = queue.length;
  $('btn-drafts').hidden = !drafts.length;
  $('btn-sync').hidden = !queue.length;
  $('pending-bar').hidden = !drafts.length && !queue.length;
}

function renderHome() {
  $('onboard-card').hidden = !(state.config && state.config.properties.length === 0);
  const old = scriptTooOld();
  $('script-banner').hidden = !old;
  if (old) {
    $('script-banner-text').textContent = `This log's Google Sheet script is version ${state.config.scriptVersion || 'unknown'}, but this app needs version ${MIN_SCRIPT_VERSION} or newer. ` +
      'Until it is updated, you can capture and save drafts, but not process or save entries. ' +
      (isAdmin() && (state.config.scriptVersion || 0) >= 7 ? 'You are an Admin: tap 🏠 Properties, users & reports → Update & deploy.' : 'Ask the log\'s Admin to update it.');
  }
  $('offline-note').hidden = navigator.onLine;
  updateCounts();
}

$('btn-check-again').addEventListener('click', (e) => withBusy(e.currentTarget, 'Checking…', () => refreshConfig(false)));
$('btn-script-check').addEventListener('click', (e) => withBusy(e.currentTarget, 'Checking…', () => refreshConfig(false)));
$('btn-text').addEventListener('click', () => startContext(null));
$('btn-drafts').addEventListener('click', () => openDrafts());
$('btn-sync').addEventListener('click', (e) => withBusy(e.currentTarget, 'Sending…', () => syncQueue(true)));
for (const id of ['in-camera', 'in-library']) {
  $(id).addEventListener('change', async (ev) => {
    const file = ev.target.files && ev.target.files[0];
    ev.target.value = '';
    if (!file) return;
    try {
      if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
        if (file.size > MAX_PDF_BYTES) return toast('That PDF is over 10 MB. Try a smaller one, or a photo of the receipt.', 5000);
        return startContext({ kind: 'pdf', name: file.name, mime: 'application/pdf', b64: await readFileBase64(file) });
      }
      openScan(await loadImageCanvas(file));
    } catch (e) { toast(e.message, 4000); }
  });
}
/* ═════════════ Scan (find edges, straighten, clean up) ═════════════ */
const MAX_PDF_BYTES = 10 * 1024 * 1024;
const scan = { src: null, quad: null, mode: 'scan', drag: -1, fit: 1 };

function loadImageCanvas(file, max = 2400) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const s = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
      const c = document.createElement('canvas');
      c.width = Math.round(img.naturalWidth * s); c.height = Math.round(img.naturalHeight * s);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height);   // browsers apply EXIF orientation
      URL.revokeObjectURL(url);
      resolve(c);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read that image.')); };
    img.src = url;
  });
}

function readFileBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(',')[1]);
    r.onerror = () => reject(new Error('Could not read that file.'));
    r.readAsDataURL(file);
  });
}

/** Paper is usually brighter than what it lies on: threshold, take the biggest bright blob, use its extreme corners. */
function detectQuad(canvas) {
  const W = canvas.width, H = canvas.height;
  const k = 320 / Math.max(W, H), w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k));
  const sc = document.createElement('canvas'); sc.width = w; sc.height = h;
  sc.getContext('2d').drawImage(canvas, 0, 0, w, h);
  const d = sc.getContext('2d').getImageData(0, 0, w, h).data;
  const g = new Uint8Array(w * h), hist = new Array(256).fill(0);
  for (let i = 0; i < w * h; i++) { const v = (d[i * 4] * 299 + d[i * 4 + 1] * 587 + d[i * 4 + 2] * 114) / 1000 | 0; g[i] = v; hist[v]++; }
  // Otsu threshold
  let sum = 0; for (let t = 0; t < 256; t++) sum += t * hist[t];
  let sumB = 0, wB = 0, best = 0, thr = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t]; if (!wB) continue; const wF = w * h - wB; if (!wF) break;
    sumB += t * hist[t]; const mB = sumB / wB, mF = (sum - sumB) / wF, between = wB * wF * (mB - mF) ** 2;
    if (between > best) { best = between; thr = t; }
  }
  // largest bright connected component
  const seen = new Uint8Array(w * h); let bestPix = null;
  const stack = new Int32Array(w * h);
  for (let s0 = 0; s0 < w * h; s0++) {
    if (seen[s0] || g[s0] <= thr) continue;
    let top = 0, n = 0; stack[top++] = s0; seen[s0] = 1; const pix = [];
    while (top) {
      const p = stack[--top]; pix.push(p); n++;
      const x = p % w, y = (p / w) | 0;
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, y > 0 ? p - w : -1, y < h - 1 ? p + w : -1]) {
        if (q >= 0 && !seen[q] && g[q] > thr) { seen[q] = 1; stack[top++] = q; }
      }
    }
    if (!bestPix || n > bestPix.length) bestPix = pix;
  }
  const inset = () => { const m = 0.04; return [[W * m, H * m], [W * (1 - m), H * m], [W * (1 - m), H * (1 - m)], [W * m, H * (1 - m)]]; };
  if (!bestPix) return inset();
  const ratio = bestPix.length / (w * h);
  if (ratio < 0.08 || ratio > 0.97) return inset();
  let tl, tr, br, bl, mnS = Infinity, mxS = -Infinity, mnD = Infinity, mxD = -Infinity;
  for (const p of bestPix) {
    const x = p % w, y = (p / w) | 0, s = x + y, df = x - y;
    if (s < mnS) { mnS = s; tl = [x, y]; } if (s > mxS) { mxS = s; br = [x, y]; }
    if (df > mxD) { mxD = df; tr = [x, y]; } if (df < mnD) { mnD = df; bl = [x, y]; }
  }
  return [tl, tr, br, bl].map(([x, y]) => [(x + 0.5) / k, (y + 0.5) / k]);
}

/** Homography that maps the output rectangle onto the chosen quad (solved with Gaussian elimination). */
function homography(W, H, quad) {
  const srcPts = [[0, 0], [W, 0], [W, H], [0, H]], A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [u, v] = srcPts[i], [x, y] = quad[i];
    A.push([u, v, 1, 0, 0, 0, -u * x, -v * x]); b.push(x);
    A.push([0, 0, 0, u, v, 1, -u * y, -v * y]); b.push(y);
  }
  for (let c = 0; c < 8; c++) {
    let piv = c; for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[piv][c])) piv = r;
    [A[c], A[piv]] = [A[piv], A[c]]; [b[c], b[piv]] = [b[piv], b[c]];
    for (let r = 0; r < 8; r++) {
      if (r === c) continue; const f = A[r][c] / A[c][c];
      for (let j = c; j < 8; j++) A[r][j] -= f * A[c][j]; b[r] -= f * b[c];
    }
  }
  return b.map((v, i) => v / A[i][i]);
}

function warpQuad(src, quad, maxOut = 1568) {
  const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  let W = Math.max(dist(quad[0], quad[1]), dist(quad[3], quad[2]));
  let H = Math.max(dist(quad[0], quad[3]), dist(quad[1], quad[2]));
  const s = Math.min(1, maxOut / Math.max(W, H)); W = Math.max(1, Math.round(W * s)); H = Math.max(1, Math.round(H * s));
  const h = homography(W, H, quad);
  const sd = src.getContext('2d').getImageData(0, 0, src.width, src.height), sp = sd.data, sw = src.width, sh = src.height;
  const out = document.createElement('canvas'); out.width = W; out.height = H;
  const od = out.getContext('2d').createImageData(W, H), op = od.data;
  for (let v = 0; v < H; v++) {
    for (let u = 0; u < W; u++) {
      const den = h[6] * u + h[7] * v + 1, x = (h[0] * u + h[1] * v + h[2]) / den, y = (h[3] * u + h[4] * v + h[5]) / den;
      const x0 = Math.max(0, Math.min(sw - 2, Math.floor(x))), y0 = Math.max(0, Math.min(sh - 2, Math.floor(y)));
      const fx = Math.min(1, Math.max(0, x - x0)), fy = Math.min(1, Math.max(0, y - y0));
      const i00 = (y0 * sw + x0) * 4, i10 = i00 + 4, i01 = i00 + sw * 4, i11 = i01 + 4, o = (v * W + u) * 4;
      for (let c = 0; c < 3; c++) {
        op[o + c] = (sp[i00 + c] * (1 - fx) + sp[i10 + c] * fx) * (1 - fy) + (sp[i01 + c] * (1 - fx) + sp[i11 + c] * fx) * fy;
      }
      op[o + 3] = 255;
    }
  }
  out.getContext('2d').putImageData(od, 0, 0);
  return out;
}

/** 'color' = as is; 'scan' = grayscale with stretched contrast; 'bw' = adaptive black & white. */
function enhanceCanvas(c, mode) {
  if (mode === 'color') return c;
  const ctx = c.getContext('2d'), W = c.width, H = c.height, id = ctx.getImageData(0, 0, W, H), p = id.data;
  const g = new Uint8ClampedArray(W * H), hist = new Array(256).fill(0);
  for (let i = 0; i < W * H; i++) { const v = (p[i * 4] * 299 + p[i * 4 + 1] * 587 + p[i * 4 + 2] * 114) / 1000; g[i] = v; hist[g[i]]++; }
  if (mode === 'bw') {
    const S = Math.max(8, Math.round(Math.max(W, H) / 16)), T = 0.15, ii = new Float64Array((W + 1) * (H + 1));
    for (let y = 1; y <= H; y++) { let row = 0; for (let x = 1; x <= W; x++) { row += g[(y - 1) * W + x - 1]; ii[y * (W + 1) + x] = ii[(y - 1) * (W + 1) + x] + row; } }
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const x1 = Math.max(0, x - S), x2 = Math.min(W, x + S), y1 = Math.max(0, y - S), y2 = Math.min(H, y + S);
      const area = (x2 - x1) * (y2 - y1), total = ii[y2 * (W + 1) + x2] - ii[y1 * (W + 1) + x2] - ii[y2 * (W + 1) + x1] + ii[y1 * (W + 1) + x1];
      const v = g[y * W + x] * area <= total * (1 - T) ? 0 : 255, o = (y * W + x) * 4;
      p[o] = p[o + 1] = p[o + 2] = v;
    }
  } else {
    // Paper white = 95th percentile; ink = 1st percentile, but always keep at least 80 levels of range
    // (a nearly all-white receipt would otherwise turn black).
    let lo1 = 0, hi = 255, acc = 0; const n = W * H;
    for (let t = 0; t < 256; t++) { acc += hist[t]; if (acc >= n * 0.01) { lo1 = t; break; } }
    acc = 0; for (let t = 0; t < 256; t++) { acc += hist[t]; if (acc >= n * 0.95) { hi = t; break; } }
    hi = Math.max(hi, 80);
    const lo = Math.max(0, Math.min(lo1, hi - 80));
    const span = Math.max(1, hi - lo);
    for (let i = 0; i < n; i++) { const v = Math.max(0, Math.min(255, ((g[i] - lo) / span) * 255)); const o = i * 4; p[o] = p[o + 1] = p[o + 2] = v; }
  }
  ctx.putImageData(id, 0, 0);
  return c;
}

function canvasToImage(c, quality = 0.85) {
  const dataUrl = c.toDataURL('image/jpeg', quality);
  return { dataUrl, b64: dataUrl.split(',')[1], mime: 'image/jpeg' };
}

function openScan(srcCanvas) {
  scan.src = srcCanvas; scan.quad = detectQuad(srcCanvas); scan.drag = -1;
  show('scan');
  drawScan();
  document.querySelectorAll('#scan-modes .chip').forEach((b) => b.classList.toggle('on', b.dataset.mode === scan.mode));
}

function drawScan() {
  const cv = $('scan-canvas'), src = scan.src;
  const maxW = Math.min(cv.parentElement.clientWidth || 360, 560), maxH = window.innerHeight * 0.58;
  scan.fit = Math.min(maxW / src.width, maxH / src.height);
  const cw = src.width * scan.fit, ch = src.height * scan.fit, dpr = window.devicePixelRatio || 1;
  cv.style.width = cw + 'px'; cv.style.height = ch + 'px'; cv.width = Math.round(cw * dpr); cv.height = Math.round(ch * dpr);
  const ctx = cv.getContext('2d'); ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.drawImage(src, 0, 0, cw, ch);
  const q = scan.quad.map(([x, y]) => [x * scan.fit, y * scan.fit]);
  ctx.fillStyle = 'rgba(0,0,0,0.35)';
  ctx.beginPath(); ctx.rect(0, 0, cw, ch); ctx.moveTo(q[0][0], q[0][1]); for (let i = 3; i >= 0; i--) ctx.lineTo(q[i][0], q[i][1]); ctx.closePath(); ctx.fill('evenodd');
  ctx.strokeStyle = '#4d8bff'; ctx.lineWidth = 2.5; ctx.beginPath(); q.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath(); ctx.stroke();
  for (const [x, y] of q) { ctx.beginPath(); ctx.arc(x, y, 12, 0, Math.PI * 2); ctx.fillStyle = 'rgba(77,139,255,0.35)'; ctx.fill(); ctx.lineWidth = 3; ctx.stroke(); }
}

(() => {
  const cv = $('scan-canvas');
  const pos = (e) => { const r = cv.getBoundingClientRect(); return [(e.clientX - r.left) / scan.fit, (e.clientY - r.top) / scan.fit]; };
  cv.addEventListener('pointerdown', (e) => {
    const [x, y] = pos(e); let bestI = -1, bestD = 44 / scan.fit;
    scan.quad.forEach(([qx, qy], i) => { const d0 = Math.hypot(qx - x, qy - y); if (d0 < bestD) { bestD = d0; bestI = i; } });
    scan.drag = bestI; if (bestI >= 0) { cv.setPointerCapture(e.pointerId); e.preventDefault(); }
  });
  cv.addEventListener('pointermove', (e) => {
    if (scan.drag < 0) return;
    const [x, y] = pos(e);
    scan.quad[scan.drag] = [Math.max(0, Math.min(scan.src.width, x)), Math.max(0, Math.min(scan.src.height, y))];
    drawScan(); e.preventDefault();
  });
  const end = () => { scan.drag = -1; };
  cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
  document.querySelectorAll('#scan-modes .chip').forEach((b) => b.addEventListener('click', () => {
    scan.mode = b.dataset.mode; LS.set('txl.scanMode', scan.mode);
    document.querySelectorAll('#scan-modes .chip').forEach((x) => x.classList.toggle('on', x === b));
  }));
  scan.mode = LS.get('txl.scanMode', 'scan');
  $('btn-scan-reset').addEventListener('click', () => {
    const W = scan.src.width, H = scan.src.height; scan.quad = [[0, 0], [W, 0], [W, H], [0, H]]; drawScan(); toast('Using the whole photo');
  });
  $('btn-scan-auto').addEventListener('click', () => { scan.quad = detectQuad(scan.src); drawScan(); toast('Edges detected'); });
  $('btn-scan-skip').addEventListener('click', () => startContext(canvasToImage(scaleCanvas(scan.src, 1568), 0.8)));
  $('btn-scan-done').addEventListener('click', () => {
    $('btn-scan-done').disabled = true; $('btn-scan-done').textContent = 'Processing…';
    setTimeout(() => {
      try { startContext(canvasToImage(enhanceCanvas(warpQuad(scan.src, scan.quad), scan.mode))); }
      catch (e) { toast('Could not process the scan: ' + e.message, 5000); }
      finally { $('btn-scan-done').disabled = false; $('btn-scan-done').textContent = 'Done'; }
    }, 30);
  });
  window.addEventListener('resize', () => { if (state.screen === 'scan') drawScan(); });
})();

function scaleCanvas(c, max) {
  const s = Math.min(1, max / Math.max(c.width, c.height));
  if (s === 1) return c;
  const o = document.createElement('canvas'); o.width = Math.round(c.width * s); o.height = Math.round(c.height * s);
  o.getContext('2d').drawImage(c, 0, 0, o.width, o.height);
  return o;
}



function resizeImage(file, max = 1568, quality = 0.8) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      const w = img.naturalWidth, h = img.naturalHeight;
      const s = Math.min(1, max / Math.max(w, h));
      const c = document.createElement('canvas');
      c.width = Math.round(w * s); c.height = Math.round(h * s);
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(img, 0, 0, c.width, c.height); // browsers apply EXIF orientation
      URL.revokeObjectURL(url);
      const dataUrl = c.toDataURL('image/jpeg', quality);
      resolve({ dataUrl, b64: dataUrl.split(',')[1], mime: 'image/jpeg' });
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('Could not read that image.')); };
    img.src = url;
  });
}

/* ═════════════ Context ═════════════ */
function startContext(image, note = '', draftId = null) {
  state.image = image; state.note = note; state.draftId = draftId;
  const isPdf = !!(image && image.kind === 'pdf');
  $('thumb-wrap').hidden = !image || isPdf;
  $('pdf-card').hidden = !isPdf;
  if (isPdf) $('pdf-name').textContent = image.name || 'Document.pdf';
  else if (image) $('thumb').src = image.dataUrl;
  $('btn-rescan').hidden = !(image && !isPdf && scan.src);
  $('note').value = note;
  $('context-scope').replaceChildren(scopeToggle());
  show('context');
  if (!image) setTimeout(() => $('note').focus(), 50);
}

$('btn-process').addEventListener('click', () => processEntry());
$('btn-rescan').addEventListener('click', () => { if (scan.src) { show('scan'); drawScan(); } });
$('btn-draft').addEventListener('click', () => saveDraft());
$('btn-retry').addEventListener('click', () => processEntry());
$('btn-manual').addEventListener('click', () => startReview({ date: todayStr(), time: nowStr() }));
$('btn-error-draft').addEventListener('click', () => saveDraft());

async function processEntry() {
  if (state.screen === 'context') state.note = $('note').value.trim();
  if (!state.image && !state.note) return toast('Add a photo or some details first');
  if (!state.settings) return openSettings();
  if (blockIfTooOld()) return;
  show('loading');
  $('loading-text').textContent = state.image ? 'Reading receipt…' : 'Reading note…';
  try {
    const d = await api('POST', {
      action: 'parse', text: state.note,
      imageBase64: state.image ? state.image.b64 : null,
      imageMime: state.image ? state.image.mime : null,
      today: todayStr(), now: nowStr(),
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      scope: state.scope,
    });
    startReview(d.fields || {});
  } catch (e) {
    $('error-text').textContent = e instanceof NetError
      ? "You're offline or the server can't be reached. Save a draft and process it later, or fill in the fields yourself (it will send when you're back online)."
      : e.message;
    show('error');
  }
}

async function saveDraft() {
  if (state.screen === 'context') state.note = $('note').value.trim();
  if (!state.image && !state.note) return toast('Nothing to save yet');
  await idb.put('drafts', { id: state.draftId || uuid(), note: state.note, image: state.image, createdAt: Date.now() });
  toast('Draft saved');
  resetFlow();
  show('home');
}

/* ═════════════ Review ═════════════ */
const ORDER = ['type', 'amount', 'when', 'property', 'unit', 'category', 'payee', 'payer', 'account', 'reimburse', 'details', 'other_people'];
const LABEL = {
  type: 'Type', amount: 'Amount', when: 'Date & time', property: 'Property', unit: 'Unit', category: 'Category',
  payee: 'Payee', payer: 'Payer', account: 'Account', reimburse: 'Reimbursed by', details: 'Details', other_people: 'Other people',
};
const RECEIPT_RULE_GROUPS = ['Repairs', 'Cleaning and Maintenance', 'CapEx'];
const volantOf = (c) => { const s = String(c || ''); const i = s.indexOf(': '); return i < 0 ? s : s.slice(0, i); };
const detailOf = (c) => { const s = String(c || ''); const i = s.indexOf(': '); return i < 0 ? s : s.slice(i + 2); };

const cfg = () => ({ properties: [], categories: [], accounts: [], contacts: [], ...(state.config || {}) });
const contactNames = () => cfg().contacts.map((c) => c.name);
const findProp = (name) => cfg().properties.find((p) => norm(p.name) === norm(name));

function startReview(fields) {
  const f = {
    date: fields.date || todayStr(), time: fields.time || nowStr(),
    type: fields.type || null, amount: fields.amount ?? null, property: fields.property || null,
    unit: fields.unit ?? null, payee: fields.payee || null, payer: fields.payer || null,
    category: fields.category || null, details: fields.details || null, account: fields.account || null,
    other_people: Array.isArray(fields.other_people) ? fields.other_people : [],
    scope: state.scope, reimburse: null, reimburseTouched: false,
  };
  if (f.property && !findProp(f.property)) f.property = null;
  if (f.scope === 'Personal' && !f.property && primaryResidence()) f.property = primaryResidence().name;
  const p = f.property && findProp(f.property);
  if (p && p.totalUnits <= 1) f.unit = 'None';
  state.fields = f;
  autoReimburse();
  state.clientId = uuid();
  state.confirmedNew = new Set();
  state.newItems = {};
  state.open = new Set();
  for (const k of ORDER) {
    if (k === 'other_people' || k === 'reimburse') continue; // optional; reachable from the summary
    if (!hasValue(k)) state.open.add(k);
  }
  // Snap names to the existing spelling; names not in the contact list get a card to confirm or fix.
  const snap = (n) => matchName(n, contactNames()).exact || n;
  if (f.payee) f.payee = snap(f.payee);
  if (f.payer) f.payer = snap(f.payer);
  f.other_people = f.other_people.map(snap);
  for (const k of ['payee', 'payer']) {
    if (f[k] && !matchName(f[k], contactNames()).exact) state.open.add(k);
  }
  if (f.other_people.some((n) => !matchName(n, contactNames()).exact)) state.open.add('other_people');
  state.missingAtStart = new Set(state.open);
  renderReview();
  show('review');
}

function hasValue(k) {
  const f = state.fields;
  switch (k) {
    case 'when': return !!(f.date && f.time);
    case 'amount': return typeof f.amount === 'number' && f.amount > 0;
    case 'other_people': return f.other_people.length > 0;
    case 'reimburse': return f.type === 'Expense';   // shown (as "No" or a payer) for expenses only
    default: return f[k] !== null && f[k] !== undefined && f[k] !== '';
  }
}

function isRequired(k) {
  const t = state.fields.type;
  return ['type', 'amount', 'when', 'property', 'category'].includes(k) ||
    (k === 'payee' && t === 'Expense') || (k === 'payer' && t === 'Income');
}

function display(k) {
  const f = state.fields;
  switch (k) {
    case 'amount': return money(f.amount);
    case 'when': return `${f.date} ${f.time}`;
    case 'unit': return f.unit === 'None' ? 'Whole property' : `Unit ${f.unit}`;
    case 'other_people': return f.other_people.join(', ');
    case 'reimburse': return f.reimburse || 'No';
    case 'account': return accountLabel(f.account);
    default: return String(f[k]);
  }
}

function missingRequired() {
  return ORDER.filter((k) => isRequired(k) && !hasValue(k));
}

function updateSaveHint() {
  const m = missingRequired();
  $('save-hint').textContent = m.length ? `Still needed: ${m.map((k) => LABEL[k]).join(', ')}` : 'Ready to save';
}

function renderReview() {
  $('review-scope').replaceChildren(scopeToggle());
  const sum = $('summary');
  sum.replaceChildren();
  for (const k of ORDER) {
    if (state.open.has(k) || !hasValue(k)) continue;
    sum.append(el('button', {
      class: 'sum-item',
      onclick: () => { state.open.add(k); renderReview(); scrollToCard(k); },
    }, el('small', {}, LABEL[k]), el('span', {}, display(k))));
  }
  if (!state.open.has('other_people') && !hasValue('other_people')) {
    sum.append(el('button', {
      class: 'sum-item',
      onclick: () => { state.open.add('other_people'); renderReview(); scrollToCard('other_people'); },
    }, el('small', {}, 'Other people'), el('span', {}, '+ Add')));
  }
  const cards = $('cards');
  cards.replaceChildren(...ORDER.filter((k) => state.open.has(k) && (k !== 'reimburse' || state.fields.type === 'Expense')).map(buildCard));
  updateSaveHint();
}

function scrollToCard(k) {
  const c = $('card-' + k);
  if (c) c.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function rerender() {
  const y = window.scrollY;
  renderReview();
  window.scrollTo(0, y);
}

function cardShell(k, body) {
  const filled = hasValue(k);
  return el('div', { class: 'card' + (state.missingAtStart.has(k) && !filled ? ' missing' : ''), id: 'card-' + k },
    el('div', { class: 'card-head' },
      el('h3', {}, LABEL[k]),
      filled ? el('span', { class: 'done-tag' }, '✓')
        : isRequired(k) ? el('span', { class: 'req' }, 'Required') : el('span', { class: 'muted small' }, 'Optional')),
    body);
}

function opt(label, selected, onclick, extra = '') {
  return el('button', { class: `opt${selected ? ' sel' : ''}${extra ? ' ' + extra : ''}`, onclick }, label);
}

function buildCard(k) {
  const f = state.fields;
  switch (k) {
    case 'type':
      return cardShell(k, el('div', { class: 'opts two' },
        ['Expense', 'Income'].map((t) => opt(t, f.type === t, () => {
          f.type = t;
          if (f.category && !categoryAllowed(f.category)) { f.category = null; state.open.add('category'); }
          autoReimburse();
          const need = t === 'Expense' ? 'payee' : 'payer';
          if (!hasValue(need)) state.open.add(need);
          rerender();
        }))));

    case 'amount': {
      const input = el('input', {
        type: 'text', inputmode: 'decimal', placeholder: '0.00', autocomplete: 'off',
        value: f.amount ? String(f.amount) : '',
        oninput: (e) => {
          const v = parseFloat(String(e.target.value).replace(/[$,\s]/g, ''));
          f.amount = Number.isFinite(v) && v > 0 ? Math.round(v * 100) / 100 : null;
          updateSaveHint();
        },
        onblur: () => rerender(),
      });
      return cardShell(k, input);
    }

    case 'when':
      return cardShell(k, el('div', { class: 'opts two' },
        el('input', { type: 'date', value: f.date, onchange: (e) => { f.date = e.target.value; updateSaveHint(); } }),
        el('input', { type: 'time', value: f.time, onchange: (e) => { f.time = e.target.value; updateSaveHint(); } })));

    case 'property': {
      const props = cfg().properties;
      const pick = (p) => {
        if (f.property !== p.name) {
          f.property = p.name;
          f.unit = p.totalUnits <= 1 ? 'None' : null;
          if (p.totalUnits > 1) state.open.add('unit');
          if (f.category && !categoryAllowed(f.category)) { f.category = null; state.open.add('category'); }
          autoReimburse();
        }
        rerender();
      };
      const form = newForm([
        { key: 'name', label: 'Nickname', placeholder: 'e.g. Oak Plaza', required: true },
        { key: 'address', label: 'Full name or address (optional)', placeholder: 'e.g. 1450 Oak St, Springfield' },
        { key: 'units', label: 'Number of units', type: 'number', value: '1' },
        { key: 'type', label: 'Type', choices: typeChoices(props.map((p) => p.kind)), value: 'Rental' },
        { key: 'propertyType', label: 'Property type', choices: withUsed(PROPERTY_TYPES, props.map((p) => p.propertyType)) },
      ], (v) => {
        const m = matchName(v.name, props.map((p) => p.name));
        if (m.exact) return pick(findProp(m.exact));
        if (m.close && confirm(`“${m.close}” already exists. Use it instead?`)) return pick(findProp(m.close));
        const p = { name: cleanName(v.name), address: cleanName(v.address), totalUnits: Math.max(0, parseInt(v.units, 10) || 0),
          kind: cleanName(v.type) || 'Rental', propertyType: cleanName(v.propertyType) };
        state.config.properties.push(p);
        state.newItems.property = { name: p.name, address: p.address, units: p.totalUnits, type: p.kind, propertyType: p.propertyType };
        pick(p);
      });
      return cardShell(k, el('div', {},
        el('div', { class: 'opts' }, opt('+ New', false, () => form.open(), 'new wide'),
          props.map((p) => opt(p.name, f.property === p.name, () => pick(p)))),
        form.el));
    }

    case 'unit': {
      const p = f.property && findProp(f.property);
      if (!p) return cardShell(k, el('p', { class: 'muted' }, 'Choose a property first.'));
      const noneBtn = opt('None (whole property)', f.unit === 'None', () => { f.unit = 'None'; rerender(); }, 'wide');
      const isCustomUnit = f.unit !== null && f.unit !== 'None' && !(Number.isInteger(f.unit) && f.unit >= 1 && f.unit <= p.totalUnits);
      const otherForm = newForm([{ key: 'unit', label: 'Unit', placeholder: 'e.g. 11, Garage, Storage B', required: true }], (v) => {
        const t = cleanName(v.unit);
        f.unit = /^\d+$/.test(t) ? parseInt(t, 10) : t;
        rerender();
      }, 'Set');
      const extra = el('div', {},
        el('div', { class: 'opts', style: 'margin-top:8px' },
          isCustomUnit ? opt(String(f.unit), true, () => {}) : null,
          opt('Other…', false, () => otherForm.open(), 'new')),
        otherForm.el);
      if (p.totalUnits <= 1) return cardShell(k, el('div', {}, el('div', { class: 'opts' }, noneBtn), extra));
      if (p.totalUnits > 30) {
        return cardShell(k, el('div', {},
          el('div', { class: 'opts' }, noneBtn),
          el('div', { class: 'inline' },
            el('input', {
              type: 'number', inputmode: 'numeric', min: 1, max: p.totalUnits,
              placeholder: `Unit 1–${p.totalUnits}`, value: Number.isInteger(f.unit) ? f.unit : '',
              onchange: (e) => {
                const v = parseInt(e.target.value, 10);
                f.unit = v >= 1 && v <= p.totalUnits ? v : null;
                if (f.unit === null) toast(`Unit must be 1–${p.totalUnits}, or tap Other…`);
                rerender();
              },
            })), extra));
      }
      const nums = Array.from({ length: p.totalUnits }, (_, i) => i + 1);
      return cardShell(k, el('div', {},
        el('div', { class: 'opts' }, noneBtn),
        el('div', { class: 'opts units', style: 'margin-top:8px' },
          nums.map((n) => opt(String(n), f.unit === n, () => { f.unit = n; rerender(); }))), extra));
    }

    case 'category':
      return cardShell(k, categoryPicker());

    case 'account': {
      const accts = cfg().accounts;
      const form = newForm([
        { key: 'name', label: 'Account name', placeholder: 'e.g. SW Business', required: true },
        { key: 'last4', label: 'Last 4 digits (optional)', placeholder: '7373', type: 'tel', maxlength: 4 },
      ], (v) => {
        const last4 = String(v.last4 || '').replace(/\D/g, '').slice(-4);
        const m = matchName(v.name, accts.map((a) => a.name));
        if (m.exact && last4 && !accts.some((a) => a.name === m.exact && a.last4 === last4)) {
          // Same account, new card number (e.g. a replacement card): add the new last 4 under the same name.
          const a = { name: m.exact, last4 };
          state.config.accounts.push(a);
          state.config.accounts.sort((x, y) => x.name.toLowerCase().localeCompare(y.name.toLowerCase()));
          state.newItems.account = a;
          f.account = m.exact; toast(`Added card ••${last4} to ${m.exact}`);
          return rerender();
        }
        if (m.exact) { f.account = m.exact; return rerender(); }
        if (m.close && confirm(`“${m.close}” already exists. Use it instead?`)) { f.account = m.close; return rerender(); }
        const sameDigits = last4 && accts.find((a) => a.last4 === last4);
        if (sameDigits && confirm(`“${sameDigits.name}” already ends in ${last4}. Use it instead?`)) { f.account = sameDigits.name; return rerender(); }
        const a = { name: cleanName(v.name), last4 };
        state.config.accounts.push(a);
        state.config.accounts.sort((x, y) => x.name.toLowerCase().localeCompare(y.name.toLowerCase()));
        state.newItems.account = a;
        f.account = a.name;
        rerender();
      });
      return cardShell(k, el('div', {},
        el('div', { class: 'opts' }, opt('+ New', false, () => form.open(), 'new wide'),
          [...new Set(accts.map((a) => a.name))].map((name) => opt(accountLabel(name), f.account === name, () => { f.account = name; rerender(); })),
          f.account ? opt('Clear', false, () => { f.account = null; rerender(); }) : null),
        form.el));
    }

    case 'reimburse': {
      const choices = withUsed([DEFAULT_REIMBURSER], cfg().reimbursers || []);
      const form = newForm([{ key: 'name', label: 'Who reimburses you?', placeholder: 'e.g. Employer', required: true }], (v) => {
        f.reimburse = cleanName(v.name); f.reimburseTouched = true; rerender();
      });
      return cardShell(k, el('div', {},
        el('div', { class: 'opts compact' },
          opt('No', !f.reimburse, () => { f.reimburse = null; f.reimburseTouched = true; rerender(); }),
          withUsed(choices, f.reimburse ? [f.reimburse] : []).map((c) => opt(c, f.reimburse === c, () => { f.reimburse = c; f.reimburseTouched = true; rerender(); })),
          opt('+ New', false, () => form.open(), 'new')),
        form.el));
    }

    case 'details':
      return cardShell(k, el('input', {
        type: 'text', placeholder: 'e.g. Replaced kitchen faucet', autocapitalize: 'sentences', maxlength: 200,
        value: f.details || '',
        oninput: (e) => { f.details = e.target.value.trim() || null; },
        onblur: () => rerender(),
      }));

    case 'payee':
    case 'payer':
      return cardShell(k, contactPicker(k, false));

    case 'other_people':
      return cardShell(k, contactPicker(k, true));
  }
  return el('div');
}

/* ═════════════ Business / Personal and reimbursement ═════════════ */
state.scope = LS.get('txl.scope', 'Business');   // starts where the previous receipt left it

function primaryResidence() {
  return cfg().properties.find((p) => /primary|residence|personal|home/i.test(p.kind || '')) || null;
}
const isCoLiving = (p) => !!(p && /co-?living/i.test(p.propertyType || ''));

/** Co-Living business expenses default to "Reimbursed by Bank of America" unless the user chose otherwise. */
const DEFAULT_REIMBURSER = 'Bank of America';
function autoReimburse() {
  const f = state.fields;
  if (!f || f.reimburseTouched) return;
  const p = f.property && findProp(f.property);
  f.reimburse = f.scope !== 'Personal' && f.type !== 'Income' && isCoLiving(p) ? DEFAULT_REIMBURSER : null;
}

function setScope(scope) {
  state.scope = scope; LS.set('txl.scope', scope);
  document.querySelectorAll('.scope-toggle button').forEach((b) => b.classList.toggle('on', b.dataset.scope === scope));
  const f = state.fields;
  if (!f || state.screen !== 'review') return;
  f.scope = scope;
  const home = primaryResidence();
  if (scope === 'Personal' && home && (!f.property || !/primary|residence|personal|home/i.test((findProp(f.property) || {}).kind || ''))) {
    f.property = home.name; f.unit = home.totalUnits <= 1 ? 'None' : null;
  }
  if (f.category && !categoryAllowed(f.category)) { f.category = null; state.open.add('category'); }
  autoReimburse();
  rerender();
}

function scopeToggle() {
  return el('div', { class: 'scope-toggle', role: 'group', 'aria-label': 'Business or personal' },
    ['Business', 'Personal'].map((s) => el('button', { class: state.scope === s ? 'on' : '', 'data-scope': s, onclick: () => setScope(s) }, s)));
}

/** "Chase - SW Judy ••1161 · ••8320": one label per account, listing every card's last 4. */
function accountLabel(name) {
  const digits = cfg().accounts.filter((a) => a.name === name && a.last4).map((a) => `••${a.last4}`);
  return digits.length ? `${name} ${digits.join(' · ')}` : String(name);
}

function currentSchedule() {
  const p = state.fields.property && findProp(state.fields.property);
  return p ? (p.kind || 'Rental') : null;
}

/** Personal entries: "Personal" categories. Business: categories for the property's Type
 *  (all business categories if none are tagged with it). Then filtered by Expense/Income. */
function categoryPool() {
  const f = state.fields;
  const cats = cfg().categories;
  let pool;
  if (f.scope === 'Personal') pool = cats.filter((c) => c.schedule === 'Personal');
  else {
    const biz = cats.filter((c) => c.schedule !== 'Personal');
    const sched = currentSchedule();
    const own = sched ? biz.filter((c) => c.schedule === sched) : biz;
    pool = own.length ? own : biz;
  }
  return pool.filter((c) => !f.type || c.type === f.type || (c.type !== 'Income' && c.type !== 'Expense'));
}

function categoryAllowed(name) {
  return categoryPool().some((c) => c.name === name);
}

/** Reusable inline "+ New" form. fields: [{key,label,placeholder,required,type,choices,value}] */
function newForm(fields, onAdd, buttonLabel = 'Add') {
  const box = el('div', { class: 'new-form', hidden: true });
  const inputs = {};
  for (const fd of fields) {
    let input;
    if (fd.choices) {
      // a list to pick from, plus "Other…" for a user-defined value
      input = el('select', {}, fd.allowBlank ? el('option', { value: '', selected: !fd.value }, '(none)') : null,
        ...fd.choices.map((c) => el('option', { value: c, selected: c === fd.value }, c)),
        fd.noCustom ? null : el('option', { value: '__other' }, '+ Add new…'));
      const custom = el('input', { type: 'text', placeholder: `Type a ${fd.label.toLowerCase()}`, hidden: true });
      input.addEventListener('change', () => { custom.hidden = input.value !== '__other'; if (!custom.hidden) custom.focus(); });
      inputs[fd.key] = () => (input.value === '__other' ? custom.value : input.value);
      box.append(el('label', { class: 'field' }, fd.label, input, custom));
    } else {
      input = el('input', { type: fd.type || 'text', placeholder: fd.placeholder || '', value: fd.value || '',
        inputmode: fd.type === 'number' || fd.type === 'tel' ? 'numeric' : null, maxlength: fd.maxlength || null, autocapitalize: 'words' });
      inputs[fd.key] = () => input.value;
      box.append(el('label', { class: 'field' }, fd.label, input));
    }
  }
  const submit = () => {
    const v = {};
    for (const fd of fields) v[fd.key] = String(inputs[fd.key]() || '').trim();
    const missing = fields.find((fd) => fd.required && !v[fd.key]);
    if (missing) return toast(`${missing.label} is required`);
    onAdd(v);
  };
  box.append(el('div', { class: 'row' },
    el('button', { class: 'btn secondary', onclick: () => { box.hidden = true; } }, 'Cancel'),
    el('button', { class: 'btn primary', onclick: submit }, buttonLabel)));
  return { el: box, open: () => { box.hidden = false; const first = box.querySelector('input,select'); if (first) first.focus(); } };
}

const PROPERTY_TYPES = ['Single Family Residence', 'Multi-Family Residence', 'Condo / Townhouse',
  'Vacation/Short-Term Rental', 'Commercial', 'Land', 'Royalties', 'Other'];
/** Defaults first, then every value already used in the Sheet (so additions persist). */
function withUsed(defaults, used) {
  const out = defaults.slice();
  for (const v of used) if (v && !out.some((o) => norm(o) === norm(v))) out.push(v);
  return out;
}
function typeChoices(existing) {
  const out = ['Rental', 'Business'];
  for (const t of existing) if (t && !out.includes(t)) out.push(t);
  return out;
}

/** Searchable category picker grouped by Volant category, with "+ New". */
function categoryPicker() {
  const f = state.fields;
  const sched = currentSchedule();
  if (!f.type) return el('p', { class: 'muted' }, 'Choose Expense or Income first.');
  if (!sched && f.scope !== 'Personal') return el('p', { class: 'muted' }, 'Choose a property first.');
  const all = categoryPool();
  const groups0 = [...new Set(all.filter((c) => c.name.includes(': ')).map((c) => volantOf(c.name)))];
  const form = newForm([
    { key: 'group', label: f.scope === 'Personal' ? 'Main category' : 'Volant category', choices: groups0.length ? groups0 : ['Other'] },
    { key: 'detail', label: 'Detail', placeholder: 'e.g. Water Heater', required: true },
  ], (v) => {
    const name = v.group ? `${cleanName(v.group)}: ${cleanName(v.detail)}` : cleanName(v.detail);
    const m = matchName(name, all.map((c) => c.name));
    if (m.exact) { f.category = m.exact; return rerender(); }
    if (m.close && confirm(`“${m.close}” already exists. Use it instead?`)) { f.category = m.close; return rerender(); }
    const c = { name, type: f.type, schedule: f.scope === 'Personal' ? 'Personal' : sched };
    state.config.categories.push(c);
    const rank = (t) => (t === 'Income' ? 0 : t === 'Expense' ? 1 : 2);
    state.config.categories.sort((x, y) => rank(x.type) - rank(y.type) || x.name.toLowerCase().localeCompare(y.name.toLowerCase()));
    state.newItems.category = c;
    f.category = name;
    rerender();
  });

  const wrap = el('div');
  if (f.category) {
    wrap.append(el('div', { class: 'selected-list' },
      el('button', { class: 'chip', onclick: () => { f.category = null; rerender(); } }, `${f.category}  ✕`)));
    if (f.amount >= 2500 && RECEIPT_RULE_GROUPS.includes(volantOf(f.category)) && !state.image) {
      wrap.append(el('div', { class: 'suggest' }, el('p', {}, 'Volant asks for the receipt or invoice for repairs, maintenance and improvements of $2,500 or more. Consider attaching a photo.')));
    }
  }
  const search = el('input', { type: 'search', class: 'search', placeholder: 'Search categories', autocomplete: 'off' });
  const list = el('div');
  // Two levels: main categories first; tapping one shows its detail categories. Searching shows matches directly.
  let openGroup = f.category ? volantOf(f.category) : null;
  const pick = (c) => { f.category = c.name; rerender(); };
  const render = () => {
    const q = norm(search.value);
    if (q) {
      const hits = all.filter((c) => norm(c.name).includes(q));
      list.replaceChildren(hits.length
        ? el('div', { class: 'opts compact' }, hits.map((c) => el('button', { class: 'opt' + (f.category === c.name ? ' sel' : ''), onclick: () => pick(c) },
          detailOf(c.name), c.name.includes(': ') ? el('small', { class: 'opt-sub' }, volantOf(c.name)) : null)))
        : el('p', { class: 'muted small' }, 'No match. Tap “+ New category” to add it.'));
      return;
    }
    const groups = [];
    for (const c of all) {
      const g = volantOf(c.name);
      let grp = groups.find((x) => x.name === g);
      if (!grp) { grp = { name: g, items: [] }; groups.push(grp); }
      grp.items.push(c);
    }
    const grp = openGroup && groups.find((g) => g.name === openGroup);
    if (grp && !(grp.items.length === 1 && detailOf(grp.items[0].name) === grp.name)) {
      list.replaceChildren(
        el('button', { class: 'crumb', onclick: () => { openGroup = null; render(); } }, '‹ All categories'),
        el('div', { class: 'cat-head' }, grp.name),
        el('div', { class: 'opts compact' }, grp.items.map((c) => opt(detailOf(c.name), f.category === c.name, () => pick(c)))));
      return;
    }
    list.replaceChildren(el('div', { class: 'opts compact' }, groups.map((g) => {
      // A main category with a single detail of the same name (e.g. "Meals: Meals") is picked in one tap.
      const single = g.items.length === 1 && detailOf(g.items[0].name) === g.name;
      const selected = f.category && volantOf(f.category) === g.name;
      return el('button', { class: 'opt' + (selected ? ' sel' : ''), onclick: () => (single ? pick(g.items[0]) : (openGroup = g.name, render())) },
        g.name, single ? null : el('small', { class: 'opt-sub' }, `${g.items.length} ›`));
    })));
  };
  const newBtn = el('div', { class: 'opts', style: 'margin-bottom:8px' }, opt('+ New category', false, () => form.open(), 'new wide'));
  search.addEventListener('input', render);
  render();
  if (f.category) {
    const body = el('div', { hidden: true }, newBtn, form.el, search, list);
    wrap.append(el('button', { class: 'btn ghost', onclick: (e) => { body.hidden = false; e.target.remove(); search.focus(); } }, 'Change'), body);
  } else {
    wrap.append(newBtn, form.el, search, list);
  }
  return wrap;
}

/** Searchable contact picker with "+ New" first, recent first, and a typo guard. */
function contactPicker(k, multi) {
  const f = state.fields;
  const wrap = el('div');
  const values = multi ? f.other_people : (f[k] ? [f[k]] : []);

  const choose = (name) => {
    if (multi) { if (!f.other_people.some((n) => norm(n) === norm(name))) f.other_people.push(name); }
    else f[k] = name;
    rerender();
  };
  const remove = (name) => {
    if (multi) f.other_people = f.other_people.filter((n) => n !== name);
    else f[k] = null;
    rerender();
  };
  const replace = (from, to) => {
    if (multi) f.other_people = f.other_people.map((n) => (n === from ? to : n));
    else f[k] = to;
    rerender();
  };

  // Current selection(s)
  if (values.length) {
    wrap.append(el('div', { class: 'selected-list' }, values.map((v) => el('button', {
      class: 'chip', onclick: () => remove(v), 'aria-label': `Remove ${v}`,
    }, `${v}  ✕`))));
  }

  // Typo guard for names not already in the list (e.g. from the AI)
  for (const v of values) {
    if (state.confirmedNew.has(norm(v))) continue;
    const m = matchName(v, contactNames());
    if (m.exact) continue;
    if (m.close) {
      wrap.append(el('div', { class: 'suggest' },
        el('p', {}, `“${v}” is new. Did you mean `, el('b', {}, m.close), '?'),
        el('div', { class: 'row' },
          el('button', { class: 'btn primary', onclick: () => replace(v, m.close) }, `Use ${m.close}`),
          el('button', { class: 'btn secondary', onclick: () => { state.confirmedNew.add(norm(v)); rerender(); } }, 'No, keep new'))));
    }
  }

  const search = el('input', { type: 'search', class: 'search', placeholder: 'Search names', autocomplete: 'off', autocapitalize: 'words' });
  const list = el('div', { class: 'opts' });
  const newForm = el('div', { hidden: true });
  let showAll = false;

  const openNew = () => {
    newForm.hidden = false;
    newForm.replaceChildren();
    const input = el('input', { type: 'text', placeholder: 'New name', autocapitalize: 'words', value: search.value });
    const add = () => {
      const name = cleanName(input.value);
      if (!name) return;
      const m = matchName(name, contactNames());
      if (m.exact) return choose(m.exact);
      if (m.close) {
        newForm.querySelector('.suggest')?.remove();
        newForm.append(el('div', { class: 'suggest' },
          el('p', {}, 'Did you mean ', el('b', {}, m.close), '?'),
          el('div', { class: 'row' },
            el('button', { class: 'btn primary', onclick: () => choose(m.close) }, `Use ${m.close}`),
            el('button', { class: 'btn secondary', onclick: () => { addLocalContact(name); state.confirmedNew.add(norm(name)); choose(name); } }, `No, add “${name}”`))));
        return;
      }
      addLocalContact(name);
      state.confirmedNew.add(norm(name));
      choose(name);
    };
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter') add(); });
    newForm.append(el('div', { class: 'inline' }, input, el('button', { class: 'btn primary', onclick: add }, 'Add')));
    input.focus();
  };

  const renderList = () => {
    const q = norm(search.value);
    const all = contactNames().filter((n) => !values.includes(n));
    const hits = q ? all.filter((n) => norm(n).includes(q)) : all;
    const shown = q || showAll ? hits : hits.slice(0, 12);
    list.replaceChildren(...[
      opt('+ New', false, openNew, 'new wide'),
      ...shown.map((n) => opt(n, false, () => choose(n))),
      !q && !showAll && hits.length > shown.length
        ? opt(`Show all (${hits.length})`, false, () => { showAll = true; renderList(); }, 'wide') : null,
      q && !hits.length ? el('p', { class: 'muted small wide' }, 'No match. Tap “+ New” to add it.') : null,
    ].filter(Boolean));
  };
  search.addEventListener('input', renderList);
  renderList();

  if (!multi && values.length) {
    // Collapse the picker behind a "Change" button once a single value is chosen.
    const body = el('div', { hidden: true }, search, list, newForm);
    wrap.append(el('button', { class: 'btn ghost', onclick: (e) => { body.hidden = false; e.target.remove(); search.focus(); } }, 'Change'), body);
  } else {
    wrap.append(search, list, newForm);
  }
  return wrap;
}

function addLocalContact(name) {
  if (!state.config) return;
  if (state.config.contacts.some((c) => norm(c.name) === norm(name))) return;
  state.config.contacts.unshift({ name, lastUsed: new Date().toISOString(), useCount: 0 });
}

/** After a save, move used names to the top locally (server does the same). */
function bumpContacts(rec) {
  if (!state.config) return;
  const used = [rec.payee, rec.payer, ...(rec.other_people || [])].filter(Boolean);
  const now = new Date().toISOString();
  for (const name of used) {
    let c = state.config.contacts.find((x) => norm(x.name) === norm(name));
    if (!c) { c = { name, useCount: 0 }; state.config.contacts.push(c); }
    c.lastUsed = now; c.useCount = (c.useCount || 0) + 1;
  }
  state.config.contacts.sort((a, b) => (b.lastUsed || '').localeCompare(a.lastUsed || ''));
  saveConfig(state.config);
}

/* ═════════════ Save ═════════════ */
$('btn-save').addEventListener('click', () => saveRecord());

async function saveRecord() {
  if (blockIfTooOld()) return;
  const m = missingRequired();
  if (m.length) {
    m.forEach((k) => state.open.add(k));
    rerender();
    toast(`Still needed: ${m.map((k) => LABEL[k]).join(', ')}`);
    return scrollToCard(m[0]);
  }
  const f = state.fields;
  const rec = {
    clientId: state.clientId, date: f.date, time: f.time, type: f.type, amount: f.amount,
    property: f.property, unit: f.unit === null || f.unit === undefined ? 'None' : f.unit,
    payee: f.payee || '', payer: f.payer || '', category: f.category || '', details: f.details || '', account: f.account || '',
    other_people: f.other_people, raw_note: state.note || '',
    scope: f.scope || 'Business', reimburse_from: f.type === 'Expense' ? (f.reimburse || '') : '',
    new: {
      property: state.newItems.property && state.newItems.property.name === f.property ? state.newItems.property : null,
      category: state.newItems.category && state.newItems.category.name === f.category ? state.newItems.category : null,
      account: state.newItems.account && state.newItems.account.name === f.account ? state.newItems.account : null,
    },
    imageBase64: state.image ? state.image.b64 : null, imageMime: state.image ? state.image.mime : null,
  };
  const btn = $('btn-save');
  btn.disabled = true; btn.textContent = 'Saving…';
  try {
    const r = await api('POST', { action: 'save', record: rec });
    await finishDraft(); bumpContacts(rec);
    showDone(r);
  } catch (e) {
    if (e instanceof NetError) {
      await idb.put('queue', { id: rec.clientId, record: rec, createdAt: Date.now() });
      await finishDraft(); bumpContacts(rec);
      showDone({ queued: true });
    } else {
      toast(friendlyError(e.message), 8000);
    }
  } finally {
    btn.disabled = false; btn.textContent = 'Save to Log';
  }
}

async function finishDraft() {
  if (state.draftId) await idb.del('drafts', state.draftId);
}

let doneTimer;
function showDone(r) {
  $('done-title').textContent = r.queued ? 'Saved on this phone' : 'Saved to Log';
  $('done-text').textContent = r.queued
    ? "No connection right now. It will send automatically when you're back online."
    : r.duplicate ? 'This entry was already in the Log.' : `Row ${r.row} in the Log.`;
  const link = $('done-link');
  link.hidden = !r.receiptUrl;
  if (r.receiptUrl) link.href = r.receiptUrl;
  resetFlow();
  show('done');
  clearTimeout(doneTimer);
  doneTimer = setTimeout(() => { if (state.screen === 'done') show('home'); }, 4000);
}
$('btn-another').addEventListener('click', () => show('home'));
$('done-link').addEventListener('click', () => clearTimeout(doneTimer));

function resetFlow() {
  state.image = null; state.note = ''; state.draftId = null; state.fields = null; state.clientId = null;
  scan.src = null;
  $('note').value = '';
}

/* ═════════════ Offline queue ═════════════ */
async function syncQueue(manual) {
  if (state.syncing || !state.settings) return;
  if (scriptTooOld()) { if (manual) blockIfTooOld(); return; }
  const items = await idb.all('queue');
  if (!items.length) { if (manual) toast('Nothing to send'); return; }
  state.syncing = true;
  let sent = 0, failed = 0, offline = false, lastErr = '';
  for (const it of items.sort((a, b) => a.createdAt - b.createdAt)) {
    try {
      await api('POST', { action: 'save', record: it.record });
      await idb.del('queue', it.id);
      sent++;
    } catch (e) {
      if (e instanceof NetError) { offline = true; break; }
      failed++; lastErr = e.message;
      await idb.put('queue', { ...it, error: e.message });
    }
  }
  state.syncing = false;
  updateCounts();
  if (sent) toast(`Sent ${sent} saved ${sent === 1 ? 'entry' : 'entries'}`);
  else if (failed) toast(`Could not send: ${lastErr}`, 6000);
  else if (offline && manual) toast('Still offline');
}

window.addEventListener('online', () => { renderHome(); syncQueue(); });
window.addEventListener('offline', () => { if (state.screen === 'home') renderHome(); });
document.addEventListener('visibilitychange', () => { if (!document.hidden) syncQueue(); });

/* ═════════════ Drafts ═════════════ */
async function openDrafts() {
  show('drafts');
  const drafts = (await idb.all('drafts')).sort((a, b) => b.createdAt - a.createdAt);
  const list = $('draft-list');
  if (!drafts.length) { list.replaceChildren(el('p', { class: 'muted' }, 'No drafts.')); return; }
  list.replaceChildren(...drafts.map((d) => el('div', { class: 'draft' },
    d.image && d.image.dataUrl ? el('img', { src: d.image.dataUrl, alt: '' }) : el('div', { class: 'noimg' }, d.image ? '📄' : '✏️'),
    el('div', { class: 'info' },
      el('p', { class: 'strong' }, d.note || '(no details)'),
      el('p', { class: 'muted small' }, new Date(d.createdAt).toLocaleString())),
    el('button', { class: 'btn primary', onclick: () => startContext(d.image, d.note, d.id) }, 'Open'),
    el('button', {
      class: 'btn ghost', 'aria-label': 'Delete draft',
      onclick: async () => { if (confirm('Delete this draft?')) { await idb.del('drafts', d.id); openDrafts(); updateCounts(); } },
    }, '🗑'))));
}

/* ═════════════ Manage (properties, accounts, categories, users, reports, updates) ═════════════ */
const MANAGE_MIN_SCRIPT = 7;
const GOOGLE_API_SETTINGS_URL = 'https://script.google.com/home/usersettings';
state.manage = { view: 'menu', info: null };

const isAdmin = () => !!(state.config && state.config.role === 'Admin');
const manageCall = (op, data = {}) => api('POST', { action: 'manage', op, ...data });

const LIST_SPECS = {
  Properties: {
    title: 'Properties', noun: 'property',
    label: (v) => v[0],
    sub: (v) => [v[1], v[2] && v[2] !== '0' ? `${v[2]} unit${v[2] === '1' ? '' : 's'}` : '', v[3], v[4]].filter(Boolean).join(' · '),
    fields: (v, rows) => [
      { key: '0', label: 'Nickname', placeholder: 'e.g. Oak Plaza', required: true, value: v[0] },
      { key: '1', label: 'Full name or address', placeholder: 'e.g. 1450 Oak St, Springfield', value: v[1] },
      { key: '2', label: 'Number of units', type: 'number', value: v[2] || '1' },
      { key: '3', label: 'Type', choices: withUsed(['Rental', 'Business'], rows.map((r) => r.values[3]).concat(v[3] || [])), value: v[3] || 'Rental' },
      { key: '4', label: 'Property type', allowBlank: true, choices: withUsed(PROPERTY_TYPES, rows.map((r) => r.values[4]).concat(v[4] || [])), value: v[4] || '' },
    ],
  },
  Accounts: {
    title: 'Accounts', noun: 'account',
    label: (v) => v[0],
    sub: (v) => (v[1] ? `ending ${v[1]}` : ''),
    fields: (v) => [
      { key: '0', label: 'Account name', placeholder: 'e.g. Chase - SW Business', required: true, value: v[0] },
      { key: '1', label: 'Last 4 digits', placeholder: '7373', type: 'tel', maxlength: 4, value: v[1] },
    ],
  },
  Categories: {
    title: 'Categories', noun: 'category',
    label: (v) => v[0],
    sub: (v) => [v[1], v[2]].filter(Boolean).join(' · '),
    fields: (v, rows) => [
      { key: '0', label: 'Category', placeholder: 'Volant category: detail, e.g. Repairs: Water Heater', required: true, value: v[0] },
      { key: '1', label: 'Type', choices: withUsed(['Expense', 'Income'], rows.map((r) => r.values[1]).concat(v[1] || [])), value: v[1] || 'Expense' },
      { key: '2', label: 'Used for property Type', choices: withUsed(['Rental', 'Business'],
        rows.map((r) => r.values[2]).concat(cfg().properties.map((p) => p.kind), v[2] || [])), value: v[2] || 'Rental' },
    ],
  },
};

function openManage() {
  if (!state.settings) return openSettings();
  show('manage');
  renderManage('menu');
  if ((state.config && state.config.scriptVersion || 0) >= MANAGE_MIN_SCRIPT) {
    manageCall('info').then((d) => {
      state.manage.info = d;
      if (state.config) { state.config.role = d.role; saveConfig(state.config); }
      if (state.screen === 'manage' && state.manage.view === 'menu') renderManage('menu');
    }).catch(() => {});
  }
}

function manageBody(title) {
  state.manage.titleText = title;
  $('title').textContent = title;
  const body = $('manage-body');
  body.replaceChildren();
  window.scrollTo(0, 0);
  return body;
}

function menuItem(icon, title, sub, onclick, disabled) {
  return el('button', { class: 'menu-item', onclick, disabled: !!disabled },
    el('span', { class: 'menu-icon', 'aria-hidden': 'true' }, icon),
    el('span', { class: 'menu-text' }, el('b', {}, title), sub ? el('small', {}, sub) : null),
    el('span', { class: 'menu-chev', 'aria-hidden': 'true' }, '›'));
}

function renderManage(view, arg) {
  state.manage.view = view;
  if (view === 'list') return renderManageList(arg);
  if (view === 'users') return renderManageUsers();
  if (view === 'reports') return renderManageReports();
  if (view === 'reimb') return renderManageReimb();
  if (view === 'update') return renderManageUpdate();

  const body = manageBody('Manage');
  const v = state.config ? state.config.scriptVersion || 0 : 0;
  if (v < MANAGE_MIN_SCRIPT) {
    body.append(el('div', { class: 'card warn' },
      el('h3', {}, 'One-time manual update needed'),
      el('p', {}, `This log's Google script is version ${v || 'unknown'}. The Manage page needs version ${MANAGE_MIN_SCRIPT}, which adds in-app updates. ` +
        'The Sheet owner needs to install it by hand once (it asks Google for new permissions). After that, updates are one tap from here.'),
      el('a', { href: UPDATE_HELP_URL, target: '_blank', rel: 'noopener' }, 'How to update (for the Sheet owner)'),
      el('button', { class: 'btn secondary block', style: 'margin-top:10px', onclick: async () => { await refreshConfig(false); renderManage('menu'); } }, 'Check again')));
    return;
  }
  const c = cfg();
  const info = state.manage.info;
  body.append(
    el('p', { class: 'muted small' }, `Signed in as ${c.user || '?'} · ${isAdmin() ? 'Admin' : 'User'}`),
    menuItem('🏠', 'Properties', plural(c.properties.length, 'property', 'properties'), () => renderManage('list', 'Properties')),
    menuItem('💳', 'Accounts', plural(c.accounts.length, 'account'), () => renderManage('list', 'Accounts')),
    menuItem('🧾', 'Categories', plural(c.categories.length, 'category', 'categories'), () => renderManage('list', 'Categories')),
    isAdmin() ? menuItem('👥', 'Users', 'Add people, invite links, roles', () => renderManage('users')) : null,
    menuItem('💵', 'Reimbursements', 'Expenses waiting to be paid back', () => renderManage('reimb')),
    menuItem('📧', 'Reports', 'Email the Volant summary and CSVs', () => renderManage('reports')),
    isAdmin() ? menuItem('⬆️', 'Update & deploy', info && info.latestVersion > v
      ? `Version ${info.latestVersion} available (you have ${v})` : `Version ${v}${info && info.latestVersion ? ' · up to date' : ''}`, () => renderManage('update')) : null,
  );
  if (!isAdmin()) body.append(el('p', { class: 'muted small' }, 'Only Admins can edit or delete items, manage users and install updates.'));
  body.append(el('p', { class: 'muted small version-line' }, versionText()));
}

/* Lists: Properties / Accounts / Categories */
async function renderManageList(tab) {
  const spec = LIST_SPECS[tab];
  const body = manageBody(spec.title);
  body.append(el('div', { class: 'spinner' }));
  let data;
  try { data = await manageCall('rows', { tab }); } catch (e) {
    body.replaceChildren(el('div', { class: 'card danger' }, el('p', {}, e instanceof NetError ? 'You are offline.' : e.message)));
    return;
  }
  if (state.manage.view !== 'list') return;
  drawList(tab, data.rows);
}

function drawList(tab, rows) {
  const spec = LIST_SPECS[tab];
  const body = manageBody(spec.title);
  const afterChange = async (d, msg) => { toast(msg); await refreshConfig(true); drawList(tab, d.rows); };
  const addForm = newForm(spec.fields([], rows), async (v) => {
    try { afterChange(await manageCall('saveRow', { tab, values: spec.fields([], rows).map((f) => v[f.key]) }), `Added ${v['0']}`); }
    catch (e) { toast(e instanceof NetError ? 'You are offline.' : e.message, 5000); }
  });
  const search = el('input', { type: 'search', class: 'search', placeholder: `Search ${spec.title.toLowerCase()}` });
  const list = el('div');
  const draw = () => {
    const q = norm(search.value);
    const hits = rows.filter((r) => !q || norm(r.values.join(' ')).includes(q));
    list.replaceChildren(...(hits.length ? hits.map((r) => {
      const item = el('div', { class: 'list-item' });
      const head = el('button', { class: 'list-head', onclick: () => {
        if (!isAdmin()) return toast('Only an Admin can edit');
        if (item.querySelector('.new-form')) return;
        const form = newForm(spec.fields(r.values, rows), async (v) => {
          try { afterChange(await manageCall('saveRow', { tab, row: r.row, key: r.values[0], values: spec.fields(r.values, rows).map((f) => v[f.key]) }), 'Saved'); }
          catch (e) { toast(e instanceof NetError ? 'You are offline.' : e.message, 5000); }
        }, 'Save');
        form.el.append(el('button', { class: 'btn danger-outline block', style: 'margin-top:8px', onclick: async () => {
          if (!confirm(`Delete "${r.values[0]}"? Past Log entries keep their text.`)) return;
          try { afterChange(await manageCall('deleteRow', { tab, row: r.row, key: r.values[0] }), 'Deleted'); }
          catch (e) { toast(e instanceof NetError ? 'You are offline.' : e.message, 5000); }
        } }, `Delete ${spec.noun}`));
        if (tab !== 'Categories') form.el.prepend(el('p', { class: 'muted small' }, 'Renaming only affects new entries; past Log entries keep the old name.'));
        item.append(form.el); form.open();
      } }, el('b', {}, spec.label(r.values)), spec.sub(r.values) ? el('small', {}, spec.sub(r.values)) : null);
      item.append(head);
      return item;
    }) : [el('p', { class: 'muted' }, 'Nothing here yet.')]));
  };
  search.addEventListener('input', draw);
  draw();
  body.append(el('div', { class: 'opts', style: 'margin-bottom:8px' }, opt(`+ Add ${spec.noun}`, false, () => addForm.open(), 'new wide')),
    addForm.el, search, list);
}

/* Users */
function invitePanel(name, link) {
  const box = el('div', { class: 'card' },
    el('h3', {}, `Invite for ${name}`),
    el('p', { class: 'muted small' }, 'Send this link to them. It signs in as this person, so share it like a password.'),
    el('textarea', { rows: 3, readonly: true, value: link, onclick: (e) => e.target.select() }),
    el('div', { class: 'row' },
      el('button', { class: 'btn secondary', onclick: async () => toast(await copyText(link) ? 'Link copied' : 'Copy failed') }, 'Copy'),
      navigator.share ? el('button', { class: 'btn primary', onclick: () => navigator.share({ title: 'Transaction Logger invite', url: link }).catch(() => {}) }, 'Share…') : null));
  return box;
}

async function renderManageUsers(notice) {
  const body = manageBody('Users');
  body.append(el('div', { class: 'spinner' }));
  let users;
  try { users = (await manageCall('users')).users; } catch (e) {
    body.replaceChildren(el('div', { class: 'card danger' }, el('p', {}, e instanceof NetError ? 'You are offline.' : e.message)));
    return;
  }
  if (state.manage.view !== 'users') return;
  body.replaceChildren();
  if (notice) body.append(notice);
  const addForm = newForm([
    { key: 'name', label: 'Name', placeholder: 'e.g. Judy', required: true },
    { key: 'role', label: 'Role', choices: ['User', 'Admin'], value: 'User', noCustom: true },
  ], async (v) => {
    try {
      const d = await manageCall('addUser', { name: v.name, role: v.role });
      renderManageUsers(invitePanel(d.name, d.inviteLink));
    } catch (e) { toast(e instanceof NetError ? 'You are offline.' : e.message, 5000); }
  });
  body.append(el('div', { class: 'opts', style: 'margin-bottom:8px' }, opt('+ Add user', false, () => addForm.open(), 'new wide')), addForm.el);
  const act = async (fn) => { try { await fn(); } catch (e) { toast(e instanceof NetError ? 'You are offline.' : e.message, 5000); } };
  for (const u of users) {
    const actions = el('div', { class: 'row', hidden: true },
      u.active ? el('button', { class: 'btn secondary', onclick: () => act(async () => { const d = await manageCall('invite', { name: u.name }); renderManageUsers(invitePanel(d.name, d.inviteLink)); }) }, 'Invite link') : null,
      u.active ? el('button', { class: 'btn secondary', onclick: () => act(async () => { await manageCall('setUser', { name: u.name, role: u.role === 'Admin' ? 'User' : 'Admin' }); renderManageUsers(); }) }, u.role === 'Admin' ? 'Make User' : 'Make Admin') : null,
      el('button', { class: u.active ? 'btn danger-outline' : 'btn secondary', onclick: () => act(async () => {
        if (u.active && !confirm(`Deactivate ${u.name}? Their phone stops working immediately.`)) return;
        await manageCall('setUser', { name: u.name, active: !u.active }); renderManageUsers();
      }) }, u.active ? 'Deactivate' : 'Reactivate'));
    body.append(el('div', { class: 'list-item' + (u.active ? '' : ' inactive') },
      el('button', { class: 'list-head', onclick: () => { actions.hidden = !actions.hidden; } },
        el('b', {}, u.name), el('small', {}, [u.role, u.active ? 'Active' : 'Deactivated', u.created ? `added ${u.created}` : ''].filter(Boolean).join(' · '))),
      actions));
  }
}

/* Reports */
function renderManageReports() {
  const body = manageBody('Reports');
  const now = new Date().getFullYear();
  const year = el('select', {}, ...[now, now - 1, now - 2, now - 3].map((y) => el('option', { value: y, selected: y === now - 1 && new Date().getMonth() < 4 }, String(y))));
  const info = state.manage.info || {};
  const email = el('input', { type: 'email', placeholder: 'you@example.com', autocapitalize: 'off', value: LS.get('txl.reportEmail', '') || info.ownerEmail || '' });
  const send = el('button', { class: 'btn primary block xl', onclick: async () => {
    send.disabled = true; send.textContent = 'Sending…';
    try {
      const d = await manageCall('report', { year: year.value, to: email.value.trim() });
      LS.set('txl.reportEmail', email.value.trim());
      toast(`Sent ${d.year} report (${d.count} entries) to ${d.to}`, 5000);
    } catch (e) { toast(e instanceof NetError ? 'You are offline.' : e.message, 6000); }
    finally { send.disabled = false; send.textContent = 'Generate report & email'; }
  } }, 'Generate report & email');
  body.append(
    el('div', { class: 'card' },
      el('h3', {}, 'Volant year-end report'),
      el('p', { class: 'muted small' }, 'Emails a summary table (Volant category × property) and attaches one CSV per property in Volant\'s transaction layout, plus the full year\'s log.'),
      el('label', { class: 'field' }, 'Tax year', year),
      el('label', { class: 'field' }, 'Send to', email)),
    send);
}

/* Reimbursements */
async function renderManageReimb() {
  const body = manageBody('Reimbursements');
  body.append(el('div', { class: 'spinner' }));
  let items;
  try { items = (await manageCall('reimbursements')).items; } catch (e) {
    body.replaceChildren(el('div', { class: 'card danger' }, el('p', {}, e instanceof NetError ? 'You are offline.' : e.message)));
    return;
  }
  if (state.manage.view !== 'reimb') return;
  drawReimb(items);
}

function drawReimb(items) {
  const body = manageBody('Reimbursements');
  if (!items.length) { body.append(el('p', { class: 'muted' }, 'Nothing is waiting to be reimbursed.')); return; }
  const totals = {};
  items.forEach((it) => { totals[it.from] = (totals[it.from] || 0) + it.amount; });
  body.append(el('div', { class: 'card' }, el('h3', {}, 'Owed to you'),
    ...Object.keys(totals).map((k) => el('p', {}, el('b', {}, k + ': '), money(totals[k]),
      el('span', { class: 'muted small' }, ` (${items.filter((i) => i.from === k).length} entries)`)))));
  const chosen = new Set();
  const markBtn = el('button', { class: 'btn primary block', disabled: true }, 'Mark selected as reimbursed');
  const date = el('input', { type: 'date', value: todayStr() });
  const refreshBtn = () => { markBtn.disabled = !chosen.size; markBtn.textContent = chosen.size ? `Mark ${chosen.size} as reimbursed` : 'Mark selected as reimbursed'; };
  if (isAdmin()) {
    markBtn.onclick = async () => {
      markBtn.disabled = true;
      try {
        const d = await manageCall('markReimbursed', { date: date.value, items: items.filter((it) => chosen.has(it.row)).map((it) => ({ row: it.row, clientId: it.clientId })) });
        toast(`Marked ${d.marked} as reimbursed`); drawReimb(d.items);
      } catch (e) { toast(e instanceof NetError ? 'You are offline.' : e.message, 5000); refreshBtn(); }
    };
    body.append(el('div', { class: 'card' }, el('label', { class: 'field' }, 'Reimbursed on', date), markBtn));
  } else {
    body.append(el('p', { class: 'muted small' }, 'Only an Admin can mark items as reimbursed.'));
  }
  for (const from of Object.keys(totals)) {
    const mine = items.filter((i) => i.from === from);
    body.append(el('div', { class: 'cat-head', style: 'margin-top:14px' }, from),
      isAdmin() ? el('button', { class: 'crumb', onclick: () => { mine.forEach((i) => chosen.add(i.row)); draw(); } }, `Select all ${from}`) : null);
    for (const it of mine) {
      const box = el('input', { type: 'checkbox', class: 'reimb-check', checked: chosen.has(it.row), disabled: !isAdmin(),
        onchange: (e) => { if (e.target.checked) chosen.add(it.row); else chosen.delete(it.row); refreshBtn(); } });
      it._box = box;
      body.append(el('label', { class: 'list-item reimb-item' }, box,
        el('span', { class: 'menu-text' },
          el('b', {}, `${money(it.amount)} · ${it.payee || it.category}`),
          el('small', {}, [it.date, it.property + (it.unit && it.unit !== 'None' ? ` #${it.unit}` : ''), it.details || it.category].filter(Boolean).join(' · ')),
          it.receipt ? el('a', { href: it.receipt, target: '_blank', rel: 'noopener', onclick: (e) => e.stopPropagation() }, 'Receipt') : null)));
    }
  }
  const draw = () => { items.forEach((i) => { if (i._box) i._box.checked = chosen.has(i.row); }); refreshBtn(); };
}

/* Update & deploy */
function renderManageUpdate(result) {
  const body = manageBody('Update & deploy');
  const v = state.config ? state.config.scriptVersion || 0 : 0;
  const info = state.manage.info || {};
  const latest = info.latestVersion;
  body.append(el('div', { class: 'card' },
    el('p', {}, el('b', {}, 'This log’s script: '), `version ${v}`),
    el('p', {}, el('b', {}, 'Latest available: '), latest ? `version ${latest}` : (info.latestError ? `unknown (${info.latestError})` : 'checking…')),
    el('p', { class: 'muted small' }, 'Updating installs the latest script from the app’s GitHub repository and deploys it. Your data, users and settings are kept, and the web address stays the same.')));
  if (result) body.append(result);
  const run = async (force) => {
    if (!confirm(force ? 'Reinstall the latest version now?' : `Update this log to version ${latest}?`)) return;
    // Clear any earlier result card so a retry is unambiguous.
    body.querySelectorAll('.card.warn, .status').forEach((n) => n.remove());
    const status = el('div', { class: 'status' }, 'Downloading and installing… (about 15 seconds)');
    body.append(status);
    try {
      const d = await manageCall('update', { force });
      if (d.upToDate) return renderManageUpdate(el('div', { class: 'status ok' }, `Already up to date (version ${d.version}).`));
      const projectLink = d.detail && (/https:\/\/console\.(developers|cloud)\.google\.com\/\S+/.exec(d.detail) || [])[0];
      if (d.apiDisabled && projectLink) {
        // The user setting is on, but the API is off for the script's own Google Cloud project.
        return renderManageUpdate(el('div', { class: 'card warn' }, el('h3', {}, 'One more switch (in Google Cloud)'),
          el('p', {}, 'Google needs the Apps Script API turned on for this script’s Google Cloud project too. Open the link signed in as the Sheet owner and click Enable (if it says Manage, it’s already on).'),
          el('a', { class: 'btn primary block', href: projectLink.replace(/[).,]+$/, ''), target: '_blank', rel: 'noopener', style: 'display:flex;align-items:center;justify-content:center;text-decoration:none' }, 'Enable for this script’s project'),
          el('p', { class: 'muted small' }, 'Then wait 2–3 minutes and tap Update again. If Google says the project can’t be found or you lack access, install this update by hand once (INSTALL.md → Updating the script).'),
          el('details', {}, el('summary', {}, 'Google’s message'), el('p', { class: 'small', style: 'overflow-wrap:anywhere' }, d.detail))));
      }
      if (d.apiDisabled) {
        return renderManageUpdate(el('div', { class: 'card warn' }, el('h3', {}, 'One switch to turn on'),
          el('p', {}, 'The Sheet owner (the Google account that deployed the script) needs to turn on “Google Apps Script API” once.'),
          el('a', { class: 'btn primary block', href: GOOGLE_API_SETTINGS_URL, target: '_blank', rel: 'noopener', style: 'display:flex;align-items:center;justify-content:center;text-decoration:none' }, 'Open Google setting'),
          el('p', { class: 'muted small' }, 'Switch “Google Apps Script API” to On, come back, and tap Update again. If it is already On, wait 2–3 minutes (Google takes a moment to apply it) and try again.'),
          d.detail ? el('details', {}, el('summary', {}, 'Google’s message'), el('p', { class: 'small', style: 'overflow-wrap:anywhere' }, d.detail)) : null));
      }
      if (d.needsAuth) {
        return renderManageUpdate(el('div', { class: 'card warn' }, el('h3', {}, 'Owner approval needed'), el('p', {}, d.error),
          el('a', { href: UPDATE_HELP_URL, target: '_blank', rel: 'noopener' }, 'How to update by hand')));
      }
      status.textContent = 'Installed. Finishing setup…';
      // The new version needs a moment to go live; then run its Set up / Repair.
      for (let i = 0; i < 4; i++) {
        await new Promise((r) => setTimeout(r, 2500));
        try { await manageCall('repair'); break; } catch (e) { if (i === 3) throw e; }
      }
      await refreshConfig(true);
      try { state.manage.info = await manageCall('info'); } catch { /* ignore */ }
      renderManageUpdate(el('div', { class: 'status ok' }, `Updated to version ${d.to}.`));
    } catch (e) {
      status.className = 'status error';
      status.textContent = e instanceof NetError ? 'You are offline.' : `Update failed: ${e.message}`;
    }
  };
  const upToDate = latest && v >= latest;
  body.append(
    el('button', { class: 'btn primary block xl', disabled: !latest || upToDate, onclick: () => run(false) }, upToDate ? 'Up to date' : 'Update & deploy'),
    el('button', { class: 'btn ghost block', onclick: () => run(true) }, 'Reinstall latest version'));
  if (!latest) manageCall('info').then((d) => { state.manage.info = d; if (state.manage.view === 'update') renderManageUpdate(); }).catch(() => {});
}

$('btn-manage').addEventListener('click', () => openManage());

/* ═════════════ Boot ═════════════ */
function boot() {
  if ('serviceWorker' in navigator) {
    // When a new version takes over, reload once so the new screens appear right away.
    let reloaded = false;
    const hadController = !!navigator.serviceWorker.controller;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloaded) return;
      reloaded = true;
      if (!['review', 'loading', 'scan', 'context'].includes(state.screen)) location.reload();
      else toast('App updated. It will refresh after you finish this entry.', 5000);
    });
    navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
      .then((reg) => {
        reg.update().catch(() => {});
        // iPhone often resumes the app instead of restarting it: check for updates on resume too.
        document.addEventListener('visibilitychange', () => { if (!document.hidden) reg.update().catch(() => {}); });
      })
      .catch(() => {});
  }

  const m = location.hash.match(/^#join=(.+)$/);
  if (m) {
    history.replaceState(null, '', location.pathname + location.search);
    let s = null;
    try { s = decodeCode(m[1]); } catch { toast('This invite link is not valid', 5000); }
    if (s) {
      if (isIOS && !isStandalone()) return showInvite(s, m[1]);
      return connect(s);
    }
  }
  if (!state.settings) return openSettings();
  show('home');
  refreshConfig(true);
  syncQueue();
}

boot();
