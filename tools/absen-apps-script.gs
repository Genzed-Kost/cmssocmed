/**
 * CMS Penjaga Harapan — ABSEN (Google Apps Script Web App)
 * ─────────────────────────────────────────────────────────────────────────────
 * Data absen disimpan di Google Sheet ini, foto absen di Google Drive (folder "Absen CMS").
 * Hanya server CMS (Cloudflare /api/db/absen) yang boleh memanggil skrip ini (kunci ABSEN_SECRET).
 *
 * CARA PASANG
 *  1. Buat Google Sheet baru (mis. "Absen CMS Penjaga Harapan").
 *  2. Menu Extensions → Apps Script. Hapus isi Code.gs, tempel seluruh file ini, Simpan.
 *  3. Project Settings (ikon gerigi) → Script Properties → Add property:
 *       ABSEN_SECRET = <teks acak panjang, mis. 40 huruf/angka>
 *  4. Deploy → New deployment → jenis "Web app":
 *       Execute as: Me        Who has access: Anyone
 *     Klik Deploy, izinkan akses (Sheets & Drive), salin "Web app URL".
 *  5. Di Cloudflare → Pages → cmssocmed → Settings → Variables and Secrets (Production), Secret:
 *       ABSEN_URL    = Web app URL dari langkah 4
 *       ABSEN_SECRET = teks acak yang sama dengan langkah 3
 *     Lalu deploy ulang (push apa saja / Retry deployment).
 *  Bila skrip ini diubah: Deploy → Manage deployments → Edit → Version: New version.
 *
 * ATURAN (sama dengan yang dipilih tim)
 *  - Jam kerja fleksibel: wajib 8 jam dari absen masuk sampai absen pulang.
 *  - Kegiatan wajib diisi PER JAM: jam ke-1 = 1 jam pertama sejak absen masuk, dst.
 *    Absen pulang ditolak bila masih ada jam yang kosong (termasuk jam yang sedang berjalan).
 *  - Pulang sebelum 8 jam boleh, tapi harus dikonfirmasi & tercatat "Kurang jam".
 *  - Lokasi bebas, hanya dicatat (nama lokasi + koordinat) — juga tercetak di foto.
 *  - Waktu memakai jam server Google (zona Asia/Jakarta), bukan jam HP.
 */

const TZ          = 'Asia/Jakarta';
const WORK_MIN    = 8 * 60;            // menit kerja wajib
const SLOT_MS     = 60 * 60 * 1000;    // 1 jam per isian kegiatan
const OPEN_MAX_MS = 16 * 60 * 60 * 1000; // > 16 jam tanpa absen pulang → dianggap lupa absen pulang
const MIN_TEXT    = 10;                // minimal huruf rincian kegiatan
const MAX_TEXT    = 500;
const FOLDER_ROOT = 'Absen CMS';

const SH_ABSEN = 'Absen';
const SH_KEG   = 'Kegiatan';
const HEAD_ABSEN = ['ID', 'Tanggal', 'Nama', 'Role', 'Masuk', 'Lokasi Masuk', 'Koordinat Masuk', 'Foto Masuk',
  'Pulang', 'Lokasi Pulang', 'Koordinat Pulang', 'Foto Pulang', 'Durasi (menit)', 'Jam Terisi', 'Status'];
const HEAD_KEG = ['ID Absen', 'Tanggal', 'Nama', 'Jam ke', 'Rentang', 'Kegiatan', 'Diisi Pada'];
// Kolom (1-based) sheet Absen
const C = { ID: 1, TGL: 2, NAMA: 3, ROLE: 4, IN: 5, IN_LOC: 6, IN_XY: 7, IN_FOTO: 8,
  OUT: 9, OUT_LOC: 10, OUT_XY: 11, OUT_FOTO: 12, DUR: 13, FILLED: 14, STATUS: 15 };

