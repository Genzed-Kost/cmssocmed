/**
 * Cloudflare Pages Function — penyimpanan data CMS lewat server
 *   /api/db/*   (salinan identik di public/functions/api/db/[[path]].js)
 *
 * Token GitHub TIDAK lagi dikirim ke browser. Token disimpan sebagai secret di
 * Cloudflare, dan hanya server ini yang memakainya untuk membaca/menulis data/.
 *
 * Butuh pengaturan di Cloudflare (Pages → project → Settings → Variables and Secrets):
 *   - GITHUB_TOKEN  (secret, wajib)  fine-grained PAT, hanya repo ini, izin Contents: Read and write
 *   - DB_SECRET     (secret, wajib)  teks acak panjang untuk menandatangani sesi login
 *                                     (bila kosong, CHAT_SECRET dipakai)
 *   - GITHUB_REPO   (opsional)       "owner/repo", default Genzed-Kost/cmssocmed
 *   - GITHUB_BRANCH (opsional)       default main
 *   - GEMINI_KEY    (secret, opsional) kunci Gemini untuk fitur AI (tidak lagi di settings.json)
 *   - FONNTE_TOKEN  (secret, opsional) token Fonnte untuk notifikasi WhatsApp
 *   - Binding D1 CHAT_DB (sudah ada untuk pesan) dipakai mencatat percobaan login gagal
 *   - ABSEN_URL     (secret, opsional) URL Web App Apps Script absen (tools/absen-apps-script.gs)
 *   - ABSEN_SECRET  (secret, opsional) kunci yang sama dengan Script Property ABSEN_SECRET
 *   - META_TOKEN    (secret, opsional) token Meta Graph API (system user, atau beberapa token
 *                                     Page dipisah koma — satu per akun) untuk
 *                                     Top 3 otomatis Instagram & Facebook. Izin: pages_show_list,
 *                                     pages_read_engagement, read_insights, instagram_basic,
 *                                     instagram_manage_insights (lihat tools/META-SETUP.md)
 *   - META_GRAPH_VERSION (opsional)   default v23.0
 *
 * Rute:
 *   POST /api/db/login             { name, password } → { token, name, role }
 *   GET  /api/db/file?path=data/…  isi file (format GitHub contents API: content base64 + sha)
 *   PUT  /api/db/file              { path, content(base64), sha?, message } — butuh sesi login
 *   GET  /api/db/status            { ok, configured, gemini, wa } — untuk cek apakah server siap
 *   *    /api/db/gemini/v1beta/…   proksi Gemini (butuh sesi login; kunci ditambahkan server)
 *   POST /api/db/wa                proksi kirim WhatsApp Fonnte (butuh sesi login)
 *   GET  /api/db/meta?platform=instagram|facebook&handle=…&month=YYYY-MM
 *                                  konten sebulan + tayangan dari Meta Graph API (Admin) — Top 3 otomatis
 *   GET  /api/db/meta/insights?platform=…&handle=…&from=YYYY-MM&to=YYYY-MM
 *                                  total views akun per bulan dari Meta (Admin) — cek angka Statistik
 *   GET  /api/db/absen/today       absen milik user yang login (shift berjalan + kegiatan per jam)
 *   POST /api/db/absen/in|out      absen masuk / pulang { photo(jpeg base64), place, lat, lng, acc, force? }
 *   POST /api/db/absen/activity    { slot, text } rincian kegiatan jam ke-N
 *   GET  /api/db/absen/list?date=  rekap satu tanggal — hanya Admin / Administrator
 *   GET  /api/db/absen/history?month=yyyy-MM  riwayat absen sebulan milik user yang login
 *   GET  /api/db/geocode?lat=&lng= nama lokasi dari koordinat (OpenStreetMap), butuh sesi login
 *
 * Password: hash PBKDF2-SHA256 (20.000 iterasi, salt acak per orang) berformat
 *   pbkdf2$20000$<salt>$<hash>. Hash lama (SHA-256 + salt tetap) masih diterima dan
 *   otomatis diganti ke format baru saat orangnya berhasil login.
 * Login dibatasi: 10 gagal per nama / 30 gagal per IP dalam 15 menit → dikunci 15 menit.
 * Sesi dicek ulang tiap menulis: orang yang dihapus/diganti password-nya langsung tidak bisa menulis.
 *
 * Aturan tulis: hanya file di bawah data/. Perubahan daftar user, admin & password di
 * data/settings.json hanya boleh oleh role admin / administrator.
 */

const DEFAULT_REPO = 'Genzed-Kost/cmssocmed';
const TOKEN_TTL = 7 * 24 * 3600;   // detik — sesi login berlaku 7 hari
const MAX_BODY  = 30 * 1024 * 1024;

const J = (data, status = 200) => new Response(JSON.stringify(data), {
  status, headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
});
const err = (msg, status = 400, extra = {}) => J({ error: msg, ...extra }, status);

/* ── util ─────────────────────────────────────────────────────────────── */
const enc = new TextEncoder();
const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64urlStr = s => b64url(enc.encode(s));
const fromB64url = s => decodeURIComponent(escape(atob(s.replace(/-/g, '+').replace(/_/g, '/'))));
const low = s => String(s || '').trim().toLowerCase();

