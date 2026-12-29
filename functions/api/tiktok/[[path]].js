/**
 * Cloudflare Pages Function — statistik TikTok lewat API resmi (Login Kit + Display API)
 *   /api/tiktok/*        Panduan pemasangan: tools/TIKTOK-SETUP.md
 *
 * Pengaturan di Cloudflare (Variables and Secrets):
 *   - TIKTOK_CLIENT_KEY, TIKTOK_CLIENT_SECRET  (secret, wajib)  dari app di developers.tiktok.com
 *   - TIKTOK_CRON_KEY  (secret, opsional)  teks acak, sama dengan secret di GitHub Actions
 *   - Binding D1 CHAT_DB (sudah ada) menyimpan token & riwayat angka
 *
 * Token TikTok disimpan TERENKRIPSI di D1 — tidak pernah ke browser maupun repo.
 *
 * API TikTok hanya memberi angka kumulatif per video ("sejak tayang"), bukan per minggu.
 * Maka tiap sinkronisasi menghitung KENAIKAN tiap video sejak sinkronisasi sebelumnya dan
 * menjumlahkannya ke hari itu (WIB). Angka sebelum akun dihubungkan tidak bisa diambil.
 *
 * Rute:
 *   GET  /status                      { configured, accounts } — Admin / cron
 *   POST /connect     { acct }        { url } halaman izin TikTok — Admin
 *   GET  /callback                    kembali dari TikTok (redirect_uri)
 *   POST /disconnect  { acct }        lepas akun (riwayat angka tetap disimpan) — Admin
 *   POST /sync        { acct, cursor } sebagian video per panggilan; ulangi selama more = true — Admin / cron
 *                     limited = TikTok sedang membatasi: tunggu semenit, lanjutkan dari cursor yang sama
 *   GET  /days?acct=                  angka harian + jumlah video terbit per hari — Admin
 *   GET  /top?acct=&month=YYYY-MM     video terbit bulan itu, urut tayangan — Admin
 *   GET  /thumbs?acct=&ids=1,2        { thumbs: { id: url } } sampul video (URL TikTok berlaku 6 jam) — semua user login
 */
import { J, err, enc, b64, unb64, b64urlStr, fromB64url, hmac, safeEq, secretOf, requireUser, canManageUsers, readJsonFile } from '../db/[[path]].js';

const API = 'https://open.tiktokapis.com/v2';
const SCOPES = ['user.info.basic', 'user.info.profile', 'user.info.stats', 'video.list'];
const PAGES_PER_CALL = 8;             // ×20 video; jauh di bawah batas subrequest Cloudflare
const COOKIE = 'tt_oauth';
const WIB = 7 * 36e5;
const wibDay = ms => new Date(ms + WIB).toISOString().slice(0, 10);

class TtErr extends Error {}

