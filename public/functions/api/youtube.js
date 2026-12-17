/**
 * Cloudflare Pages Function: GET /api/youtube[?handle=PenjagaHarapan]
 * Daftar video terbaru satu channel YouTube (handle: PenjagaHarapan, JagaAsaPodcast, …) (tanpa API key) untuk mencocokkan
 * Stock Contents yang sudah tayang dengan videonya.
 *  1. Halaman https://www.youtube.com/@<handle>/videos → channelId + daftar video (judul)
 *  2. RSS https://www.youtube.com/feeds/videos.xml?channel_id=<id> → 15 video terbaru
 *     lengkap dengan tanggal terbit & deskripsi
 * Hasil di-cache di edge 30 menit.
 *
 * GET /api/youtube?video=<videoId> → { ok, title, channel } judul & channel satu video
 * (oEmbed YouTube) — dipakai untuk link YouTube yang diisi manual. Cache 7 hari.
 *
 * GET /api/youtube?playlist=<playlistId> → { ok, title, videos:[{id,title,thumb,duration,url}] }
 * semua video sebuah playlist (halaman playlist + lanjutan/continuation), urutan seperti
 * di YouTube. Dipakai checklist "clip Shorts" di Dashboard. Cache 30 menit (?fresh=1 untuk melewati).
 *
 * Top 3 konten otomatis (Statistik), dua langkah agar tiap panggilan ≤ 50 subrequest Cloudflare:
 * GET /api/youtube?channel=<handle>&month=YYYY-MM[&tab=videos|shorts] → kandidat video yang MUNGKIN terbit di bulan itu
 *     (dari tab Video channel + RSS), dengan perkiraan tayangan & rentang tanggal [lo, hi].
 * GET /api/youtube?details=id1,id2,… (maks 15) → tanggal terbit & jumlah tayangan PASTI per video
 *     (dari halaman tonton). Cache 30 menit.
 * Salinan identik ada di public/functions/api/youtube.js (lihat catatan di news.js).
 */
const HEADERS = {
  'Content-Type': 'application/json; charset=utf-8',
  'Access-Control-Allow-Origin': '*',
  'Cache-Control': 'public, max-age=900',
};
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36';
const YT_HEADERS = { 'User-Agent': UA, 'Accept-Language': 'id-ID,id;q=0.9,en;q=0.8', Cookie: 'CONSENT=YES+cb; SOCS=CAI' };

const decodeXml = s => (s || '')
  .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(+n)).replace(/&amp;/g, '&');
const tag = (xml, name) => { const m = xml.match(new RegExp(`<${name}[^>]*>([\\s\\S]*?)</${name}>`)); return m ? decodeXml(m[1]).trim() : ''; };

function parseRss(xml) {
  return (xml.match(/<entry>[\s\S]*?<\/entry>/g) || []).map(e => {
    const id = tag(e, 'yt:videoId');
    return id && {
      id, title: tag(e, 'title'), description: tag(e, 'media:description'),
      published: tag(e, 'published'), url: `https://www.youtube.com/watch?v=${id}`,
    };
  }).filter(Boolean);
}

/* Ambil objek ytInitialData dari HTML halaman channel */
function initialData(html) {
  const i = html.indexOf('ytInitialData');
  if (i < 0) return null;
  const start = html.indexOf('{', i);
  let depth = 0, inStr = false, esc = false;
  for (let j = start; j < html.length; j++) {
    const c = html[j];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}' && --depth === 0) { try { return JSON.parse(html.slice(start, j + 1)); } catch { return null; } }
  }
  return null;
}
const txt = t => t?.simpleText || (t?.runs || []).map(r => r.text).join('') || t?.content || '';

/* "10 hari yang lalu" / "2 weeks ago" → perkiraan tanggal ISO */
const UNIT_MS = { detik: 1e3, second: 1e3, menit: 6e4, minute: 6e4, jam: 36e5, hour: 36e5, hari: 864e5, day: 864e5,
  minggu: 6048e5, week: 6048e5, bulan: 2592e6, month: 2592e6, tahun: 31536e6, year: 31536e6 };