/* ── Pintu masuk ─────────────────────────────────────────────────────────── */
function doPost(e) {
  let body;
  try { body = JSON.parse(e.postData.contents); } catch (_) { return out_({ ok: false, error: 'Data tidak valid' }); }
  const secret = PropertiesService.getScriptProperties().getProperty('ABSEN_SECRET');
  if (!secret || body.secret !== secret) return out_({ ok: false, error: 'Tidak diizinkan' });
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    switch (body.action) {
      case 'today':    return out_(today_(body));
      case 'in':       return out_(clockIn_(body));
      case 'activity': return out_(setActivity_(body));
      case 'out':      return out_(clockOut_(body));
      case 'list':     return out_(list_(body));
      case 'history':  return out_(history_(body));
      default:         return out_({ ok: false, error: 'Aksi tidak dikenal' });
    }
  } catch (err) {
    return out_({ ok: false, error: String(err && err.message || err) });
  } finally {
    lock.releaseLock();
  }
}
function doGet() { return out_({ ok: true, service: 'absen-cms' }); }
function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/* ── Sheet ───────────────────────────────────────────────────────────────── */
function sheet_(name, head) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, head.length).setValues([head]).setFontWeight('bold').setBackground('#0f172a').setFontColor('#ffffff');
    sh.setFrozenRows(1);
  }
  return sh;
}
const absenSheet_ = () => sheet_(SH_ABSEN, HEAD_ABSEN);
const kegSheet_   = () => sheet_(SH_KEG, HEAD_KEG);
const low_ = s => String(s || '').trim().toLowerCase();
const fmt_ = (d, p) => Utilities.formatDate(d, TZ, p);
const toMs_ = v => v instanceof Date ? v.getTime() : (v ? new Date(v).getTime() : 0);

/* Baris absen terakhir milik user (dicari dari bawah, maks 2000 baris terakhir) */
function lastRow_(sh, name) {
  const last = sh.getLastRow();
  if (last < 2) return null;
  const from = Math.max(2, last - 1999);
  const vals = sh.getRange(from, 1, last - from + 1, HEAD_ABSEN.length).getValues();
  for (let i = vals.length - 1; i >= 0; i--) {
    if (low_(vals[i][C.NAMA - 1]) === low_(name)) return { row: from + i, v: vals[i] };
  }
  return null;
}

/* Shift yang masih terbuka (sudah masuk, belum pulang). Shift terbuka > 16 jam ditutup otomatis. */
function openShift_(name) {
  const sh = absenSheet_();
  const r = lastRow_(sh, name);
  if (!r || r.v[C.OUT - 1] || r.v[C.STATUS - 1] === 'Tidak absen pulang') return null;
  if (Date.now() - toMs_(r.v[C.IN - 1]) > OPEN_MAX_MS) {
    sh.getRange(r.row, C.STATUS).setValue('Tidak absen pulang');
    return null;
  }
  return r;
}

function activities_(id) {
  const sh = kegSheet_();
  const last = sh.getLastRow();
  if (last < 2) return [];
  return sh.getRange(2, 1, last - 1, HEAD_KEG.length).getValues()
    .map((v, i) => ({ row: i + 2, id: v[0], slot: +v[3], range: v[4], text: String(v[5] || ''), at: toMs_(v[6]) }))
    .filter(a => a.id === id);
}
const slotsAt_ = (inMs, t) => Math.max(1, Math.ceil((t - inMs) / SLOT_MS));
function slotRange_(inMs, i) {
  return fmt_(new Date(inMs + (i - 1) * SLOT_MS), 'HH:mm') + '–' + fmt_(new Date(inMs + i * SLOT_MS), 'HH:mm');
}

