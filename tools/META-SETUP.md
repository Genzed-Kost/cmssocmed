# Setup Meta API — Top 3 otomatis Instagram & Facebook

Tombol **⚡ Isi otomatis dari Instagram / Facebook** (Statistik → Top 3) memanggil
`/api/db/meta`. Server memakai token Meta yang disimpan sebagai secret di Cloudflare
(`META_TOKEN`), tidak pernah dikirim ke browser atau ke repo.

App Meta yang dipakai: **API CMSSOCMED** (App ID `2141959133911672`, tipe Business,
mode Development, produk Instagram → *API setup with Facebook login*). Jangan dihapus.

## Syarat akun

- Akun Instagram harus berjenis **Bisnis** atau **Kreator** dan **terhubung ke Page Facebook**.
- Akun Facebook pembuat token harus admin (akses penuh) di Page tersebut, dan admin di app.
- Link platform tiap akun di **API Setup** CMS harus terisi (mis. `https://www.instagram.com/penjaga_harapan/`).
  Server mencocokkan akun lewat link ini.

## Cara C — token Page (dipakai sekarang, tanpa Business portfolio)

Satu token per Page. Token Page yang dibuat dari token user *long-lived* **tidak kedaluwarsa**
(berhenti berlaku hanya bila password Facebook diganti atau pembuatnya dicopot dari admin Page).

1. **Token user** — buka <https://developers.facebook.com/tools/explorer/>
   - *Meta App*: **API CMSSOCMED**
   - *User or Page*: **Get User Access Token**
   - *Permissions*: `pages_show_list`, `pages_read_engagement`, `read_insights`,
     `instagram_basic`, `instagram_manage_insights`
   - Klik **Generate Access Token** → di jendela login pilih **semua Page & akun Instagram** yang dipakai CMS.
2. **Jadikan long-lived** — salin token → buka <https://developers.facebook.com/tools/debug/accesstoken/>
   → tempel → **Debug** → di bawah klik **Extend Access Token** → salin token baru (berlaku ±60 hari).
3. **Ambil token Page** — kembali ke Graph API Explorer, tempel token long-lived di kolom *Access Token*,
   jalankan:
   ```
   me/accounts?fields=name,username,instagram_business_account{username},access_token
   ```
   Setiap Page punya `access_token` sendiri. Salin semuanya.
4. **Cek** (opsional) — tempel salah satu token Page di Access Token Debugger: *Expires* harus **Never**.

## Memasang di Cloudflare

Cloudflare Dashboard → **Workers & Pages** → project CMS → **Settings → Variables and Secrets** →
**Add** → tipe **Secret**:

| Nama | Isi |
|---|---|
| `META_TOKEN` | semua token Page, **dipisah koma** (`tokenPH,token33,tokenJA`) |
| `META_GRAPH_VERSION` | (opsional) default `v23.0` |

Lalu **redeploy** (Deployments → ⋯ → Retry deployment). Cek: `/api/db/status` harus berisi `"meta": true`.

Menambah akun baru nanti: buat token Page akun itu (langkah 1–3), tambahkan ke `META_TOKEN`
dengan koma, redeploy.

## Alternatif — System User (bila Business portfolio bisa dipakai)

Business Settings → Accounts → Apps → *Connect an app ID* → Users → System users → Add (Admin) →
Assign assets (semua Page & Instagram) → Generate token (masa berlaku **Never**, izin di atas +
`business_management`). Satu token ini menggantikan semua token Page di `META_TOKEN`.
Saat ini tidak bisa karena akun pembuat sedang dibatasi Meta (iklan politik).

## Statistik mingguan (tombol "Perbarui data")

`/api/db/meta/weeks` mengisi 8 minggu terakhir (Senin–Minggu) Instagram / Facebook. Angka manual tidak ditimpa.

- Instagram: batas minggu WIB. Followers akhir minggu hanya tersedia untuk minggu berjalan.
- Facebook: butuh izin `read_insights`; hari mengikuti batas hari Meta, bukan WIB. Comments & Shares
  tingkat Page tidak disediakan Meta; Total Eng. memakai `page_post_engagements` (bisa termasuk klik).
- `me/accounts` kosong saat membuat token = Page belum dicentang. Hapus app di Facebook → Integrasi Bisnis,
  lalu Generate ulang dan centang semua Page. Seluruh hasil JSON boleh ditempel ke `META_TOKEN`.

## Cara kerja & batasan

- Konten diambil per bulan (batas bulan WIB), diurutkan menurut **tayangan** (`views` untuk
  Instagram; `post_media_view` → `post_impressions` → `post_video_views` untuk Facebook, plus
  `blue_reels_play_count` untuk Reels Facebook). Bila Meta tidak memberi angka tayangan, konten
  diurutkan menurut interaksi (like + komentar + share) dan diberi tanda "interaksi".
- "Perlu Perhatian" tidak memasukkan konten berumur < 3 hari (sama seperti YouTube).
- Hasil hanya mengisi form — Admin tetap memeriksa lalu klik **Simpan Top Content**.
- Hanya role Admin/Administrator yang bisa memanggil endpoint ini.
- Token yang tidak valid dilewati; pesan error menyebut berapa token yang perlu dibuat ulang.
- TikTok memakai API sendiri, lihat `tools/TIKTOK-SETUP.md`. X belum didukung (API berbayar) — isi manual.
