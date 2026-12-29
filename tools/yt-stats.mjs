// Dijalankan GitHub Actions (.github/workflows/yt-retention.yml): minta server CMS memperbarui retensi semua channel YouTube terhubung.
const base = process.env.CMS_URL, key = process.env.TIKTOK_CRON_KEY;
if (!key) { console.log('Secret TIKTOK_CRON_KEY belum dipasang di GitHub — dilewati.'); process.exit(0); }
const api = async (path, body) => {
  const r = await fetch(`${base}/api/ytstat${path}`, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
    headers: { Authorization: `Bearer ${key}`, ...(body ? { 'Content-Type': 'application/json' } : {}) } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
};
const st = await api('/status');
if (!st.configured) { console.log('YouTube Analytics belum aktif di Cloudflare — dilewati.'); process.exit(0); }
let bad = 0;
for (const acct of Object.keys(st.accounts)) {
  try {
    let j = { more: true, run: 0 };
    for (let i = 0; i < 100 && j.more; i++) j = await api('/ret-sync', { acct, run: j.run });
    if (j.more) throw new Error(`belum selesai: ${j.done}/${j.total}`);
    console.log(`${acct}: ${j.total} video`);
  } catch (e) { bad++; console.error(`${acct}: ${e.message}`); }
}
process.exit(bad ? 1 : 0);