/* ── D1 ───────────────────────────────────────────────────────────────── */
async function ensure(db) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS tiktok_acct (acct TEXT PRIMARY KEY, username TEXT, tok TEXT, exp INTEGER,
      connected_at INTEGER NOT NULL, synced_at INTEGER, error TEXT)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS tiktok_video (acct TEXT NOT NULL, id TEXT NOT NULL, created INTEGER, title TEXT, url TEXT,
      views INTEGER, likes INTEGER, comments INTEGER, shares INTEGER, PRIMARY KEY (acct, id))`),
    db.prepare(`CREATE TABLE IF NOT EXISTS tiktok_day (acct TEXT NOT NULL, day TEXT NOT NULL, views INTEGER NOT NULL DEFAULT 0,
      likes INTEGER NOT NULL DEFAULT 0, comments INTEGER NOT NULL DEFAULT 0, shares INTEGER NOT NULL DEFAULT 0,
      followers INTEGER, done INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (acct, day))`),
    db.prepare(`CREATE TABLE IF NOT EXISTS tiktok_dur (acct TEXT NOT NULL, id TEXT NOT NULL, dur INTEGER NOT NULL, PRIMARY KEY (acct, id))`),
  ]);
}

/* ── Enkripsi token (AES-GCM, kunci turunan DB_SECRET) ────────────────── */
async function aesKey(env) {
  const raw = await crypto.subtle.digest('SHA-256', enc.encode('tiktok-token:' + secretOf(env)));
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function seal(env, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(env), enc.encode(JSON.stringify(obj)));
  return b64(iv) + '.' + b64(ct);
}
async function unseal(env, s) {
  try {
    const [iv, ct] = String(s).split('.');
    return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await aesKey(env), unb64(ct))));
  } catch { throw new TtErr('Token TikTok tersimpan tidak bisa dibaca — hubungkan ulang akunnya.'); }
}

/* ── TikTok API ───────────────────────────────────────────────────────── */
async function tokenCall(env, params) {
  const r = await fetch(`${API}/oauth/token/`, {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_key: env.TIKTOK_CLIENT_KEY, client_secret: env.TIKTOK_CLIENT_SECRET, ...params }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.access_token) {
    const e = new TtErr(`TikTok menolak token: ${String(j.error_description || j.error || `HTTP ${r.status}`).slice(0, 200)}`);
    e.denied = r.status < 500;
    throw e;
  }
  return j;
}
const saveToken = async (env, acct, j) => env.CHAT_DB.prepare('UPDATE tiktok_acct SET tok = ?, exp = ?, error = NULL WHERE acct = ?')
  .bind(await seal(env, { a: j.access_token, r: j.refresh_token }), Date.now() + (+j.expires_in || 7200) * 1000, acct).run();

/* Access token yang masih berlaku. refresh_token SELALU berganti tiap dipakai, jadi yang baru langsung disimpan. */
async function accessToken(env, row) {
  const t = await unseal(env, row.tok);
  if (row.exp - Date.now() > 5 * 60e3) return t.a;
  try {
    const j = await tokenCall(env, { grant_type: 'refresh_token', refresh_token: t.r });
    await saveToken(env, row.acct, { ...j, refresh_token: j.refresh_token || t.r });
    return j.access_token;
  } catch (e) {
    // Mungkin proses lain (cron / Admin) baru saja memperbaruinya → pakai yang terbaru
    const now = await env.CHAT_DB.prepare('SELECT * FROM tiktok_acct WHERE acct = ?').bind(row.acct).first();
    if (now?.tok && now.tok !== row.tok && now.exp > Date.now()) return (await unseal(env, now.tok)).a;
    if (e.denied) e.message += ' — hubungkan ulang akun TikTok ini.';
    throw e;
  }
}
async function call(token, path, fields, body) {
  const r = await fetch(`${API}${path}?fields=${fields}`, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const j = await r.json().catch(() => ({}));
  const code = j.error?.code;
  if (!r.ok || (code && code !== 'ok')) {
    if (code === 'rate_limit_exceeded' || r.status === 429) throw Object.assign(new TtErr('Batas permintaan TikTok tercapai — coba lagi beberapa menit lagi.'), { limited: `${path} HTTP ${r.status} ${code || '-'}: ${String(j.error?.message || '').slice(0, 120)} log ${String(j.error?.log_id || '-').slice(0, 60)}` });
    if (code === 'scope_not_authorized') throw new TtErr('Izin TikTok belum lengkap — hubungkan ulang dan setujui semua izin.');
    throw new TtErr(`TikTok API: ${String(j.error?.message || code || `HTTP ${r.status}`).slice(0, 200)}`);
  }
  return j.data || {};
}

/* Simpan satu halaman video. Satu batch = satu transaksi: kenaikan dihitung dari angka lama,
   baru angka lama diganti. Video lama yang baru pertama terlihat hanya jadi patokan (kenaikan 0);
   video yang terbit setelah akun dihubungkan dihitung penuh. */
function savePage(db, acct, day, since, videos) {
  const js = JSON.stringify(videos.map(v => ({ id: String(v.id), c: +v.create_time || 0,
    t: String(v.title || v.video_description || '').split('\n')[0].slice(0, 140), u: String(v.share_url || '').split('?')[0],
    v: +v.view_count || 0, l: +v.like_count || 0, m: +v.comment_count || 0, s: +v.share_count || 0 })));
  const gain = (k, col) => `COALESCE(SUM(MAX(0, (n.value->>'${k}') - COALESCE(o.${col}, CASE WHEN (n.value->>'c') >= ?3 THEN 0 ELSE (n.value->>'${k}') END))), 0)`;
  return db.batch([
    db.prepare(`INSERT INTO tiktok_day (acct, day, views, likes, comments, shares)
      SELECT ?1, ?2, ${gain('v', 'views')}, ${gain('l', 'likes')}, ${gain('m', 'comments')}, ${gain('s', 'shares')}
      FROM json_each(?4) n LEFT JOIN tiktok_video o ON o.acct = ?1 AND o.id = n.value->>'id' WHERE true
      ON CONFLICT(acct, day) DO UPDATE SET views = views + excluded.views, likes = likes + excluded.likes,
        comments = comments + excluded.comments, shares = shares + excluded.shares`).bind(acct, day, Math.floor(since / 1000), js),
    db.prepare(`INSERT INTO tiktok_video (acct, id, created, title, url, views, likes, comments, shares)
      SELECT ?1, value->>'id', value->>'c', value->>'t', value->>'u', value->>'v', value->>'l', value->>'m', value->>'s' FROM json_each(?2) WHERE true
      ON CONFLICT(acct, id) DO UPDATE SET title = excluded.title, url = excluded.url, views = excluded.views,
        likes = excluded.likes, comments = excluded.comments, shares = excluded.shares`).bind(acct, js),
  ]);
}

async function sync(env, acct, cursor) {
  const db = env.CHAT_DB;
  let n = 0, warn = '';
  const row = await db.prepare('SELECT * FROM tiktok_acct WHERE acct = ?').bind(acct).first();
  if (!row?.tok) throw new TtErr('Akun TikTok belum dihubungkan');
  try {
    const token = await accessToken(env, row);
    const day = wibDay(Date.now());
    if (!cursor) {
      // Batas profil & video dihitung TikTok terpisah: profil dibatasi → video tetap diambil
      const { user } = await call(token, '/user/info/', 'open_id,username,follower_count')
        .catch(e => { if (!e.limited) throw e; warn = e.limited; return {}; });
      if (user?.follower_count != null) await db.prepare(`INSERT INTO tiktok_day (acct, day, followers) VALUES (?1, ?2, ?3)
        ON CONFLICT(acct, day) DO UPDATE SET followers = excluded.followers`).bind(acct, day, +user.follower_count).run();
    }
    let more = true;
    for (let i = 0; i < PAGES_PER_CALL && more; i++) {
      const d = await call(token, '/video/list/', 'id,create_time,title,video_description,share_url,view_count,like_count,comment_count,share_count',
        { max_count: 20, ...(cursor ? { cursor } : {}) });
      const vids = (d.videos || []).filter(v => v?.id);
      if (vids.length) await savePage(db, acct, day, row.connected_at, vids);
      n += vids.length;
      more = !!d.has_more && +d.cursor > 0 && +d.cursor !== cursor;
      if (more) cursor = +d.cursor;
    }
    if (!more) await db.batch([
      db.prepare('INSERT INTO tiktok_day (acct, day, done) VALUES (?1, ?2, 1) ON CONFLICT(acct, day) DO UPDATE SET done = 1').bind(acct, day),
      db.prepare('UPDATE tiktok_acct SET synced_at = ?, error = NULL WHERE acct = ?').bind(Date.now(), acct),
    ]);
    return { more, cursor: more ? cursor : 0, videos: n, warn };
  } catch (e) {
    // Halaman yang sudah terbaca sudah tersimpan → cukup dilanjutkan, bukan diulang
    if (e.limited) return { more: true, cursor, videos: n, warn, limited: e.limited };
    if (e instanceof TtErr) await db.prepare('UPDATE tiktok_acct SET error = ? WHERE acct = ?').bind(e.message.slice(0, 300), acct).run();
    throw e;
  }
}

/* Durasi video (detik) → pembeda foto/video: posting foto berdurasi 0, sedangkan link-nya sama-sama /video/.
   Diambil sekali per video lalu disimpan. Gagal/dibatasi TikTok → sisanya dicoba lagi lain kali. */
async function fillDurations(env, acct, ids) {
  const out = {};
  const row = ids.length && await env.CHAT_DB.prepare('SELECT * FROM tiktok_acct WHERE acct = ? AND tok IS NOT NULL').bind(acct).first();
  if (!row) return out;
  try {
    const token = await accessToken(env, row);
    for (let i = 0; i < Math.min(ids.length, 400); i += 20) {   // maks 20 permintaan
      const { videos } = await call(token, '/video/query/', 'id,duration', { filters: { video_ids: ids.slice(i, i + 20) } });
      (videos || []).forEach(v => { if (Number.isFinite(v?.duration)) out[v.id] = v.duration; });
    }
  } catch (e) { if (!(e instanceof TtErr)) throw e; }
  if (Object.keys(out).length) await env.CHAT_DB.prepare(`INSERT INTO tiktok_dur (acct, id, dur) SELECT ?1, key, value FROM json_each(?2) WHERE true
    ON CONFLICT(acct, id) DO UPDATE SET dur = excluded.dur`).bind(acct, JSON.stringify(out)).run();
  return out;
}

const handleOf = (settings, acct) => (String(settings?.analyticsUrls?.[acct]?.tiktok || '').match(/@([\w.]+)/) || [])[1] || '';
const back = (origin, q, cookie = `${COOKIE}=; Path=/api/tiktok; Max-Age=0; HttpOnly; Secure; SameSite=Lax`) =>
  new Response(null, { status: 302, headers: { Location: `${origin}/?${new URLSearchParams(q)}#statistics`, 'Set-Cookie': cookie, 'Cache-Control': 'no-store' } });

