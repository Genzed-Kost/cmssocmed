/* ══════════════════════════════════════════════════════════════════════════
   ABSEN — absen masuk/pulang dengan foto kamera + watermark lokasi & waktu
   (seperti aplikasi Timestamp Camera), rincian kegiatan wajib per jam.
   Data: Google Sheets (lewat server /api/db/absen → Apps Script), foto di Google Drive.
   Aturan: jam kerja fleksibel 8 jam sejak absen masuk; jam ke-N = jam ke-N sejak masuk;
   absen pulang ditolak bila masih ada jam yang belum diisi; pulang < 8 jam harus dikonfirmasi.
   ══════════════════════════════════════════════════════════════════════════ */
(function () {
  const WORK_MIN = 8 * 60;
  const SLOT_MS  = 3600e3;
  const MIN_TEXT = 10;
  const WORKDAYS = [1, 2, 3, 4, 5];     // hari kerja yang wajib absen: Senin–Jumat (0 = Minggu)
  const ABSEN_START = '2026-12-16';     // tanggal sebelum fitur absen ada tidak dihitung
  const HARI  = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];
  const BULAN = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

  const A = {
    offset: 0,          // selisih jam server − jam HP (ms)
    data: null,         // { shift, last }
    loading: false, error: '',
    timer: null, slotCount: 0,
    drafts: {},         // isian kegiatan yang belum disimpan { slot: text }
    recapDate: '', recap: null, recapOpen: {},
    histMonth: '', hist: null, histLoading: false,   // kalender absen bulanan
  };
  const now = () => Date.now() + A.offset;
  const wib = t => new Date(t + 7 * 3600e3);   // jam dinding WIB (dibaca dengan getUTC*), sama dgn Sheets
  const p2 = n => String(n).padStart(2, '0');
  const hm  = t => { const d = wib(t); return `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`; };
  const hms = t => { const d = wib(t); return `${hm(t)}:${p2(d.getUTCSeconds())}`; };
  const longDate = t => { const d = wib(t); return `${HARI[d.getUTCDay()]}, ${d.getUTCDate()} ${BULAN[d.getUTCMonth()]} ${d.getUTCFullYear()}`; };
  const dur = min => `${Math.floor(min / 60)}j ${p2(Math.max(0, min % 60))}m`;
  const ymd = t => { const d = wib(t); return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`; };
  const h = s => (typeof esc === 'function' ? esc(s) : String(s ?? '').replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`));

  /* ── API ──────────────────────────────────────────────────────────────── */
  async function api(path, body) {
    const tok = window.db?.getSession?.()?.token;
    if (!tok) { const e = new Error('Sesi server belum ada — keluar lalu login ulang untuk memakai absen'); e.code = 'auth'; throw e; }
    const res = await fetch('/api/db/' + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + tok, ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!(res.headers.get('content-type') || '').includes('json')) throw new Error('Absen hanya tersedia di situs live (butuh server)');
    const j = await res.json();
    if (!res.ok || j.ok === false) { const e = new Error(j.error || `HTTP ${res.status}`); Object.assign(e, { code: j.code, data: j }); throw e; }
    return j;
  }
  function applyToday(j) {
    if (j.now) A.offset = j.now - Date.now();
    A.data = { shift: j.shift || null, last: j.last || null };
    A.error = '';
  }
  async function load() {
    A.loading = true; render();
    try { applyToday(await api('absen/today')); }
    catch (e) { A.error = e.message; }
    finally { A.loading = false; render(); }
  }

  /* ── Render ───────────────────────────────────────────────────────────── */
  function render() {
    const root = $('absenRoot');
    if (!root) return;
    const sh = A.data?.shift, last = A.data?.last;
    let status = '<span class="absen-chip">Belum absen</span>';
    if (sh) status = '<span class="absen-chip on">● Sedang bekerja</span>';
    else if (last) status = '<span class="absen-chip done">✓ Sudah absen pulang</span>';

    let body = '';
    if (A.loading && !A.data) body = '<div class="card absen-empty">Memuat data absen…</div>';
    else if (A.error && !A.data) body = `<div class="card absen-empty">⚠️ ${h(A.error)}<div><button class="btn-sm" onclick="absenReload()">Coba lagi</button></div></div>`;
    else if (sh) body = shiftHtml(sh);
    else body = `${last ? doneHtml(last) : ''}
      <div class="card absen-start">
        <div class="absen-start-ico">📷</div>
        <div class="absen-start-txt">
          <b>${last ? 'Mulai shift baru?' : 'Belum absen masuk'}</b>
          <span>Absen memakai foto kamera dengan waktu &amp; lokasi tercetak. Setelah masuk, isi rincian kegiatan setiap jam. Wajib 8 jam kerja.</span>
        </div>
        <button class="btn-sm blue absen-big-btn" onclick="absenOpenCam('in')">📷 Absen Masuk</button>
      </div>`;

    root.innerHTML = `
      <div class="card absen-hero">
        <div>
          <div class="absen-clock" id="absenClock">${hms(now())}</div>
          <div class="absen-date">${longDate(now())} · ${h(currentUser())}</div>
        </div>
        ${status}
      </div>
      ${body}
      ${calHtml()}
      ${(isAdmin() || isAdministrator()) ? recapHtml() : ''}`;
    A.slotCount = sh ? slotCountOf(sh) : 0;
    startTimer();
  }

  const slotCountOf = sh => Math.max(1, Math.ceil((now() - sh.inAt) / SLOT_MS));
  function slotsOf(sh) {
    const n = slotCountOf(sh), list = [];
    for (let i = 1; i <= n; i++) {
      const s = sh.slots.find(x => x.i === i) || { i, from: sh.inAt + (i - 1) * SLOT_MS, to: sh.inAt + i * SLOT_MS, text: '' };
      list.push(s);
    }
    return list;
  }

  function shiftHtml(sh) {
    const min = Math.floor((now() - sh.inAt) / 60000);
    const pct = Math.min(100, Math.round(min / WORK_MIN * 100));
    const slots = slotsOf(sh);
    const missing = slots.filter(s => !s.text).length;
    return `
      <div class="card absen-shift">
        <div class="absen-shift-top">
          <div><small>Masuk</small><b>${hm(sh.inAt)}</b><span title="${h(sh.inPlace)}">📍 ${h(sh.inPlace)}</span></div>
          <div><small>Durasi kerja</small><b id="absenDur">${dur(min)}</b><span id="absenLeft">${min >= WORK_MIN ? '✓ 8 jam terpenuhi' : 'sisa ' + dur(WORK_MIN - min) + ' · pulang ≥ ' + hm(sh.inAt + WORK_MIN * 60000)}</span></div>
        </div>
        <div class="absen-bar"><i id="absenBar" style="width:${pct}%"></i></div>
      </div>
      <div class="card absen-slots">
        <div class="card-head"><span class="card-title">🕘 Rincian Kegiatan per Jam</span>
          <span class="absen-slot-sum">${slots.length - missing}/${slots.length} jam terisi</span></div>
        <ol class="absen-slot-list">
          ${slots.map(s => slotHtml(s, s.i === slots.length)).join('')}
        </ol>
      </div>
      <div class="card absen-out">
        <div class="absen-out-txt">${missing
          ? `⚠️ Masih ada <b>${missing} jam</b> yang belum diisi. Absen pulang bisa setelah semua jam terisi.`
          : min < WORK_MIN ? `Semua jam terisi. Kerja baru <b>${dur(min)}</b> dari 8 jam.` : '✅ Semua jam terisi & 8 jam terpenuhi.'}</div>
        <button class="btn-sm blue absen-big-btn" onclick="absenTryOut()">📷 Absen Pulang</button>
      </div>`;
  }

  function slotHtml(s, current) {
    const draft = A.drafts[s.i];
    const val = draft ?? s.text ?? '';
    const state = s.text ? 'ok' : current ? 'run' : 'miss';
    const lbl = s.text ? '✓ Terisi' : current ? '⏱ Berjalan' : 'Belum diisi';
    return `<li class="absen-slot ${state}" id="absenSlot${s.i}">
      <div class="absen-slot-head"><b>Jam ke-${s.i}</b><span>${hm(s.from)}–${hm(s.to)}</span><em>${lbl}</em></div>
      <textarea class="inp-sm" rows="2" maxlength="500" placeholder="Apa yang kamu kerjakan di jam ini? (min. ${MIN_TEXT} huruf, mis. 'Riset & tulis naskah konten pangan')"
        oninput="absenDraft(${s.i}, this.value)">${h(val)}</textarea>
      <div class="absen-slot-foot">
        ${s.at ? `<small>disimpan ${hm(s.at)}</small>` : '<small></small>'}
        <button class="btn-sm" id="absenSave${s.i}" onclick="absenSaveSlot(${s.i})" ${draft == null || draft.trim() === (s.text || '') ? 'disabled' : ''}>Simpan</button>
      </div>
    </li>`;
  }

  function doneHtml(last) {
    return `<div class="card absen-done">
      <div class="card-head"><span class="card-title">✅ Shift terakhir hari ini</span><span class="absen-status-tag ${/Lengkap/.test(last.status) ? 'ok' : 'warn'}">${h(last.status)}</span></div>
      <div class="absen-shift-top">
        <div><small>Masuk</small><b>${hm(last.inAt)}</b><span>📍 ${h(last.inPlace)}</span></div>
        <div><small>Pulang</small><b>${hm(last.outAt)}</b><span>📍 ${h(last.outPlace)}</span></div>
        <div><small>Durasi</small><b>${dur(last.minutes)}</b><span>${last.slots.filter(s => s.text).length} jam kegiatan</span></div>
      </div>
      <ol class="absen-act-ro">${last.slots.map(s => `<li><b>${hm(s.from)}–${hm(s.to)}</b> ${h(s.text || '—')}</li>`).join('')}</ol>
    </div>`;
  }

  /* ── Rekap Admin ──────────────────────────────────────────────────────── */
  function recapHtml() {
    const d = A.recapDate || ymd(now());
    const r = A.recap;
    let rows = '<tr><td colspan="8" class="absen-empty">Memuat…</td></tr>';
    if (r?.error) rows = `<tr><td colspan="8" class="absen-empty">⚠️ ${h(r.error)}</td></tr>`;
    else if (r?.rows) rows = r.rows.length ? r.rows.map((x, i) => {
      const filled = x.slots.filter(s => s.text).length;
      const open = A.recapOpen[x.id];
      return `<tr>
        <td><b>${h(x.name)}</b><small>${h(x.role || '')}</small></td>
        <td>${hm(x.inAt)}<small title="${h(x.inPlace)}">${h(x.inPlace)}</small></td>
        <td>${x.outAt ? hm(x.outAt) + `<small title="${h(x.outPlace)}">${h(x.outPlace)}</small>` : '—'}</td>
        <td>${dur(x.minutes)}</td>
        <td>${filled}/${x.slots.length}</td>
        <td><span class="absen-status-tag ${/Lengkap/.test(x.status) ? 'ok' : /Bekerja/.test(x.status) ? 'run' : 'warn'}">${h(x.status)}</span></td>
        <td class="absen-photos">${x.inPhoto ? `<a href="${h(x.inPhoto)}" target="_blank" rel="noopener">Masuk</a>` : ''}${x.outPhoto ? `<a href="${h(x.outPhoto)}" target="_blank" rel="noopener">Pulang</a>` : ''}</td>
        <td><button class="btn-sm" onclick="absenToggleRecap('${h(x.id)}')">${open ? 'Tutup' : 'Kegiatan'}</button></td>
      </tr>${open ? `<tr class="absen-recap-acts"><td colspan="8"><ol class="absen-act-ro">${x.slots.map(s => `<li><b>${hm(s.from)}–${hm(s.to)}</b> ${h(s.text || '— belum diisi —')}</li>`).join('')}</ol></td></tr>` : ''}`;
    }).join('') : '<tr><td colspan="8" class="absen-empty">Belum ada yang absen di tanggal ini</td></tr>';
    if (!r && !A.recapLoading) { A.recapLoading = true; setTimeout(loadRecap, 0); }
    return `<div class="card absen-recap">
      <div class="card-head"><span class="card-title">📋 Rekap Absen Tim</span>
        <div class="absen-recap-tools">
          <input type="date" class="inp-sm" value="${d}" max="${ymd(now())}" onchange="absenRecapDate(this.value)" />
          <button class="btn-sm" onclick="absenRecapDate('${d}')" title="Muat ulang">↻</button>
        </div></div>
      <div class="table-wrap"><table class="data-table absen-recap-table">
        <thead><tr><th>Nama</th><th>Masuk</th><th>Pulang</th><th>Durasi</th><th>Jam terisi</th><th>Status</th><th>Foto</th><th></th></tr></thead>
        <tbody>${rows}</tbody></table></div>
      ${notYetHtml(d, r)}
      <small class="absen-note">Foto tersimpan di Google Drive pemilik Sheet (folder "Absen CMS").</small>
    </div>`;
  }
  /* Anggota tim yang belum absen di tanggal rekap */
  function notYetHtml(date, r) {
    if (!r?.rows) return '';
    if (date < ABSEN_START || !WORKDAYS.includes(dowOf(date))) return '';
    const done = new Set(r.rows.map(x => String(x.name).trim().toLowerCase()));
    const team = (typeof getPubUsers === 'function' ? getPubUsers() : []).map(u => (u?.name || u || '').trim()).filter(Boolean);
    const not = team.filter(n => !done.has(n.toLowerCase()));
    if (!team.length) return '';
    return not.length
      ? `<div class="absen-notyet"><b>Belum absen (${not.length}):</b> ${not.map(n => `<span>${h(n)}</span>`).join('')}</div>`
      : '<div class="absen-notyet ok">✓ Semua anggota tim sudah absen</div>';
  }
  async function loadRecap() {
    A.recapLoading = true;
    const d = A.recapDate || ymd(now());
    try { A.recap = await api('absen/list?date=' + d); }
    catch (e) { A.recap = { error: e.message }; }
    A.recapLoading = false;
    if (isOpen()) render();
  }

  /* ── Kalender bulanan: tanggal mana yang belum absen ──────────────────── */
  const NAMA_HARI = ['Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab', 'Min'];
  const dowOf = key => { const [y, m, d] = key.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d)).getUTCDay(); };
  function shiftMonth(month, delta) {
    const [y, m] = month.split('-').map(Number);
    const t = new Date(Date.UTC(y, m - 1 + delta, 1));
    return `${t.getUTCFullYear()}-${p2(t.getUTCMonth() + 1)}`;
  }
  /* Status satu tanggal untuk kalender */
  function dayState(key, today, days) {
    const rec = days?.[key];
    if (rec) {
      if (/^Lengkap/.test(rec.status)) return { cls: 'ok', tip: `Lengkap · ${dur(rec.minutes)}` };
      if (/^Bekerja/.test(rec.status)) return { cls: 'run', tip: 'Sedang bekerja' };
      return { cls: 'warn', tip: rec.status + (rec.minutes ? ` · ${dur(rec.minutes)}` : '') };
    }
    if (key > today) return { cls: 'future', tip: '' };
    if (key < ABSEN_START) return { cls: 'pre', tip: 'Sebelum absen online dimulai' };
    if (!WORKDAYS.includes(dowOf(key))) return { cls: 'off', tip: 'Libur' };
    if (key === today) return { cls: 'today', tip: 'Hari ini — belum absen' };
    return { cls: 'miss', tip: 'Belum absen' };
  }
  function calHtml() {
    const today = ymd(now());
    const month = A.histMonth || today.slice(0, 7);
    const hist = A.hist?.month === month ? A.hist : null;
    if (!hist && !A.histLoading) { A.histLoading = true; setTimeout(loadHist, 0); }
    const [y, m] = month.split('-').map(Number);
    const nDays = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const lead = (dowOf(`${month}-01`) + 6) % 7;                // kolom pertama = Senin
    const cells = [];
    for (let i = 0; i < lead; i++) cells.push('<i class="absen-cal-pad"></i>');
    const missing = [];
    for (let d = 1; d <= nDays; d++) {
      const key = `${month}-${p2(d)}`;
      const st = hist?.days ? dayState(key, today, hist.days) : { cls: 'load', tip: '' };
      if (st.cls === 'miss') missing.push(d);
      cells.push(`<span class="absen-cal-day ${st.cls}${key === today ? ' is-today' : ''}" title="${h(longDate(Date.UTC(y, m - 1, d) - 7 * 3600e3 + 12 * 3600e3))}${st.tip ? ' — ' + h(st.tip) : ''}">${d}</span>`);
    }
    const label = `${BULAN[m - 1]} ${y}`;
    const canPrev = month > ABSEN_START.slice(0, 7);
    const canNext = month < today.slice(0, 7);
    let summary = '<span class="absen-cal-sum">Memuat riwayat…</span>';
    if (hist?.error) summary = `<span class="absen-cal-sum err">⚠️ ${h(hist.error)}</span>`;
    else if (hist?.days) summary = missing.length
      ? `<span class="absen-cal-sum err">Belum absen <b>${missing.length} hari</b>: tanggal ${missing.join(', ')}</span>`
      : '<span class="absen-cal-sum ok">✓ Tidak ada hari kerja yang terlewat bulan ini</span>';
    return `<div class="card absen-cal">
      <div class="card-head"><span class="card-title">🗓️ Riwayat Absen</span>
        <div class="absen-cal-nav">
          <button class="btn-sm" onclick="absenHistMonth(-1)" ${canPrev ? '' : 'disabled'} aria-label="Bulan sebelumnya">‹</button>
          <b>${label}</b>
          <button class="btn-sm" onclick="absenHistMonth(1)" ${canNext ? '' : 'disabled'} aria-label="Bulan berikutnya">›</button>
        </div></div>
      ${summary}
      <div class="absen-cal-grid">${NAMA_HARI.map(n => `<em>${n}</em>`).join('')}${cells.join('')}</div>
      <div class="absen-cal-legend">
        <span><i class="ok"></i>Lengkap</span><span><i class="warn"></i>Kurang jam / tidak absen pulang</span>
        <span><i class="miss"></i>Belum absen</span><span><i class="off"></i>Libur (Sabtu–Minggu)</span>
      </div>
    </div>`;
  }
  async function loadHist() {
    const month = A.histMonth || ymd(now()).slice(0, 7);
    A.histLoading = true;
    try { const j = await api('absen/history?month=' + month); A.hist = { month, days: j.days || {} }; }
    catch (e) { A.hist = { month, error: e.message }; }
    A.histLoading = false;
    if (isOpen()) render();
  }

  /* ── Timer: jam berjalan, durasi, slot baru ───────────────────────────── */
  function startTimer() {
    if (A.timer) return;
    A.timer = setInterval(() => {
      if (!isOpen() || !$('absenClock')) { clearInterval(A.timer); A.timer = null; return; }
      $('absenClock').textContent = hms(now());
      const sh = A.data?.shift;
      if (!sh) return;
      if (slotCountOf(sh) !== A.slotCount) { render(); return; }   // jam baru dimulai
      const min = Math.floor((now() - sh.inAt) / 60000);
      if ($('absenDur')) $('absenDur').textContent = dur(min);
      if ($('absenLeft')) $('absenLeft').textContent = min >= WORK_MIN ? '✓ 8 jam terpenuhi' : 'sisa ' + dur(WORK_MIN - min) + ' · pulang ≥ ' + hm(sh.inAt + WORK_MIN * 60000);
      if ($('absenBar')) $('absenBar').style.width = Math.min(100, Math.round(min / WORK_MIN * 100)) + '%';
    }, 1000);
  }

  /* ── Kegiatan ─────────────────────────────────────────────────────────── */
  function draft(i, v) {
    A.drafts[i] = v;
    const s = A.data?.shift?.slots.find(x => x.i === i);
    const b = $('absenSave' + i);
    if (b) b.disabled = v.trim() === (s?.text || '');
  }
  async function saveSlot(i) {
    const text = String(A.drafts[i] ?? '').trim();
    if (text.length < MIN_TEXT) { toast(`Rincian kegiatan minimal ${MIN_TEXT} huruf`, 'error'); return; }
    const b = $('absenSave' + i);
    if (b) { b.disabled = true; b.textContent = 'Menyimpan…'; }
    try {
      applyToday(await api('absen/activity', { slot: i, text }));
      delete A.drafts[i];
      toast(`Kegiatan jam ke-${i} disimpan ✓`, 'success');
      render();
    } catch (e) {
      toast('Gagal simpan: ' + e.message, 'error');
      if (b) { b.disabled = false; b.textContent = 'Simpan'; }
    }
  }

  /* ── Absen pulang: cek dulu ───────────────────────────────────────────── */
  function tryOut() {
    const sh = A.data?.shift;
    if (!sh) return;
    const unsaved = Object.keys(A.drafts).filter(k => (A.drafts[k] || '').trim() !== (sh.slots.find(s => s.i === +k)?.text || ''));
    if (unsaved.length) { toast(`Simpan dulu isian jam ke-${unsaved.join(', ')}`, 'error'); return; }
    const miss = slotsOf(sh).filter(s => !s.text).map(s => s.i);
    if (miss.length) {
      toast(`Isi dulu kegiatan jam ke-${miss.join(', ')}`, 'error', 5000);
      $('absenSlot' + miss[0])?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      $('absenSlot' + miss[0])?.querySelector('textarea')?.focus();
      return;
    }
    const min = Math.floor((now() - sh.inAt) / 60000);
    let force = false;
    if (min < WORK_MIN) {
      if (!confirm(`Durasi kerja baru ${dur(min)} (wajib 8 jam).\n\nTetap absen pulang? Absen akan tercatat "Kurang jam".`)) return;
      force = true;
    }
    openCam('out', force);
  }

  /* ── Kamera + lokasi + watermark ──────────────────────────────────────── */
  const CAM_KEY = 'cmsph_absen_cam';
  const CAM = { kind: 'in', force: false, stream: null, pos: null, place: '', shot: '',
    facing: localStorage.getItem(CAM_KEY) === 'environment' ? 'environment' : 'user' };

  function camModal() {
    let m = $('absenCam');
    if (m) return m;
    m = document.createElement('div');
    m.id = 'absenCam';
    m.className = 'modal-overlay hidden';
    m.innerHTML = `<div class="modal absen-cam-modal" role="dialog" aria-labelledby="absenCamTitle">
      <div class="modal-head"><b id="absenCamTitle">Absen</b>
        <button class="modal-close-btn" onclick="absenCloseCam()" aria-label="Tutup">✕</button></div>
      <div class="absen-cam-stage">
        <video id="absenVideo" autoplay playsinline muted></video>
        <button class="absen-flip" id="absenFlip" onclick="absenFlipCam()" title="Ganti kamera depan / belakang" aria-label="Ganti kamera depan / belakang" hidden>
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M20 7h-3.2l-1.6-2.4A1 1 0 0014.4 4H9.6a1 1 0 00-.8.6L7.2 7H4a2 2 0 00-2 2v9a2 2 0 002 2h16a2 2 0 002-2V9a2 2 0 00-2-2z"/><path d="M9 13.5a3 3 0 015.2-2"/><polyline points="14.5 9.5 14.5 11.6 12.4 11.6"/><path d="M15 13.5a3 3 0 01-5.2 2"/><polyline points="9.5 17.5 9.5 15.4 11.6 15.4"/></svg>
          <span id="absenFlipLbl">Belakang</span>
        </button>
        <img id="absenShot" alt="Foto absen" hidden />
        <div class="absen-cam-msg" id="absenCamMsg">Membuka kamera…</div>
      </div>
      <div class="absen-loc" id="absenLoc">📍 Mencari lokasi…</div>
      <div class="modal-foot absen-cam-foot">
        <button class="btn-sm" id="absenRetake" onclick="absenRetake()" hidden>↺ Ulangi</button>
        <button class="btn-sm blue" id="absenSnap" onclick="absenSnap()" disabled>📸 Ambil Foto</button>
        <button class="btn-sm blue" id="absenSend" onclick="absenSend()" hidden>Kirim Absen</button>
      </div>
    </div>`;
    document.body.appendChild(m);
    return m;
  }

  async function openCam(kind, force = false) {
    Object.assign(CAM, { kind, force, pos: null, place: '', shot: '' });
    const m = camModal();
    m.classList.remove('hidden');
    $('absenCamTitle').textContent = kind === 'in' ? '📷 Absen Masuk' : '📷 Absen Pulang';
    $('absenShot').hidden = true; $('absenVideo').hidden = false;
    $('absenRetake').hidden = true; $('absenSend').hidden = true; $('absenSnap').hidden = false;
    $('absenCamMsg').textContent = 'Membuka kamera…'; $('absenCamMsg').hidden = false;
    $('absenLoc').textContent = '📍 Mencari lokasi…';
    updateSnap();
    // Kamera (foto harus langsung dari kamera, tidak bisa pilih dari galeri)
    await startCam();
    // Lokasi
    if (!navigator.geolocation) { $('absenLoc').textContent = '⚠️ Browser tidak mendukung lokasi'; return; }
    navigator.geolocation.getCurrentPosition(async p => {
      CAM.pos = { lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy };
      CAM.place = `${CAM.pos.lat.toFixed(5)}, ${CAM.pos.lng.toFixed(5)}`;
      $('absenLoc').textContent = '📍 Mencari nama lokasi…';
      updateSnap();
      try {
        const g = await api(`geocode?lat=${CAM.pos.lat}&lng=${CAM.pos.lng}`);
        if (g.place) CAM.place = g.place;
      } catch { /* pakai koordinat */ }
      $('absenLoc').textContent = `📍 ${CAM.place} (±${Math.round(CAM.pos.acc)} m)`;
      updateSnap();
    }, e => {
      $('absenLoc').textContent = '⚠️ Lokasi wajib — ' + (e.code === 1 ? 'izinkan akses lokasi di browser lalu buka ulang' : 'lokasi tidak ditemukan, coba di tempat terbuka');
    }, { enableHighAccuracy: true, timeout: 20000, maximumAge: 30000 });
  }
  /* Buka kamera sesuai CAM.facing; bila kamera itu tak ada, pakai kamera mana pun yang tersedia */
  async function startCam() {
    stopCam();
    const msg = $('absenCamMsg');
    msg.textContent = 'Membuka kamera…'; msg.hidden = false;
    updateSnap();
    const size = { width: { ideal: 1280 }, height: { ideal: 960 } };
    try {
      try {
        CAM.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { exact: CAM.facing }, ...size }, audio: false });
      } catch (e) {
        if (e.name === 'NotAllowedError') throw e;
        CAM.stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: CAM.facing, ...size }, audio: false });
      }
      // Kamera yang benar-benar terbuka (laptop hanya punya satu kamera)
      const got = CAM.stream.getVideoTracks()[0]?.getSettings?.().facingMode;
      if (got === 'user' || got === 'environment') CAM.facing = got;
      $('absenVideo').srcObject = CAM.stream;
      msg.hidden = true;
    } catch (e) {
      msg.textContent = '⚠️ Kamera tidak bisa dibuka: ' + (e.name === 'NotAllowedError' ? 'izinkan akses kamera di browser' : e.message);
    }
    applyFacing();
    // Tombol ganti kamera hanya muncul bila perangkat punya lebih dari satu kamera
    try {
      const cams = (await navigator.mediaDevices.enumerateDevices()).filter(d => d.kind === 'videoinput');
      CAM.multi = cams.length > 1 && !!CAM.stream;
    } catch { CAM.multi = false; }
    $('absenFlip').hidden = !CAM.multi;
    updateSnap();
  }
  function applyFacing() {
    const front = CAM.facing === 'user';
    $('absenVideo').classList.toggle('mirror', front);       // kamera depan tampil seperti cermin
    $('absenFlipLbl').textContent = front ? 'Belakang' : 'Depan';
  }
  async function flipCam() {
    CAM.facing = CAM.facing === 'user' ? 'environment' : 'user';
    localStorage.setItem(CAM_KEY, CAM.facing);
    $('absenFlip').disabled = true;
    await startCam();
    $('absenFlip').disabled = false;
  }

  function updateSnap() {
    const b = $('absenSnap');
    if (b) b.disabled = !(CAM.stream && CAM.pos);
  }
  function stopCam() {
    CAM.stream?.getTracks().forEach(t => t.stop());
    CAM.stream = null;
  }
  function closeCam() { stopCam(); $('absenCam')?.classList.add('hidden'); }

  function snap() {
    const v = $('absenVideo');
    if (!v.videoWidth) return;
    const W = Math.min(1280, v.videoWidth), H = Math.round(v.videoHeight * W / v.videoWidth);
    const c = document.createElement('canvas'); c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    if (CAM.facing === 'user') { ctx.translate(W, 0); ctx.scale(-1, 1); }   // kamera depan: simpan seperti yang terlihat
    ctx.drawImage(v, 0, 0, W, H);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    drawStamp(ctx, W, H, { t: now(), place: CAM.place, pos: CAM.pos, name: currentUser(), kind: CAM.kind });
    CAM.shot = c.toDataURL('image/jpeg', 0.82);
    $('absenShot').src = CAM.shot; $('absenShot').hidden = false; $('absenVideo').hidden = true; $('absenFlip').hidden = true;
    $('absenSnap').hidden = true; $('absenRetake').hidden = false; $('absenSend').hidden = false;
  }
  function retake() {
    CAM.shot = '';
    $('absenFlip').hidden = !CAM.multi;
    $('absenShot').hidden = true; $('absenVideo').hidden = false;
    $('absenSnap').hidden = false; $('absenRetake').hidden = true; $('absenSend').hidden = true;
  }

  /* Watermark ala Timestamp Camera: jam besar, tanggal, alamat, koordinat, nama */
  function drawStamp(ctx, W, H, info) {
    const u = W / 1000, pad = 34 * u;
    const d = wib(info.t);
    const wrap = (text, font, maxW, maxLines) => {
      ctx.font = font;
      const words = String(text).split(/\s+/), lines = [];
      let line = '';
      for (const w of words) {
        const t = line ? line + ' ' + w : w;
        if (ctx.measureText(t).width > maxW && line) { lines.push(line); line = w; } else line = t;
      }
      if (line) lines.push(line);
      if (lines.length > maxLines) { lines.length = maxLines; lines[maxLines - 1] += '…'; }
      return lines;
    };
    const fPlace = `600 ${26 * u}px system-ui, sans-serif`;
    const fSmall = `500 ${21 * u}px system-ui, sans-serif`;
    const fName  = `700 ${22 * u}px system-ui, sans-serif`;
    const placeLines = wrap(info.place, fPlace, W - pad * 2, 3);
    const blockH = 96 * u + placeLines.length * 34 * u + 32 * u + 34 * u + pad;
    const g = ctx.createLinearGradient(0, H - blockH - 60 * u, 0, H);
    g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(.35, 'rgba(0,0,0,.55)'); g.addColorStop(1, 'rgba(0,0,0,.78)');
    ctx.fillStyle = g; ctx.fillRect(0, H - blockH - 60 * u, W, blockH + 60 * u);
    ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = 6 * u;
    let y = H - blockH + 70 * u;
    // Jam besar
    ctx.fillStyle = '#fff'; ctx.font = `800 ${86 * u}px system-ui, sans-serif`; ctx.textBaseline = 'alphabetic';
    const jam = `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
    ctx.fillText(jam, pad, y);
    const jx = pad + ctx.measureText(jam).width + 18 * u;
    ctx.fillStyle = '#facc15'; ctx.fillRect(jx, y - 70 * u, 5 * u, 74 * u);
    ctx.fillStyle = '#fff'; ctx.font = `700 ${28 * u}px system-ui, sans-serif`;
    ctx.fillText(`${p2(d.getUTCDate())}/${p2(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`, jx + 18 * u, y - 38 * u);
    ctx.font = `500 ${24 * u}px system-ui, sans-serif`;
    ctx.fillText(`${HARI[d.getUTCDay()]} · ${p2(d.getUTCSeconds())} dtk · WIB`, jx + 18 * u, y);
    // Alamat
    y += 44 * u; ctx.font = fPlace;
    placeLines.forEach(l => { ctx.fillText(l, pad, y); y += 34 * u; });
    // Koordinat
    ctx.font = fSmall; ctx.fillStyle = 'rgba(255,255,255,.85)';
    if (info.pos) ctx.fillText(`${info.pos.lat.toFixed(6)}, ${info.pos.lng.toFixed(6)}  ±${Math.round(info.pos.acc)} m`, pad, y);
    y += 34 * u;
    // Nama + jenis absen
    ctx.font = fName; ctx.fillStyle = '#facc15';
    ctx.fillText(`${info.name} · ${info.kind === 'in' ? 'ABSEN MASUK' : 'ABSEN PULANG'} · CMS Penjaga Harapan`, pad, y);
    ctx.shadowBlur = 0;
  }

  async function send() {
    if (!CAM.shot || !CAM.pos) return;
    const b = $('absenSend');
    b.disabled = true; b.textContent = 'Mengirim…';
    try {
      const j = await api('absen/' + CAM.kind, { photo: CAM.shot, place: CAM.place, ...CAM.pos, force: CAM.force });
      applyToday(j);
      A.drafts = {};
      closeCam();
      toast(CAM.kind === 'in' ? '✓ Absen masuk tercatat. Jangan lupa isi kegiatan tiap jam!' : '✓ Absen pulang tercatat. Terima kasih!', 'success', 5000);
      typeof actLog === 'function' && actLog(CAM.kind === 'in' ? 'absen masuk' : 'absen pulang', CAM.place.slice(0, 80));
      A.recap = null; A.hist = null;
      render();
    } catch (e) {
      if (e.code === 'missing_slots') { closeCam(); await load(); toast(e.message, 'error', 6000); return; }
      toast('Gagal absen: ' + e.message, 'error', 6000);
      b.disabled = false; b.textContent = 'Kirim Absen';
    }
  }

  /* ── Ekspor ke global (dipanggil dari HTML & navigate) ────────────────── */
  /* ── Popup Absen (dibuka dari profil di topbar) ───────────────────────── */
  function absenModal() {
    let m = $('absenModal');
    if (m) return m;
    m = document.createElement('div');
    m.id = 'absenModal';
    m.className = 'modal-overlay hidden';
    m.addEventListener('click', e => { if (e.target === m) closeAbsen(); });
    m.innerHTML = `<div class="modal absen-modal" role="dialog" aria-modal="true" aria-labelledby="absenModalTitle">
      <div class="absen-modal-head">
        <div class="absen-modal-user">
          <div class="user-avatar absen-modal-avatar" id="absenModalAvatar"></div>
          <div><b id="absenModalTitle">Absen</b><small id="absenModalSub"></small></div>
        </div>
        <button class="modal-close-btn" onclick="absenClose()" title="Tutup" aria-label="Tutup">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5"><path d="M18 6L6 18M6 6l12 12"/></svg>
        </button>
      </div>
      <div class="absen-modal-body"><div id="absenRoot"></div></div>
      <div class="absen-modal-foot">
        <button class="absen-logout" onclick="absenLogout()">
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4"/><polyline points="16 17 21 12 16 7"/><line x1="21" y1="12" x2="9" y2="12"/></svg>
          Keluar
        </button>
        <button class="btn-sm" onclick="absenClose()">Tutup</button>
      </div>
    </div>`;
    document.body.appendChild(m);
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape' && isOpen() && $('absenCam')?.classList.contains('hidden') !== false) closeAbsen();
    });
    return m;
  }
  function isOpen() { const m = $('absenModal'); return !!m && !m.classList.contains('hidden'); }
  function openAbsen() {
    const m = absenModal();
    const name = currentUser();
    const role = (typeof getSess === 'function' && getSess()?.role) || '';
    $('absenModalAvatar').textContent = (name || '?').trim().charAt(0).toUpperCase();
    $('absenModalSub').textContent = [name, role].filter(Boolean).join(' · ');
    m.classList.remove('hidden');
    $('topbarUser')?.classList.add('active');
    A.hist = null; A.recap = null;
    render();
    if (!A.loading) load();
  }
  function closeAbsen() {
    if ($('absenCam') && !$('absenCam').classList.contains('hidden')) closeCam();
    $('absenModal')?.classList.add('hidden');
    $('topbarUser')?.classList.remove('active');
    clearInterval(A.timer); A.timer = null;
  }
  function logoutFromAbsen() {
    const sh = A.data?.shift;
    const unsaved = Object.keys(A.drafts).some(k => (A.drafts[k] || '').trim() !== (sh?.slots.find(s => s.i === +k)?.text || ''));
    if (unsaved && !confirm('Ada isian kegiatan yang belum disimpan. Tetap keluar?')) return;
    closeAbsen();
    A.data = null; A.drafts = {}; A.hist = null; A.recap = null;
    if (typeof doLogout === 'function') doLogout();
  }
  window.openAbsen = openAbsen;
  window.absenClose = closeAbsen;
  window.absenLogout = logoutFromAbsen;
  window.absenHistMonth = delta => { A.histMonth = shiftMonth(A.histMonth || ymd(now()).slice(0, 7), delta); render(); };
  window.absenReload = load;
  window.absenDraft = draft;
  window.absenSaveSlot = saveSlot;
  window.absenTryOut = tryOut;
  window.absenOpenCam = openCam;
  window.absenCloseCam = closeCam;
  window.absenSnap = snap;
  window.absenRetake = retake;
  window.absenFlipCam = flipCam;
  window.absenSend = send;
  window.absenRecapDate = d => { A.recapDate = d; A.recap = null; A.recapOpen = {}; render(); };
  window.absenToggleRecap = id => { A.recapOpen[id] = !A.recapOpen[id]; render(); };
  window._absenTest = { A, drawStamp, slotsOf };   // untuk uji
})();
