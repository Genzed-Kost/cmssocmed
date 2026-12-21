# Setup API TikTok — halaman Statistik

Memakai API resmi TikTok (Login Kit + Display API). Token disimpan terenkripsi di database
Cloudflare (D1), tidak pernah ke browser atau repo.

## 1. Buat aplikasi TikTok

1. Buka <https://developers.tiktok.com/> → login → **Manage apps** → **Connect an app**.
2. Di halaman app, buat **Sandbox** (bisa dites tanpa menunggu review TikTok).
3. Tambahkan produk **Login Kit** (platform Web). **Redirect URI** harus persis:
   ```
   https://cmssocmed.pages.dev/api/tiktok/callback
   ```
4. Pastikan scope ini aktif: `user.info.basic`, `user.info.profile`, `user.info.stats`, `video.list`.
5. **Sandbox settings → Target users → Add account**: login dengan tiap akun TikTok yang dipakai CMS
   (maksimal 10). Bisa perlu sampai satu jam sebelum akun muncul.
6. Salin **Client key** dan **Client secret** milik Sandbox itu.

Dokumentasi TikTok tidak menyebut tegas apakah semua scope di atas jalan di Sandbox. Bila TikTok
menolak, ajukan app untuk review (Production), lalu ganti kedua kunci di langkah 2.

## 2. Pasang di Cloudflare

**Workers & Pages** → project CMS → **Settings → Variables and Secrets** → **Add** → tipe **Secret**:

| Nama | Isi |
|---|---|
| `TIKTOK_CLIENT_KEY` | Client key |
| `TIKTOK_CLIENT_SECRET` | Client secret |
| `TIKTOK_CRON_KEY` | teks acak buatan sendiri, minimal 16 karakter (disarankan 40+) |

Lalu **redeploy** (Deployments → ⋯ → Retry deployment).

## 3. Pasang di GitHub

Repo → **Settings → Secrets and variables → Actions → New repository secret**:
`TIKTOK_CRON_KEY`, isinya **sama persis** dengan yang di Cloudflare. Ini menjalankan pencatatan tiap 3 jam.

## 4. Hubungkan akun

CMS → **Statistik** → pilih akun → **TikTok** → **Hubungkan TikTok** → setujui semua izin →
**Perbarui data**. Akun yang login harus sama dengan link TikTok di API Setup.

## Yang terisi

| Otomatis | Tetap manual (tidak ada di API ini) |
|---|---|
| Jml Video, Views, Likes, Comments, Shares, Followers, Followers Gained | Profile Views, Total / New / Returning Viewers |

- TikTok hanya memberi angka kumulatif. Views & interaksi mingguan = kenaikan sejak akun terhubung,
  jadi baru terisi mulai **minggu penuh pertama**; minggu sebelumnya tetap diisi manual.
- Hanya video publik yang terhitung. Angkanya bisa sedikit berbeda dari TikTok Studio.
- Angka yang diketik atau diimpor Admin tidak ditimpa.
- Bila sinkronisasi berhenti melewati pergantian minggu, views minggu itu dibiarkan kosong.
- Izin perlu diperbarui (tombol **Hubungkan ulang**) bila TikTok menolak token.
- Jangan ganti `DB_SECRET`: token TikTok jadi tidak terbaca dan semua akun harus dihubungkan ulang.