/* ── handler ──────────────────────────────────────────────────────────── */
export async function onRequest({ request, env, params }) {
  const route = '/' + [].concat(params.path || []).join('/');
  const url = new URL(request.url), method = request.method, db = env.CHAT_DB;
  const configured = !!(env.TIKTOK_CLIENT_KEY && env.TIKTOK_CLIENT_SECRET && db && env.GITHUB_TOKEN && secretOf(env));
  const redirectUri = `${url.origin}/api/tiktok/callback`;

  try {
    /* Kembali dari halaman izin TikTok. Tanpa header sesi → diverifikasi lewat state bertanda tangan + cookie. */
    if (route === '/callback' && method === 'GET') {
      if (!configured) return back(url.origin, { tiktok: 'error', msg: 'Kunci TikTok belum dipasang di server' });
      const [payload, sig] = String(url.searchParams.get('state') || '').split('.');
      const nonce = ((request.headers.get('Cookie') || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]+)`)) || [])[1] || '';
      let st = null;
      if (payload && sig && safeEq(await hmac(secretOf(env), 'tiktok:' + payload), sig)) try { st = JSON.parse(fromB64url(payload)); } catch {}
      if (!st || !nonce || st.n !== nonce || st.exp < Date.now()) return back(url.origin, { tiktok: 'error', msg: 'Sesi izin tidak cocok atau kedaluwarsa — ulangi dari tombol Hubungkan TikTok' });
      if (url.searchParams.get('error')) return back(url.origin, { tiktok: 'error', acct: st.a, msg: 'Izin TikTok dibatalkan atau ditolak' });
      try {
        const j = await tokenCall(env, { grant_type: 'authorization_code', code: url.searchParams.get('code') || '', redirect_uri: redirectUri });
        const granted = String(j.scope || '').split(',');
        if (SCOPES.some(s => !granted.includes(s))) throw new TtErr('Semua izin harus disetujui (profil, statistik, daftar video)');
        const { user } = await call(j.access_token, '/user/info/', 'open_id,username');
        const got = String(user?.username || '').toLowerCase();
        if (got !== st.h) throw new TtErr(`Yang login adalah @${got || '?'}, seharusnya @${st.h}. Ganti akun di TikTok lalu ulangi.`);
        await ensure(db);
        // Hubungkan ulang: connected_at & riwayat lama dipertahankan
        await db.prepare(`INSERT INTO tiktok_acct (acct, username, connected_at) VALUES (?1, ?2, ?3)
          ON CONFLICT(acct) DO UPDATE SET username = excluded.username`).bind(st.a, got, Date.now()).run();
        await saveToken(env, st.a, j);
        return back(url.origin, { tiktok: 'ok', acct: st.a });
      } catch (e) {
        if (e instanceof TtErr) return back(url.origin, { tiktok: 'error', acct: st.a, msg: e.message.slice(0, 250) });
        throw e;
      }
    }

    if (!env.GITHUB_TOKEN || !secretOf(env)) return err('Server belum dikonfigurasi', 503, { code: 'not_configured' });
    const bearer = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    const isCron = String(env.TIKTOK_CRON_KEY || '').length >= 16 && safeEq(bearer, env.TIKTOK_CRON_KEY);
    if (!isCron || !['/status', '/sync'].includes(route)) {
      const me = await requireUser(env, request);
      if (!me) return err('Sesi habis, silakan login ulang', 401, { code: 'auth' });
      if (route !== '/thumbs' && !canManageUsers(me.role)) return err('Hanya untuk Admin', 403, { code: 'forbidden' });
    }
    if (route === '/status' && method === 'GET' && !configured) return J({ ok: true, configured: false, accounts: {} });
    if (!configured) return err('Kunci TikTok belum dipasang di Cloudflare (TIKTOK_CLIENT_KEY & TIKTOK_CLIENT_SECRET)', 503, { code: 'no_key' });
    await ensure(db);

    if (route === '/status' && method === 'GET') {
      const { results } = await db.prepare('SELECT acct, username, connected_at, synced_at, error FROM tiktok_acct WHERE tok IS NOT NULL').all();
      return J({ ok: true, configured: true, cron: !!env.TIKTOK_CRON_KEY,
        accounts: Object.fromEntries(results.map(r => [r.acct, { username: r.username, connectedAt: r.connected_at, syncedAt: r.synced_at, error: r.error }])) });
    }

    const body = method === 'POST' ? await request.json().catch(() => ({})) : {};
    const acct = String((method === 'POST' ? body?.acct : url.searchParams.get('acct')) || '');
    if (!/^[\w-]{1,60}$/.test(acct)) return err('Akun tidak valid');

    if (route === '/connect' && method === 'POST') {
      const { data: settings } = await readJsonFile(env, 'data/settings.json');
      const h = handleOf(settings, acct).toLowerCase();
      if (!h) return err('Link TikTok akun ini belum diisi (API Setup → link platform, mis. https://www.tiktok.com/@nama)');
      const n = crypto.randomUUID();
      const payload = b64urlStr(JSON.stringify({ a: acct, h, n, exp: Date.now() + 15 * 60e3 }));
      const state = payload + '.' + await hmac(secretOf(env), 'tiktok:' + payload);
      const q = new URLSearchParams({ client_key: env.TIKTOK_CLIENT_KEY, scope: SCOPES.join(','), response_type: 'code', redirect_uri: redirectUri, state, disable_auto_auth: '1' });
      const res = J({ ok: true, url: `https://www.tiktok.com/v2/auth/authorize/?${q}` });
      res.headers.append('Set-Cookie', `${COOKIE}=${n}; Path=/api/tiktok; Max-Age=900; HttpOnly; Secure; SameSite=Lax`);
      return res;
    }
    if (route === '/disconnect' && method === 'POST') {
      await db.prepare('UPDATE tiktok_acct SET tok = NULL, exp = NULL, error = NULL WHERE acct = ?').bind(acct).run();
      return J({ ok: true });
    }
    if (route === '/sync' && method === 'POST') return J({ ok: true, ...(await sync(env, acct, Math.max(0, Math.floor(+body.cursor) || 0))) });

    if (route === '/days' && method === 'GET') {
      const [days, vids] = await db.batch([
        db.prepare('SELECT day, views, likes, comments, shares, followers, done FROM tiktok_day WHERE acct = ? ORDER BY day').bind(acct),
        db.prepare(`SELECT date(created + 25200, 'unixepoch') AS day, COUNT(*) AS n FROM tiktok_video WHERE acct = ? GROUP BY 1`).bind(acct),
      ]);
      return J({ ok: true, today: wibDay(Date.now()), days: days.results, posted: Object.fromEntries(vids.results.map(r => [r.day, r.n])) });
    }
    if (route === '/top' && method === 'GET') {
      const month = url.searchParams.get('month') || '';
      if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return err('Bulan tidak valid');
      const { results } = await db.prepare(`SELECT v.id, title, url, created, views, d.dur FROM tiktok_video v LEFT JOIN tiktok_dur d ON d.acct = v.acct AND d.id = v.id
        WHERE v.acct = ? AND strftime('%Y-%m', created + 25200, 'unixepoch') = ? ORDER BY views DESC`).bind(acct, month).all();
      const isPhoto = r => /\/photo\//.test(r.url);
      const durs = await fillDurations(env, acct, results.filter(r => r.dur == null && !isPhoto(r)).map(r => r.id));
      const fmt = r => { const d = r.dur ?? durs[r.id]; return isPhoto(r) || d === 0 ? 'foto' : d > 0 ? 'video' : ''; };   // '' = belum diketahui
      return J({ ok: true, items: results.map(r => ({ title: r.title || '(Tanpa caption)', url: r.url, published: new Date(r.created * 1000).toISOString(),
        views: r.views, metric: 'views', format: fmt(r) })) });
    }
    if (route === '/thumbs' && method === 'GET') {
      const ids = [...new Set((url.searchParams.get('ids') || '').split(','))].filter(i => /^\d{5,25}$/.test(i)).slice(0, 20);   // 20 = batas TikTok
      const row = ids.length && await db.prepare('SELECT * FROM tiktok_acct WHERE acct = ? AND tok IS NOT NULL').bind(acct).first();
      if (!row) return J({ ok: true, thumbs: {} });
      const { videos } = await call(await accessToken(env, row), '/video/query/', 'id,cover_image_url', { filters: { video_ids: ids } });
      return J({ ok: true, thumbs: Object.fromEntries((videos || []).filter(v => /^https:\/\//.test(v?.cover_image_url || '')).map(v => [String(v.id), v.cover_image_url])) });
    }
    return err('Rute tidak dikenal', 404);
  } catch (e) {
    if (e instanceof TtErr) return J({ ok: false, error: e.message }, 502);
    return err('Server error: ' + e.message, 500);
  }
}
