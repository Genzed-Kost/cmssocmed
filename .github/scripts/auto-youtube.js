/**
 * auto-youtube.js — Tautkan link YouTube ke Stock Contents secara otomatis.
 * Dijalankan GitHub Actions (lihat .github/workflows/auto-youtube.yml), jadi link
 * terisi walaupun tidak ada yang membuka halaman Stock Contents.
 *
 * Alur:
 * 1. Baca data/stockContents.json
 * 2. Konten yang tanggal tayangnya sudah tiba (≤ hari ini WIB), belum punya link,
 *    dan tidak dikosongkan manual (ytSkip) → dicocokkan dengan video terbaru
 *    channel Penjaga Harapan & Jaga Asa (halaman /videos + RSS, tanpa API key)
 * 3. Aturan cocok SAMA dengan scYtMatch() di public/js/app.js
 *    (kata judul + nama program, tanggal terbit dekat tanggal tayang)
 * 4. Link yang diisi manual tapi belum ada judul/channel → dilengkapi lewat oEmbed
 * 5. Simpan kembali + catat di data/activity.json (commit dilakukan oleh workflow)
 *
 * Jalankan lokal tanpa menyimpan: node .github/scripts/auto-youtube.js --dry-run
 */
const fs   = require('fs');
const path = require('path');

const ROOT     = path.join(__dirname, '..', '..');
const SC_FILE  = path.join(ROOT, 'data', 'stockContents.json');
const ACT_FILE = path.join(ROOT, 'data', 'activity.json');
const DRY      = process.argv.includes('--dry-run');

/* ── Sama dengan SC_YT_CHANNELS / SC_YT_STOP di app.js ───────────────── */
const SC_YT_CHANNELS = [
  { handle: 'PenjagaHarapan', name: 'Penjaga Harapan' },
  { handle: 'JagaAsaPodcast', name: 'Jaga Asa' },
];
const SC_YT_STOP = new Set(('dan yang di ke dari untuk dengan ini itu atau pada dalam akan juga kita kami saya anda kamu ' +
  'para sang si nya lah pun the and of to in on for with a an is are podcast eps episode full part video official ' +
  'penjaga harapan live shorts short ft feat bersama bareng tentang').split(' '));

/* Tanggal WIB "YYYY-MM-DD" (runner GitHub memakai UTC) */
function ymdWib(d) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Jakarta', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}
function parseYmd(ymd) {
  const [y, m, d] = String(ymd || '').split('-').map(Number);
  return y && m && d ? Date.UTC(y, m - 1, d) : null;
}
function diffDays(a, b) { const da = parseYmd(a), db = parseYmd(b); return da != null && db != null ? Math.round((db - da) / 864e5) : 0; }

function tokens(str) {
  return (str || '').toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ').split(' ').filter(w => w.length >= 3 && !SC_YT_STOP.has(w));
}
/* Singkatan dalam kurung yang hanya menyingkat kata sebelumnya dibuang: "Bank Tabungan Ikan (BTI)" → "Bank Tabungan Ikan" */
function dropAcronym(title) {
  return String(title || '').replace(/\(([A-Za-z]{2,6})\)/g, (m, ab, at, s) => {
    const words = s.slice(0, at).trim().split(/\s+/).slice(-ab.length);
    return words.length === ab.length && words.map(w => w[0] || '').join('').toLowerCase() === ab.toLowerCase() ? '' : m;
  });
}
/* Panjang rangkaian kata berurutan terpanjang yang sama antara dua daftar kata */
function run(a, b) {
  let best = 0;
  for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) {
    let k = 0; while (a[i + k] && a[i + k] === b[j + k]) k++;
    if (k > best) best = k;
  }
  return best;
}
function score(it, v) {
  const titleToks = tokens(dropAcronym(it.title));
  const want = [...new Set(titleToks)];
  if (!want.length) return 0;
  const have = new Set(tokens(`${v.title} ${v.description || ''}`));
  const vTitle = tokens(v.title), titleHave = new Set(vTitle);
  let hit = 0, inTitle = 0;
  want.forEach(w => { if (have.has(w)) hit++; if (titleHave.has(w)) inTitle++; });
  let s = hit / want.length;
  if (inTitle === want.length) s += 0.15;
  if (run(titleToks, vTitle) >= 3) s += 0.2;   // ≥3 kata berurutan sama di judul video
  if (tokens(it.category).some(w => have.has(w))) s += 0.1;
  return s;
}
function ytId(url) {
  return ((url || '').match(/[?&]v=([\w-]{11})|youtu\.be\/([\w-]{11})|(?:shorts|live|embed)\/([\w-]{11})/) || []).slice(1).find(Boolean) || '';
}
function match(items, all, videos) {
  const used = new Set(all.filter(it => it.ytUrl).map(it => ytId(it.ytUrl)).filter(Boolean));
  const pairs = [];
  items.forEach(it => videos.forEach(v => {
    if (used.has(v.id)) return;
    let s = score(it, v);
    if (v.published) {
      const diff = diffDays(it.airDate, ymdWib(new Date(v.published)));
      if (diff < -3 || diff > 10) return;
      if (diff === 0) s += 0.1;
    } else if (v.publishedApprox) {
      const diff = diffDays(it.airDate, ymdWib(new Date(v.publishedApprox)));
      if (diff < -10 || diff > 20 || s < 0.7) return;
    } else if (s < 0.85) return;
    if (s >= 0.6) pairs.push({ it, v, s });
  }));
  pairs.sort((a, b) => b.s - a.s);
  const done = new Set(), out = [];
  pairs.forEach(p => {
    if (done.has(p.it.id) || used.has(p.v.id)) return;
    done.add(p.it.id); used.add(p.v.id); out.push(p);
  });
  return out;
}

