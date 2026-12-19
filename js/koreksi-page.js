// js/koreksi-page.js
// ============================================================================
// PAGE LOGIC — Koreksi Darurat: Panduan + Peta Dampak (SQL-v11.173)
// ----------------------------------------------------------------------------
// HANYA SUPERADMIN. Halaman ini BACA-SAJA: tidak ada tombol simpan / hapus.
// Langkah 1: dropdown #pilihKasus -> panduan langkah demi langkah (array PANDUAN).
// Langkah 2: #cariTeks -> koreksi_cari -> #tbodyCari -> koreksi_dampak -> peta.
// Semua data datang dari 2 RPC di js/koreksi.js (koreksi_cari, koreksi_dampak).
// Setiap kali file ini diubah: naikkan BUILD di bawah + query string di
// koreksi.html (mis. ?v=11.176) supaya browser tidak memakai cache lama.
// ============================================================================
import { requireAuth, logout } from './auth.js';
import { fmtTgl, fmtTglWaktu } from './date-format.js?v=11.175';
import { renderNav, requirePageAccess } from './access.js';
import { hasPermission } from './permissions.js';
import { cariDokumen, petaDampak, labelTabel, VERSI_KOREKSI } from './koreksi.js';

const BUILD = 'v11.176';
document.body.dataset.build = BUILD;
console.log('[koreksi-page] build', BUILD, '(sql', VERSI_KOREKSI + ')');

