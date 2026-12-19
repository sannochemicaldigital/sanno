// js/koreksi-page.js
// ============================================================================
// PAGE LOGIC — Koreksi Darurat: Peta Dampak (SQL-v11.173)
// ----------------------------------------------------------------------------
// HANYA SUPERADMIN. Halaman ini BACA-SAJA: tidak ada tombol simpan / hapus.
// Semua data datang dari 2 RPC di js/koreksi.js (koreksi_cari, koreksi_dampak).
// Setiap kali file ini diubah: naikkan BUILD di bawah + query string di
// koreksi.html (mis. ?v=11.173.1) supaya browser tidak memakai cache lama.
// ============================================================================
import { requireAuth, logout } from './auth.js';
import { fmtTgl, fmtTglWaktu } from './date-format.js?v=11.175';
import { renderNav, requirePageAccess } from './access.js';
import { hasPermission } from './permissions.js';
import { cariDokumen, petaDampak, labelTabel, VERSI_KOREKSI } from './koreksi.js';

const BUILD = 'v11.175';
document.body.dataset.build = BUILD;
console.log('[koreksi-page] build', BUILD, '(sql', VERSI_KOREKSI + ')');

const state = {
  sedangCari: false,
  sedangPeta: false,
  hasilCari: [],
  akar: null,
  peta: null
};

