# Setup YouTube Analytics — statistik mingguan & retensi otomatis

Tombol **Hubungkan YouTube / Perbarui data** (Statistik → YouTube) memakai `/api/ytstat`. Izin yang diminta
hanya **baca**. Token Google disimpan terenkripsi di database Cloudflare, tidak pernah di repo.

## Tanpa Google Console: tombol Refresh

Panduan di bawah **opsional**. Tanpa kunci Google, Admin cukup klik **Statistik → YouTube → Refresh**: video baru
(tanpa Shorts), judul, durasi, tanggal, dan views diambil dari halaman publik YouTube dan disimpan di `data/ytManual.json`.
Persentase dan kurva retensi serta statistik mingguan tidak tersedia untuk publik, jadi tidak ikut. Langkah berikut hanya
diperlukan bila data itu ingin terisi otomatis.

## 1. Buat project & aktifkan API

1. Buka <https://console.cloud.google.com/projectcreate> → nama `CMS Penjaga Harapan` → **Create**, lalu pilih project itu.
2. Aktifkan dua API (klik **Enable** di masing-masing):
   - <https://console.cloud.google.com/apis/library/youtubeanalytics.googleapis.com>
   - <https://console.cloud.google.com/apis/library/youtube.googleapis.com>

## 2. Layar izin (Google Auth Platform)

1. Buka <https://console.cloud.google.com/auth/overview> → **Get started**.
2. App name `CMS Penjaga Harapan`, isi email support, Audience **External**, isi email kontak → **Create**.
3. **Branding**: home page `https://cmssocmed.pages.dev`, privacy `https://cmssocmed.pages.dev/privacy`,
   terms `https://cmssocmed.pages.dev/terms`.
4. **Audience** → **Publish app** sampai statusnya **In production**.
   Jangan dibiarkan *Testing*: di status itu izin mati setiap 7 hari.

## 3. Buat kunci

1. <https://console.cloud.google.com/auth/clients> → **Create client** → **Web application**.
2. **Authorized redirect URIs** → Add URI, harus persis:
   ```
   https://cmssocmed.pages.dev/api/ytstat/callback
   ```
3. **Create** → salin *Client ID* dan *Client secret*.

## 4. Pasang di Cloudflare

**Workers & Pages → cmssocmed → Settings → Variables and Secrets → Add** (tipe **Secret**):

| Nama | Isi |
|---|---|
| `YT_CLIENT_ID` | Client ID |
| `YT_CLIENT_SECRET` | Client secret |

Lalu deploy ulang.

## 5. Hubungkan channel

1. CMS → **Statistik → YouTube → Hubungkan YouTube**.
2. Login dengan akun Google **pemilik channel** (atau pengelola Brand Account-nya), lalu pilih channel yang sesuai.
   Akses yang hanya diberikan lewat *Izin* di YouTube Studio kemungkinan tidak cukup.
3. Muncul "Google hasn't verified this app" → **Advanced → Go to CMS Penjaga Harapan**. Ini wajar untuk aplikasi internal.
4. Centang **kedua** izin → **Continue** → klik **Perbarui data**. Ulangi untuk channel lain.

## Cara kerja & batasan

- Retensi diperbarui tiap hari oleh `.github/workflows/yt-retention.yml` (memakai secret `TIKTOK_CRON_KEY` yang sudah ada).
  Daftar video diambil dari playlist bawaan "Video" (`UULF…`), jadi Shorts dan live tidak ikut.
- Video baru muncul di grafik setelah YouTube punya datanya, biasanya beberapa hari.
- Statistik mingguan (8 minggu) hanya diisi saat **Perbarui data** diklik. Angka manual tidak ditimpa. Hari mengikuti
  zona waktu Pasifik seperti laporan YouTube. Minggu lalu yang datanya belum lengkap ditunda.
- Subscribers dihitung dari angka minggu sebelumnya + kenaikan bersih, karena API membulatkan jumlah subscriber. Minggu berjalan disesuaikan ke jumlah yang tampil di channel saat ini (mis. 151 ribu).
- Tetap manual: Unique Viewers, Thumbnail Impressions, Ad Impressions, Peak Views.
- Kategori playlist video baru (Podcast / Liputan) tetap diisi tiap Senin oleh `yt-playlists.yml`.