function approxDate(t) {
  const m = (t || '').toLowerCase().match(/(\d+)\s*(detik|second|menit|minute|jam|hour|hari|day|minggu|week|bulan|month|tahun|year)/);
  return m ? new Date(Date.now() - +m[1] * UNIT_MS[m[2]]).toISOString() : '';
}

/* Kumpulkan video dari halaman /videos (videoRenderer lama & lockupViewModel baru) */
function pageVideos(data) {
  const out = [], seen = new Set();
  const walk = o => {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) { o.forEach(walk); return; }
    const vr = o.videoRenderer;
    if (vr?.videoId && !seen.has(vr.videoId)) {
      seen.add(vr.videoId);
      out.push({ id: vr.videoId, title: txt(vr.title), description: txt(vr.descriptionSnippet), publishedText: txt(vr.publishedTimeText) });
    }
    const lv = o.lockupViewModel;
    if (lv?.contentId && lv.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO' && !seen.has(lv.contentId)) {
      seen.add(lv.contentId);
      const md = lv.metadata?.lockupMetadataViewModel;
      const parts = (md?.metadata?.contentMetadataViewModel?.metadataRows || [])
        .flatMap(r => (r.metadataParts || []).map(p => txt(p.text)));
      out.push({ id: lv.contentId, title: txt(md?.title), description: '', publishedText: parts.find(p => /lalu|ago/i.test(p)) || '' });
    }
    for (const k in o) if (k !== 'videoRenderer' && k !== 'lockupViewModel') walk(o[k]);
  };
  walk(data);
  return out.map(v => ({ ...v, publishedApprox: approxDate(v.publishedText), url: `https://www.youtube.com/watch?v=${v.id}` }));
}

/* ── Playlist ──────────────────────────────────────────────────────────── */
function playlistItems(data) {
  const out = [], seen = new Set();
  let cont = '';
  const walk = o => {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) { o.forEach(walk); return; }
    const lv = o.lockupViewModel;
    if (lv?.contentId && lv.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO' && !seen.has(lv.contentId)) {
      seen.add(lv.contentId);
      const md = lv.metadata?.lockupMetadataViewModel;
      let duration = '';
      const findBadge = x => {
        if (!x || typeof x !== 'object' || duration) return;
        if (x.thumbnailBadgeViewModel?.text) { duration = x.thumbnailBadgeViewModel.text; return; }
        for (const k in x) findBadge(x[k]);
      };
      findBadge(lv.contentImage);
      out.push({ id: lv.contentId, title: txt(md?.title), duration: duration.replace(/\./g, ':') });
    }
    const pv = o.playlistVideoRenderer;   // format lama
    if (pv?.videoId && !seen.has(pv.videoId)) {
      seen.add(pv.videoId);
      out.push({ id: pv.videoId, title: txt(pv.title), duration: txt(pv.lengthText) });
    }
    const tok = o.continuationCommand?.token;
    if (tok && !cont) cont = tok;
    for (const k in o) if (k !== 'lockupViewModel' && k !== 'playlistVideoRenderer') walk(o[k]);
  };
  walk(data);
  return { items: out, cont };
}

