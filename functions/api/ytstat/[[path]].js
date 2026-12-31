/**
 * Cloudflare Pages Function — statistik & retensi YouTube lewat API resmi
 *   /api/ytstat/*        Panduan pemasangan: tools/YOUTUBE-SETUP.md
 *
 * Pengaturan di Cloudflare (Variables and Secrets):
 *   - YT_CLIENT_ID, YT_CLIENT_SECRET  (secret, wajib)  OAuth client "Web application" di Google Cloud
 *   - TIKTOK_CRON_KEY  (secret, opsional)  kunci jadwal yang sama dengan TikTok
 *   - Binding D1 CHAT_DB (sudah ada) menyimpan token (terenkripsi) & data retensi
 *
 * Rute:
 *   GET  /status                   { configured, accounts } — Admin / cron
 *   POST /connect    { acct }      { url } halaman izin Google — Admin
 *   GET  /callback                 kembali dari Google (redirect_uri)
 *   POST /disconnect { acct }      lepas akun, token dihapus & dicabut di Google — Admin
 *   GET  /weeks?acct=&from=&n=     statistik per minggu (Senin–Minggu, hari zona waktu YouTube) — Admin
 *   POST /ret-sync   { acct, run } perbarui retensi; ulangi dengan run yang sama selama more = true — Admin / cron
 *   GET  /ret                      { accounts: { acct: { updatedAt, videos } } } — semua user login
 */
import { J, err, enc, b64, unb64, b64urlStr, fromB64url, hmac, safeEq, secretOf, requireUser, canManageUsers, readJsonFile } from '../db/[[path]].js';

const DATA = 'https://www.googleapis.com/youtube/v3', REPORTS = 'https://youtubeanalytics.googleapis.com/v2/reports';
const SCOPES = ['https://www.googleapis.com/auth/yt-analytics.readonly', 'https://www.googleapis.com/auth/youtube.readonly'];
const COOKIE = 'yt_oauth', DAY = 864e5;
const PER_CALL = 25;   // video per panggilan (1 permintaan/kurva) — di bawah batas 50 subrequest Cloudflare
/* Titik kurva (% durasi) — sama dengan data/ytRetention.json */
const PTS = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, ...Array.from({ length: 44 }, (_, i) => 12 + i * 2), 99];
const ymd = ms => new Date(ms).toISOString().slice(0, 10);

class YtErr extends Error {}