// ---------------------------------------------------------------- helper UI
function toast(msg, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = 'toast show' + (isError ? ' error' : '');
  setTimeout(() => { el.className = 'toast'; }, 3600);
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}
function fmt(n) {
  if (n === null || n === undefined || n === '') return '—';
  const v = Number(n);
  if (!Number.isFinite(v)) return esc(n);
  return v.toLocaleString('id-ID', { maximumFractionDigits: 4 });
}
function fmtDate(iso) {
  if (!iso) return '—';
  return fmtTgl(iso, String(iso));
}
function fmtDateTime(ts) {
  if (!ts) return '—';
  return fmtTglWaktu(ts, String(ts));
}
// Nominal tampil: kolom nominal dari RPC; jurnal tidak punya kolom total
// sehingga pakai isian.nilai_debit (jumlah debit_base baris jurnal).
function nominalTampil(inf) {
  if (!inf) return null;
  if (inf.nominal !== null && inf.nominal !== undefined && inf.nominal !== '') return inf.nominal;
  const is = inf.isian || {};
  if (is.nilai_debit !== null && is.nilai_debit !== undefined && is.nilai_debit !== '') return is.nilai_debit;
  return null;
}
function errMsg(e) {
  const raw = (e && (e.message || e.details || e.hint)) ? (e.message || e.details || e.hint) : String(e || '');
  let m = String(raw || '').trim();
  m = m.replace(/^(ERROR|error|Error)\s*:\s*/, '');
  return m || 'Terjadi kesalahan';
}
function pill(teks, bg, fg) {
  return `<span style="display:inline-block;background:${bg};color:${fg};padding:2px 8px;` +
         `border-radius:4px;font-weight:600;font-size:12px;white-space:nowrap;">${esc(teks)}</span>`;
}
function statusPill(status) {
  const s = String(status ?? '').trim();
  if (!s) return '<span style="color:#9ca3af;">—</span>';
  const low = s.toLowerCase();
  if (/(aktif|posted|received|delivered|issued|approved|executed|sudah-dijurnal|berjurnal|lunas|paid$)/.test(low)) {
    return pill(s, '#d1fae5', '#065f46');
  }
  if (/(draft|belum-dijurnal|tanpa jurnal)/.test(low)) return pill(s, '#e5e7eb', '#374151');
  if (/(submitted|pending|partial|sebagian|approved)/.test(low)) return pill(s, '#fef3c7', '#92400e');
  if (/(reject|cancel|void|dihapus|batal)/.test(low)) return pill(s, '#fee2e2', '#991b1b');
  if (/(reversal|direversal)/.test(low)) return pill(s, '#e0e7ff', '#3730a3');
  return pill(s, '#e5e7eb', '#374151');
}
function bisaBadge(bisa) {
  return bisa === true
    ? pill('BISA', '#d1fae5', '#065f46')
    : pill('TERKUNCI', '#fee2e2', '#991b1b');
}
function periodeBadge(terkunci) {
  if (terkunci === true)  return pill('TERKUNCI', '#fee2e2', '#991b1b');
  if (terkunci === false) return '<span style="color:#6b7280;font-size:12px;">terbuka</span>';
  return '<span style="color:#9ca3af;">—</span>';
}
const LABEL_ISIAN = {
  mata_uang: 'Mata uang', currency: 'Mata uang', kurs: 'Kurs',
  grand_total: 'Grand total', grand_total_idr: 'Grand total (Rp)',
  paid_idr: 'Sudah dibayar (Rp)', paid_usd: 'Sudah dibayar (USD)',
  sumber: 'Sumber', manual_payment_idr: 'Pembayaran manual (Rp)',
  total_idr: 'Total (Rp)', satuan: 'Satuan', stok: 'Stok', hpp: 'HPP rata-rata',
  aktif: 'Aktif', kode: 'Kode', tipe: 'Tipe', baris_jurnal: 'Jumlah baris jurnal',
  nilai_debit: 'Nilai debit (Rp)', reversal_of: 'Reversal dari',
  reversed_by: 'Direversal oleh', alasan: 'Alasan', jurnal_id: 'Jurnal id',
  qty_delta: 'Qty delta', jenis: 'Jenis', ref_journal_id: 'Jurnal rujukan',
  qty: 'Qty', total_cost: 'Total biaya', memo: 'Memo', journal_id: 'Jurnal id',
  deleted_at: 'Dihapus pada', delivered_at: 'Dikirim pada',
  invoice_id: 'Invoice id', plan_amount: 'Nilai rencana'
};
function isianNilai(k, v) {
  if (v === null || v === undefined || v === '') return '';
  if (typeof v === 'boolean') return v ? 'Ya' : 'Tidak';
  if (typeof v === 'number') return fmt(v);
  const s = String(v);
  if (/^\d{4}-\d{2}-\d{2}T/.test(s)) return fmtDateTime(s);
  if (k === 'mata_uang' || k === 'currency') return esc(s.toUpperCase());
  return esc(s);
}
function isianHtml(isian) {
  if (!isian || typeof isian !== 'object') return '';
  const parts = [];
  for (const [k, v] of Object.entries(isian)) {
    const teks = isianNilai(k, v);
    if (!teks) continue;
    parts.push(`<span style="display:inline-block;margin:0 12px 4px 0;font-size:12px;">` +
      `<span style="color:#6b7280;">${esc(LABEL_ISIAN[k] || k)}:</span> ` +
      `<b>${teks}</b></span>`);
  }
  return parts.join('');
}

// ---------------------------------------------------------------- PENCARIAN
function renderHasilCari(res) {
  const tb = document.getElementById('tbodyCari');
  const wrap = document.getElementById('cariWrap');
  const info = document.getElementById('cariInfo');
  const hasil = Array.isArray(res.hasil) ? res.hasil : [];
  state.hasilCari = hasil;

  if (!hasil.length) {
    wrap.style.display = 'none';
    tb.innerHTML = '';
    info.textContent = `Tidak ada dokumen yang cocok dengan "${res.dicari}". ` +
      'Coba potongan nomor lain (minimal 3 karakter).';
    return;
  }

  info.textContent = `${res.jumlah} dokumen ditemukan untuk "${res.dicari}". ` +
    'Klik "Peta Dampak" untuk melihat seluruh dokumen terkait (hilir & hulu).';
  tb.innerHTML = hasil.map(h => {
    const inf = h.info || {};
    return `<tr>
      <td>${esc(labelTabel(h.tabel))}</td>
      <td><b>${esc(inf.nomor || ('#' + h.id))}</b>
          <div style="font-size:11px;color:#9ca3af;">id ${esc(h.id)}</div></td>
      <td>${esc(fmtDate(inf.tanggal))}</td>
      <td>${statusPill(inf.status)}</td>
      <td>${periodeBadge(inf.periode_terkunci)}</td>
      <td>
        <button type="button" class="btn btn-secondary"
                data-peta-tabel="${esc(h.tabel)}" data-peta-id="${esc(h.id)}"
                style="padding:4px 10px;font-size:12px;">Peta Dampak</button>
      </td>
    </tr>`;
  }).join('');
  wrap.style.display = '';
}