async function sha256hex(s) {
  const d = await crypto.subtle.digest('SHA-256', enc.encode(s));
  return [...new Uint8Array(d)].map(b => b.toString(16).padStart(2, '0')).join('');
}
async function hmac(secret, data) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}
/* Perbandingan string waktu-konstan (mencegah tebakan tanda tangan lewat waktu respons) */
function safeEq(a, b) {
  if (a.length !== b.length) return false;
  let r = 0;
  for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
const secretOf = env => env.DB_SECRET || env.CHAT_SECRET || '';

/* ── Password ─────────────────────────────────────────────────────────── */
// 20.000 iterasi ≈ 4 ms CPU — tetap di bawah batas 10 ms paket gratis Cloudflare
const PBKDF2_ITER = 20000;
const b64 = buf => btoa(String.fromCharCode(...new Uint8Array(buf)));
const unb64 = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));
async function pbkdf2(pw, salt, iter) {
  const key = await crypto.subtle.importKey('raw', enc.encode(pw), 'PBKDF2', false, ['deriveBits']);
  return b64(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: iter }, key, 256));
}
async function makePwHash(pw) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${PBKDF2_ITER}$${b64(salt)}$${await pbkdf2(pw, salt, PBKDF2_ITER)}`;
}
const isLegacyHash = h => !String(h || '').startsWith('pbkdf2$');
async function verifyPw(pw, stored) {
  stored = String(stored || '');
  if (!stored) return false;
  if (isLegacyHash(stored)) return safeEq(await sha256hex(pw + ':cmsph:2024'), stored);
  const [, iter, salt, hash] = stored.split('$');
  if (!(+iter > 0 && +iter <= 100000) || !salt || !hash) return false;
  return safeEq(await pbkdf2(pw, unb64(salt), +iter), hash);
}
/* Sidik hash: berubah bila password diganti → sesi lama otomatis tidak berlaku */
const pwVersion = async h => (await sha256hex('pv:' + String(h || ''))).slice(0, 12);

/* ── Batas percobaan login (D1 CHAT_DB bila ada) ──────────────────────── */
const RL_WINDOW = 15 * 60 * 1000, RL_NAME = 10, RL_IP = 30;
async function rlKeys(request, name) {
  const ip = request.headers.get('CF-Connecting-IP') || '0';
  return [['n:' + await sha256hex(low(name)), RL_NAME], ['i:' + await sha256hex(ip), RL_IP]];
}
async function rlEnsure(db) {
  await db.prepare('CREATE TABLE IF NOT EXISTS login_fail (k TEXT PRIMARY KEY, c INTEGER NOT NULL, t INTEGER NOT NULL)').run();
}
async function rlBlocked(env, keys) {
  const db = env.CHAT_DB; if (!db) return false;
  try {
    await rlEnsure(db);
    for (const [k, max] of keys) {
      const r = await db.prepare('SELECT c, t FROM login_fail WHERE k = ?').bind(k).first();
      if (r && Date.now() - r.t < RL_WINDOW && r.c >= max) return true;
    }
  } catch { /* tabel/DB bermasalah → jangan blokir login */ }
  return false;
}
async function rlFail(env, keys) {
  const db = env.CHAT_DB; if (!db) return;
  const now = Date.now();
  try {
    for (const [k] of keys) {
      await db.prepare(`INSERT INTO login_fail (k, c, t) VALUES (?1, 1, ?2)
        ON CONFLICT(k) DO UPDATE SET c = CASE WHEN ?2 - t > ?3 THEN 1 ELSE c + 1 END,
                                     t = CASE WHEN ?2 - t > ?3 THEN ?2 ELSE t END`).bind(k, now, RL_WINDOW).run();
    }
  } catch {}
}
async function rlReset(env, key) {
  try { await env.CHAT_DB?.prepare('DELETE FROM login_fail WHERE k = ?').bind(key).run(); } catch {}
}

async function makeToken(env, user) {
  const payload = b64urlStr(JSON.stringify({ n: user.name, r: user.role, exp: Math.floor(Date.now() / 1000) + TOKEN_TTL, k: 'db', pv: await pwVersion(user.hash) }));
  return payload + '.' + await hmac(secretOf(env), payload);
}
async function readToken(env, token) {
  if (!token || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  if (!safeEq(await hmac(secretOf(env), payload), sig || '')) return null;
  try {
    const p = JSON.parse(fromB64url(payload));
    if (p.k !== 'db' || !p.exp || p.exp < Date.now() / 1000) return null;
    return { name: p.n, role: low(p.r) || 'creator', pv: p.pv || '' };
  } catch { return null; }
}

/* ── GitHub ───────────────────────────────────────────────────────────── */
function repoOf(env) {
  const [owner, repo] = String(env.GITHUB_REPO || DEFAULT_REPO).split('/');
  return { owner, repo, branch: env.GITHUB_BRANCH || 'main' };
}
function gh(env, path, init = {}) {
  const { owner, repo } = repoOf(env);
  return fetch(`https://api.github.com/repos/${owner}/${repo}/contents/${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${env.GITHUB_TOKEN}`,
      Accept: 'application/vnd.github.v3+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'cms-penjaga-harapan',
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
    },
  });
}
async function readJsonFile(env, path) {
  const { branch } = repoOf(env);
  const res = await gh(env, `${path}?ref=${branch}`);
  if (res.status === 404) return { data: null, sha: undefined };
  if (!res.ok) throw new Error(`GitHub HTTP ${res.status}`);
  const j = await res.json();
  const text = decodeURIComponent(escape(atob(String(j.content || '').replace(/\s/g, ''))));
  return { data: JSON.parse(text), sha: j.sha };
}

function teamList(settings) {
  const list = (settings?.users || [])
    .map(u => typeof u === 'object' && u ? u : { name: u })
    .map(u => ({ name: String(u.name || '').trim(), role: low(u.role) || 'creator', hash: u.passwordHash }))
    .filter(u => u.name);
  if (settings?.adminName) list.unshift({ name: settings.adminName, role: 'admin', hash: settings.adminHash });
  return list;
}

/* Path yang boleh: data/…, tanpa "..", tanpa karakter aneh */
function cleanPath(p) {
  p = String(p || '').replace(/^\/+/, '');
  if (!p.startsWith('data/') || p.includes('..') || p.includes('\\') || !/^[\w./ ()\-]+$/.test(p)) return '';
  return p;
}

const PROTECTED_KEYS = ['users', 'adminName', 'adminHash'];

/* Sesi + cek ulang ke daftar tim terbaru: user masih ada? password belum diganti?
   Role diambil dari settings terbaru, bukan dari token. */
async function requireUser(env, request, settings) {
  const raw = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
  const tok = await readToken(env, raw);
  if (!tok) return null;
  if (!settings) settings = (await readJsonFile(env, 'data/settings.json')).data;
  const u = teamList(settings).find(x => low(x.name) === low(tok.name));
  if (!u || !u.hash) return null;
  if (tok.pv && tok.pv !== await pwVersion(u.hash)) return null;
  return { name: u.name, role: u.role };
}

/* Ganti hash lama (SHA-256) ke PBKDF2 di settings.json; gagal tidak masalah (dicoba lagi lain kali) */
async function upgradeHash(env, settings, sha, name, pw) {
  const newHash = await makePwHash(pw);
  const next = JSON.parse(JSON.stringify(settings));
  if (next.adminName && low(next.adminName) === low(name)) next.adminHash = newHash;
  else {
    const u = (next.users || []).find(x => x && typeof x === 'object' && low(x.name) === low(name));
    if (!u) return null;
    u.passwordHash = newHash;
  }
  const { branch } = repoOf(env);
  const content = btoa(unescape(encodeURIComponent(JSON.stringify(next, null, 2))));
  const res = await gh(env, 'data/settings.json', { method: 'PUT', body: JSON.stringify({
    message: `Keamanan: perbarui hash password [${String(name).replace(/[\r\n]/g, ' ').slice(0, 60)}]`, content, sha, branch }) });
  return res.ok ? newHash : null;
}

/* ── Absen: diteruskan ke Apps Script (Google Sheets + Drive) ─────────── */
async function absenCall(env, payload) {
  const res = await fetch(env.ABSEN_URL, {
    method: 'POST', redirect: 'follow',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...payload, secret: env.ABSEN_SECRET }),
  });
  const text = await res.text();
  try { return JSON.parse(text); }
  catch { return { ok: false, error: `Apps Script tidak merespons JSON (HTTP ${res.status}) — cek deployment Web App` }; }
}
const MAX_PHOTO_B64 = 3 * 1024 * 1024;   // ±2,2 MB foto JPEG
function cleanPlace(p) { return String(p || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, 300); }
function cleanNum(n, min, max) { const v = Number(n); return Number.isFinite(v) && v >= min && v <= max ? v : null; }