/* ── Ambil video channel (port dari public/functions/api/youtube.js) ── */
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
    return id && { id, title: tag(e, 'title'), description: tag(e, 'media:description'),
      published: tag(e, 'published'), url: `https://www.youtube.com/watch?v=${id}` };
  }).filter(Boolean);
}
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
const UNIT_MS = { detik: 1e3, second: 1e3, menit: 6e4, minute: 6e4, jam: 36e5, hour: 36e5, hari: 864e5, day: 864e5,
  minggu: 6048e5, week: 6048e5, bulan: 2592e6, month: 2592e6, tahun: 31536e6, year: 31536e6 };
function approxDate(t) {
  const m = (t || '').toLowerCase().match(/(\d+)\s*(detik|second|menit|minute|jam|hour|hari|day|minggu|week|bulan|month|tahun|year)/);
  return m ? new Date(Date.now() - +m[1] * UNIT_MS[m[2]]).toISOString() : '';
}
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
async function channelVideos(handle) {
  let channelId = '', page = [];
  const res = await fetch(`https://www.youtube.com/@${handle}/videos`, { headers: YT_HEADERS });
  if (res.ok) {
    const html = await res.text();
    channelId = (html.match(/"externalId":"(UC[\w-]{22})"/) || html.match(/channel_id=(UC[\w-]{22})/) ||
                 html.match(/"channelId":"(UC[\w-]{22})"/) || [])[1] || '';
    page = pageVideos(initialData(html));
  }
  if (!channelId) throw new Error(`channel @${handle} tidak ditemukan (HTTP ${res.status})`);
  let rss = [];
  const r2 = await fetch(`https://www.youtube.com/feeds/videos.xml?channel_id=${channelId}`, { headers: { 'User-Agent': UA } });
  if (r2.ok) rss = parseRss(await r2.text());
  const byId = new Map(rss.map(v => [v.id, v]));
  page.forEach(v => {
    const r = byId.get(v.id);
    if (r) { if (!r.description && v.description) r.description = v.description; }
    else byId.set(v.id, v);
  });
  return [...byId.values()];
}
async function videoInfo(id) {
  const res = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent('https://www.youtube.com/watch?v=' + id)}`,
    { headers: { 'User-Agent': UA } });
  if (!res.ok) return null;
  const j = await res.json();
  return { title: j.title || '', channel: j.author_name || '' };
}

/* ── Main ─────────────────────────────────────────────────────────────── */
(async () => {
  const items = JSON.parse(fs.readFileSync(SC_FILE, 'utf8'));
  if (!Array.isArray(items)) throw new Error('stockContents.json bukan array');
  const today = ymdWib(new Date());
  const linked = [];
  let titled = 0;

  // 1. Tautkan link otomatis
  const due = items.filter(it => it.airDate && it.airDate <= today && !it.ytUrl && !it.ytSkip && it.title);
  console.log(`Hari ini (WIB) ${today} — ${due.length} konten menunggu link YouTube`);
  if (due.length) {
    const lists = await Promise.all(SC_YT_CHANNELS.map(ch => channelVideos(ch.handle)
      .then(vs => { console.log(`  @${ch.handle}: ${vs.length} video`); return vs.map(v => ({ ...v, channel: ch.name })); })
      .catch(e => { console.warn(`  @${ch.handle}: gagal — ${e.message}`); return []; })));
    const videos = lists.flat();
    match(due, items, videos).forEach(({ it, v, s }) => {
      Object.assign(it, { ytUrl: v.url, ytTitle: v.title || '', ytChannel: v.channel || '', ytAuto: true });
      linked.push(it);
      console.log(`  ✔ "${it.title}" (${it.airDate}) → ${v.url}  [skor ${s.toFixed(2)}]`);
    });
    due.filter(it => !it.ytUrl).forEach(it => console.log(`  · belum ketemu: "${it.title}" (${it.airDate})`));
  }

  // 2. Lengkapi judul & channel untuk link yang diisi manual
  const norm = x => (x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  for (const it of items.filter(x => x.ytUrl && (!x.ytTitle || !x.ytChannel) && ytId(x.ytUrl))) {
    const j = await videoInfo(ytId(it.ytUrl)).catch(() => null);
    if (!j?.title) continue;
    const ch = SC_YT_CHANNELS.find(c => norm(j.channel).startsWith(norm(c.name)) || norm(j.channel) === norm(c.handle));
    if (!it.ytTitle) it.ytTitle = j.title;
    if (!it.ytChannel) it.ytChannel = ch?.name || j.channel || '';
    titled++;
  }

  if (!linked.length && !titled) { console.log('Tidak ada perubahan.'); return; }
  if (DRY) { console.log(`[dry-run] ${linked.length} link baru, ${titled} judul dilengkapi — tidak disimpan.`); return; }

  fs.writeFileSync(SC_FILE, JSON.stringify(items, null, 2));   // format sama dengan github-db.js
  if (linked.length) {
    try {
      let act = JSON.parse(fs.readFileSync(ACT_FILE, 'utf8'));
      if (!Array.isArray(act)) act = [];
      act.unshift({ id: Date.now().toString(36) + Math.random().toString(36).slice(2, 7), user: 'Bot YouTube', role: 'Sistem',
        action: 'Tautkan link YouTube otomatis', target: linked.map(it => `"${it.title}"`).join(', '), timestamp: new Date().toISOString() });
      fs.writeFileSync(ACT_FILE, JSON.stringify(act.slice(0, 500), null, 2));
    } catch (e) { console.warn('activity.json tidak diperbarui:', e.message); }
  }
  console.log(`Disimpan: ${linked.length} link baru, ${titled} judul dilengkapi.`);
})().catch(e => { console.error(e); process.exit(1); });