function kotakCek(judul, nilai, warna) {
  return `<div style="min-width:120px;flex:1;">
    <div style="font-size:11px;color:#6b7280;text-transform:uppercase;letter-spacing:.03em;">${esc(judul)}</div>
    <div style="font-size:16px;font-weight:700;color:${warna || '#111827'};">${nilai}</div>
  </div>`;
}

// ---------------------------------------------------------------- PETA DAMPAK
function renderHeaderPeta(res) {
  const akar = res.akar || {};
  const info = akar.info || {};
  const pet = akar.petunjuk || {};
  const cek = res.cek || {};
  const layak = cek.layak_frontend === true;

  const nomor = info.nomor || ('#' + res.id_akar);
  const html = `
    <div style="display:flex;justify-content:space-between;align-items:flex-start;gap:12px;flex-wrap:wrap;">
      <div>
        <div style="font-size:12px;color:#6b7280;text-transform:uppercase;letter-spacing:.03em;">
          Dokumen Akar
        </div>
        <h3 style="margin:2px 0 4px;font-size:18px;">
          ${esc(nomor)}
          <span style="font-size:13px;font-weight:400;color:#6b7280;">
            &middot; ${esc(labelTabel(res.tabel_akar))} &middot; id ${esc(res.id_akar)}
          </span>
        </h3>
        <div style="font-size:13px;color:#374151;">
          Tanggal: <b>${esc(fmtDate(info.tanggal))}</b>
          &nbsp; Status: ${statusPill(info.status)}
          &nbsp; Periode: ${periodeBadge(info.periode_terkunci)}
        </div>
        <div style="margin-top:6px;">${isianHtml(info.isian)}</div>
      </div>
      <div style="text-align:right;font-size:11px;color:#9ca3af;">
        peta ${esc(res.versi || VERSI_KOREKSI)}<br>
        dibuat ${esc(fmtDateTime(res.dibuat))}
      </div>
    </div>

    <div style="display:flex;gap:12px;flex-wrap:wrap;margin-top:12px;padding-top:12px;border-top:1px solid #e5e7eb;">
      ${kotakCek('Layak dari frontend', layak ? 'YA' : 'TIDAK', layak ? '#065f46' : '#991b1b')}
      ${kotakCek('Simpul bisa', esc(cek.simpul_bisa ?? 0), '#065f46')}
      ${kotakCek('Simpul terkunci', esc(cek.simpul_terkunci ?? 0), (cek.simpul_terkunci ? '#991b1b' : '#374151'))}
      ${kotakCek('Total simpul', esc(cek.jumlah_simpul ?? 0))}
      ${kotakCek('Peta terpotong', cek.terpotong ? 'YA' : 'tidak', cek.terpotong ? '#92400e' : '#374151')}
    </div>

    <div style="margin-top:12px;padding:10px 12px;border-radius:8px;background:${layak ? '#ecfdf5' : '#fef2f2'};border:1px solid ${layak ? '#a7f3d0' : '#fecaca'};font-size:13px;color:${layak ? '#065f46' : '#991b1b'};">
      <b>${layak ? 'Semua simpul punya jalan resmi.' : 'Ada simpul yang belum punya jalan resmi (TERKUNCI).'}</b>
      ${pet.aksi ? `Petunjuk untuk dokumen akar: <b>${esc(pet.aksi)}</b>` : ''}
      ${pet.catatan ? ` — ${esc(pet.catatan)}` : ''}
      ${pet.halaman ? ` <span style="color:#374151;">(halaman: ${esc(pet.halaman)})</span>` : ''}
    </div>
  `;
  document.getElementById('dampakHeader').innerHTML = html;
  document.getElementById('dampakRingkas').style.display = '';
}

