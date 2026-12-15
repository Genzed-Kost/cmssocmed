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
 *
 * Rute:
 *   POST /api/db/login             { name, password } → { token, name, role }
 *   GET  /api/db/file?path=data/…  isi file (format GitHub contents API: content base64 + sha)
 *   PUT  /api/db/file              { path, content(base64), sha?, message } — butuh sesi login
 *   GET  /api/db/status            { ok, configured } — untuk cek apakah server siap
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

async function makeToken(env, user) {
  const payload = b64urlStr(JSON.stringify({ n: user.name, r: user.role, exp: Math.floor(Date.now() / 1000) + TOKEN_TTL, k: 'db' }));
  return payload + '.' + await hmac(secretOf(env), payload);
}
async function readToken(env, token) {
  if (!token || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  if (!safeEq(await hmac(secretOf(env), payload), sig || '')) return null;
  try {
    const p = JSON.parse(fromB64url(payload));
    if (p.k !== 'db' || !p.exp || p.exp < Date.now() / 1000) return null;
    return { name: p.n, role: low(p.r) || 'creator' };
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
const canManageUsers = role => role === 'admin' || role === 'administrator';

/* ── handler ──────────────────────────────────────────────────────────── */
export async function onRequest({ request, env, params }) {
  const route  = '/' + [].concat(params.path || []).join('/');
  const url    = new URL(request.url);
  const method = request.method;
  const configured = !!(env.GITHUB_TOKEN && secretOf(env));

  if (route === '/status') return J({ ok: true, configured });
  if (!configured) {
    return err('Penyimpanan server belum diaktifkan di Cloudflare (butuh GITHUB_TOKEN & DB_SECRET).', 503, { code: 'not_configured' });
  }

  try {
    /* Login: nama + password CMS → sesi bertanda tangan */
    if (route === '/login' && method === 'POST') {
      const { name, password } = await request.json().catch(() => ({}));
      if (!name || !password) return err('Nama dan password wajib diisi');
      const { data: settings } = await readJsonFile(env, 'data/settings.json');
      const u = teamList(settings).find(x => low(x.name) === low(name));
      if (!u || !u.hash) return err('Nama tidak terdaftar', 401);
      if (!safeEq(await sha256hex(password + ':cmsph:2024'), String(u.hash))) return err('Password salah', 401);
      return J({ token: await makeToken(env, u), name: u.name, role: u.role, exp: Date.now() + TOKEN_TTL * 1000 });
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
      const raw = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
      const me  = await readToken(env, raw);
      if (!me) return err('Sesi habis, silakan login ulang', 401, { code: 'auth' });
      if (+(request.headers.get('Content-Length') || 0) > MAX_BODY) return err('File terlalu besar', 413);

      const body = await request.json().catch(() => null);
      const path = cleanPath(body?.path);
      if (!path) return err('Path tidak diizinkan', 403);
      if (typeof body.content !== 'string' || !body.content) return err('Isi file kosong');

      // Penjaga daftar user/admin di settings.json
      if (path === 'data/settings.json' && !canManageUsers(me.role)) {
        let next;
        try { next = JSON.parse(decodeURIComponent(escape(atob(body.content.replace(/\s/g, ''))))); }
        catch { return err('settings.json tidak valid'); }
        const { data: cur } = await readJsonFile(env, path);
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