async function ensure(db) {
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS yt_acct (acct TEXT PRIMARY KEY, channel TEXT, title TEXT, tok TEXT, exp INTEGER,
      connected_at INTEGER NOT NULL, synced_at INTEGER, error TEXT)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS yt_ret (acct TEXT NOT NULL, id TEXT NOT NULL, date TEXT NOT NULL, len INTEGER NOT NULL, title TEXT,
      views INTEGER, pct REAL, avg INTEGER, curve TEXT, at INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (acct, id))`),
  ]);
}

/* ── Token: AES-GCM, kunci turunan DB_SECRET ── */
async function aesKey(env) {
  return crypto.subtle.importKey('raw', await crypto.subtle.digest('SHA-256', enc.encode('youtube-token:' + secretOf(env))), 'AES-GCM', false, ['encrypt', 'decrypt']);
}
async function seal(env, obj) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  return b64(iv) + '.' + b64(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await aesKey(env), enc.encode(JSON.stringify(obj))));
}
async function unseal(env, s) {
  try {
    const [iv, ct] = String(s).split('.');
    return JSON.parse(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await aesKey(env), unb64(ct))));
  } catch { throw new YtErr('Token YouTube tersimpan tidak bisa dibaca — hubungkan ulang akunnya.'); }
}
async function tokenCall(env, params) {
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: env.YT_CLIENT_ID, client_secret: env.YT_CLIENT_SECRET, ...params }) });
  const j = await r.json().catch(() => ({}));
  if (r.ok && j.access_token) return j;
  if (j.error === 'invalid_grant' && params.grant_type === 'refresh_token') throw new YtErr('Izin YouTube sudah tidak berlaku — hubungkan ulang channel ini.');
  throw new YtErr(`Google menolak token: ${String(j.error_description || j.error || `HTTP ${r.status}`).slice(0, 200)}`);
}
const saveToken = async (env, acct, j) => env.CHAT_DB.prepare('UPDATE yt_acct SET tok = ?, exp = ?, error = NULL WHERE acct = ?')
  .bind(await seal(env, { a: j.access_token, r: j.refresh_token }), Date.now() + (+j.expires_in || 3600) * 1000, acct).run();
async function accessToken(env, row) {
  const t = await unseal(env, row.tok);
  if (row.exp - Date.now() > 5 * 60e3) return t.a;
  const j = await tokenCall(env, { grant_type: 'refresh_token', refresh_token: t.r });
  await saveToken(env, row.acct, { ...j, refresh_token: j.refresh_token || t.r });
  return j.access_token;
}
async function api(token, base, params) {
  const r = await fetch(`${base}?${new URLSearchParams(params)}`, { headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' } });
  const j = await r.json().catch(() => ({}));
  if (r.ok) return j;
  const reason = j.error?.errors?.[0]?.reason || j.error?.status || '', msg = String(j.error?.message || `HTTP ${r.status}`).slice(0, 200);
  if (r.status === 429 || /quota|rateLimit|RESOURCE_EXHAUSTED/i.test(reason)) throw Object.assign(new YtErr(`Batas permintaan YouTube tercapai — coba lagi nanti. (${msg})`), { limited: true });
  throw Object.assign(new YtErr(`YouTube API: ${msg}`), { status: r.status });
}
const report = (token, p) => api(token, REPORTS, { ids: 'channel==MINE', ...p }).then(j => {
  const cols = (j.columnHeaders || []).map(c => c.name);
  return (j.rows || []).map(r => Object.fromEntries(cols.map((c, i) => [c, r[i]])));
});
const rowOf = async (env, acct) => {
  const row = await env.CHAT_DB.prepare('SELECT * FROM yt_acct WHERE acct = ?').bind(acct).first();
  if (!row?.tok) throw new YtErr('Channel YouTube ini belum dihubungkan');
  return row;
};
/* Playlist bawaan channel: UU… = semua unggahan, UULF… = hanya Video (tanpa Shorts & live) */
async function listPlaylist(token, id, maxPages, until) {
  const out = [];
  let pageToken = '', p = 0;
  for (; p < maxPages; p++) {
    const j = await api(token, `${DATA}/playlistItems`, { part: 'contentDetails', playlistId: id, maxResults: 50, ...(pageToken ? { pageToken } : {}) });
    (j.items || []).forEach(x => out.push({ id: x.contentDetails.videoId, at: x.contentDetails.videoPublishedAt || '' }));
    pageToken = j.nextPageToken || '';
    if (!pageToken || (until && out.length && out.at(-1).at && out.at(-1).at < until)) return { items: out, full: true };
  }
  return { items: out, full: false };
}
/* Video publik (Video, Shorts, Live) sejak `from`, tanggal terbit WIB. Tanggal di daftar unggahan tidak tepat untuk video
   terjadwal → dibaca dari data tiap video. Urutan daftar = waktu unggah, jadi dibaca 4 minggu lebih jauh.
   Maks 19 halaman + 19 permintaan video, di bawah batas 50 subrequest Cloudflare. */
async function publicDays(token, channel, from) {
  const { items, full } = await listPlaylist(token, 'UU' + channel.slice(2), 19, ymd(Date.parse(from) - 28 * DAY));
  if (!full) return null;
  const ids = items.map(x => x.id), parts = [];
  for (let i = 0; i < ids.length; i += 50) parts.push(ids.slice(i, i + 50));
  const got = await Promise.all(parts.map(p => api(token, `${DATA}/videos`, { part: 'snippet,status', id: p.join(','), maxResults: 50 })));
  return got.flatMap(j => j.items || []).filter(v => v.status?.privacyStatus === 'public' && v.snippet?.liveBroadcastContent !== 'upcoming')
    .map(v => ymd(Date.parse(v.snippet.publishedAt) + 7 * 36e5));
}
const isoDur = s => { const m = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(s || ''); return m ? (+m[1] || 0) * 86400 + (+m[2] || 0) * 3600 + (+m[3] || 0) * 60 + (+m[4] || 0) : 0; };

/* ── Statistik mingguan ── */
async function weeks(env, acct, from, n) {
  const row = await rowOf(env, acct), token = await accessToken(env, row), start = Date.parse(from + 'T00:00:00Z');
  const [days, ups, stats] = await Promise.all([
    report(token, { startDate: from, endDate: ymd(Date.now()), dimensions: 'day', sort: 'day',
      metrics: 'views,estimatedMinutesWatched,likes,comments,shares,subscribersGained,subscribersLost' }),
    publicDays(token, row.channel, from).catch(e => { if (e.limited) throw e; return null; }),
    // videoCount = jumlah video publik channel (pasti). Jumlah subscriber saat ini, dibulatkan YouTube ke 3 angka penting (151.100 → 151.000)
    api(token, `${DATA}/channels`, { part: 'statistics', mine: 'true' }).then(j => j.items?.[0]?.statistics || {}).catch(() => ({})),
  ]);
  const by = Object.fromEntries(days.map(d => [d.day, d])), last = days.at(-1)?.day || '', today = ymd(Date.now() - 8 * 36e5), out = [];
  for (let i = 0; i < n && start + i * 7 * DAY <= Date.now(); i++) {
    const mon = start + i * 7 * DAY, list = Array.from({ length: 7 }, (_, d) => ymd(mon + d * DAY)), rows = list.map(d => by[d]).filter(Boolean);
    const partial = list[6] >= today, ready = last >= list[6], v = {};
    if (rows.length && (ready || partial)) {
      const sum = k => rows.reduce((s, r) => s + (+r[k] || 0), 0);
      Object.assign(v, { totalViews: sum('views'), watchHours: Math.round(sum('estimatedMinutesWatched') / 60), totalLikes: sum('likes'),
        totalComments: sum('comments'), totalShares: sum('shares'), subsGained: sum('subscribersGained') - sum('subscribersLost') });
    }
    // Hitungan per minggu dari daftar unggahan bisa meleset → hanya jadi pembagi antar minggu (fillYtVideos), jumlahnya dari videoCount
    const up = ups ? ups.filter(d => d >= list[0] && d <= list[6]).length : null;
    out.push({ mon: list[0], partial, waiting: !ready && !partial, up, v });
  }
  return { title: row.title, last, subs: +stats.subscriberCount || null, videos: +stats.videoCount || null, weeks: out };
}

/* ── Retensi: panggilan pertama membaca daftar video, lalu tiap panggilan memproses PER_CALL video ── */
async function retSync(env, acct, run) {
  const db = env.CHAT_DB, row = await rowOf(env, acct);
  try {
    const token = await accessToken(env, row);
    if (!run) {
      const { items, full } = await listPlaylist(token, 'UULF' + row.channel.slice(2), 20);
      const ids = items.map(x => x.id), list = [];
      for (let i = 0; i < ids.length; i += 50) {
        const j = await api(token, `${DATA}/videos`, { part: 'snippet,contentDetails,status', id: ids.slice(i, i + 50).join(','), maxResults: 50 });
        (j.items || []).forEach(v => { if (v.status?.privacyStatus === 'public' && v.snippet?.liveBroadcastContent !== 'upcoming')
          list.push({ id: v.id, d: ymd(Date.parse(v.snippet.publishedAt) + 7 * 36e5), l: isoDur(v.contentDetails?.duration), t: String(v.snippet.title || '').slice(0, 200) }); });
      }
      if (!list.length) throw new YtErr('Daftar video channel kosong');
      const js = JSON.stringify(list);
      await db.batch([
        db.prepare(`INSERT INTO yt_ret (acct, id, date, len, title) SELECT ?1, value->>'id', value->>'d', value->>'l', value->>'t' FROM json_each(?2) WHERE true
          ON CONFLICT(acct, id) DO UPDATE SET date = excluded.date, len = excluded.len, title = excluded.title`).bind(acct, js),
        // Video yang dihapus / dijadikan privat ikut hilang (hanya bila daftar terbaca utuh)
        ...(full ? [db.prepare(`DELETE FROM yt_ret WHERE acct = ?1 AND id NOT IN (SELECT value->>'id' FROM json_each(?2))`).bind(acct, js)] : []),
      ]);
      run = Date.now();
      return { more: true, run, done: 0, total: list.length };
    }
    const { results: todo } = await db.prepare('SELECT id, date FROM yt_ret WHERE acct = ? AND at < ? ORDER BY date DESC, id LIMIT ?').bind(acct, run, PER_CALL).all();
    if (todo.length) {
      const startDate = ymd(Date.parse(todo.reduce((m, v) => v.date < m ? v.date : m, todo[0].date)) - 2 * DAY), endDate = ymd(Date.now());
      const stats = await report(token, { startDate, endDate, dimensions: 'video', filters: 'video==' + todo.map(v => v.id).join(','), sort: '-views', maxResults: 200,
        metrics: 'views,averageViewDuration,averageViewPercentage' });
      const S = Object.fromEntries(stats.map(s => [s.video, s]));
      const curves = await Promise.all(todo.map(v => report(token, { startDate, endDate, dimensions: 'elapsedVideoTimeRatio', metrics: 'audienceWatchRatio', filters: 'video==' + v.id })
        .then(rows => { const by = {}; rows.forEach(r => { by[Math.round(r.elapsedVideoTimeRatio * 100)] = r.audienceWatchRatio; });   // 0,01 = potongan 0–1%
          return rows.length ? PTS.map(p => by[p + 1] == null ? null : Math.round(by[p + 1] * 100)) : null; })
        .catch(e => { if (e.limited || e.status === 401) throw e; return null; })));
      const js = JSON.stringify(todo.map((v, i) => { const s = S[v.id]; return { id: v.id, v: s ? +s.views || 0 : null, p: s ? Math.round(s.averageViewPercentage * 100) / 100 : null,
        a: s ? Math.round(s.averageViewDuration) : null, c: curves[i] ? JSON.stringify(curves[i]) : null }; }));
      // Angka/kurva yang belum tersedia tidak menghapus yang lama
      await db.prepare(`UPDATE yt_ret SET at = ?2, views = COALESCE(n.v, views), pct = COALESCE(n.p, pct), avg = COALESCE(n.a, avg), curve = COALESCE(n.c, curve)
        FROM (SELECT value->>'id' AS id, value->>'v' AS v, value->>'p' AS p, value->>'a' AS a, value->>'c' AS c FROM json_each(?3)) n
        WHERE yt_ret.acct = ?1 AND yt_ret.id = n.id`).bind(acct, Math.max(Date.now(), run), js).run();
    }
    const c = await db.prepare('SELECT COUNT(*) AS total, SUM(at < ?) AS sisa FROM yt_ret WHERE acct = ?').bind(run, acct).first();
    const more = +c.sisa > 0;
    if (!more) await db.prepare('UPDATE yt_acct SET synced_at = ?, error = NULL WHERE acct = ?').bind(Date.now(), acct).run();
    return { more, run, done: c.total - (+c.sisa || 0), total: c.total };
  } catch (e) {
    if (e instanceof YtErr) await db.prepare('UPDATE yt_acct SET error = ? WHERE acct = ?').bind(e.message.slice(0, 300), acct).run();
    throw e;
  }
}

const back = (origin, q, cookie = `${COOKIE}=; Path=/api/ytstat; Max-Age=0; HttpOnly; Secure; SameSite=Lax`) =>
  new Response(null, { status: 302, headers: { Location: `${origin}/?${new URLSearchParams(q)}#statistics`, 'Set-Cookie': cookie, 'Cache-Control': 'no-store' } });
/* Link YouTube akun di CMS → '@handle' atau 'UC…' (huruf kecil untuk handle) */
const channelRef = (settings, acct) => { const u = String(settings?.analyticsUrls?.[acct]?.youtube || '');
  return (u.match(/channel\/(UC[\w-]{22})/) || [])[1] || (u.match(/@[\w.\-·]+/) || [''])[0].toLowerCase(); };

export async function onRequest({ request, env, params }) {
  const route = '/' + [].concat(params.path || []).join('/');
  const url = new URL(request.url), method = request.method, db = env.CHAT_DB;
  const configured = !!(env.YT_CLIENT_ID && env.YT_CLIENT_SECRET && db && env.GITHUB_TOKEN && secretOf(env));
  const redirectUri = `${url.origin}/api/ytstat/callback`;
  try {
    /* Kembali dari Google: tanpa header sesi → diverifikasi lewat state bertanda tangan + cookie */
    if (route === '/callback' && method === 'GET') {
      if (!configured) return back(url.origin, { yt: 'error', msg: 'Kunci Google belum dipasang di server' });
      const [payload, sig] = String(url.searchParams.get('state') || '').split('.');
      const nonce = ((request.headers.get('Cookie') || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([\\w-]+)`)) || [])[1] || '';
      let st = null;
      if (payload && sig && safeEq(await hmac(secretOf(env), 'youtube:' + payload), sig)) try { st = JSON.parse(fromB64url(payload)); } catch {}
      if (!st || !nonce || st.n !== nonce || st.exp < Date.now()) return back(url.origin, { yt: 'error', msg: 'Sesi izin tidak cocok atau kedaluwarsa — ulangi dari tombol Hubungkan YouTube' });
      if (url.searchParams.get('error')) return back(url.origin, { yt: 'error', acct: st.a, msg: 'Izin Google dibatalkan atau ditolak' });
      try {
        const j = await tokenCall(env, { grant_type: 'authorization_code', code: url.searchParams.get('code') || '', redirect_uri: redirectUri });
        const granted = String(j.scope || '').split(' ');
        if (SCOPES.some(s => !granted.includes(s))) throw new YtErr('Kedua izin YouTube harus dicentang');
        if (!j.refresh_token) throw new YtErr('Google tidak memberi izin jangka panjang — ulangi dari tombol Hubungkan YouTube');
        const ch = (await api(j.access_token, `${DATA}/channels`, { part: 'snippet', mine: 'true' })).items?.[0];
        if (!ch) throw new YtErr('Akun Google itu tidak punya channel YouTube. Pilih channel-nya saat Google bertanya.');
        const handle = String(ch.snippet?.customUrl || '').toLowerCase();
        if (st.h !== ch.id && st.h !== handle) throw new YtErr(`Yang dipilih adalah channel ${handle || ch.snippet?.title || ch.id}, seharusnya ${st.h}. Ulangi dan pilih channel yang benar.`);
        await ensure(db);
        await db.prepare(`INSERT INTO yt_acct (acct, channel, title, connected_at) VALUES (?1, ?2, ?3, ?4)
          ON CONFLICT(acct) DO UPDATE SET channel = excluded.channel, title = excluded.title`).bind(st.a, ch.id, String(ch.snippet?.title || handle).slice(0, 100), Date.now()).run();
        await saveToken(env, st.a, j);
        return back(url.origin, { yt: 'ok', acct: st.a });
      } catch (e) {
        if (e instanceof YtErr) return back(url.origin, { yt: 'error', acct: st.a, msg: e.message.slice(0, 250) });
        throw e;
      }
    }

    if (!env.GITHUB_TOKEN || !secretOf(env)) return err('Server belum dikonfigurasi', 503, { code: 'not_configured' });
    const bearer = (request.headers.get('Authorization') || '').replace(/^Bearer\s+/i, '');
    const isCron = String(env.TIKTOK_CRON_KEY || '').length >= 16 && safeEq(bearer, env.TIKTOK_CRON_KEY);
    if (!isCron || !['/status', '/ret-sync'].includes(route)) {
      const me = await requireUser(env, request);
      if (!me) return err('Sesi habis, silakan login ulang', 401, { code: 'auth' });
      if (route !== '/ret' && !canManageUsers(me.role)) return err('Hanya untuk Admin', 403, { code: 'forbidden' });
    }
    if (method === 'GET' && !configured && route === '/status') return J({ ok: true, configured: false, accounts: {} });
    if (method === 'GET' && !db && route === '/ret') return J({ ok: true, accounts: {} });
    if (route !== '/ret' && !configured) return err('Kunci Google belum dipasang di Cloudflare (YT_CLIENT_ID & YT_CLIENT_SECRET)', 503, { code: 'no_key' });
    await ensure(db);

    if (route === '/status' && method === 'GET') {
      const { results } = await db.prepare('SELECT acct, title, synced_at, error FROM yt_acct WHERE tok IS NOT NULL').all();
      return J({ ok: true, configured: true, accounts: Object.fromEntries(results.map(r => [r.acct, { title: r.title, syncedAt: r.synced_at, error: r.error }])) });
    }
    if (route === '/ret' && method === 'GET') {
      const { results } = await db.prepare('SELECT * FROM yt_ret WHERE pct IS NOT NULL ORDER BY acct, date').all();
      const accounts = {};
      results.forEach(r => { const A = accounts[r.acct] ||= { updatedAt: 0, pts: PTS, videos: [] }; A.updatedAt = Math.max(A.updatedAt, r.at);
        A.videos.push({ id: r.id, date: r.date, len: r.len, views: r.views, pct: r.pct, avg: r.avg, title: r.title, curve: r.curve ? JSON.parse(r.curve) : null }); });
      return J({ ok: true, accounts });
    }

    const body = method === 'POST' ? await request.json().catch(() => ({})) : {};
    const acct = String((method === 'POST' ? body?.acct : url.searchParams.get('acct')) || '');
    if (!/^[\w-]{1,60}$/.test(acct)) return err('Akun tidak valid');

    if (route === '/connect' && method === 'POST') {
      const h = channelRef((await readJsonFile(env, 'data/settings.json')).data, acct);
      if (!h) return err('Link YouTube akun ini belum diisi (API Setup → link platform, mis. https://www.youtube.com/@nama)');
      const n = crypto.randomUUID(), payload = b64urlStr(JSON.stringify({ a: acct, h, n, exp: Date.now() + 15 * 60e3 }));
      const q = new URLSearchParams({ client_id: env.YT_CLIENT_ID, redirect_uri: redirectUri, response_type: 'code', scope: SCOPES.join(' '),
        access_type: 'offline', prompt: 'consent select_account', state: payload + '.' + await hmac(secretOf(env), 'youtube:' + payload) });
      const res = J({ ok: true, url: `https://accounts.google.com/o/oauth2/v2/auth?${q}` });
      res.headers.append('Set-Cookie', `${COOKIE}=${n}; Path=/api/ytstat; Max-Age=900; HttpOnly; Secure; SameSite=Lax`);
      return res;
    }
    if (route === '/disconnect' && method === 'POST') {
      const row = await db.prepare('SELECT * FROM yt_acct WHERE acct = ?').bind(acct).first();
      await db.prepare('UPDATE yt_acct SET tok = NULL, exp = NULL, error = NULL WHERE acct = ?').bind(acct).run();
      if (row?.tok) try { await fetch('https://oauth2.googleapis.com/revoke', { method: 'POST', body: new URLSearchParams({ token: (await unseal(env, row.tok)).r }) }); } catch {}
      return J({ ok: true });
    }
    if (route === '/weeks' && method === 'GET') {
      const from = url.searchParams.get('from') || '', n = Math.min(12, Math.max(1, Math.floor(+url.searchParams.get('n')) || 1));
      const t = /^\d{4}-\d{2}-\d{2}$/.test(from) ? Date.parse(from + 'T00:00:00Z') : NaN;
      if (!(t < Date.now()) || new Date(t).getUTCDay() !== 1) return err('from harus hari Senin (YYYY-MM-DD) yang sudah berjalan');
      return J({ ok: true, ...(await weeks(env, acct, from, n)) });
    }
    if (route === '/ret-sync' && method === 'POST') return J({ ok: true, ...(await retSync(env, acct, Math.max(0, Math.floor(+body.run) || 0))) });
    return err('Rute tidak dikenal', 404);
  } catch (e) {
    if (e instanceof YtErr) return J({ ok: false, error: e.message, limited: !!e.limited }, 502);
    return err('Server error: ' + e.message, 500);
  }
}
