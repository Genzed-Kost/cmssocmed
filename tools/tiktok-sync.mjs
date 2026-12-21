// Dijalankan GitHub Actions (.github/workflows/tiktok-sync.yml): minta server CMS mencatat angka TikTok semua akun terhubung.
const base = process.env.CMS_URL, key = process.env.TIKTOK_CRON_KEY;
if (!key) { console.log('Secret TIKTOK_CRON_KEY belum dipasang di GitHub — dilewati.'); process.exit(0); }
const api = async (path, body) => {
  const r = await fetch(`${base}/api/tiktok${path}`, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body),
    headers: { Authorization: `Bearer ${key}`, ...(body ? { 'Content-Type': 'application/json' } : {}) } });
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) throw new Error(j.error || `HTTP ${r.status}`);
  return j;
};
const st = await api('/status');
if (!st.configured) { console.log('API TikTok belum aktif di Cloudflare — dilewati.'); process.exit(0); }
let bad = 0;
for (const acct of Object.keys(st.accounts)) {
  try {
    let cursor = 0, n = 0, waits = 0;
    for (let i = 0; i < 150; i++) {
      const j = await api('/sync', { acct, cursor });
      n += j.videos; cursor = j.cursor;
      if (j.warn) console.log(`${acct}: followers dibatasi TikTok (${j.warn})`);
      if (!j.more) break;
      if (j.limited) {   // dibatasi TikTok → tunggu semenit, lanjut dari posisi terakhir
        waits = j.videos ? 1 : waits + 1;   // menyerah hanya bila 3 kali menunggu tanpa kemajuan
        if (waits > 3) throw new Error(`masih dibatasi TikTok setelah ${n} video (${j.limited})`);
        await new Promise(r => setTimeout(r, 65e3));
      }
    }
    console.log(`${acct}: ${n} video`);
  } catch (e) { bad++; console.error(`${acct}: ${e.message}`); }
}
process.exit(bad ? 1 : 0);