function shiftOut_(r, now) {
  const v = r.v, inMs = toMs_(v[C.IN - 1]), id = v[C.ID - 1];
  const acts = activities_(id);
  const outMs = toMs_(v[C.OUT - 1]);
  const n = slotsAt_(inMs, outMs || now);
  const slots = [];
  for (let i = 1; i <= n; i++) {
    const a = acts.find(x => x.slot === i);
    slots.push({ i, from: inMs + (i - 1) * SLOT_MS, to: inMs + i * SLOT_MS, range: slotRange_(inMs, i), text: a ? a.text : '', at: a ? a.at : 0 });
  }
  return {
    id, date: v[C.TGL - 1] instanceof Date ? fmt_(v[C.TGL - 1], 'yyyy-MM-dd') : String(v[C.TGL - 1]),
    name: v[C.NAMA - 1], role: v[C.ROLE - 1],
    inAt: inMs, inPlace: v[C.IN_LOC - 1], inCoord: v[C.IN_XY - 1], inPhoto: v[C.IN_FOTO - 1],
    outAt: outMs, outPlace: v[C.OUT_LOC - 1], outCoord: v[C.OUT_XY - 1], outPhoto: v[C.OUT_FOTO - 1],
    minutes: +v[C.DUR - 1] || Math.floor(((outMs || now) - inMs) / 60000),
    status: v[C.STATUS - 1], slots,
  };
}

/* ── Foto ke Drive ───────────────────────────────────────────────────────── */
function folder_(name, parent) {
  const it = parent ? parent.getFoldersByName(name) : DriveApp.getFoldersByName(name);
  return it.hasNext() ? it.next() : (parent ? parent.createFolder(name) : DriveApp.createFolder(name));
}
function savePhoto_(b64, name, kind) {
  if (!b64) throw new Error('Foto wajib');
  const now = new Date();
  const dir = folder_(fmt_(now, 'yyyy-MM'), folder_(FOLDER_ROOT));
  const file = dir.createFile(Utilities.newBlob(Utilities.base64Decode(b64), 'image/jpeg',
    `${fmt_(now, 'yyyy-MM-dd HH.mm.ss')} ${name} ${kind}.jpg`));
  return file.getUrl();
}
const coord_ = b => (b.lat != null && b.lng != null)
  ? `${(+b.lat).toFixed(6)}, ${(+b.lng).toFixed(6)}${b.acc ? ` (±${Math.round(+b.acc)} m)` : ''}` : '';

/* ── Aksi ────────────────────────────────────────────────────────────────── */
function today_(b) {
  const now = Date.now();
  const open = openShift_(b.user);
  let last = null;
  if (!open) {
    const r = lastRow_(absenSheet_(), b.user);
    if (r && r.v[C.OUT - 1] && fmt_(new Date(toMs_(r.v[C.OUT - 1])), 'yyyy-MM-dd') === fmt_(new Date(now), 'yyyy-MM-dd')) last = shiftOut_(r, now);
  }
  return { ok: true, now, shift: open ? shiftOut_(open, now) : null, last };
}

function clockIn_(b) {
  if (openShift_(b.user)) throw new Error('Kamu sudah absen masuk dan belum absen pulang');
  if (!b.place) throw new Error('Lokasi wajib');
  const now = new Date();
  const id = Utilities.getUuid().slice(0, 8);
  const url = savePhoto_(b.photo, b.user, 'Masuk');
  const sh = absenSheet_();
  sh.appendRow([id, fmt_(now, 'yyyy-MM-dd'), b.user, b.role || '', now, b.place, coord_(b), url,
    '', '', '', '', '', 0, 'Bekerja']);
  sh.getRange(sh.getLastRow(), C.IN).setNumberFormat('dd/MM/yyyy HH:mm:ss');
  return today_(b);
}

function setActivity_(b) {
  const r = openShift_(b.user);
  if (!r) throw new Error('Belum absen masuk');
  const inMs = toMs_(r.v[C.IN - 1]), id = r.v[C.ID - 1];
  const slot = Math.floor(+b.slot);
  const maxSlot = slotsAt_(inMs, Date.now());
  if (!(slot >= 1 && slot <= maxSlot)) throw new Error('Jam ke-' + b.slot + ' belum dimulai');
  const text = String(b.text || '').trim().replace(/\s+/g, ' ');
  if (text.length < MIN_TEXT) throw new Error(`Rincian kegiatan minimal ${MIN_TEXT} huruf`);
  if (text.length > MAX_TEXT) throw new Error(`Rincian kegiatan maksimal ${MAX_TEXT} huruf`);
  const sh = kegSheet_();
  const now = new Date();
  const ex = activities_(id).find(a => a.slot === slot);
  const row = [id, fmt_(new Date(inMs), 'yyyy-MM-dd'), b.user, slot, slotRange_(inMs, slot), text, now];
  if (ex) sh.getRange(ex.row, 1, 1, row.length).setValues([row]);
  else sh.appendRow(row);
  sh.getRange(ex ? ex.row : sh.getLastRow(), 7).setNumberFormat('dd/MM/yyyy HH:mm:ss');
  absenSheet_().getRange(r.row, C.FILLED).setValue(activities_(id).filter(a => a.text).length);
  return today_(b);
}

