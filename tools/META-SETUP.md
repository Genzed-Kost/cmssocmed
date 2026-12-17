# Setup Meta API — Top 3 otomatis Instagram & Facebook

Tombol **⚡ Isi otomatis dari Instagram / Facebook** (Statistik → Top 3) memanggil
`/api/db/meta`. Server memakai satu token Meta yang disimpan sebagai secret di Cloudflare
(`META_TOKEN`), tidak pernah dikirim ke browser atau ke repo.

## Syarat akun

- Setiap akun Instagram harus berjenis **Bisnis** atau **Kreator** dan **terhubung ke Page Facebook**
  (Instagram → Pengaturan → Jenis akun dan alat / Meta Business Suite → Pengaturan → Akun Instagram).
- Orang yang membuat token harus punya akses (Admin/Editor) ke semua Page tersebut, atau Page
  itu sudah dimasukkan ke Business Manager yang sama.
- Link platform tiap akun di **API Setup** harus terisi (mis. `https://www.instagram.com/penjaga_harapan/`,
  `https://www.facebook.com/officialpenjagaharapan/`). Server mencocokkan akun lewat link ini.

## Membuat token (disarankan: System User, tidak kedaluwarsa)

1. Buka <https://developers.facebook.com/apps> → **Create App** → tipe **Business**
   (hubungkan ke Business Manager perusahaan).
2. Di app, tambahkan produk **Instagram** (API setup with Facebook login) bila diminta.
3. Buka **Business Settings** (<https://business.facebook.com/settings>) → **Users → System users** →
   **Add** (role Admin).
4. Pada system user itu: **Assign assets** → pilih semua Page (dan akun Instagram) yang dipakai CMS,
   beri akses **View performance / Full control**.
5. **Generate new token** → pilih app tadi → masa berlaku **Never** → centang izin:
   - `pages_show_list`
   - `pages_read_engagement`
   - `read_insights`
   - `instagram_basic`
   - `instagram_manage_insights`
   - `business_management`
6. Salin token.

> Alternatif cepat untuk uji coba: **Graph API Explorer** → pilih app → *Get User Access Token*
> dengan izin di atas. Token ini kedaluwarsa ±1–2 jam (atau 60 hari bila ditukar menjadi
> long-lived), jadi hanya untuk tes.

## Memasang di Cloudflare

Cloudflare Dashboard → **Workers & Pages** → project CMS → **Settings → Variables and Secrets** →
**Add** → tipe **Secret**:

| Nama | Isi |
|---|---|
| `META_TOKEN` | token dari langkah di atas |
| `META_GRAPH_VERSION` | (opsional) default `v23.0` |

Lalu **redeploy** (Deployments → ⋯ → Retry deployment) agar secret terbaca.
Cek: buka `/api/db/status` → harus ada `"meta": true`.

## Cara kerja & batasan

- Konten diambil per bulan (batas bulan WIB), diurutkan menurut **tayangan** (`views` untuk
  Instagram; `post_media_view` → `post_impressions` → `post_video_views` untuk Facebook, plus
  `blue_reels_play_count` untuk Reels Facebook). Bila Meta tidak memberi angka tayangan, konten
  diurutkan menurut interaksi (like + komentar + share) dan diberi tanda "interaksi".
- "Perlu Perhatian" tidak memasukkan konten berumur < 3 hari (sama seperti YouTube).
- Hasil hanya mengisi form — Admin tetap memeriksa lalu klik **Simpan Top Content**.
- Hanya role Admin/Administrator yang bisa memanggil endpoint ini.
- TikTok & X belum didukung (API resmi butuh persetujuan / berbayar) — isi manual.