function renderPeringatan(list) {
  const card = document.getElementById('dampakPeringatanCard');
  const box = document.getElementById('dampakPeringatan');
  const arr = Array.isArray(list) ? list : [];
  if (!arr.length) {
    card.style.display = 'none';
    box.innerHTML = '';
    return;
  }
  box.innerHTML = arr.map(w => {
    const ref = w.nomor ? ` <b>${esc(w.nomor)}</b>` : '';
    const extra = w.jumlah_baris ? ` <span style="color:#6b7280;">(${esc(w.jumlah_baris)} baris koran bank)</span>` : '';
    const tbl = w.tabel ? `<span style="color:#6b7280;font-size:12px;">${esc(labelTabel(w.tabel))}</span> ` : '';
    return `<div style="padding:8px 10px;margin-bottom:6px;border-radius:6px;background:#fffbeb;border:1px solid #fde68a;font-size:13px;">
      ${pill(w.kode || 'PERINGATAN', '#fef3c7', '#92400e')}
      ${tbl}${ref}${extra}
      <div style="margin-top:4px;color:#374151;">${esc(w.pesan || '')}</div>
    </div>`;
  }).join('');
  card.style.display = '';
}

function renderMaster(cek, ringkas) {
  const card = document.getElementById('dampakMasterCard');
  const tb = document.getElementById('tbodyRingkas');
  const arr = Array.isArray(ringkas) ? ringkas : [];
  const isMaster = cek && cek.master_data === true;
  if (!isMaster && !arr.length) {
    card.style.display = 'none';
    tb.innerHTML = '';
    return;
  }
  if (!arr.length) {
    tb.innerHTML = '<tr><td colspan="2" style="color:#6b7280;">Belum ada baris yang memakai master data ini — ' +
      'relatif aman diubah / dinonaktifkan.</td></tr>';
  } else {
    tb.innerHTML = arr.map(r => `<tr>
      <td>${esc(labelTabel(r.tabel))}</td>
      <td class="num">${esc(fmt(r.jumlah))}</td>
    </tr>`).join('');
  }
  card.style.display = '';
}

function renderLangkah(steps) {
  const tb = document.getElementById('tbodyLangkah');
  const cat = document.getElementById('langkahCatatan');
  const arr = Array.isArray(steps) ? steps : [];
  if (!arr.length) {
    tb.innerHTML = '<tr><td colspan="8" style="color:#6b7280;">Tidak ada langkah.</td></tr>';
    cat.innerHTML = '';
    return;
  }
  tb.innerHTML = arr.map(s => {
    const hal = s.halaman
      ? `<a href="./${esc(String(s.halaman).replace(/^\.?\//, ''))}" target="_blank" rel="noopener">${esc(s.halaman)}</a>`
      : '<span style="color:#9ca3af;">—</span>';
    const catatan = s.catatan
      ? `<div style="font-size:11px;color:#6b7280;margin-top:3px;">${esc(s.catatan)}</div>`
      : '';
    const rpc = s.rpc
      ? `<code style="font-size:11px;">${esc(s.rpc)}</code>`
      : '<span style="color:#9ca3af;">—</span>';
    const bg = s.bisa === true ? '' : 'background:#fef2f2;';
    return `<tr style="${bg}">
      <td class="num">${esc(s.no)}</td>
      <td>
        <b>${esc(s.nomor || ('#' + s.id))}</b>
        ${s.detail ? '<span style="font-size:11px;color:#6b7280;"> (rincian)</span>' : ''}
        <div style="font-size:11px;color:#9ca3af;">${esc(labelTabel(s.tabel))} &middot; id ${esc(s.id)}</div>
      </td>
      <td>${esc(fmtDate(s.tanggal))}</td>
      <td>${statusPill(s.status)}</td>
      <td>${bisaBadge(s.bisa)}</td>
      <td>${hal}</td>
      <td>${esc(s.aksi || '—')}${catatan}</td>
      <td>${rpc}</td>
    </tr>`;
  }).join('');

  const nKunci = arr.filter(s => s.bisa !== true).length;
  cat.innerHTML = `Total <b>${arr.length}</b> langkah. ` +
    (nKunci
      ? `<b style="color:#991b1b;">${nKunci} langkah TERKUNCI</b> — belum ada pembalik resmi, JANGAN dihapus manual; catat sebagai kebutuhan koreksi Fase 1 / 2.`
      : 'Semua langkah punya jalan resmi dari frontend.') +
    ' Kerjakan dari nomor 1 ke bawah (hilir &rarr; hulu).';
}