async function playlistInfo(id, fresh) {
  if (!/^[\w-]{10,64}$/.test(id)) return new Response(JSON.stringify({ ok: false, error: 'id playlist tidak valid' }), { status: 400, headers: HEADERS });
  const cache = caches.default;
  const key = new Request(`https://yt-cache.local/playlist/${id}`);
  if (!fresh) {
    const hit = await cache.match(key);
    if (hit) return new Response(hit.body, { headers: HEADERS });
  }
  try {
    const res = await fetch(`https://www.youtube.com/playlist?list=${id}`, { headers: YT_HEADERS });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const html = await res.text();
    const first = playlistItems(initialData(html));
    if (!first.items.length) throw new Error('playlist kosong / tidak bisa dibaca');
    const title = (html.match(/<meta property="og:title" content="([^"]*)"/) || html.match(/<title>([^<]*?)(?: - YouTube)?<\/title>/) || [])[1] || '';
    const apiKey = (html.match(/"INNERTUBE_API_KEY":"([^"]+)"/) || [])[1];
    const clientVersion = (html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/) || [])[1] || '2.20241201.00.00';
    const seen = new Set(first.items.map(v => v.id));
    const videos = [...first.items];
    // Lanjutan (playlist > ±100 video): maksimal 20 halaman tambahan
    let cont = first.cont;
    for (let page = 0; cont && apiKey && page < 20; page++) {
      const r = await fetch(`https://www.youtube.com/youtubei/v1/browse?key=${apiKey}&prettyPrint=false`, {
        method: 'POST',
        headers: { ...YT_HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion, hl: 'id', gl: 'ID' } }, continuation: cont }),
      });
      if (!r.ok) break;
      const more = playlistItems(await r.json());
      const fresh = more.items.filter(v => !seen.has(v.id));
      if (!fresh.length) break;
      fresh.forEach(v => { seen.add(v.id); videos.push(v); });
      cont = more.cont;
    }
    const body = JSON.stringify({
      ok: true, id, title: decodeXml(title), fetchedAt: new Date().toISOString(),
      videos: videos.map((v, i) => ({ ...v, index: i + 1, url: `https://www.youtube.com/watch?v=${v.id}`,
        thumb: `https://i.ytimg.com/vi/${v.id}/mqdefault.jpg` })),
    });
    await cache.put(key, new Response(body, { headers: { ...HEADERS, 'Cache-Control': 'public, max-age=1800' } }));
    return new Response(body, { headers: HEADERS });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: e.message, videos: [] }), { status: 502, headers: HEADERS });
  }
}

/* ── Statistik channel (Top 3 otomatis) ──────────────────────────────── */
const REL_UNIT_MS = UNIT_MS;
/* "6 jam lalu" → rentang waktu terbit [lo, hi] (ms). "2 bulan lalu" = 60–90 hari lalu. */
function relRange(t, now) {
  const m = (t || '').toLowerCase().match(/(\d+)\s*(detik|second|menit|minute|jam|hour|hari|day|minggu|week|bulan|month|tahun|year)/);
  if (!m) return null;
  const n = +m[1], u = REL_UNIT_MS[m[2]];
  return { lo: now - (n + 1) * u, hi: now - n * u + 36e5 };
}
/* "65 rb" / "1,2 jt" / "523" / "1.234" → angka */
function parseViews(t) {
  const m = String(t || '').replace(/\u00a0/g, ' ').match(/([\d.,]+)\s*(rb|ribu|jt|juta|m|miliar|k|b)?\b/i);
  if (!m) return 0;
  const suf = (m[2] || '').toLowerCase();
  const mul = { rb: 1e3, ribu: 1e3, k: 1e3, jt: 1e6, juta: 1e6, m: 1e9, miliar: 1e9, b: 1e9 }[suf] || 1;
  const num = mul > 1 ? parseFloat(m[1].replace(/\./g, '').replace(',', '.')) : parseInt(m[1].replace(/[.,]/g, ''), 10);
  return Math.round((num || 0) * mul);
}
function channelItems(data) {
  const out = [], seen = new Set();
  let cont = '';
  const walk = o => {
    if (!o || typeof o !== 'object') return;
    if (Array.isArray(o)) { o.forEach(walk); return; }
    const lv = o.lockupViewModel;
    if (lv?.contentId && lv.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO' && !seen.has(lv.contentId)) {
      seen.add(lv.contentId);
      const md = lv.metadata?.lockupMetadataViewModel;
      const parts = (md?.metadata?.contentMetadataViewModel?.metadataRows || []).flatMap(r => (r.metadataParts || []).map(p => txt(p.text)));
      const publishedText = parts.find(p => /lalu|ago/i.test(p)) || '';
      const viewsText = parts.find(p => p !== publishedText && /\d/.test(p)) || '';
      out.push({ id: lv.contentId, title: txt(md?.title), viewsText, publishedText });
    }
    const vr = o.videoRenderer;
    if (vr?.videoId && !seen.has(vr.videoId)) {
      seen.add(vr.videoId);
      out.push({ id: vr.videoId, title: txt(vr.title), viewsText: txt(vr.viewCountText), publishedText: txt(vr.publishedTimeText) });
    }
    const sl = o.shortsLockupViewModel;   // tab Shorts: tanpa tanggal → tanggal dari ?details=
    const sid = sl?.onTap?.innertubeCommand?.reelWatchEndpoint?.videoId || (sl?.entityId || '').replace(/^shorts-shelf-item-/, '');
    if (sl && /^[\w-]{11}$/.test(sid) && !seen.has(sid)) {
      seen.add(sid);
      const ov = sl.overlayMetadata || {};
      out.push({ id: sid, title: txt(ov.primaryText), viewsText: txt(ov.secondaryText) || (ov.secondRow?.metadataParts || []).map(p => txt(p.text)).join(' '), publishedText: '', short: true });
    }
    const tok = o.continuationCommand?.token;
    if (tok && !cont) cont = tok;
    for (const k in o) if (k !== 'lockupViewModel' && k !== 'videoRenderer' && k !== 'shortsLockupViewModel') walk(o[k]);
  };
  walk(data);
  return { items: out, cont };
}
function parseRssStats(xml) {
  return (xml.match(/<entry>[\s\S]*?<\/entry>/g) || []).map(e => {
    const id = tag(e, 'yt:videoId');
    const views = +((e.match(/<media:statistics[^>]*views="(\d+)"/) || [])[1] || 0);
    return id && { id, title: tag(e, 'title'), published: tag(e, 'published'), views };
  }).filter(Boolean);
}