const state = {
  sedangCari: false,
  sedangPeta: false,
  hasilCari: [],
  kasus: '',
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

// ---------------------------------------------------------------- PANDUAN
// Panduan praktis per jenis kesalahan. Halaman & tombol yang disebut di sini
// HARUS sesuai yang benar-benar ada di halaman terkait (diverifikasi 19-12-2026):
//   delivery.html    : Cancel DO (hanya DO issued) / Mark Delivered / Re-issue
//   sales-order.html : Edit & Batal (draft)
//   approval.html    : Reject (pending -> draft), Void (approved)
//   journal.html     : Reversal / Hapus (superadmin)
//   piutang.html     : tab Pembayaran -> Hapus
//   hutang.html      : tab Pembayaran -> Hapus
//   inventory.html   : tab Stok & Item / Koreksi Stok / Opname Massal / Blending
//   cash-opname.html : Unpost (Jurnal Reversal)
//   pembelian.html   : Ubah / Hapus / Tolak / Batal
//   payment-request.html: Ubah / Submit / Batalkan / Unpost (Reversal) / Hapus
// Kalau tombol di halaman berubah, perbarui teks di sini.
const NAMA_HALAMAN = {
  'delivery.html': 'Delivery',
  'sales-order.html': 'Sales Order',
  'approval.html': 'Approval',
  'journal.html': 'Jurnal',
  'piutang.html': 'Piutang',
  'hutang.html': 'Hutang',
  'inventory.html': 'Inventory',
  'pembelian.html': 'Pembelian',
  'payment-request.html': 'Payment Request',
  'cash-opname.html': 'Opname Kas & Bank',
  'master.html': 'Master Data',
  'historical.html': 'Piutang Lama'
};
function namaHalaman(h) {
  const file = String(h || '').split('?')[0].replace(/^\.?\//, '');
  return NAMA_HALAMAN[file] || file || 'halaman';
}
function linkHalaman(h, kecil) {
  if (!h) return '';
  const file = String(h).split('?')[0].replace(/^\.?\//, '');
  const pad = kecil ? '3px 8px' : '6px 12px';
  const fs = kecil ? '11px' : '12px';
  return `<a href="./${esc(file)}" target="_blank" rel="noopener" ` +
    `style="display:inline-block;padding:${pad};font-size:${fs};background:#1d4ed8;color:#fff;` +
    `border-radius:6px;text-decoration:none;font-weight:600;">` +
    `Buka halaman ${esc(namaHalaman(file))}</a>`;
}

const PANDUAN = [
  {
    id: 'do_issued',
    pilihan: 'Salah input Delivery Order (DO) — barang belum diserahkan',
    judul: 'Salah input Delivery Order (DO)',
    ringkas: 'DO berstatus <b>issued</b> belum mengurangi stok dan belum membuat jurnal, jadi aman dibatalkan lalu dibuat ulang.',
    langkah: [
      { teks: 'Buka halaman <b>Delivery</b>, lalu cari baris DO yang salah.', halaman: 'delivery.html' },
      { teks: 'Klik tombol <b>Cancel DO</b> di baris DO itu, tulis alasannya (mis. "salah qty"), lalu OK.' },
      { teks: 'Aplikasi melepas stok yang ditahan DO itu dan <b>otomatis menerbitkan DO baru</b> untuk SO yang masih approved. Kalau DO baru juga salah, ulangi langkah 2.' },
      { teks: 'Kalau SO-nya juga salah (item / qty / harga), batalkan juga SO-nya — lihat panduan <b>Salah input Sales Order</b>.' }
    ],
    batas: [
      'Tombol <b>Cancel DO</b> hanya untuk DO berstatus <b>issued</b>.',
      'Kalau DO sudah <b>Delivered</b> (stok sudah berkurang & jurnal sudah terbentuk), belum ada tombol pembaliknya — lihat panduan <b>DO sudah terlanjur Delivered</b>.'
    ],
    contohCari: 'DO-202612'
  },
  {
    id: 'do_delivered',
    pilihan: 'DO sudah terlanjur "Mark Delivered" (stok & jurnal sudah terbentuk)',
    judul: 'DO sudah terlanjur "Mark Delivered"',
    ringkas: 'Belum ada tombol pembalik resmi untuk DO <b>delivered</b>. Jangan hapus data di SQL Editor — saldo stok, jurnal, dan piutang bisa tidak sinkron.',
    langkah: [
      { teks: 'Cari dokumennya di <b>Langkah 2</b> (ketik nomor DO, mis. <b>DO-202612-0003</b>), lalu klik <b>Peta Dampak</b>.' },
      { teks: 'Lihat daftar <b>Urutan Perbaikan</b>: catat semua dokumen yang muncul (DO, jurnal penjualan, SO, invoice) beserta tanggal dan apa yang salah.' },
      { teks: 'Laporkan ke pengembang untuk dibuatkan koreksi resmi (pembalik DO delivered = rencana Fase 2).' },
      { teks: 'Sampai koreksi selesai: <b>jangan input ulang</b> transaksi yang sama supaya tidak dobel.' }
    ],
    batas: [
      'DO delivered sudah membuat mutasi stok, jurnal penjualan, dan tagihan piutang — tidak boleh dihapus sebagian-sebagian.'
    ],
    contohCari: 'DO-202612'
  },
  {
    id: 'so',
    pilihan: 'Salah input Sales Order (SO)',
    judul: 'Salah input Sales Order (SO)',
    ringkas: 'Cara membetulkan tergantung status SO-nya.',
    langkah: [
      { teks: '<b>Draft</b> — buka halaman <b>Sales Order</b>, klik <b>Edit</b> untuk memperbaiki atau <b>Batal</b> untuk membatalkan SO.', halaman: 'sales-order.html' },
      { teks: '<b>Menunggu approval</b> — buka halaman <b>Approval</b> (tab <b>Sales Order</b>), klik <b>Reject</b>. SO kembali menjadi draft dan bisa diedit.', halaman: 'approval.html' },
      { teks: '<b>Sudah approved</b> (barang belum diserahkan) — di halaman Approval klik <b>Void</b>. Semua DO issued milik SO itu ikut dibatalkan dan stoknya dilepas.' },
      { teks: 'Setelah SO dibatalkan, buat SO baru dengan data yang benar.' }
    ],
    batas: [
      '<b>Void</b> hanya untuk SO berstatus approved atau menunggu approval (barang belum keluar).',
      'SO yang sudah delivered/posted belum bisa di-void.'
    ],
    contohCari: 'SO-202612'
  },
  {
    id: 'jurnal',
    pilihan: 'Salah input jurnal',
    judul: 'Salah input jurnal',
    ringkas: 'Yang disarankan adalah <b>Reversal</b> (jurnal balik) agar jejak audit tetap ada; <b>Hapus</b> hanya untuk superadmin.',
    langkah: [
      { teks: 'Buka halaman <b>Jurnal</b>, cari nomor jurnalnya (mis. <b>JV-202612-0001</b>).', halaman: 'journal.html' },
      { teks: 'Klik tombol <b>Reversal</b> — aplikasi membuat jurnal balik bertanggal hari ini; jurnal asli tetap tersimpan.' },
      { teks: 'Khusus superadmin: tombol <b>Hapus</b> menghapus jurnal permanen. Bila jurnal itu punya pasangan reversal, pasangannya ikut dihapus.' },
      { teks: 'Jurnal pembayaran (<b>PAY-*</b> di Hutang, <b>REC-*</b> di Piutang) dan jurnal dokumen (DO / PO / opname / blending) lebih baik dibatalkan dari halaman asalnya.' }
    ],
    batas: [
      'Periode tanggal jurnal yang dikunci akan <b>menolak</b> reversal / hapus — buka kunci periode dulu.',
      'Jurnal yang terikat dokumen (DO, PO, opname, blending, pembayaran) ditolak bila dihapus dari halaman Jurnal.'
    ],
    contohCari: 'JV-202612'
  },
  {
    id: 'piutang',
    pilihan: 'Salah catat pembayaran piutang (pelunasan)',
    judul: 'Salah catat pembayaran piutang',
    ringkas: 'Pembayaran dihapus dari halaman <b>Piutang</b>, bukan dari halaman Jurnal.',
    langkah: [
      { teks: 'Buka halaman <b>Piutang</b>, klik tab <b>Pembayaran</b>.', halaman: 'piutang.html' },
      { teks: 'Cari baris pembayarannya, klik tombol <b>Hapus</b>, lalu konfirmasi.' },
      { teks: 'Jurnal penerimaan (<b>REC-*</b>) dihapus dan status invoice dihitung ulang. Bila satu jurnal REC memuat beberapa invoice, semua pembayaran di jurnal itu ikut terhapus.' }
    ],
    batas: [
      'Pembayaran di periode yang sudah dikunci akan ditolak — buka kunci periode dulu.',
      'Baris lama tanpa jurnal (sisa impor) dihapus lewat tombol yang sama.'
    ],
    contohCari: 'REC-202612'
  },
  {
    id: 'hutang',
    pilihan: 'Salah catat pembayaran hutang',
    judul: 'Salah catat pembayaran hutang',
    ringkas: 'Pembayaran dihapus dari halaman <b>Hutang</b>; jurnal reversal dibuat otomatis.',
    langkah: [
      { teks: 'Buka halaman <b>Hutang</b>, klik tab <b>Pembayaran</b>.', halaman: 'hutang.html' },
      { teks: 'Cari baris pembayarannya, klik tombol <b>Hapus</b>, lalu konfirmasi. Jurnal reversal dibuat otomatis dan status invoice dikembalikan.' }
    ],
    batas: [
      '<b>Jangan</b> menghapus jurnal <b>PAY-*</b> dari halaman Jurnal — status hutang tidak ikut kembali.'
    ],
    contohCari: 'PAY-202612'
  },
  {
    id: 'stok',
    pilihan: 'Salah tambah stok / koreksi stok',
    judul: 'Salah data stok (Tambah Stok / Koreksi Stok)',
    ringkas: 'Edit / Hapus data stok hanya untuk superadmin; stok dan HPP rata-rata dihitung ulang otomatis.',
    langkah: [
      { teks: 'Buka halaman <b>Inventory</b> → tab <b>Stok &amp; Item</b> → klik nama item untuk membuka kartu stok.', halaman: 'inventory.html' },
      { teks: 'Pada baris <b>Tambah Stok</b> yang salah, klik <b>Edit</b> atau <b>Hapus</b>.' },
      { teks: 'Untuk <b>Koreksi Stok</b>: buka tab <b>Koreksi Stok</b>, cari barisnya, lalu <b>Edit</b> atau <b>Hapus</b>.' },
      { teks: 'Kalau tertulis <b>Jurnal aktif</b> / <b>Sudah</b>: klik tombol <b>Batal</b> di kolom Jurnal dulu (membatalkan posting jurnal, stok tidak berubah), baru Edit / Hapus.' }
    ],
    batas: [
      'Baris bertanda <b>Dokumen</b> / <b>Opname</b> (berasal dari pembelian, produksi, opname, atau DO) tidak bisa diubah dari kartu stok — batalkan dari dokumen asalnya.',
      'Mutasi di periode yang sudah dikunci ditolak.'
    ],
    contohCari: 'SKU-817'
  },
  {
    id: 'opname_kas',
    pilihan: 'Salah opname kas & bank (sudah dieksekusi)',
    judul: 'Salah opname kas & bank',
    ringkas: 'Opname yang sudah dieksekusi bisa dibalik dengan <b>Unpost</b> — jurnal reversal dibuat otomatis.',
    langkah: [
      { teks: 'Buka halaman <b>Opname Kas & Bank</b>.', halaman: 'cash-opname.html' },
      { teks: 'Buka opname yang salah, klik tombol <b>Unpost (Jurnal Reversal)</b>. Jurnal reversal dibuat bertanggal hari ini, status opname menjadi cancelled, jurnal OPK asli tetap tersimpan.' }
    ],
    batas: [
      'Kalau opname masih draft / submitted: cukup <b>Batalkan</b> / <b>Tolak</b> — belum ada jurnal.'
    ],
    contohCari: 'OPK-202612'
  },
  {
    id: 'opname_stok',
    pilihan: 'Salah opname stok massal',
    judul: 'Salah opname stok massal',
    ringkas: 'Draft dan submitted masih bisa dibatalkan; yang sudah dieksekusi belum ada pembaliknya.',
    langkah: [
      { teks: 'Buka halaman <b>Inventory</b> → tab <b>Opname Massal</b>.', halaman: 'inventory.html' },
      { teks: '<b>Draft</b>: perbaiki qty lalu <b>Simpan Draft</b>. <b>Submitted</b>: klik <b>Reject</b> atau <b>Cancel</b>.' },
      { teks: 'Kalau sudah <b>diekesekusi</b>: belum ada tombol pembalik resmi — jangan hapus manual, laporkan ke pengembang.' }
    ],
    batas: [
      'Eksekusi opname membuat koreksi stok + jurnal; pembaliknya = rencana Fase 2.'
    ],
    contohCari: 'OPN-202612'
  },
  {
    id: 'po',
    pilihan: 'Salah Purchase Order (PO) / penerimaan barang',
    judul: 'Salah Purchase Order (PO)',
    ringkas: 'PO yang belum diterima masih bisa diperbaiki atau dibatalkan dari halaman Pembelian.',
    langkah: [
      { teks: 'Buka halaman <b>Pembelian</b>.', halaman: 'pembelian.html' },
      { teks: '<b>Draft / ditolak</b>: klik <b>Ubah</b> untuk memperbaiki atau <b>Hapus</b> untuk membuang PO.' },
      { teks: '<b>Menunggu approval</b>: klik <b>Tolak</b>; atau <b>Batal</b> untuk membatalkan PO.' },
      { teks: '<b>Approved</b> dan belum ada penerimaan: klik <b>Batal</b>.' }
    ],
    batas: [
      'PO yang sudah diterima (<b>partial_received</b> / <b>received</b>) belum bisa dibatalkan — penerimaan barang belum punya pembalik resmi.',
      'Invoice hutang dan penerimaan barang = rencana Fase 2.'
    ],
    contohCari: 'PO-202612'
  },
  {
    id: 'blending',
    pilihan: 'Salah blending (batch sudah diposting)',
    judul: 'Salah blending',
    ringkas: 'Batch blending yang sudah diposting bisa dibatalkan dari tab Blending.',
    langkah: [
      { teks: 'Buka halaman <b>Inventory</b> → tab <b>Blending</b>.', halaman: 'inventory.html' },
      { teks: 'Buka batch yang salah, klik <b>Batalkan Batch</b>, isi alasan, lalu konfirmasi. Jurnal reversal dibuat pada bulan berjalan dan stok bahan / hasil dipulihkan.' }
    ],
    batas: [
      'Hanya batch berstatus posted yang bisa dibatalkan.'
    ],
    contohCari: 'BLD-202612'
  },
  {
    id: 'pr',
    pilihan: 'Salah Payment Request (PR)',
    judul: 'Salah Payment Request (PR)',
    ringkas: 'PR yang sudah dieksekusi dibalik dengan <b>Unpost (Reversal)</b>, bukan dihapus.',
    langkah: [
      { teks: 'Buka halaman <b>Payment Request</b>.', halaman: 'payment-request.html' },
      { teks: '<b>Draft</b>: klik <b>Ubah</b> untuk memperbaiki, atau <b>Batalkan</b>.' },
      { teks: '<b>Submitted</b>: <b>Setujui</b> atau <b>Tolak</b>. <b>Approved</b>: <b>Batalkan</b> bila memang salah.' },
      { teks: '<b>Executed</b>: klik <b>Unpost (Reversal)</b> — jurnal pembalik dibuat dan alokasi pembayaran ikut kembali.' }
    ],
    batas: [
      'PR pembayaran hutang vendor yang sudah dieksekusi <b>tidak boleh dihapus</b> — pakai Unpost.',
      'Superadmin: tombol <b>Hapus (paksa)</b> menghapus PR beserta jurnalnya (kecuali PR vendor yang sudah dieksekusi).'
    ],
    contohCari: 'PR-202612'
  }
];

// ------------------------------------------------------------- PANDUAN (UI)
function isiPilihanKasus() {
  const sel = document.getElementById('pilihKasus');
  if (!sel) return;
  sel.innerHTML = '<option value="">— pilih masalah —</option>' +
    PANDUAN.map(k => `<option value="${esc(k.id)}">${esc(k.pilihan)}</option>`).join('');
}
function renderPanduan(id) {
  const box = document.getElementById('panduanBox');
  if (!box) return;
  state.kasus = id || '';
  const k = PANDUAN.find(x => x.id === id);
  if (!k) { box.innerHTML = ''; return; }

  const langkah = (k.langkah || []).map((s, i) => `
    <div style="display:flex;gap:10px;padding:10px 0;border-top:1px solid #e5e7eb;">
      <div style="flex:0 0 26px;height:26px;border-radius:50%;background:#1d4ed8;color:#fff;
                  font-weight:700;display:flex;align-items:center;justify-content:center;font-size:13px;">
        ${i + 1}
      </div>
      <div style="flex:1;font-size:13px;color:#111827;line-height:1.55;">
        <div>${s.teks}</div>
        ${s.halaman ? `<div style="margin-top:6px;">${linkHalaman(s.halaman)}</div>` : ''}
      </div>
    </div>`).join('');

  const batas = (k.batas || []).map(b => `<li style="margin-bottom:4px;">${b}</li>`).join('');
  const cari = k.contohCari
    ? `<div style="margin-top:10px;font-size:12px;color:#374151;">
         Contoh pencarian: <code>${esc(k.contohCari)}</code>
         <button type="button" class="btn btn-secondary" data-cari-isi="${esc(k.contohCari)}"
                 style="padding:3px 8px;font-size:11px;margin-left:6px;">Isi &amp; cari</button>
       </div>`
    : '';

  box.innerHTML = `
    <div style="border:1px solid #e5e7eb;border-radius:8px;padding:12px 14px;background:#f9fafb;">
      <h4 style="margin:0 0 4px;font-size:15px;">${esc(k.judul)}</h4>
      <p style="margin:0;font-size:13px;color:#374151;">${k.ringkas}</p>
      <div style="margin-top:8px;">${langkah}</div>
      ${batas ? `<div style="margin-top:10px;padding:8px 10px;border-radius:6px;background:#fffbeb;
          border:1px solid #fde68a;font-size:12px;color:#78350f;">
        <b>Batasannya:</b>
        <ul style="margin:4px 0 0 18px;padding:0;">${batas}</ul>
      </div>` : ''}
      ${cari}
      <div style="margin-top:10px;padding-top:8px;border-top:1px dashed #d1d5db;font-size:12px;color:#6b7280;">
        Tidak yakin dokumen mana yang dimaksud? Pakai <b>Langkah 2</b> di bawah: ketik nomornya,
        lalu klik <b>Peta Dampak</b>.
      </div>
    </div>`;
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
  const box = document.getElementById('daftarLangkah');
  const cat = document.getElementById('langkahCatatan');
  const arr = Array.isArray(steps) ? steps : [];
  if (!box) return;
  if (!arr.length) {
    box.innerHTML = '<div style="color:#6b7280;font-size:13px;">Tidak ada langkah.</div>';
    cat.innerHTML = '';
    return;
  }
  box.innerHTML = arr.map(s => {
    const bisa = s.bisa === true;
    const bg = bisa ? '#ecfdf5' : '#fef2f2';
    const garis = bisa ? '#a7f3d0' : '#fecaca';
    const noBg = bisa ? '#065f46' : '#991b1b';
    const rincian = s.detail ? ' <span style="font-size:11px;color:#6b7280;">(baris rincian)</span>' : '';
    const catatan = s.catatan
      ? `<div style="font-size:12px;color:#6b7280;margin-top:5px;">${esc(s.catatan)}</div>`
      : '';
    const rpc = s.rpc
      ? `<div style="font-size:11px;color:#6b7280;margin-top:4px;">RPC: <code>${esc(s.rpc)}</code></div>`
      : '';
    const tombol = s.halaman
      ? `${linkHalaman(s.halaman)}<div style="font-size:11px;color:#6b7280;margin-top:4px;">`
        + `tombol: <b>${esc(s.aksi || '—')}</b></div>`
      : '';
    return `<div style="display:flex;gap:12px;align-items:flex-start;padding:12px;margin-bottom:8px;`
      + `border-radius:8px;background:${bg};border:1px solid ${garis};">
      <div style="flex:0 0 30px;height:30px;border-radius:8px;background:${noBg};color:#fff;
                  font-weight:700;display:flex;align-items:center;justify-content:center;font-size:14px;">
        ${esc(s.no)}
      </div>
      <div style="flex:1;min-width:0;">
        <div style="font-size:14px;font-weight:700;color:#111827;">
          ${esc(s.nomor || ('#' + s.id))}${rincian}
          <span style="font-size:12px;font-weight:400;color:#6b7280;">
            &middot; ${esc(labelTabel(s.tabel))} &middot; id ${esc(s.id)} &middot; kedalaman ${esc(s.kedalaman)}
          </span>
        </div>
        <div style="margin-top:5px;font-size:12px;color:#374151;display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          <span>Tanggal <b>${esc(fmtDate(s.tanggal))}</b></span>
          ${statusPill(s.status)}
          ${bisaBadge(s.bisa)}
        </div>
        <div style="margin-top:6px;font-size:13px;color:#111827;">
          <b>${esc(s.aksi || 'Belum ada tombol resmi.')}</b>
        </div>
        ${catatan}${rpc}
      </div>
      <div style="flex:0 0 auto;text-align:right;">${tombol}</div>
    </div>`;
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
  const cardS = document.getElementById('dampakSimpulCard');
  if (cardS) cardS.style.display = '';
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

  // Langkah 1: pilih masalah -> panduan langkah demi langkah.
  isiPilihanKasus();
  const selKasus = document.getElementById('pilihKasus');
  if (selKasus) {
    selKasus.addEventListener('change', () => renderPanduan(selKasus.value));
  }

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
    if (document.getElementById('daftarLangkah')) document.getElementById('daftarLangkah').innerHTML = '';
    document.getElementById('tbodySimpul').innerHTML = '';
    const cat = document.getElementById('langkahCatatan');
    if (cat) cat.innerHTML = '';
    if (document.getElementById('dampakSimpulCard')) document.getElementById('dampakSimpulCard').style.display = 'none';
    state.hasilCari = [];
    state.peta = null;
    state.akar = null;
    document.getElementById('cariTeks').focus();
  });

  // Satu listener untuk semua tombol "Peta Dampak" / "Jadikan akar" / "Isi & cari".
  document.addEventListener('click', (ev) => {
    if (ev.target && ev.target.closest) {
      const isi = ev.target.closest('button[data-cari-isi]');
      if (isi) {
        const el = document.getElementById('cariTeks');
        if (el) {
          el.value = isi.dataset.cariIsi || '';
          el.focus();
        }
        jalankanCari();
        return;
      }
    }
    const btn = ev.target && ev.target.closest
      ? ev.target.closest('button[data-peta-tabel]')
      : null;
    if (!btn) return;
    bukaPeta(btn.dataset.petaTabel, btn.dataset.petaId);
  });
})();