/* Nama lokasi dari OpenStreetMap Nominatim (gratis; maks ±1 permintaan/detik, disimpan 1 hari) */
async function geocode(lat, lng) {
  const key = new Request(`https://geo-cache.local/${lat.toFixed(4)},${lng.toFixed(4)}`);
  const hit = await caches.default.match(key).catch(() => null);
  if (hit) return hit.json();
  const r = await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${lat}&lon=${lng}&zoom=18&addressdetails=1&accept-language=id`, {
    headers: { 'User-Agent': 'cms-penjaga-harapan/1.0 (absen)', Accept: 'application/json' },
  });
  if (!r.ok) throw new Error('Nama lokasi tidak tersedia (HTTP ' + r.status + ')');
  const j = await r.json();
  const a = j.address || {};
  const street = [a.road || a.pedestrian || a.footway, a.house_number].filter(Boolean).join(' ');
  const parts = [a.amenity || a.building || a.shop || a.office || '', street,
    a.neighbourhood || a.hamlet || '', a.village || a.suburb || a.quarter || '',
    a.city_district || '', a.city || a.town || a.county || a.regency || '', a.state || '']
    .map(x => String(x || '').trim()).filter((x, i, arr) => x && arr.indexOf(x) === i);
  const out = { place: parts.join(', ') || j.display_name || '', full: j.display_name || '' };
  await caches.default.put(key, new Response(JSON.stringify(out), { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=86400' } })).catch(() => {});
  return out;
}

/* ── Meta Graph API: konten Instagram / Facebook satu bulan + tayangannya ──
   Token (META_TOKEN) hanya ada di server. Akun dicari dari halaman Facebook yang bisa
   diakses token itu: Page dicocokkan dengan username/ID-nya, Instagram dengan username
   akun Instagram Bisnis yang terhubung ke Page tersebut. */
const META_MAX_PAGES = 6;   // maks halaman daftar postingan (×100) per permintaan
class MetaErr extends Error {}
const metaBase = env => `https://graph.facebook.com/${env.META_GRAPH_VERSION || 'v23.0'}`;
function metaMsg(e) {
  const c = e?.code, m = String(e?.message || 'Meta API error').slice(0, 300);
  if (c === 190) return `Token Meta tidak valid atau kedaluwarsa — buat token baru lalu ganti secret META_TOKEN. (${m})`;
  if (c === 10 || c === 200 || (c >= 200 && c < 300)) return `Token Meta belum punya izin yang dibutuhkan. (${m})`;
  if (c === 4 || c === 17 || c === 32 || c === 613) return `Batas permintaan Meta tercapai — coba lagi beberapa menit lagi. (${m})`;
  return m;
}
async function graph(env, path, params = {}, token) {
  const u = new URL(/^https:/.test(path) ? path : `${metaBase(env)}/${path}`);
  if (!/^https:/.test(path)) {
    Object.entries(params).forEach(([k, v]) => u.searchParams.set(k, String(v)));
    u.searchParams.set('access_token', token || metaTokens(env)[0]);
  }
  const r = await fetch(u, { headers: { Accept: 'application/json' } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || j.error) { const e = new MetaErr(metaMsg(j.error || { message: `Meta HTTP ${r.status}` })); e.code = j.error?.code; throw e; }
  return j;
}
/* Banyak permintaan dalam satu panggilan (batch, maks 50) — hemat subrequest Cloudflare */
async function graphBatch(env, token, relUrls) {
  const out = [];
  for (let i = 0; i < relUrls.length; i += 50) {
    const part = relUrls.slice(i, i + 50);
    const body = new URLSearchParams({
      access_token: token || metaTokens(env)[0], include_headers: 'false',
      batch: JSON.stringify(part.map(relative_url => ({ method: 'GET', relative_url }))),
    });
    const r = await fetch(metaBase(env), { method: 'POST', body });
    const j = await r.json().catch(() => null);
    if (!Array.isArray(j)) throw new MetaErr(metaMsg(j?.error || { message: `Meta batch HTTP ${r.status}` }));
    j.forEach(x => { let b = null; try { b = JSON.parse(x?.body || 'null'); } catch {} out.push(x?.code === 200 ? b : { __error: b?.error?.message || `HTTP ${x?.code}` }); });
  }
  return out;
}
/* META_TOKEN boleh berisi beberapa token dipisah koma / spasi / baris baru
   (mis. satu token Page per akun), atau satu token user / system user. */
const metaTokens = env => {
  // Toleran salin-tempel: ambil token "EAA…" saja (kutip, label "access_token":, spasi ikut terbuang)
  const raw = String(env.META_TOKEN || '');
  const eaa = raw.match(/EAA[A-Za-z0-9]{20,}/g);
  return [...new Set(eaa || raw.split(/[\s,;"'`]+/).filter(Boolean))];
};
/* Page yang bisa diakses satu token (+ token Page & akun Instagram yang terhubung) */
async function metaPagesOf(env, token) {
  const fields = 'id,name,username,link,instagram_business_account{id,username}';
  try {
    const pages = [];
    let j = await graph(env, 'me/accounts', { fields: fields + ',access_token', limit: 100 }, token);
    for (let n = 0; j && n < 5; n++) {
      pages.push(...(j.data || []));
      j = j.paging?.next ? await graph(env, j.paging.next) : null;
    }
    if (pages.length) return pages.map(p => ({ ...p, access_token: p.access_token || token }));
  } catch (e) { if (e.code === 190) throw e; }
  // Token Page (bukan token user): /me adalah Page itu sendiri
  const me = await graph(env, 'me', { fields }, token);
  return [{ ...me, access_token: token }];
}
/* Gabungan Page dari semua token; token yang tidak valid dilewati (dicatat di .bad) */
async function metaPages(env) {
  const res = await Promise.all(metaTokens(env).map(t => metaPagesOf(env, t).then(p => ({ p }), e => ({ e }))));
  const byId = new Map();
  res.forEach(r => (r.p || []).forEach(p => { if (p?.id && !byId.has(p.id)) byId.set(p.id, p); }));
  const pages = [...byId.values()], errs = res.filter(r => r.e).map(r => r.e);
  if (!pages.length && errs.length) throw errs[0];
  pages.bad = errs.length;
  return pages;
}
const metaNorm = s => String(s || '').trim().toLowerCase().replace(/^@/, '');
function metaFind(pages, platform, handle) {
  const h = metaNorm(handle);
  if (platform === 'instagram') return pages.find(p => metaNorm(p.instagram_business_account?.username) === h || p.instagram_business_account?.id === h);
  const slug = p => metaNorm((String(p.link || '').match(/facebook\.com\/([^/?#]+)/i) || [])[1]);
  const flat = s => metaNorm(s).replace(/[^a-z0-9]/g, '');
  return pages.find(p => p.id === h || metaNorm(p.username) === h || slug(p) === h)
      || pages.find(p => flat(p.name) && flat(p.name) === flat(h));
}
/* Page untuk akun CMS. Bila username/nama Page Facebook beda dengan link di CMS (mis. Page "33official.id", link
   …/33officialdotid), dicocokkan lewat Instagram: akun CMS yang sama & Instagram yang terhubung ke Page itu */
async function metaPageOf(env, pages, platform, handle) {
  let page = metaFind(pages, platform, handle);
  if (!page && platform === 'facebook') {
    const urls = Object.values((await readJsonFile(env, 'data/settings.json').catch(() => ({}))).data?.analyticsUrls || {});
    const seg = (u, host) => metaNorm((String(u || '').match(new RegExp(host + '\\.com/([\\w.-]+)', 'i')) || [])[1]);
    const own = urls.filter(u => seg(u?.facebook, 'facebook') === metaNorm(handle));
    const ig = own.length === 1 ? seg(own[0].instagram, 'instagram') : '';
    if (ig) page = metaFind(pages, 'instagram', ig);
  }
  if (page) return page;
  const avail = platform === 'instagram'
    ? pages.map(p => p.instagram_business_account?.username).filter(Boolean).map(u => '@' + u)
    : pages.map(p => p.username || p.name).filter(Boolean);
  throw new MetaErr(`Akun ${platform === 'instagram' ? 'Instagram' : 'Facebook'} "${handle}" tidak bisa diakses token Meta.` +
    (avail.length ? ` Yang bisa diakses: ${avail.slice(0, 15).join(', ')}.` : ' Token tidak punya akses ke Page mana pun.') +
    (platform === 'instagram' ? ' Pastikan akun Instagram berjenis Bisnis/Kreator dan terhubung ke Page Facebook.' : '') +
    (pages.bad ? ` ${pages.bad} token di META_TOKEN tidak valid/kedaluwarsa — buat ulang token Page akun ini.` : ''));
}
const metaTitle = s => (String(s || '').split('\n').map(x => x.trim()).find(Boolean) || '').slice(0, 140);
/* Ambil semua halaman daftar (urut terbaru → terlama) sampai melewati awal bulan */
async function metaList(env, path, params, token, tsOf, since) {
  const all = [];
  let j = await graph(env, path, params, token);
  for (let n = 0; j && n < META_MAX_PAGES; n++) {
    const data = j.data || [];
    all.push(...data);
    const oldest = Math.min(...data.map(tsOf).filter(Number.isFinite));
    if (!data.length || oldest < since) break;
    j = j.paging?.next ? await graph(env, j.paging.next) : null;
  }
  return all;
}
const insVal = body => {
  const d = body?.data?.[0];
  const v = d?.values?.[0]?.value ?? d?.total_value?.value;
  return typeof v === 'number' ? v : (v && typeof v === 'object' ? Object.values(v).reduce((a, b) => a + (+b || 0), 0) : null);
};
/* Isi it.views dari insights; tiap item punya daftar metrik cadangan (dicoba berurutan) */
async function metaViews(env, token, items) {
  for (let round = 0; round < 3; round++) {
    const todo = items.filter(it => it.views == null && it.metrics[round]);
    if (!todo.length) break;
    const res = await graphBatch(env, token, todo.map(it => `${it.insId}/${it.insPath}?metric=${it.metrics[round]}`));
    todo.forEach((it, i) => { const v = insVal(res[i]); if (v != null) { it.views = v; it.metric = 'views'; } });
  }
  items.forEach(it => { if (it.views == null) { it.views = it.eng || 0; it.metric = 'engagement'; } });
}
async function metaTopPosts(env, platform, handle, month) {
  const [y, mo] = month.split('-').map(Number);
  const since = (Date.UTC(y, mo - 1, 1) - 7 * 36e5) / 1000, until = (Date.UTC(y, mo, 1) - 7 * 36e5) / 1000;   // batas bulan WIB
  const ts = s => Date.parse(s) / 1000;
  const pages = await metaPages(env);
  const page = await metaPageOf(env, pages, platform, handle);
  const token = page.access_token;
  let items;
  if (platform === 'instagram') {
    const ig = page.instagram_business_account;
    const list = await metaList(env, `${ig.id}/media`, {
      fields: 'id,caption,media_type,media_product_type,permalink,timestamp,like_count,comments_count,thumbnail_url,media_url',
      since, until, limit: 100,
    }, token, m => ts(m.timestamp), since);
    items = list.filter(m => ts(m.timestamp) >= since && ts(m.timestamp) < until).map(m => ({
      id: m.id, title: metaTitle(m.caption) || '(Tanpa caption)', url: m.permalink, published: m.timestamp,
      format: m.media_product_type === 'REELS' || m.media_type === 'VIDEO' ? 'video' : 'foto',
      eng: (m.like_count || 0) + (m.comments_count || 0),
      thumb: m.thumbnail_url || (m.media_type !== 'VIDEO' ? m.media_url : '') || '', mid: m.id, mk: 'ig',
      insId: m.id, insPath: 'insights', metrics: ['views', 'reach'],
    }));
    page.handle = ig.username;
  } else {
    const list = await metaList(env, `${page.id}/posts`, {
      fields: 'id,message,permalink_url,created_time,status_type,full_picture,attachments{media_type,type},shares,reactions.summary(total_count).limit(0),comments.summary(total_count).limit(0)',
      since, until, limit: 100,
    }, token, p => ts(p.created_time), since);
    const fmtOf = p => {
      const a = p.attachments?.data?.[0] || {}, t = `${a.media_type || ''} ${a.type || ''} ${p.status_type || ''}`.toLowerCase();
      return /video|reel/.test(t) ? 'video' : /photo|album/.test(t) ? 'foto' : '';
    };
    items = list.filter(p => ts(p.created_time) >= since && ts(p.created_time) < until).map(p => ({
      id: p.id, title: metaTitle(p.message) || '(Tanpa teks)', url: p.permalink_url, published: p.created_time, format: fmtOf(p),
      eng: (p.reactions?.summary?.total_count || 0) + (p.comments?.summary?.total_count || 0) + (p.shares?.count || 0),
      thumb: p.full_picture || '', mid: p.id, mk: 'post',
      insId: p.id, insPath: 'insights', metrics: ['post_media_view', 'post_impressions', 'post_video_views'],
    }));
    // Reels Facebook tidak selalu muncul di /posts → ambil juga dari /video_reels (bila gagal, abaikan)
    try {
      const reels = await metaList(env, `${page.id}/video_reels`, { fields: 'id,description,permalink_url,created_time,post_id,picture', limit: 100 },
        token, r => ts(r.created_time), since);
      const have = new Set(items.map(i => i.id));
      reels.filter(r => ts(r.created_time) >= since && ts(r.created_time) < until && !have.has(r.post_id) && !have.has(`${page.id}_${r.id}`))
        .forEach(r => items.push({
          id: r.post_id || r.id, title: metaTitle(r.description) || '(Reel tanpa teks)',
          url: r.permalink_url ? new URL(r.permalink_url, 'https://www.facebook.com').href : `https://www.facebook.com/reel/${r.id}`,
          published: r.created_time, format: 'video', eng: 0, thumb: r.picture || '', mid: r.id, mk: 'video',
          insId: r.id, insPath: 'video_insights', metrics: ['blue_reels_play_count', 'total_video_views'],
        }));
    } catch (e) { if (e.code === 190) throw e; }
    page.handle = page.username || page.name;
  }
  await metaViews(env, token, items);
  return {
    platform, account: { id: platform === 'instagram' ? page.instagram_business_account.id : page.id, name: page.name, handle: page.handle },
    items: items.map(({ id, title, url, published, format, views, metric, thumb, mid, mk }) => ({ id, title, url, published, format, views, metric, thumb, mid, mk }))
      .sort((a, b) => b.views - a.views),
  };
}

/* Thumbnail terbaru untuk konten Top 3 (URL gambar Meta kedaluwarsa, jadi diambil ulang).
   items: [{ mid, mk: 'ig'|'post'|'video' }] → { thumbs: { mid: url } } */
async function metaThumbs(env, platform, handle, items) {
  const pages = await metaPages(env);
  const page = await metaPageOf(env, pages, platform, handle);
  const FIELDS = { ig: 'thumbnail_url,media_url,media_type', post: 'full_picture', video: 'picture' };
  const thumbs = {};
  for (const mk of Object.keys(FIELDS)) {
    const ids = items.filter(i => i.mk === mk).map(i => i.mid);
    if (!ids.length) continue;
    try {
      const j = await graph(env, '', { ids: ids.join(','), fields: FIELDS[mk] }, page.access_token);
      for (const [id, n] of Object.entries(j || {})) {
        const u = n.thumbnail_url || (n.media_type !== 'VIDEO' && n.media_url) || n.full_picture || n.picture;
        if (u) thumbs[id] = u;
      }
    } catch (e) { if (e.code === 190) throw e; }
  }
  return { thumbs };
}

/* Statistik mingguan akun (Senin–Minggu) untuk tombol "Perbarui data" di Statistik.
   Instagram: tiap metrik diminta terpisah per minggu (batas WIB) → satu metrik ditolak, yang lain tetap terisi.
   Facebook : nilai harian Meta dijumlah per minggu; hari mengikuti batas hari Meta (end_time), bukan WIB.
   Angka yang tidak diberikan Meta tidak dikirim (bukan 0); alasannya ada di `failed`. */
async function metaWeeks(env, platform, handle, from, n) {
  const ig = platform === 'instagram';
  const page = await metaPageOf(env, await metaPages(env), platform, handle);
  const token = page.access_token, now = Date.now(), DAY = 864e5, WIB = 7 * 36e5;
  const ymd = ms => new Date(ms).toISOString().slice(0, 10);
  const weeks = [];
  for (let i = 0, m = Date.parse(from + 'T00:00:00Z'); i < n && m - WIB < now; i++, m += 7 * DAY)
    weeks.push({ mon: ymd(m), partial: m + 7 * DAY - WIB > now, v: {}, _s: m });
  const failed = {};
  const fail = (k, r) => { if (r?.__error && !failed[k]) failed[k] = String(r.__error).slice(0, 200); };

  if (ig) {
    const id = page.instagram_business_account.id;
    const METRICS = [['totalViews', 'views'], ['totalReach', 'reach'], ['totalLikes', 'likes'], ['totalComments', 'comments'],
      ['totalShares', 'shares'], ['profileVisits', 'profile_views'], ['followersGained', 'follows_and_unfollows', '&breakdown=follow_type']];
    const reqs = weeks.flatMap(w => {
      const a = (w._s - WIB) / 1000, b = Math.floor(Math.min(w._s + 7 * DAY - WIB, now) / 1000) - 1;   // until inklusif
      return METRICS.map(([k, metric, extra = '']) => ({ w, k, url: `${id}/insights?metric=${metric}&period=day&metric_type=total_value&since=${a}&until=${b}${extra}` }));
    });
    const first = (weeks[0]._s - WIB) / 1000, ts = m => Date.parse(m.timestamp) / 1000;
    const [res, prof, media] = await Promise.all([
      graphBatch(env, token, reqs.map(r => r.url)),
      graph(env, id, { fields: 'followers_count' }, token).catch(e => ({ __error: e.message })),
      metaList(env, `${id}/media`, { fields: 'timestamp', limit: 100 }, token, ts, first).catch(e => ({ __error: e.message })),
    ]);
    reqs.forEach(({ w, k }, i) => {
      const r = res[i], t = r?.data?.[0]?.total_value;
      fail(k, r);
      const x = k === 'followersGained'
        ? t?.breakdowns?.[0]?.results?.find(g => g.dimension_values?.[0] === 'FOLLOWER')?.value   // follow baru; NON_FOLLOWER = unfollow
        : t?.value;
      if (Number.isFinite(x)) w.v[k] = x;
    });
    fail('followersEOM', prof);
    const cur = weeks.find(w => w.partial);
    if (cur && prof?.followers_count) cur.v.followersEOM = prof.followers_count;
    if (Array.isArray(media)) {
      const oldest = Math.min(...media.map(ts));
      const full = media.length < 100 * META_MAX_PAGES || oldest < first;   // daftar terpotong → minggu terlama tidak dihitung
      weeks.forEach(w => {
        const a = (w._s - WIB) / 1000, b = a + 7 * 86400;
        if (full || oldest < a) w.v.jmlPost = media.filter(m => ts(m) >= a && ts(m) < b).length;
      });
    } else fail('jmlPost', media);
  } else {
    const since = weeks[0].mon, until = ymd(Math.min(weeks.at(-1)._s + 8 * DAY, now + DAY));
    const METRICS = [['totalViews', 'page_media_view'], ['totalReactions', 'page_actions_post_reactions_total'], ['totalEngagement', 'page_post_engagements'],
      ['profileVisits', 'page_views_total'], ['followersGained', 'page_daily_follows_unique'], ['pageFollowers', 'page_follows'],
      ['totalViewers', 'page_total_media_view_unique', 'week']];
    const [res, prof] = await Promise.all([
      graphBatch(env, token, METRICS.map(([, m, p = 'day']) => `${page.id}/insights?metric=${m}&period=${p}&since=${since}&until=${until}`)),
      graph(env, page.id, { fields: 'followers_count' }, token).catch(e => ({ __error: e.message })),
    ]);
    const num = x => typeof x === 'number' ? x : x && typeof x === 'object' ? Object.values(x).reduce((s, y) => s + (+y || 0), 0) : null;
    METRICS.forEach(([k], i) => {
      fail(k, res[i]);
      // end_time = akhir hari yang dihitung → harinya sehari sebelum end_time
      const by = {};
      (res[i]?.data?.[0]?.values || []).forEach(x => { const y = num(x.value); if (y !== null && x.end_time) by[ymd(Date.parse(x.end_time) - DAY)] = y; });
      weeks.forEach(w => {
        const days = Array.from({ length: 7 }, (_, d) => ymd(w._s + d * DAY)), got = days.filter(d => d in by);
        if (k === 'totalViewers') { if (days[6] in by) w.v[k] = by[days[6]]; }              // unik 7 hari s/d Minggu
        else if (k === 'pageFollowers') { if (got.length && (w.partial || days[6] in by)) w.v[k] = by[got.at(-1)]; }
        else if (got.length && (w.partial || got.length === 7)) w.v[k] = got.reduce((s, d) => s + by[d], 0);
      });
    });
    const cur = weeks.find(w => w.partial);
    if (cur && cur.v.pageFollowers == null && prof?.followers_count) cur.v.pageFollowers = prof.followers_count;
  }
  return { platform, account: ig ? page.instagram_business_account.username || page.name : page.name,
    weeks: weeks.map(({ mon, partial, v }) => ({ mon, partial, v })), failed };
}

/* Total views tingkat akun per bulan (batas bulan WIB) — untuk mencocokkan angka Statistik.
   Instagram: /{ig}/insights metric=views (total_value), rentang ≤ 30 hari → tiap bulan dipecah 2.
   Facebook : /{page}/insights metric=page_media_view (cadangan page_impressions), nilai harian dijumlah. */
async function metaMonthlyViews(env, platform, handle, from, to) {
  const months = [];
  for (let [y, m] = from.split('-').map(Number); `${y}-${String(m).padStart(2, '0')}` <= to && months.length < 24; m === 12 ? (y++, m = 1) : m++)
    months.push(`${y}-${String(m).padStart(2, '0')}`);
  const pages = await metaPages(env);
  const page = await metaPageOf(env, pages, platform, handle);
  const token = page.access_token;
  const bound = (ym, day) => { const [y, m] = ym.split('-').map(Number); return (Date.UTC(y, m - 1, day) - 7 * 36e5) / 1000; };
  const nowS = Math.floor(Date.now() / 1000);
  const nextMonthStart = ym => { const [y, m] = ym.split('-').map(Number); return (Date.UTC(y, m, 1) - 7 * 36e5) / 1000; };
  const parts = [];   // { month, url }
  months.forEach(ym => {
    const start = bound(ym, 1), end = Math.min(nextMonthStart(ym), nowS);
    if (end <= start) return;
    if (platform === 'instagram') {
      const mid = Math.min(start + 15 * 86400, end);
      [[start, mid], [mid, end]].filter(([a, b]) => b > a).forEach(([a, b]) => parts.push({ month: ym,
        url: `${page.instagram_business_account.id}/insights?metric=views&period=day&metric_type=total_value&since=${a}&until=${b}` }));
    } else {
      parts.push({ month: ym, url: `${page.id}/insights?metric=page_media_view&period=day&since=${start}&until=${end}`,
        alt: `${page.id}/insights?metric=page_impressions&period=day&since=${start}&until=${end}` });
    }
  });
  const val = b => {
    const d = b?.data?.[0];
    if (!d) return null;
    if (d.total_value) return +d.total_value.value || 0;
    return (d.values || []).reduce((s, v) => s + (+v.value || 0), 0);
  };
  let res = await graphBatch(env, token, parts.map(p => p.url));
  let metric = platform === 'instagram' ? 'views' : 'page_media_view';
  if (platform === 'facebook' && res.length && res.every(r => r?.__error)) {
    res = await graphBatch(env, token, parts.map(p => p.alt));
    metric = 'page_impressions';
  }
  const out = months.map(ym => {
    const idx = parts.map((p, i) => p.month === ym ? i : -1).filter(i => i >= 0);
    if (!idx.length) return { month: ym, views: null, error: 'bulan belum berjalan' };
    const errs = idx.map(i => res[i]?.__error).filter(Boolean);
    const vals = idx.map(i => val(res[i]));
    if (errs.length || vals.some(v => v === null)) return { month: ym, views: null, error: errs[0] || 'tidak ada data dari Meta' };
    return { month: ym, views: vals.reduce((a, b) => a + b, 0), partial: nextMonthStart(ym) > nowS };
  });
  return { platform, metric, account: { id: platform === 'instagram' ? page.instagram_business_account.id : page.id, name: page.name },
    months: out };
}

const GEMINI_PATH = /^v1beta\/models(\/[\w.-]+:(generateContent|countTokens|streamGenerateContent))?$/;
const canManageUsers = role => role === 'admin' || role === 'administrator';

/* ── handler ──────────────────────────────────────────────────────────── */
export async function onRequest({ request, env, params }) {
  const route  = '/' + [].concat(params.path || []).join('/');
  const url    = new URL(request.url);
  const method = request.method;
  const configured = !!(env.GITHUB_TOKEN && secretOf(env));

  if (route === '/status') {
    // Diagnosis pembatas login (tanpa data sensitif): siap / tidak ada D1 / pesan error singkat
    let limiter = 'no_d1';
    if (env.CHAT_DB) {
      try { await rlEnsure(env.CHAT_DB); await env.CHAT_DB.prepare('SELECT COUNT(*) AS n FROM login_fail').first(); limiter = 'ok'; }
      catch (e) { limiter = 'error: ' + String(e?.message || e).slice(0, 120); }
    }
    return J({ ok: true, configured, gemini: !!env.GEMINI_KEY, wa: !!env.FONNTE_TOKEN, meta: !!env.META_TOKEN, absen: !!(env.ABSEN_URL && env.ABSEN_SECRET), limiter });
  }
  if (!configured) {
    return err('Penyimpanan server belum diaktifkan di Cloudflare (butuh GITHUB_TOKEN & DB_SECRET).', 503, { code: 'not_configured' });
  }

  try {
    /* Login: nama + password CMS → sesi bertanda tangan */
    if (route === '/login' && method === 'POST') {
      const { name, password } = await request.json().catch(() => ({}));
      if (!name || !password) return err('Nama dan password wajib diisi');
      const keys = await rlKeys(request, name);
      if (await rlBlocked(env, keys)) return err('Terlalu banyak percobaan login. Coba lagi 15 menit lagi.', 429, { code: 'rate_limit' });
      const { data: settings, sha } = await readJsonFile(env, 'data/settings.json');
      const u = teamList(settings).find(x => low(x.name) === low(name));
      if (!u || !u.hash) { await rlFail(env, keys); return err('Nama tidak terdaftar', 401); }
      if (!(await verifyPw(password, u.hash))) { await rlFail(env, keys); return err('Password salah', 401); }
      await rlReset(env, keys[0][0]);
      if (isLegacyHash(u.hash)) {
        const upgraded = await upgradeHash(env, settings, sha, u.name, password).catch(() => null);
        if (upgraded) u.hash = upgraded;
      }
      return J({ token: await makeToken(env, u), name: u.name, role: u.role, exp: Date.now() + TOKEN_TTL * 1000 });
    }

    /* Nama lokasi untuk watermark foto absen */
    if (route === '/geocode' && method === 'GET') {
      const me = await requireUser(env, request);
      if (!me) return err('Sesi habis, silakan login ulang', 401, { code: 'auth' });
      const lat = cleanNum(url.searchParams.get('lat'), -90, 90), lng = cleanNum(url.searchParams.get('lng'), -180, 180);
      if (lat == null || lng == null) return err('Koordinat tidak valid');
      try { return J({ ok: true, ...(await geocode(lat, lng)) }); }
      catch (e) { return J({ ok: false, error: e.message }); }
    }

    /* Absen — data di Google Sheets lewat Apps Script */
    if (route.startsWith('/absen/')) {
      if (!env.ABSEN_URL || !env.ABSEN_SECRET) return err('Absen belum diaktifkan di server (butuh ABSEN_URL & ABSEN_SECRET)', 503, { code: 'no_absen' });
      const me = await requireUser(env, request);
      if (!me) return err('Sesi habis, silakan login ulang', 401, { code: 'auth' });
      const act = route.slice('/absen/'.length);
      const base = { user: me.name, role: me.role };
      let r;
      if (act === 'today' && method === 'GET') r = await absenCall(env, { ...base, action: 'today' });
      else if (act === 'history' && method === 'GET') {
        const month = url.searchParams.get('month') || '';
        if (month && !/^\d{4}-\d{2}$/.test(month)) return err('Bulan tidak valid');
        r = await absenCall(env, { ...base, action: 'history', month });
      }
      else if (act === 'list' && method === 'GET') {
        if (!canManageUsers(me.role)) return err('Rekap absen hanya untuk Admin', 403, { code: 'forbidden' });
        const date = url.searchParams.get('date') || '';
        if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) return err('Tanggal tidak valid');
        r = await absenCall(env, { ...base, action: 'list', date });
      } else if ((act === 'in' || act === 'out') && method === 'POST') {
        if (+(request.headers.get('Content-Length') || 0) > MAX_PHOTO_B64 + 20000) return err('Foto terlalu besar', 413);
        const b = await request.json().catch(() => ({}));
        const m = String(b.photo || '').match(/^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/);
        if (!m || m[1].length > MAX_PHOTO_B64) return err('Foto absen wajib dari kamera (JPEG)');
        const place = cleanPlace(b.place);
        if (!place) return err('Lokasi wajib — izinkan akses lokasi lalu coba lagi');
        r = await absenCall(env, { ...base, action: act, photo: m[1], place,
          lat: cleanNum(b.lat, -90, 90), lng: cleanNum(b.lng, -180, 180), acc: cleanNum(b.acc, 0, 100000), force: !!b.force });
      } else if (act === 'activity' && method === 'POST') {
        const b = await request.json().catch(() => ({}));
        r = await absenCall(env, { ...base, action: 'activity', slot: Math.floor(+b.slot) || 0, text: String(b.text || '').slice(0, 600) });
      } else return err('Rute absen tidak dikenal', 404);
      return J(r, r.ok ? 200 : (r.code ? 409 : 400));
    }

    /* Proksi Gemini — kunci hanya ada di server */
    if (route.startsWith('/gemini/')) {
      if (!env.GEMINI_KEY) return err('Kunci Gemini belum dipasang di server', 503, { code: 'no_key' });
      const me = await requireUser(env, request);
      if (!me) return err('Sesi habis, silakan login ulang', 401, { code: 'auth' });
      const sub = route.slice('/gemini/'.length);
      if (!GEMINI_PATH.test(sub)) return err('Rute Gemini tidak diizinkan', 403);
      const q = new URLSearchParams(url.search); q.delete('key'); q.set('key', env.GEMINI_KEY);
      const res = await fetch(`https://generativelanguage.googleapis.com/${sub}?${q}`, {
        method: method === 'POST' ? 'POST' : 'GET',
        headers: { 'Content-Type': 'application/json' },
        body: method === 'POST' ? await request.text() : undefined,
      });
      return new Response(res.body, { status: res.status, headers: { 'Content-Type': res.headers.get('Content-Type') || 'application/json', 'Cache-Control': 'no-store' } });
    }

    /* Total views akun per bulan dari Meta — cek angka Statistik (Admin) */
    if (route === '/meta/insights' && method === 'GET') {
      if (!env.META_TOKEN) return err('Token Meta belum dipasang di server (secret META_TOKEN di Cloudflare)', 503, { code: 'no_key' });
      const me = await requireUser(env, request);
      if (!me) return err('Sesi habis, silakan login ulang', 401, { code: 'auth' });
      if (!canManageUsers(me.role)) return err('Hanya untuk Admin', 403, { code: 'forbidden' });
      const platform = url.searchParams.get('platform');
      const handle = String(url.searchParams.get('handle') || '').trim().slice(0, 100);
      const from = url.searchParams.get('from') || '', to = url.searchParams.get('to') || '';
      if (!['instagram', 'facebook'].includes(platform)) return err('Platform harus instagram atau facebook');
      if (!handle) return err('Akun belum diisi');
      if (!/^\d{4}-\d{2}$/.test(from) || !/^\d{4}-\d{2}$/.test(to) || from > to) return err('Rentang bulan tidak valid (from/to = YYYY-MM)');
      try { return J({ ok: true, ...(await metaMonthlyViews(env, platform, handle, from, to)) }); }
      catch (e) { if (e instanceof MetaErr) return J({ ok: false, error: e.message }); throw e; }
    }

    /* Statistik mingguan Instagram / Facebook — hanya Admin */
    if (route === '/meta/weeks' && method === 'GET') {
      if (!env.META_TOKEN) return err('Token Meta belum dipasang di server (secret META_TOKEN di Cloudflare)', 503, { code: 'no_key' });
      const me = await requireUser(env, request);
      if (!me) return err('Sesi habis, silakan login ulang', 401, { code: 'auth' });
      if (!canManageUsers(me.role)) return err('Hanya untuk Admin', 403, { code: 'forbidden' });
      const platform = url.searchParams.get('platform');
      const handle = String(url.searchParams.get('handle') || '').trim().slice(0, 100);
      const from = url.searchParams.get('from') || '', n = Math.min(8, Math.max(1, Math.floor(+url.searchParams.get('n')) || 1));
      if (!['instagram', 'facebook'].includes(platform)) return err('Platform harus instagram atau facebook');
      if (!handle) return err('Akun belum diisi');
      const t = /^\d{4}-\d{2}-\d{2}$/.test(from) ? Date.parse(from + 'T00:00:00Z') : NaN;
      if (!(t < Date.now() + 7 * 36e5) || new Date(t).getUTCDay() !== 1) return err('from harus hari Senin (YYYY-MM-DD) yang sudah berjalan');
      try { return J({ ok: true, ...(await metaWeeks(env, platform, handle, from, n)) }); }
      catch (e) { if (e instanceof MetaErr) return J({ ok: false, error: e.message }); throw e; }
    }

    /* Thumbnail konten Top 3 Instagram / Facebook — semua user yang login */
    if (route === '/meta/thumbs' && method === 'GET') {
      if (!env.META_TOKEN) return err('Token Meta belum dipasang di server', 503, { code: 'no_key' });
      const me = await requireUser(env, request);
      if (!me) return err('Sesi habis, silakan login ulang', 401, { code: 'auth' });
      const platform = url.searchParams.get('platform');
      const handle = String(url.searchParams.get('handle') || '').trim().slice(0, 100);
      if (!['instagram', 'facebook'].includes(platform)) return err('Platform harus instagram atau facebook');
      if (!handle) return err('Akun belum diisi');
      const items = String(url.searchParams.get('items') || '').split(',').slice(0, 12)
        .map(x => { const [mk, mid] = x.split(':'); return { mk, mid }; })
        .filter(i => ['ig', 'post', 'video'].includes(i.mk) && /^\d+(_\d+)?$/.test(i.mid || ''));
      if (!items.length) return J({ ok: true, thumbs: {} });
      try { return J({ ok: true, ...(await metaThumbs(env, platform, handle, items)) }); }
      catch (e) { if (e instanceof MetaErr) return J({ ok: false, error: e.message }); throw e; }
    }

    /* Top 3 otomatis Instagram / Facebook (Meta Graph API) — hanya Admin */
    if (route === '/meta' && method === 'GET') {
      if (!env.META_TOKEN) return err('Token Meta belum dipasang di server (secret META_TOKEN di Cloudflare)', 503, { code: 'no_key' });
      const me = await requireUser(env, request);
      if (!me) return err('Sesi habis, silakan login ulang', 401, { code: 'auth' });
      if (!canManageUsers(me.role)) return err('Isi otomatis hanya untuk Admin', 403, { code: 'forbidden' });
      const platform = url.searchParams.get('platform');
      const handle = String(url.searchParams.get('handle') || '').trim().slice(0, 100);
      const month = url.searchParams.get('month') || '';
      if (!['instagram', 'facebook'].includes(platform)) return err('Platform harus instagram atau facebook');
      if (!handle) return err('Akun belum diisi');
      if (!/^\d{4}-\d{2}$/.test(month)) return err('Bulan tidak valid');
      try { return J({ ok: true, ...(await metaTopPosts(env, platform, handle, month)) }); }
      catch (e) { if (e instanceof MetaErr) return J({ ok: false, error: e.message }); throw e; }
    }

    /* Proksi kirim WhatsApp (Fonnte) */
    if (route === '/wa' && method === 'POST') {
      if (!env.FONNTE_TOKEN) return err('Token Fonnte belum dipasang di server', 503, { code: 'no_key' });
      const me = await requireUser(env, request);
      if (!me) return err('Sesi habis, silakan login ulang', 401, { code: 'auth' });
      const inF = await request.formData();
      const fd = new FormData();
      fd.append('target', String(inF.get('target') || '').replace(/[^\d,]/g, '').slice(0, 200));
      fd.append('message', String(inF.get('message') || '').slice(0, 4000));
      const res = await fetch('https://api.fonnte.com/send', { method: 'POST', headers: { Authorization: env.FONNTE_TOKEN }, body: fd });
      return new Response(res.body, { status: res.status, headers: { 'Content-Type': res.headers.get('Content-Type') || 'application/json', 'Cache-Control': 'no-store' } });
    }

    if (route === '/file' && method === 'GET') {
      const path = cleanPath(url.searchParams.get('path'));
      if (!path) return err('Path tidak diizinkan', 403);
      const { branch } = repoOf(env);
      const res = await gh(env, `${path}?ref=${branch}`);
      if (res.status === 404) return err('Tidak ditemukan', 404, { code: 'not_found' });
      if (!res.ok) return err(`GitHub HTTP ${res.status}`, 502);
      const j = await res.json();
      return J({ content: j.content, sha: j.sha, encoding: j.encoding, size: j.size, download_url: j.download_url });
    }

    if (route === '/file' && method === 'PUT') {
      if (+(request.headers.get('Content-Length') || 0) > MAX_BODY) return err('File terlalu besar', 413);
      const { data: curSettings } = await readJsonFile(env, 'data/settings.json');
      const me = await requireUser(env, request, curSettings);
      if (!me) return err('Sesi habis atau akun tidak berlaku lagi, silakan login ulang', 401, { code: 'auth' });

      const body = await request.json().catch(() => null);
      const path = cleanPath(body?.path);
      if (!path) return err('Path tidak diizinkan', 403);
      if (typeof body.content !== 'string' || !body.content) return err('Isi file kosong');

      // Penjaga daftar user/admin di settings.json
      if (path === 'data/settings.json' && !canManageUsers(me.role)) {
        let next;
        try { next = JSON.parse(decodeURIComponent(escape(atob(body.content.replace(/\s/g, ''))))); }
        catch { return err('settings.json tidak valid'); }
        const cur = curSettings;
        const changed = PROTECTED_KEYS.filter(k => JSON.stringify(cur?.[k] ?? null) !== JSON.stringify(next?.[k] ?? null));
        if (changed.length) return err('Hanya Admin yang boleh mengubah daftar user & password', 403, { code: 'forbidden' });
      }

      const { branch } = repoOf(env);
      const who = String(me.name || '').replace(/[\r\n]/g, ' ').slice(0, 60);
      const msg = String(body.message || `Update ${path}`).replace(/[\r\n]+/g, ' ').slice(0, 200);
      const put = { message: `${msg} [${who}]`, content: body.content, branch };
      if (body.sha) put.sha = String(body.sha);
      const res = await gh(env, path, { method: 'PUT', body: JSON.stringify(put) });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) return err(j.message || `GitHub HTTP ${res.status}`, res.status === 409 || res.status === 422 ? 409 : 502, { code: 'github' });
      return J({ ok: true, sha: j.content?.sha, download_url: j.content?.download_url || null });
    }

    return err('Rute tidak dikenal', 404);
  } catch (e) {
    return err('Server error: ' + e.message, 500);
  }
}

/* Dipakai juga oleh functions/api/tiktok/[[path]].js */
export { J, err, enc, b64, unb64, b64urlStr, fromB64url, hmac, safeEq, secretOf, requireUser, canManageUsers, readJsonFile };