/* Tanggal terbit & tayangan pasti satu video. Pakai API pemutar (respons ±14 KB) agar
   ringan & jarang kena batas (HTTP 429); halaman tonton hanya cadangan. */
async function videoMeta(id) {
  let err = '';
  try {
    const r = await fetch('https://www.youtube.com/youtubei/v1/player?prettyPrint=false', {
      method: 'POST', headers: { 'User-Agent': UA, 'Content-Type': 'application/json', 'Accept-Language': 'id-ID,id;q=0.9' },
      body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion: '2.20241201.00.00', hl: 'id', gl: 'ID' } }, videoId: id }),
    });
    if (r.ok) {
      const t = await r.text();
      const published = (t.match(/"publishDate":"([^"]+)"/) || t.match(/"uploadDate":"([^"]+)"/) || [])[1] || '';
      const views = +((t.match(/"viewCount":"(\d+)"/) || [])[1] || 0);
      if (published) return { id, published, views };
    } else err = `HTTP ${r.status}`;
  } catch (e) { err = e.message; }
  // Cadangan 1: API "next" (data halaman tonton) — sering tetap jalan saat API pemutar diblokir
  // untuk IP server. Tanggal berupa teks "Dec 16, 2026" (hl=en).
  try {
    const r = await fetch('https://www.youtube.com/youtubei/v1/next?prettyPrint=false', {
      method: 'POST', headers: { 'User-Agent': UA, 'Content-Type': 'application/json', 'Accept-Language': 'en-US,en;q=0.9' },
      body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion: '2.20241201.00.00', hl: 'en', gl: 'US' } }, videoId: id }),
    });
    if (r.ok) {
      const t = await r.text();
      const dt = (t.match(/"dateText":\{"simpleText":"([^"]+)"/) || [])[1] || '';
      const m = dt.match(/([A-Z][a-z]{2})[a-z]* (\d{1,2}), (\d{4})/);
      if (m) {
        const mo = 'JanFebMarAprMayJunJulAugSepOctNovDec'.indexOf(m[1]) / 3;
        const published = `${m[3]}-${String(mo + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}T12:00:00+07:00`;
        const views = +(((t.match(/"videoViewCountRenderer":\{"viewCount":\{"simpleText":"([^"]+)"/) || [])[1] || '').replace(/\D/g, '') || 0);
        return { id, published, views };
      }
    } else if (!err) err = `HTTP ${r.status}`;
  } catch (e) { if (!err) err = e.message; }
  try {
    const r = await fetch(`https://www.youtube.com/watch?v=${id}`, { headers: YT_HEADERS });
    if (!r.ok) return { id, error: err || `HTTP ${r.status}` };
    const html = await r.text();
    const published = (html.match(/"publishDate":"([^"]+)"/) || html.match(/"uploadDate":"([^"]+)"/) || [])[1] || '';
    const views = +((html.match(/"viewCount":"(\d+)"/) || [])[1] || 0);
    return published ? { id, published, views } : { id, error: err || 'tanggal tidak terbaca' };
  } catch (e) { return { id, error: err || e.message }; }
}

async function channelMonth(handle, month, fresh, tab = '') {
  if (tab !== 'shorts') tab = tab === 'videos' ? 'videos' : '';
  if (!/^[\w.-]{2,60}$/.test(handle) || !/^\d{4}-\d{2}$/.test(month)) {
    return new Response(JSON.stringify({ ok: false, error: 'channel / bulan tidak valid' }), { status: 400, headers: HEADERS });
  }
  const cache = caches.default;
  const key = new Request(`https://yt-cache.local/chmonth/${handle.toLowerCase()}/${month}/${tab || 'auto'}`);
  if (!fresh) { const hit = await cache.match(key); if (hit) return new Response(hit.body, { headers: HEADERS }); }
  try {
    const [y, mo] = month.split('-').map(Number);
    // Batas bulan dalam WIB (UTC+7), dengan kelonggaran 1 hari di kedua sisi
    const mStart = Date.UTC(y, mo - 1, 1) - 7 * 36e5 - 864e5;
    const mEnd   = Date.UTC(y, mo, 1) - 7 * 36e5 + 864e5;
    const now = Date.now();
    let res = await fetch(`https://www.youtube.com/@${handle}/${tab || 'videos'}`, { headers: YT_HEADERS });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    let html = await res.text();
    let kind = tab || 'videos';
    if (tab === 'videos' && !channelItems(initialData(html)).items.some(v => !v.short)) {
      // Tab Video diminta tapi channel tak punya video panjang (YouTube menampilkan Shorts) → kosong
      const body = JSON.stringify({ ok: true, handle, month, kind: 'videos', scanned: 0, videos: [] });
      return new Response(body, { headers: HEADERS });
    }
    if (!tab && !channelItems(initialData(html)).items.some(v => !v.short)) {
      // Channel tanpa video panjang (mis. hanya Shorts) → pakai tab Shorts
      res = await fetch(`https://www.youtube.com/@${handle}/shorts`, { headers: YT_HEADERS });
      if (res.ok) { html = await res.text(); kind = 'shorts'; }
    }
    const channelId = (html.match(/"externalId":"(UC[\w-]{22})"/) || html.match(/"channelId":"(UC[\w-]{22})"/) || [])[1] || '';
    const apiKey = (html.match(/"INNERTUBE_API_KEY":"([^"]+)"/) || [])[1];
    const clientVersion = (html.match(/"INNERTUBE_CLIENT_VERSION":"([^"]+)"/) || [])[1] || '2.20241201.00.00';
    let { items, cont } = channelItems(initialData(html));
    const all = [...items];
    const oldestHi = () => { const r = relRange(all.at(-1)?.publishedText, now); return r ? r.hi : now; };
    // Lanjutkan halaman sampai video tertua di daftar lebih tua dari awal bulan (maks 12 halaman).
    // Shorts tidak punya tanggal di daftar → tiap 5 halaman tanggal Shorts terakhir dicek di halaman
    // tontonnya (maks 25 halaman ≈ 1.200 Shorts). Klien mencari batas bulan lewat ?details=.
    const isShorts = kind === 'shorts';
    const maxPages = isShorts ? 25 : 12;
    const watchDate = async id => { const m = await videoMeta(id); return m.published ? Date.parse(m.published) : 0; };
    let reachedStart = false;
    if (isShorts && all.length) { const t = await watchDate(all.at(-1).id); reachedStart = !!t && t < mStart; }
    for (let page = 0; cont && apiKey && !reachedStart && (isShorts || oldestHi() >= mStart) && page < maxPages; page++) {
      const r = await fetch(`https://www.youtube.com/youtubei/v1/browse?key=${apiKey}&prettyPrint=false`, {
        method: 'POST', headers: { ...YT_HEADERS, 'Content-Type': 'application/json' },
        body: JSON.stringify({ context: { client: { clientName: 'WEB', clientVersion, hl: 'id', gl: 'ID' } }, continuation: cont }),
      });
      if (!r.ok) break;
      const more = channelItems(await r.json());
      const seen = new Set(all.map(v => v.id));
      const add = more.items.filter(v => !seen.has(v.id));
      if (!add.length) break;
      all.push(...add);
      cont = more.cont;
      if (isShorts && (page + 1) % 5 === 0) { const t = await watchDate(all.at(-1).id); reachedStart = !!t && t < mStart; }
    }
    // RSS: 15 video terbaru dengan tanggal & tayangan pasti
    let rss = [];
    if (channelId) {
      const r2 = await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`, { headers: { 'User-Agent': UA } });
      if (r2.ok) rss = parseRssStats(await r2.text());
    }
    const rssById = new Map(rss.map(v => [v.id, v]));
    const videos = [];
    for (const v of all) {
      const ex = rssById.get(v.id);
      if (ex) {
        const t = Date.parse(ex.published);
        if (t >= mStart && t < mEnd) videos.push({ id: v.id, title: v.title || ex.title, viewsText: v.viewsText, views: ex.views || parseViews(v.viewsText), published: ex.published, exact: true });
        continue;
      }
      const rg = relRange(v.publishedText, now);
      if (!rg || (rg.hi >= mStart && rg.lo < mEnd)) {
        videos.push({ id: v.id, title: v.title, viewsText: v.viewsText, views: parseViews(v.viewsText), publishedText: v.publishedText, exact: false,
          ...(rg ? { pubLo: rg.lo, pubHi: rg.hi } : {}) });
      }
    }
    const body = JSON.stringify({ ok: true, handle, channelId, month, kind, scanned: all.length, fetchedAt: new Date().toISOString(),
      videos: videos.map(v => kind === 'shorts'
        ? { ...v, format: 'shorts', url: `https://www.youtube.com/shorts/${v.id}` }
        : { ...v, format: 'video',  url: `https://www.youtube.com/watch?v=${v.id}` }) });
    await cache.put(key, new Response(body, { headers: { ...HEADERS, 'Cache-Control': 'public, max-age=1800' } }));
    return new Response(body, { headers: HEADERS });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: e.message, videos: [] }), { status: 502, headers: HEADERS });
  }
}