function dariTeks(dari) {
  if (!dari) return '';
  const [tbl, id] = String(dari).split('|');
  if (!tbl) return '';
  return `dari ${labelTabel(tbl)}${id ? ' #' + id : ''}`;
}

function renderSimpul(res) {
  const tb = document.getElementById('tbodySimpul');
  const info = document.getElementById('simpulInfo');
  const arr = Array.isArray(res.simpul) ? res.simpul : [];

  tb.innerHTML = arr.map(n => {
    const inf = n.info || {};
    const pet = n.petunjuk || {};
    const isian = isianHtml(inf.isian);
    const isAkar = n.tabel === res.tabel_akar && String(n.id) === String(res.id_akar);
    const tombol = isAkar
      ? '<span style="font-size:11px;color:#6b7280;">akar</span>'
      : `<button type="button" class="btn btn-secondary"
                 data-peta-tabel="${esc(n.tabel)}" data-peta-id="${esc(n.id)}"
                 style="padding:3px 8px;font-size:11px;">Jadikan akar</button>`;
    const dari = dariTeks(n.dari);
    return `<tr>
      <td class="num">${esc(n.kedalaman)}</td>
      <td>${esc(labelTabel(n.tabel))}${n.detail ? ' <span style="font-size:11px;color:#9ca3af;">(rincian)</span>' : ''}</td>
      <td>
        <b>${esc(inf.nomor || ('#' + n.id))}</b>
        <div style="font-size:11px;color:#9ca3af;">id ${esc(n.id)}${dari ? ' &middot; ' + esc(dari) : ''}</div>
        ${isian ? `<div style="margin-top:2px;">${isian}</div>` : ''}
      </td>
      <td>${esc(fmtDate(inf.tanggal))}</td>
      <td>${statusPill(inf.status)}</td>
      <td class="num">${esc(fmt(nominalTampil(inf)))}</td>
      <td>${periodeBadge(inf.periode_terkunci)}</td>
      <td>${bisaBadge(pet.bisa)}</td>
      <td>${tombol}</td>
    </tr>`;
  }).join('');

  const terpotong = res.cek && res.cek.terpotong === true;
  info.innerHTML = `Menampilkan <b>${arr.length}</b> simpul` +
    (terpotong
      ? ' — <b style="color:#92400e;">peta TERPOTONG</b> (batas kedalaman 4 / 150 simpul / 40 baris per relasi tercapai). ' +
        'Telusuri lewat "Jadikan akar" pada simpul lain.'
      : '.');
}

function renderPeta(res) {
  state.peta = res;
  state.akar = { tabel: res.tabel_akar, id: res.id_akar };
  document.getElementById('dampakCard').style.display = '';
  renderHeaderPeta(res);
  renderPeringatan(res.peringatan);
  renderMaster(res.cek || {}, res.ringkasan_tabel);
  renderLangkah(res.langkah);
  renderSimpul(res);
}

