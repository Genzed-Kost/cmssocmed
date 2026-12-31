/* ================================================================
   Info versi & pembaruan — terbaru di atas. Perbarui setiap rilis.
   - items      : pembaruan yang dirasakan SEMUA user → tampil di halaman login
   - adminItems : pembaruan khusus Admin → muncul sebagai pop up saat Admin
                  masuk (maksimal sekali sehari)
   ================================================================ */
window.APP_INFO = {
  name: 'Penjaga Harapan CMS',
  tagline: 'Platform manajemen konten tim',
  version: '2.8.9',
  changelog: [
    {
      version: '2.8.9', date: '2026-12-31',
      items: [
        '▶️ YouTube: jumlah video dari API kini dikunci ke jumlah video publik channel, sehingga totalnya sama dengan YouTube',
      ],
    },
    {
      version: '2.8.8', date: '2026-12-31',
      items: [
        '▶️ YouTube: jumlah video per minggu dihitung dari tanggal terbit tiap video, sehingga video terjadwal masuk ke minggu yang benar',
      ],
    },
    {
      version: '2.8.7', date: '2026-12-30',
      items: [
        '▶️ YouTube: jumlah video hanya menghitung Video, Shorts, dan Live yang sudah publik — Postingan Komunitas dan video terjadwal tidak ikut',
        '📝 YouTube: kolom baru "Jml Postingan" di tabel data untuk mencatat Postingan Komunitas secara terpisah',
      ],
    },
    {
      version: '2.8.6', date: '2026-12-30',
      items: [
        '🎬 TikTok: jumlah video bulanan yang sudah diisi tidak lagi diturunkan saat "Perbarui data" diklik',
      ],
    },
    {
      version: '2.8.5', date: '2026-12-30',
      items: [
        '🎬 TikTok: jumlah video per bulan kini dihitung dari daftar video TikTok setelah "Perbarui data" diklik',
        '📅 Statistik: bila periode yang dipilih belum ada datanya, ringkasan kini memberi keterangan',
      ],
    },
    {
      version: '2.8.4', date: '2026-12-30',
      items: [
        '👥 Subscribers & followers bulan berjalan kini mengikuti jumlah terbaru setelah "Perbarui data" diklik',
      ],
    },
    {
      version: '2.8.3', date: '2026-12-29',
      items: [
        '📊 Statistik bulan berjalan: views, watch hours, dan interaksi kini mengikuti data mingguan bila sudah melebihi angka yang diisi manual',
      ],
    },
    {
      version: '2.8.2', date: '2026-12-29',
      items: [
        '🏆 Retention YouTube: grafik dan Top 5 kini ikut memuat video terbaru, walau statistik minggu itu belum lengkap',
      ],
    },
    {
      version: '2.8.1', date: '2026-12-29',
      items: [
        '📊 Statistik YouTube → Retention: video baru kini tampil di bawah grafik walau angka retensinya belum ada',
      ],
      adminItems: [
        '🔄 Statistik → YouTube: tombol Refresh mengambil video baru dan views terbaru langsung dari YouTube, tanpa Google Console. Video baru yang belum punya angka retensi ditampilkan di bawah grafik Retention',
      ],
    },
    {
      version: '2.8.0', date: '2026-12-29',
      items: [
        '▶️ Statistik YouTube: retensi video baru bisa masuk otomatis tiap hari setelah channel dihubungkan Admin',
      ],
      adminItems: [
        '▶️ Statistik → YouTube: tombol Hubungkan YouTube & Perbarui data mengisi statistik 8 minggu terakhir dan retensi semua video (tanpa Shorts). Angka manual tidak ditimpa',
      ],
    },
    {
      version: '2.7.1', date: '2026-12-29',
      items: [
        '🧮 Statistik: Total Engagement bulanan kini menjumlah semua minggu, termasuk minggu yang hanya punya angka total',
        '🏆 Top 3 TikTok: isi otomatis membedakan foto dan video',
      ],
    },
    {
      version: '2.7.0', date: '2026-12-29',
      items: [
        '📊 Statistik Instagram & Facebook: data mingguan bisa diambil langsung dari Meta oleh Admin',
      ],
      adminItems: [
        '📊 Statistik → Instagram / Facebook: tombol Perbarui data mengisi 8 minggu terakhir. Angka yang diisi manual tidak ditimpa, dan ditampilkan pembandingnya dengan angka Meta',
      ],
    },
    {
      version: '2.6.9', date: '2026-12-29',
      items: [
        '🖼️ Statistik: kartu Top 3 semua platform kini seragam seperti YouTube — gambar mendatar, judul dan jumlah tayangan di bawahnya',
      ],
    },
    {
      version: '2.6.8', date: '2026-12-29',
      items: [
        '🖼️ Statistik: Top 3 TikTok kini menampilkan gambar sampul video (untuk akun yang sudah terhubung ke TikTok)',
      ],
    },
    {
      version: '2.6.7', date: '2026-12-21',
      items: [
        '🎵 Statistik TikTok: data mingguan bisa diambil langsung dari API resmi TikTok setelah Admin menghubungkan akunnya',
      ],
      adminItems: [
        '🎵 Statistik → TikTok: tombol Hubungkan TikTok & Perbarui data. Views dan interaksi terisi mulai minggu penuh pertama setelah akun terhubung; angka yang diisi manual tidak ditimpa',
        '🏆 Top 3 TikTok bisa diisi otomatis menurut tayangan',
      ],
    },
    {
      version: '2.6.6', date: '2026-12-18',
      items: [
        '🏆 Statistik: Top 3 konten Instagram & Facebook semua akun kini diisi otomatis menurut tayangan',
        '📈 Statistik: grafik bisa dipilih Views (garis) atau Followers (batang), plus rincian views per minggu di samping grafik',
        '🎨 Statistik: tampilan baru — filter dalam satu kartu, 5 angka utama dibanding bulan lalu, Top 3 dalam daftar ringkas',
        '🖼️ Statistik: Top 3 tampil sebagai thumbnail ala Reels (YouTube: kartu video ala YouTube); angka utama mengikuti Periode yang dipilih (total periode vs periode sebelumnya)',
        '📉 Statistik YouTube: tab Retention — rata-rata persentase ditonton tiap video (tanpa Shorts) per periode, klik batang untuk membuka kurva Audience retention-nya dalam popup; dinilai terhadap video sedurasi (bisa % atau menit); Top 5 retensi terbaik per playlist (Podcast / Liputan) di kartu samping (di bawah views per minggu, bisa digulir) & pencarian judul; ukuran grafik tetap sama saat pindah Views / Subscribers / Retention',
        '⚖️ Statistik: bulan berjalan kini dibanding minggu yang sama di awal bulan lalu (bukan bulan penuh), dan perkiraan followers mingguan tidak lagi memakai follow kotor',
        '💬 Kirim WA Stock Contents: pilih isi (jadwal hari ini / semua stok) dan pilih sendiri penerimanya, bisa lebih dari satu',
        '🧮 Statistik: interaksi = Likes + Comments + Shares di semua platform (otomatis); YouTube Impressions kini tertulis Thumbnail Impressions',
      ],
      adminItems: [
        '⚡ Statistik → Top 3: tombol isi otomatis kini juga untuk Instagram & Facebook di semua akun (lewat Meta API, urut menurut tayangan)',
        '👥 Followers mingguan Instagram & Facebook kini memakai angka asli yang diisi/diimpor; rumus "minggu lalu + Follows" hanya perkiraan (≈) bila kolom kosong',
      ],
    },
    {
      version: '2.6.5', date: '2026-11-19',
      items: [
        '📺 Stock Contents: slot tayang tiap program otomatis muncul di kalender sesuai hari tayangnya',
        '🔎 Stock Contents: filter kalender Semua / Tayang / Produksi',
        '📊 Statistik → Download: Platform (Grafik, Tabel) & Akun semua platform (Laporan, Ringkasan) — semuanya sesuai filter',
        '📰 Info Presiden kini 20 berita: 15 berita presiden + 5 berita teknologi global (prioritas China)',
      ],
      adminItems: [
        '📺 Slot tayang otomatis di kalender Stock Contents (Podcast PH & JA Selasa, Situation Room & Belajar Koperasi Rabu, Liputan PH & Gimana Kabarnya Kamis, Liputan JA Jumat, Productive Hangout Sabtu, Konsultasi Hukum Keluarga Minggu)',
        '👆 Klik slot untuk memilih konten tayang dari stok program itu, atau buat konten baru',
        '🗓 Hari tayang & pola minggu (setiap minggu / 2 minggu sekali) tiap program bisa diubah di API Setup → Daftar Program; Rabu: Belajar Koperasi & Situation Room selang-seling',
        '🔒 Konten yang sudah tayang tidak bisa dipindah tanggal tayangnya',
        '🔐 Tambah, edit, import & hapus data Statistik kini hanya untuk Admin — role Administrator (dan role tim lain) hanya bisa melihat',
      ],
    },
    {
      version: '2.6.4', date: '2026-11-18',
      items: [
        '▶️ Stock Contents: setelah tanggal tayang, link video YouTube (Penjaga Harapan & Jaga Asa) otomatis muncul di detail konten (ikon ▶ di kalender)',
      ],
      adminItems: [
        '▶️ Link YouTube otomatis: konten yang sudah lewat tanggal tayang dicocokkan dengan video channel @PenjagaHarapan dan @JagaAsaPodcast berdasarkan judul & deskripsi video serta tanggal terbit',
        '🗒 Activity Log kini mencatat seluruh aktivitas: Stock Contents, Aset, link platform, pengaturan (API, token, URL, KPI, Daftar Program, akun), import & unduhan statistik, serta fitur AI',
        '🏷 Link YouTube yang diisi manual kini otomatis menampilkan judul video & nama channel',
        '✍️ Link YouTube bisa diubah manual di form Ubah Stock Content; dikosongkan = tidak ditautkan otomatis lagi',
        '💡 Agar cocok otomatis, sertakan judul konten (atau nama narasumber) di judul/deskripsi video YouTube',
      ],
    },
    {
      version: '2.6.1', date: '2026-11-18',
      items: [
        '🗒 Activity Log lebih ringkas: 2 kolom, tiap aktivitas 2 baris, nomor halaman ‹ 1 2 3 … 23 24 25 ›',
        '📊 Statistik: filter periode Mingguan (4/8/12 minggu) kini benar-benar mengubah grafik & ringkasan',
        '👥 Facebook & Instagram: Follows (pengikut baru selama periode) dan Followers (total pengikut hingga akhir periode) kini dibedakan',
        '📘 Statistik Facebook & Instagram disederhanakan: Views, Viewers/Reach, Total Eng/Reactions, Visits Profile, Followers, Follows (+ Jumlah Konten untuk IG)',
      ],
      adminItems: [
        '👥 Follows = pengikut baru selama periode (isi manual); Followers = total pengikut hingga akhir periode',
        '🔁 Followers mingguan terisi otomatis: Followers minggu lalu + Follows minggu ini (minggu pertama diisi manual sebagai titik awal)',
        '📅 Data Bulanan dari mingguan: Follows dijumlah, Followers diambil dari minggu terakhir — angka manual tetap tidak ditimpa',
        '📊 Filter Mingguan 4/8/12 minggu kini memfilter grafik, ringkasan, dan analisis (berdasarkan minggu terakhir yang ada datanya)',
        '🔔 Pop up pembaruan ini muncul lagi setiap ada pembaruan baru, selain sekali sehari',
      ],
    },
    {
      version: '2.6.0', date: '2026-11-16',
      items: [
        '💬 Pesan antar user: teks, emoji, foto & file (maks 10 MB), hapus ≤ 60 menit, foto sekali lihat',
        '✨ Tampilan baru yang lebih modern: Dashboard, Planner, Statistik, Aset, New Post & Login',
        '🎨 Logo resmi Penjaga Harapan di login, sidebar, dan ikon browser',
        '📅 Stock Contents tampil sebagai kalender, lengkap dengan jam produksi',
        '✍️ Auto-Caption AI bergaya berita + SEO, dibuat terpisah sesuai platform distribusi yang dipilih',
        '📰 Info Presiden: berita lebih baru & berganti setiap refresh (jeda 5 menit)',
        '🖨 PDF Laporan Planner lebih rapi dengan nomor halaman',
        '📈 Kurs USD/IDR & IHSG live di sidebar',
        '🧭 Menu samping baru: klik tepi sidebar untuk membuka/menutup (HP: tab tepi kiri / usap)',
      ],
      adminItems: [
        '📊 Statistik: Data Bulanan terisi otomatis dari Data Mingguan — angka yang diisi manual tidak ditimpa',
        '🧮 ER % dihitung otomatis (Total Engagement ÷ Views); kolom ditandai AUTO',
        '📘 Statistik Facebook & Instagram disederhanakan (Views, Viewers/Reach, Total Eng/Reactions, Visits Profile, Followers, Follows, Jumlah Konten)',
        '👥 Follows = pengikut baru selama periode (isi manual); Followers = total pengikut hingga akhir periode — mingguan otomatis: followers minggu lalu + Follows',
        '🗂 Tabel Data Bulanan kini berupa dropdown; form edit data jadi pop up ringkas',
        '🎙 Daftar Program (kelompok Stock Contents) bisa diatur di API Setup',
        '💬 Fitur Pesan berjalan di Cloudflare (D1 + R2); pesan & file tidak masuk repo GitHub',
        '🧹 Kode Netlify & file lama di root repo sudah dihapus — hosting: Cloudflare Pages',
      ],
    },
    {
      version: '2.0.0', date: '',
      items: [
        '🚀 Rilis CMS v2: Planner, Bank Konten, Statistik, Aset, Activity Log',
      ],
    },
  ],
};