/* Tanggal terbit & tayangan pasti dari halaman tonton (maks 15 video per panggilan — batas 50 subrequest Cloudflare) */
async function videoDetails(ids) {
  ids = [...new Set(ids.filter(id => /^[\w-]{11}$/.test(id)))].slice(0, 15);
  const cache = caches.default;
  const out = [];
  for (let i = 0; i < ids.length; i += 10) {
    const part = await Promise.all(ids.slice(i, i + 10).map(async id => {
      const key = new Request(`https://yt-cache.local/details/${id}`);
      const hit = await cache.match(key);
      if (hit) return hit.json();
      const d = await videoMeta(id);
      // Tanggal tetap; tayangan boleh sedikit basi → simpan 3 jam
      if (d.published) await cache.put(key, new Response(JSON.stringify(d), { headers: { ...HEADERS, 'Cache-Control': 'public, max-age=10800' } }));
      return d;
    }));
    out.push(...part);
  }
  return new Response(JSON.stringify({ ok: true, videos: out }), { headers: HEADERS });
}

/* Judul & channel satu video lewat oEmbed */
async function videoInfo(id) {
  if (!/^[\w-]{11}$/.test(id)) return new Response(JSON.stringify({ ok: false, error: 'id tidak valid' }), { status: 400, headers: HEADERS });
  const cache = caches.default;
  const key = new Request(`https://yt-cache.local/video/${id}`);
  const hit = await cache.match(key);
  if (hit) return new Response(hit.body, { headers: HEADERS });
  try {
    const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent('https://www.youtube.com/watch?v=' + id)}`,
      { headers: { 'User-Agent': UA } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const j = await res.json();
    const body = JSON.stringify({ ok: true, id, title: j.title || '', channel: j.author_name || '' });
    await cache.put(key, new Response(body, { headers: { ...HEADERS, 'Cache-Control': 'public, max-age=604800' } }));
    return new Response(body, { headers: HEADERS });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: e.message }), { status: 502, headers: HEADERS });
  }
}

export async function onRequestGet({ request }) {
  const u = new URL(request.url);
  const vid = (u.searchParams.get('video') || '').trim();
  if (vid) return videoInfo(vid);
  const pl = (u.searchParams.get('playlist') || '').trim();
  if (pl) return playlistInfo(pl, u.searchParams.has('fresh'));
  const ch = (u.searchParams.get('channel') || '').trim().replace(/^@/, '');
  if (ch) return channelMonth(ch, (u.searchParams.get('month') || '').trim(), u.searchParams.has('fresh'), (u.searchParams.get('tab') || '').trim());
  const det = (u.searchParams.get('details') || '').trim();
  if (det) return videoDetails(det.split(','));
  const handle = (u.searchParams.get('handle') || 'PenjagaHarapan').replace(/[^\w.-]/g, '').slice(0, 60);
  const cache = caches.default;
  const key = new Request(`https://yt-cache.local/${handle.toLowerCase()}`);
  if (!u.searchParams.has('fresh')) {
    const hit = await cache.match(key);
    if (hit) return new Response(hit.body, { headers: HEADERS });
  }
  try {
    let channelId = '', page = [];
    try {
      const res = await fetch(`https://www.youtube.com/@${handle}/videos`, { headers: YT_HEADERS });
      if (res.ok) {
        const html = await res.text();
        channelId = (html.match(/"externalId":"(UC[\w-]{22})"/) || html.match(/channel_id=(UC[\w-]{22})/) ||
                     html.match(/"channelId":"(UC[\w-]{22})"/) || [])[1] || '';
        page = pageVideos(initialData(html));
      }
    } catch (_) { /* lanjut ke RSS bila channelId sudah ada */ }
    if (!channelId) throw new Error('channel tidak ditemukan');

    let rss = [];
    const r2 = await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`, { headers: { 'User-Agent': UA } });
    if (r2.ok) rss = parseRss(await r2.text());

    // Gabung: RSS (punya tanggal & deskripsi) diutamakan, sisanya dari halaman
    const byId = new Map(rss.map(v => [v.id, v]));
    page.forEach(v => {
      const r = byId.get(v.id);
      if (r) { if (!r.description && v.description) r.description = v.description; }
      else byId.set(v.id, v);
    });
    const body = JSON.stringify({ ok: true, handle, channelId, fetchedAt: new Date().toISOString(), videos: [...byId.values()] });
    const resp = new Response(body, { headers: { ...HEADERS, 'Cache-Control': 'public, max-age=1800' } });
    await cache.put(key, resp.clone());
    return new Response(body, { headers: HEADERS });
  } catch (e) {
    return new Response(JSON.stringify({ ok: false, error: e.message, videos: [] }), { status: 502, headers: HEADERS });
  }
}