// ---------------------------------------------------------------- AKSI
async function jalankanCari() {
  if (state.sedangCari) return;
  const el = document.getElementById('cariTeks');
  const info = document.getElementById('cariInfo');
  const q = String(el.value || '').trim();

  if (q.length < 3) {
    info.textContent = 'Kata kunci minimal 3 karakter.';
    toast('Kata kunci minimal 3 karakter.', true);
    el.focus();
    return;
  }

  const btn = document.getElementById('btnCari');
  state.sedangCari = true;
  btn.disabled = true;
  btn.textContent = 'Mencari…';
  info.textContent = 'Mencari dokumen…';
  try {
    const res = await cariDokumen(q);
    renderHasilCari(res);
  } catch (e) {
    console.error('koreksi_cari:', e);
    const m = errMsg(e);
    info.textContent = 'Gagal mencari: ' + m;
    toast('Gagal mencari: ' + m, true);
  } finally {
    state.sedangCari = false;
    btn.disabled = false;
    btn.textContent = 'Cari';
  }
}

async function bukaPeta(tabel, id) {
  if (state.sedangPeta) return;
  if (!tabel || !id) {
    toast('Dokumen tidak valid.', true);
    return;
  }
  state.sedangPeta = true;
  toast('Memuat peta dampak…');
  try {
    const res = await petaDampak(tabel, id);
    renderPeta(res);
    const card = document.getElementById('dampakCard');
    if (card.scrollIntoView) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    const cek = res.cek || {};
    if (cek.terpotong) {
      toast('Peta TERPOTONG (mencapai batas) — lihat bagian Peringatan.', true);
    } else {
      toast(`Peta dimuat: ${cek.jumlah_simpul ?? 0} simpul, ${cek.simpul_terkunci ?? 0} terkunci.`);
    }
  } catch (e) {
    console.error('koreksi_dampak:', e);
    toast('Gagal memuat peta dampak: ' + errMsg(e), true);
  } finally {
    state.sedangPeta = false;
  }
}

// ---------------------------------------------------------------- INIT
(async function init() {
  const user = await requireAuth();
  if (!user) return;

  const role = await requirePageAccess('koreksi');
  if (!role) return;

  // Lapis kedua (UI): halaman ini HANYA untuk superadmin.
  if (role !== 'superadmin') {
    toast('Halaman Koreksi Darurat hanya untuk superadmin.', true);
    setTimeout(() => { window.location.href = './dashboard.html'; }, 1200);
    return;
  }
  const bolehPerm = await hasPermission('koreksi.darurat.view');
  if (!bolehPerm) {
    toast('Permission koreksi.darurat.view belum ada. Jalankan SQL-v11.173 BAGIAN 1 dulu.', true);
    return;
  }

  document.getElementById('logoutBtn').addEventListener('click', logout);
  await renderNav(document.getElementById('mainNav'), 'koreksi');

  document.getElementById('form-cari').addEventListener('submit', (ev) => {
    ev.preventDefault();
    jalankanCari();
  });

  document.getElementById('btnReset').addEventListener('click', () => {
    document.getElementById('cariTeks').value = '';
    document.getElementById('cariInfo').textContent = '';
    document.getElementById('cariWrap').style.display = 'none';
    document.getElementById('tbodyCari').innerHTML = '';
    document.getElementById('dampakCard').style.display = 'none';
    document.getElementById('tbodyLangkah').innerHTML = '';
    document.getElementById('tbodySimpul').innerHTML = '';
    state.hasilCari = [];
    state.peta = null;
    state.akar = null;
    document.getElementById('cariTeks').focus();
  });

  // Satu listener untuk semua tombol "Peta Dampak" / "Jadikan akar".
  document.addEventListener('click', (ev) => {
    const btn = ev.target && ev.target.closest
      ? ev.target.closest('button[data-peta-tabel]')
      : null;
    if (!btn) return;
    bukaPeta(btn.dataset.petaTabel, btn.dataset.petaId);
  });
})();