function clockOut_(b) {
  const r = openShift_(b.user);
  if (!r) throw new Error('Belum absen masuk');
  if (!b.place) throw new Error('Lokasi wajib');
  const now = Date.now();
  const inMs = toMs_(r.v[C.IN - 1]), id = r.v[C.ID - 1];
  const need = slotsAt_(inMs, now);
  const acts = activities_(id);
  const missing = [];
  for (let i = 1; i <= need; i++) if (!acts.some(a => a.slot === i && a.text)) missing.push(i);
  if (missing.length) return { ok: false, code: 'missing_slots', missing, error: 'Kegiatan jam ke-' + missing.join(', ') + ' belum diisi' };
  const minutes = Math.floor((now - inMs) / 60000);
  if (minutes < WORK_MIN && !b.force) return { ok: false, code: 'short', minutes, error: 'Belum 8 jam kerja' };
  const url = savePhoto_(b.photo, b.user, 'Pulang');
  const status = minutes >= WORK_MIN ? 'Lengkap' : `Kurang jam (${Math.floor(minutes / 60)}j ${minutes % 60}m)`;
  const sh = absenSheet_();
  sh.getRange(r.row, C.OUT, 1, 7).setValues([[new Date(now), b.place, coord_(b), url, minutes, need, status]]);
  sh.getRange(r.row, C.OUT).setNumberFormat('dd/MM/yyyy HH:mm:ss');
  return today_(b);
}

/* Riwayat satu bulan milik user: { 'yyyy-MM-dd': { status, minutes } } — untuk kalender "belum absen" */
const RANK_ = s => /^Lengkap/.test(s) ? 4 : /^Bekerja/.test(s) ? 3 : /^Kurang/.test(s) ? 2 : 1;
function history_(b) {
  const month = String(b.month || fmt_(new Date(), 'yyyy-MM'));
  if (!/^\d{4}-\d{2}$/.test(month)) throw new Error('Bulan tidak valid');
  openShift_(b.user);                       // tutup shift lama yang lupa absen pulang
  const sh = absenSheet_();
  const last = sh.getLastRow();
  const days = {};
  if (last >= 2) {
    sh.getRange(2, 1, last - 1, HEAD_ABSEN.length).getValues().forEach(v => {
      if (low_(v[C.NAMA - 1]) !== low_(b.user)) return;
      const d = v[C.TGL - 1] instanceof Date ? fmt_(v[C.TGL - 1], 'yyyy-MM-dd') : String(v[C.TGL - 1]);
      if (d.slice(0, 7) !== month) return;
      const status = String(v[C.STATUS - 1] || ''), minutes = +v[C.DUR - 1] || 0;
      if (!days[d] || RANK_(status) > RANK_(days[d].status)) days[d] = { status, minutes };
    });
  }
  return { ok: true, month, days };
}

/* Rekap satu tanggal (untuk Admin) */
function list_(b) {
  const date = String(b.date || fmt_(new Date(), 'yyyy-MM-dd'));
  const sh = absenSheet_();
  const last = sh.getLastRow();
  if (last < 2) return { ok: true, date, rows: [] };
  const now = Date.now();
  const vals = sh.getRange(2, 1, last - 1, HEAD_ABSEN.length).getValues();
  const rows = [];
  vals.forEach((v, i) => {
    const d = v[C.TGL - 1] instanceof Date ? fmt_(v[C.TGL - 1], 'yyyy-MM-dd') : String(v[C.TGL - 1]);
    if (d === date) rows.push(shiftOut_({ row: i + 2, v }, now));
  });
  return { ok: true, date, rows };
}
