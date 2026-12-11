// js/sales-order-page.js
import { requireAuth, logout, getCurrentRole, getSetting } from './auth.js';
import { renderNav, requirePageAccess } from './access.js';
import { hasPermission } from './permissions.js';
// v11.93.1 — data layer partner juga dipakai untuk daftar LOKASI PENGIRIMAN
// (partner_ship_addresses); versi impor disamakan dengan js/master.js.
import { listPartners, listShipAddresses } from './partners.js?v=11.93.1';
import { listItems } from './items.js';
// v11.88 — panel "Kelola Pelanggan & Relasi Sales" sudah pindah ke
// Pengaturan → tab "Sales ↔ Pelanggan"; di halaman ini hanya dipakai untuk
// MEMBACA relasi (membatasi dropdown pelanggan milik role sales).
import { listSalesPartnerLinks } from './sales-partners.js';
import {
  createSO, editSO, submitSO, cancelSO, getSO, listSOs, getPriceForItem,
  listItemsForSODropdown   // daftar alias (nama dagang terdaftar) per item
} from './sales-order.js';
// v11.94.2 — setSOShipAddress TIDAK diimpor statis. Kalau js/sales-order.js di
// server masih versi lama (belum punya fungsi itu), import statis membuat
// SELURUH halaman mati: "does not provide an export named 'setSOShipAddress'".
// Sekarang fungsi itu diimpor dinamis saat dipakai (lihat simpanLokasiKirim),
// jadi halaman SO + simpan draft tetap jalan walau file data layer ketinggalan.
import { supabase } from './supabase-client.js';
// v11.90 — form mini "Tambah Pelanggan Baru" (supervisor & admin/superadmin;
// role sales TIDAK melihatnya karena belum diizinkan menambah partner).
import { mountQuickAddPartner } from './partner-quick-add.js?v=11.92.3';

// ============================================================
// BUILD — naikkan tiap kali file ini diubah, dan samakan ?v= di
// sales-order.html supaya browser tidak memakai modul lama.
// v11.91 — tiap <td> tabel baris item diberi data-label supaya di HP
// (<=640px, tabel berubah jadi kartu dan <thead> disembunyikan oleh
// css/style.css) judul kolom tetap terbaca. Pola sama dengan daftar invoice
// di piutang.html.
// ============================================================
// v11.92 — versi impor partner-quick-add dinaikkan (modal tambah pelanggan
// kini punya Contact person + alamat 3 baris). Tidak ada perubahan lain.
// v11.92.1 — form SO kini menampilkan PRATINJAU data pelanggan yang akan
// tercetak (nama lengkap + 3 baris alamat + Up: contact person + telp);
// dropdown pelanggan tetap ringkas (kode — nama).
// v11.92.3 — pratinjau memakai NAMA CETAK (partners.legal_name) dan menyebut
// nama pendek yang dipakai dropdown kalau keduanya berbeda; modal pelanggan
// cepat ikut memuat field "Nama di dokumen".
// v11.93.1 — form SO punya dropdown LOKASI PENGIRIMAN (satu pelanggan boleh
// punya banyak alamat kirim, mis. PT. SURYA SUPERPLAST SAKTI = C024 dengan
// "Lokasi 1 - Central Bitung" & "Lokasi 2 - Mekar Jaya"). Disimpan lewat RPC
// set_so_ship_address setelah draft tersimpan; kosong = alamat utama partner.
// v11.94.1 — dropdown pelanggan kini punya KOTAK CARI (#partnerSearch):
// daftar pelanggan ratusan baris sulit dicari dengan scroll. Kotak cari
// menyaring opsi dropdown (kode / nama / nama di dokumen / telepon), Enter
// memilih kalau hasilnya tepat satu. Nilai form tetap dari <select>.
// v11.94.2 — setSOShipAddress diimpor DINAMIS (bukan statis) supaya halaman SO
// tidak mati kalau js/sales-order.js di server masih versi lama.
// v11.124 — FORM MATA UANG (SO USD). Form punya pilihan IDR/USD dan kurs
// transaksi. Aturan pemilik (Opsi A): kurs default = kurs KMK
// (tabel tax_exchange_rates via js/tax-rates.js) untuk tanggal SO, dan form
// memberi PERINGATAN kalau kurs transaksi berbeda dari KMK. Harga baris, total,
// dan PPN diisi dalam mata uang SO; setara rupiah hanya ditampilkan sebagai info.
// v11.125 — TIDAK ADA opsi ekspor (keputusan pemilik Des 2026): semua penjualan
// lokal, jadi PPN 11% selalu dipungut walau SO memakai USD. PPN dihitung dari
// DPP dalam mata uang SO; rupiahnya disimpan di ppn_amount_idr oleh RPC submit
// (ppn_amount x kurs transaksi).
// v11.131 — OPSI TANPA PPN. Form punya select #soPpnMode (ppn | non_ppn).
// "non_ppn" dikirim sebagai p_is_export = true ke RPC create/edit SO karena
// SQL-v11.121 membaca sales_orders.is_export untuk menetapkan tarif PPN 0
// (so_recalc_totals), lalu SQL-v11.122 melewati baris Cr 2-1300 di jurnal DO,
// dan invoice/piutang ikut ppn_amount = 0. Tidak ada RPC yang diubah.
// v11.133 — SO yang ditolak approver KEMBALI KE DRAFT (SQL-v11.133), jadi
// daftar SO menampilkan catatan alasan penolakan pada baris draft dan tombol
// Edit / Submit Approval / Batal otomatis muncul lagi (nomor SO tetap).
// v11.135 — NILAI BARIS DIHITUNG DARI SATUAN JUAL (persis). Bug lama: total
// memakai qty_dasar x harga_dasar, sedangkan harga_dasar sudah dibulatkan
// 2 desimal oleh so_line_base() -> 10 Drum x Rp 6.600.000 (isi 185 kg)
// menjadi 1.850 x 35.675,68 = Rp 66.000.008 (lebih Rp 8). Rumus frontend
// sekarang sama dengan RPC create/edit SO versi SQL-v11.135:
//   subtotal = round(sell_qty * sell_unit_price * (1 - diskon%/100), 2)
// v11.137 — OPSI HARGA "INCLUDE PPN". #soPpnMode kini punya 3 nilai:
//   ppn         -> harga jual = DPP, PPN 11% ditambahkan (perilaku lama)
//   include_ppn -> harga jual SUDAH termasuk PPN: harga x qty = grand total
//                  yang dibayar customer; DPP/PPN dihitung di dalamnya
//   non_ppn     -> PPN tidak dipungut (dikirim p_is_export = true)
// "include_ppn" disimpan di kolom baru sales_orders.ppn_included lewat RPC
// set_so_ppn_included SESUDAH draft tersimpan (SQL-v11.137). Semua angka PPN
// final tetap dihitung so_recalc_totals() saat submit approval, sehingga
// form hanya menampilkan pratinjau dengan rumus yang sama.
const BUILD = 'v11.137';
document.body.dataset.build = BUILD;
console.log('[sales-order-page] build', BUILD);

// ============================================================
// STATE
// ============================================================
const state = {
  partners: [],
  partnersById: {},         // v11.92 — untuk pratinjau data cetak pelanggan
  previewPartner: null,     // v11.92 — pelanggan draft lama di luar relasi sales
  shipAddresses: [],        // v11.93.1 — lokasi kirim pelanggan yang dipilih
  shipAddrPartnerId: null,  // v11.93.1 — pemilik daftar shipAddresses di atas
  shipAddrOriginal: null,   // v11.93.1 — ship_addr_id SO saat dibuka (Ubah)
  items: [],
  itemsById: {},
  itemOptions: [],          // opsi nama (flat) per item: nama asli + alias
  lineCount: 0,
  editingId: null,
  ppnRate: 11,
  ppnMode: 'ppn',           // v11.131 — 'ppn' (normal) | 'non_ppn' (tanpa PPN)
  currency: 'IDR',          // v11.124 — mata uang SO (IDR | USD)
  kursKmk: null,            // v11.124 — kurs KMK (tax_exchange_rates) tgl SO
  kursKmkDate: null,        // v11.124 — tanggal berlaku KMK yang dipakai
  kursKmkError: null,       // v11.124 — pesan bila tabel KMK belum bisa dibaca
  role: null,
  perms: { create: false, edit: false, submit: false, cancel: false },
  soList: []                // v11.133 — baris daftar SO terakhir (untuk
                            // konfirmasi submit ulang setelah reject)
};

// ============================================================
// UTIL
// ============================================================
function toast(msg, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = 'toast show' + (isError ? ' error' : '');
  setTimeout(() => el.className = 'toast', 2800);
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
  }[c]));
}
function fmt(n) { return 'Rp ' + Number(n || 0).toLocaleString('id-ID'); }
// v11.124 — format uang mengikuti mata uang SO yang sedang dipilih.
// Angka tetap diformat gaya Indonesia (titik ribuan, koma desimal).
function fmtCur(n, cur = state.currency) {
  const v = Number(n || 0);
  if (String(cur || 'IDR').trim().toUpperCase() === 'USD') {
    return 'USD ' + v.toLocaleString('id-ID', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    });
  }
  return 'Rp ' + v.toLocaleString('id-ID');
}
function isUsdMode() { return state.currency === 'USD'; }
function fmtKurs(n) {
  return 'Rp ' + Number(n || 0).toLocaleString('id-ID', { maximumFractionDigits: 4 });
}
// Kurs transaksi yang sedang diketik operator (0 = belum diisi).
function kursTransaksi() {
  return Number(document.getElementById('soKurs')?.value) || 0;
}
// ============================================================
// v11.131 — PERLAKUAN PPN (ppn | include_ppn | non_ppn)
// ============================================================
// 'non_ppn'     = PPN tidak dipungut (0) → dikirim sebagai p_is_export = true.
// 'include_ppn' = harga jual SUDAH termasuk PPN → dikirim lewat RPC
//                 set_so_ppn_included (sales_orders.ppn_included = true).
// Default selalu 'ppn' supaya SO normal tetap PPN 11% (regresi IDR/USD aman).
function modePpn() {
  const el = document.getElementById('soPpnMode');
  const v = el ? String(el.value || '').trim() : state.ppnMode;
  if (v === 'non_ppn') return 'non_ppn';
  if (v === 'include_ppn') return 'include_ppn';
  return 'ppn';
}
function isNonPpn() { return modePpn() === 'non_ppn'; }
function isIncludePpn() { return modePpn() === 'include_ppn'; }
// Badge daftar SO: menandai transaksi tanpa PPN agar mudah diaudit.
function nonPpnBadge(so) {
  if (!so || !so.is_export) return '';
  return ' <span class="so-badge" style="background:#fef3c7;color:#92400e;'
    + 'padding:2px 6px;border-radius:4px;font-size:11px;font-weight:600;'
    + 'display:inline-block;margin-left:2px;">TANPA PPN</span>';
}
// v11.137 — badge daftar SO untuk harga include PPN (harga sudah termasuk PPN).
function includePpnBadge(so) {
  if (!so || !so.ppn_included) return '';
  return ' <span class="so-badge" style="background:#dbeafe;color:#1e40af;'
    + 'padding:2px 6px;border-radius:4px;font-size:11px;font-weight:600;'
    + 'display:inline-block;margin-left:2px;" '
    + 'title="Harga jual sudah termasuk PPN">INCL. PPN</span>';
}
function fmtDate(d) {
  if (!d) return '—';
  return new Date(d).toLocaleDateString('id-ID', {
    day: '2-digit', month: 'short', year: 'numeric'
  });
}

// v11.133 — catatan penolakan pada SO draft. reject_so() mengembalikan status
// ke 'draft' sambil menyimpan reject_reason/rejected_at, jadi sales tahu apa
// yang harus diperbaiki sebelum submit ulang. Hanya ditampilkan untuk draft;
// setelah submit ulang (pending_approval) catatan ini tidak tampil lagi.
function rejectNote(so) {
  if (!so || so.status !== 'draft' || !so.reject_reason) return '';
  const kapan = so.rejected_at ? ' · ' + fmtDate(so.rejected_at) : '';
  return `<div style="margin-top:6px;font-size:12px;color:#b91c1c;`
    + `background:#fef2f2;border-left:3px solid #ef4444;padding:4px 8px;`
    + `border-radius:4px;">Ditolak: ${esc(so.reject_reason)}${esc(kapan)}`
    + ` — perbaiki lalu ajukan ulang.</div>`;
}

// ============================================================
// v11.88 — NAMA BARANG & SATUAN JUAL DI BARIS SO
// ============================================================
// Aturan nama (keputusan pemilik 04-12-2026):
//   * Default = NAMA ASLI item (items.name apa adanya, mis.
//     "D 40 (ISU) Drum 160 kg"). SEMUA item aktif muncul di dropdown.
//   * Alias (item_display_names, dikurasi lewat DO → Edit Nama) tetap bisa
//     dipilih; kalau dipilih, alias itulah yang tercetak di DO & Invoice.
//   * TIDAK ada lagi opsi "nama beli" / "nama jual" dan TIDAK ada tag
//     "· jual" / "· dagang" / "· beli" di dropdown.
// Kode sumber nama tetap dikirim ke RPC supaya kompatibel dengan data lama:
//   beli   -> items.name          (nama asli)
//   custom -> alias terdaftar     (gate izin SQL-v11.86 tetap berlaku)
const SOURCE_ORIGINAL = 'beli';

// Opsi dropdown = semua item aktif (nama asli, urut SKU) + alias di bawahnya.
function buildItemOptions(items, aliasRows) {
  const base = (items || [])
    .filter(i => i && i.id != null)
    .map(i => ({
      item_id: i.id,
      sku: i.sku || '',
      item_name: i.name || '',
      unit: i.unit || '',
      display_label: `${i.sku || ''} — ${i.name || ''}`,
      display_name: i.name || '',
      display_source: SOURCE_ORIGINAL
    }));

  const aliases = (aliasRows || [])
    .filter(r => r.display_source === 'custom' && r.display_name)
    .map(r => ({
      item_id: r.item_id,
      sku: r.sku || '',
      item_name: r.item_name || '',
      unit: r.unit || '',
      display_label: `${r.sku || ''} — ${r.display_name}`,
      display_name: r.display_name,
      display_source: 'custom'
    }));

  return [...base, ...aliases].sort((a, b) => {
    if (a.sku !== b.sku) return a.sku.localeCompare(b.sku);
    const pa = a.display_source === 'custom' ? 1 : 0;   // nama asli dulu
    const pb = b.display_source === 'custom' ? 1 : 0;
    if (pa !== pb) return pa - pb;
    return String(a.display_label).localeCompare(String(b.display_label));
  });
}

function optionLabel(o) {
  return o.display_label;
}

// ------------------------------------------------------------
// KEMASAN — konvensi sama dengan gudang (js/inventory-page.js):
// unit 'ltr' -> items.packaging_isi_ltr, selain itu packaging_isi_kg.
// ------------------------------------------------------------
const LTR_UNITS = new Set(['ltr', 'liter', 'lt']);

function packInfo(item) {
  if (!item) return { label: 'Drum', isi: 0, baseUnit: '' };
  const baseUnit = String(item.unit || '').trim();
  const isLtr = LTR_UNITS.has(baseUnit.toLowerCase());
  const isi = Number(isLtr ? item.packaging_isi_ltr : item.packaging_isi_kg) || 0;
  const label = String(item.packaging_nama || '').trim() || 'Drum';
  return { label, isi: isi > 0 ? isi : 0, baseUnit };
}

function fmtNum(n, maxFrac = 2) {
  return Number(n || 0).toLocaleString('id-ID', {
    minimumFractionDigits: 0, maximumFractionDigits: maxFrac
  });
}

// "2 drum + 50 kg" / "2 drum" / "50 kg (belum 1 drum)"
function fmtPacks(qtyBase, pack) {
  const q = Number(qtyBase) || 0;
  if (!pack || !pack.isi || q <= 0) return '';
  const packLabel = String(pack.label || 'Drum').toLowerCase();
  const full = Math.floor(q / pack.isi + 1e-9);
  const rest = q - full * pack.isi;
  if (Math.abs(rest) < 1e-6) return `${fmtNum(full)} ${packLabel}`;
  if (full === 0) return `${fmtNum(rest, 4)} ${pack.baseUnit} (belum 1 ${packLabel})`;
  return `${fmtNum(full)} ${packLabel} + ${fmtNum(rest, 4)} ${pack.baseUnit}`;
}

// Perlihatkan nama yang benar-benar akan tercetak di DO & Invoice
function updateDisplayPreview(tr) {
  const el = tr.querySelector('.line-display-preview');
  if (!el) return;
  const sel = tr.querySelector('.line-item');
  const opt = sel && sel.selectedIndex >= 0 ? sel.options[sel.selectedIndex] : null;

  if (!sel || !sel.value || !opt) {
    el.textContent = 'Cetak: —';
    el.className = 'line-display-preview';
    el.removeAttribute('title');
    return;
  }

  const src = opt.dataset.displaySource || SOURCE_ORIGINAL;
  const name = opt.dataset.displayName || '';
  el.innerHTML = `Cetak: <b>${esc(name)}</b>`;
  el.className = 'line-display-preview' + (src === 'custom' ? ' is-alias' : '');
  el.title = src === 'custom'
    ? `Nama yang tercetak di DO & Invoice: ${name} (alias terdaftar)`
    : `Nama yang tercetak di DO & Invoice: ${name} (nama asli item)`;
}

// Keterangan otomatis di bawah pilihan satuan:
//   satuan kg/ltr -> jumlah drum; satuan drum -> padanan kg/ltr.
function updatePackHint(tr) {
  const el = tr.querySelector('.line-pack-hint');
  if (!el) return;
  const itemId = Number(tr.querySelector('.line-item')?.value) || 0;
  const item = state.itemsById[itemId];
  const pack = packInfo(item);
  const unitSel = tr.querySelector('.line-unit');
  const sellUnit = unitSel ? unitSel.value : 'base';
  const qty = Number(tr.querySelector('.line-qty')?.value) || 0;

  el.className = 'line-pack-hint';
  if (!itemId) { el.textContent = '—'; el.className = 'line-pack-hint is-empty'; return; }
  if (!pack.isi) {
    el.textContent = 'isi kemasan belum diisi';
    el.className = 'line-pack-hint is-empty';
    return;
  }

  const packLabel = String(pack.label || 'Drum').toLowerCase();
  if (sellUnit === 'drum') {
    el.innerHTML = qty > 0
      ? `= <b>${fmtNum(qty * pack.isi, 4)} ${esc(pack.baseUnit)}</b>`
      : `1 ${esc(packLabel)} = ${fmtNum(pack.isi, 4)} ${esc(pack.baseUnit)}`;
    return;
  }

  const txt = qty > 0
    ? fmtPacks(qty, pack)
    : `1 ${packLabel} = ${fmtNum(pack.isi, 4)} ${pack.baseUnit}`;
  el.innerHTML = `= <b>${esc(txt)}</b>`;
}


// ============================================================
// INIT
// ============================================================
(async () => {
  const user = await requireAuth();
  if (!user) return;

  state.role = await requirePageAccess('sales-order');
  if (!state.role) return;

  document.getElementById('logoutBtn').addEventListener('click', logout);
  await renderNav(document.getElementById('mainNav'), 'sales-order');

  state.perms.create = await hasPermission('sales.order.create');
  state.perms.edit   = await hasPermission('sales.order.edit');
  state.perms.submit = await hasPermission('sales.order.submit');
  state.perms.cancel = await hasPermission('sales.order.cancel');

  // v11.88 — panel Kelola Pelanggan & Relasi Sales DIHAPUS dari halaman ini
  // (fiturnya ada di Pengaturan → tab "Sales ↔ Pelanggan"). Relasi tetap
  // dibaca untuk membatasi dropdown pelanggan milik role sales.

  if (!state.perms.create) {
    document.getElementById('form-so').style.display = 'none';
    document.getElementById('formTitle').textContent = 'Tidak ada akses membuat SO';
  } else {
    const ppnStr = await getSetting('ppn_rate');
    state.ppnRate = Number(ppnStr) || 11;
    await loadMaster();

    // v11.90 — supervisor (serta admin/superadmin) boleh menambah pelanggan
    // baru langsung dari form SO. Master tetap hanya admin/superadmin.
    mountQuickAddPartner({
      button: document.getElementById('addPartnerBtn'),
      role: state.role,
      onToast: (msg) => toast(msg),
      onCreated: async (p) => {
        // v11.94.1 — kosongkan kotak cari dulu supaya pelanggan baru (yang
        // mungkin tidak cocok kata kunci terakhir) tetap muncul di dropdown.
        clearPartnerSearch(true);
        await loadMaster();                    // dropdown memuat pelanggan baru
        const sel = document.getElementById('partnerSelect');
        if (sel) sel.value = String(p.id);     // langsung terpilih
        renderPartnerPreview();                // v11.92 — pratinjau data cetak
        // v11.93.1 — pelanggan baru pasti belum punya lokasi kirim; dropdown
        // di-reset supaya tidak membawa pilihan milik pelanggan sebelumnya.
        await renderShipAddrSelect(p.id, null);
      }
    });

    document.querySelector('[name=so_date]').value = new Date().toISOString().slice(0, 10);
    document.getElementById('addLineBtn').addEventListener('click', () => addLine());
    document.getElementById('cancelBtn').addEventListener('click', resetForm);
    document.getElementById('form-so').addEventListener('submit', onSubmit);
    // v11.124 — mata uang & kurs. v11.125 — tanpa opsi ekspor.
    // Ganti mata uang → kurs dikosongkan lalu diisi ulang dari KMK (IDR: nol).
    const curSelEl = document.getElementById('soCurrency');
    if (curSelEl) {
      curSelEl.addEventListener('change', async () => {
        const curBaru = String(curSelEl.value || 'IDR').trim().toUpperCase();
        const rowsHarga = [...document.querySelectorAll('#soLines .so-line-row')]
          .filter(r => (Number(r.querySelector('.line-price')?.value) || 0) > 0);

        // Harga IDR dan USD tidak bisa dikonversi otomatis (beda price list).
        // Tawarkan: kosongkan harga & ambil ulang dari price list mata uang baru.
        let kosongkan = false;
        if (rowsHarga.length) {
          kosongkan = confirm(`Mata uang diganti ke ${curBaru}. Harga ${rowsHarga.length} baris masih dalam mata uang lama.`
            + `\n\nOK = kosongkan harga & ambil ulang dari price list ${curBaru}.`
            + '\nBatal = biarkan harga apa adanya (periksa manual).');
        }
        if (kosongkan) {
          rowsHarga.forEach(r => {
            r.querySelector('.line-price').value = '';
            r.dataset.hasPrice = 'false';
            delete r.dataset.plPrice;
            delete r.dataset.plDiscount;
            delete r.dataset.plEffective;
            delete r.dataset.unitPriceHint;
          });
        }

        await syncCurrencyUI({ resetKurs: true });

        if (kosongkan) {
          document.querySelectorAll('#soLines .so-line-row .line-item').forEach(sel => {
            if (sel.value) sel.dispatchEvent(new Event('change', { bubbles: true }));
          });
        }
        recalcTotals();
      });
    }
    const kursElInit = document.getElementById('soKurs');
    if (kursElInit) {
      kursElInit.addEventListener('input', () => {
        renderKursHint();
        recalcTotals();
      });
    }
    const dateElInit = document.querySelector('[name=so_date]');
    if (dateElInit) {
      // Tanggal SO menentukan kurs KMK yang berlaku → ambil ulang saat diubah.
      dateElInit.addEventListener('change', () => {
        if (isUsdMode()) applyCurrencyUI({ resetKurs: true });
      });
    }
    applyCurrencyUI();
    // v11.131 — ganti perlakuan PPN → total, info PPN, dan setara rupiah
    // dihitung ulang. state.ppnMode disimpan untuk pemakaian lain.
    const ppnSelEl = document.getElementById('soPpnMode');
    if (ppnSelEl) {
      ppnSelEl.addEventListener('change', () => {
        state.ppnMode = modePpn();
        recalcTotals();
      });
    }
    // v11.93.1 — ganti lokasi kirim: catatan alamat + pratinjau ikut berubah.
    // Dipasang dengan penjaga supaya halaman lama (cache) tidak ikut rusak.
    const shipSelEl = document.getElementById('soShipAddr');
    if (shipSelEl) {
      shipSelEl.addEventListener('change', () => {
        updateShipAddrNote();
        renderPartnerPreview();
      });
    }
    addLine();
  }

  await renderSOList();
})();

// ============================================================
// LOAD MASTER
// ============================================================
async function loadMaster() {
  const [parts, its] = await Promise.all([
    listPartners('customer'),
    listItems()
  ]);
  state.items = its;
  state.itemsById = Object.fromEntries(its.map(i => [i.id, i]));

  // v11.88 — dropdown = NAMA ASLI semua item aktif + alias terdaftar.
  // RPC list_items_for_so_dropdown() hanya dipakai untuk alias (butuh
  // item_display_names); baris 'beli'/'jual' dari RPC diabaikan.
  let aliasRows = [];
  try {
    aliasRows = await listItemsForSODropdown(null);
  } catch (err) {
    console.warn('[sales-order-page] gagal memuat alias item:', err?.message || err);
  }
  state.itemOptions = buildItemOptions(its, aliasRows);

  let visiblePartners = parts;
  if (state.role === 'sales') {
    const { data: { session } } = await supabase.auth.getSession();
    // v11.78 — lewat data layer js/sales-partners.js (bukan query langsung)
    const rel = await listSalesPartnerLinks(session.user.id);
    const allowed = new Set(rel.map(r => r.partner_id));
    visiblePartners = parts.filter(p => allowed.has(p.id));
  }
  state.partners = visiblePartners;
  state.partnersById = Object.fromEntries(visiblePartners.map(p => [String(p.id), p]));

  // v11.77 — partner type 'both' (customer & vendor) ikut tampil; diberi tanda
  // supaya user tahu partner itu juga terdaftar sebagai vendor.
  // v11.94.1 — opsi dropdown dibangun lewat renderPartnerOptions() supaya kotak
  // cari (#partnerSearch) bisa menyaring daftar tanpa menghapus pilihan aktif.
  // Kata kunci yang sedang diketik dipertahankan saat daftar dimuat ulang.
  const sel = document.getElementById('partnerSelect');
  const searchEl = document.getElementById('partnerSearch');
  renderPartnerOptions(searchEl ? searchEl.value : '');
  bindPartnerSearch();

  // v11.92 — dropdown sengaja memakai label pendek (kode — nama). Data yang
  // DICETAK (nama lengkap + 3 baris alamat + contact person) ditampilkan di
  // panel pratinjau di bawah dropdown supaya operator bisa memastikannya
  // sebelum menyimpan SO.
  if (sel && !sel.dataset.previewBound) {
    // v11.93.1 — ganti pelanggan harus ikut memuat ulang daftar lokasi kirim.
    sel.addEventListener('change', onPartnerChange);
    sel.dataset.previewBound = '1';
  }
  renderPartnerPreview();
}

// v11.93.1 — pelanggan diganti lewat dropdown:
// pratinjau data cetak diperbarui, lalu dropdown LOKASI PENGIRIMAN diisi ulang
// dari partner_ship_addresses milik pelanggan baru (pilihan lama dibuang).
async function onPartnerChange() {
  renderPartnerPreview();
  await renderShipAddrSelect(document.getElementById('partnerSelect').value, null);
}

// Pratinjau data pelanggan yang akan tercetak di Invoice & DO.
// Urutannya sama dengan blok "Ditagihkan Kepada" / "Kepada" pada halaman cetak:
// nama → alamat baris 1/2/3 → Up: contact person → Telp.
function renderPartnerPreview() {
  const box = document.getElementById('partnerPreview');
  const sel = document.getElementById('partnerSelect');
  if (!box || !sel) return;

  const p = state.partnersById[String(sel.value)] || state.previewPartner;
  if (!p || String(p.id ?? sel.value) !== String(sel.value)) {
    box.innerHTML = ''; box.hidden = true; return;
  }

  // v11.93.1 — kalau LOKASI PENGIRIMAN dipilih, alamat lokasi itulah yang
  // dicetak di DO/Invoice (bukan alamat utama partner). Pilihan hanya dipakai
  // kalau daftar lokasi yang dimuat memang milik pelanggan ini.
  const shipSel = document.getElementById('soShipAddr');
  const ship = (shipSel && state.shipAddrPartnerId
      && String(state.shipAddrPartnerId) === String(p.id))
    ? state.shipAddresses.find(a => String(a.id) === String(shipSel.value))
    : null;

  const sumberAlamat = ship
    ? [ship.addr1, ship.addr2, ship.addr3]
    : [p.address, p.address2, p.address3];
  const lines = sumberAlamat
    .map(v => String(v ?? '').trim())
    .filter(Boolean);
  const cp    = String((ship ? ship.contact_person : p.contact_person) ?? '').trim();
  const phone = String((ship ? ship.phone : p.phone) ?? '').trim();

  const rincian = [];
  const namaCetak = String(p.legal_name ?? '').trim() || String(p.name ?? '').trim();
  const namaPendek = String(p.name ?? '').trim();
  if (ship) rincian.push('Lokasi kirim: ' + esc(ship.label));
  lines.forEach(l => rincian.push(esc(l)));
  if (cp)    rincian.push('Up: ' + esc(cp));
  if (phone) rincian.push('Telp: ' + esc(phone));

  box.innerHTML =
    `<div class="partner-preview-title">Data yang tercetak di Invoice / DO</div>
     <div class="partner-preview-name">${esc(namaCetak)}</div>
     ${namaCetak !== namaPendek
        ? `<div class="partner-preview-line" style="color:#6b7280;">(nama di dropdown: ${esc(namaPendek)})</div>`
        : ''}
     ${rincian.length
        ? rincian.map(r => `<div class="partner-preview-line">${r}</div>`).join('')
        : '<div class="partner-preview-line partner-preview-empty">Alamat &amp; kontak belum diisi — lengkapi di Master Data → Partner.</div>'}`;
  box.hidden = false;
}

// ============================================================
// LOKASI PENGIRIMAN (v11.93.1)
// ============================================================
// Diisi tiap pelanggan dipilih / draft dibuka. Sumber: partner_ship_addresses
// (SQL-v11.93 BAGIAN 1) lewat listShipAddresses(partnerId, {activeOnly:true}).
// Pelanggan tanpa lokasi -> baris disembunyikan dan SO memakai alamat utama
// partner, sama seperti sebelum fitur ini ada (tidak ada perubahan perilaku).
async function renderShipAddrSelect(partnerId, selectedId = null) {
  const row  = document.getElementById('shipAddrRow');
  const sel  = document.getElementById('soShipAddr');
  const note = document.getElementById('soShipAddrNote');
  if (!row || !sel) return;

  state.shipAddrPartnerId = partnerId ? Number(partnerId) : null;
  state.shipAddresses = [];

  const kosong = () => {
    sel.innerHTML = '<option value="">Alamat utama partner (tanpa lokasi khusus)</option>';
    row.style.display = 'none';
    if (note) note.textContent = '';
  };

  if (!partnerId) { kosong(); renderPartnerPreview(); return; }

  let rows = [];
  try {
    rows = await listShipAddresses(partnerId, { activeOnly: true });
  } catch (err) {
    // Tabel lokasi belum siap (SQL-v11.93 BAGIAN 1 belum dijalankan) atau RLS
    // menolak: jangan gagalkan pembuatan SO, cukup pakai alamat utama partner.
    console.warn('[sales-order-page] gagal memuat lokasi pengiriman:', err?.message || err);
    kosong();
    renderPartnerPreview();
    return;
  }

  state.shipAddresses = rows;
  if (!rows.length) { kosong(); renderPartnerPreview(); return; }

  sel.innerHTML = '<option value="">Alamat utama partner (tanpa lokasi khusus)</option>' +
    rows.map(a => `<option value="${a.id}">${shipAddrOptionLabel(a)}</option>`).join('');
  row.style.display = '';

  // Urutan pilihan: lokasi tersimpan (mode Ubah) -> lokasi bertanda Utama.
  const def = rows.find(a => a.is_default);
  let want = (selectedId !== null && selectedId !== undefined && selectedId !== '')
    ? String(selectedId)
    : (def ? String(def.id) : '');
  if (![...sel.options].some(o => o.value === want)) want = '';
  sel.value = want;

  updateShipAddrNote();
  renderPartnerPreview();
}

// Label ringkas di dropdown. Tanda "(utama)" membantu operator melihat lokasi
// yang otomatis dipakai kalau SO tidak memilih apa pun.
function shipAddrOptionLabel(a) {
  const base = esc(a.label || `Lokasi #${a.id}`);
  return a.is_default ? base + ' (utama)' : base;
}

// Keterangan di bawah dropdown: alamat lengkap lokasi yang sedang dipilih,
// supaya operator tidak perlu membuka Master untuk memastikan tujuan kirim.
function updateShipAddrNote() {
  const sel  = document.getElementById('soShipAddr');
  const note = document.getElementById('soShipAddrNote');
  if (!sel || !note) return;

  const a = state.shipAddresses.find(x => String(x.id) === String(sel.value));
  if (!a) {
    note.textContent = state.shipAddresses.length
      ? 'Barang dikirim ke alamat utama/penagihan partner (lihat pratinjau di bawah).'
      : '';
    return;
  }
  const alamat = [a.addr1, a.addr2, a.addr3]
    .map(v => String(v ?? '').trim()).filter(Boolean).join(' • ');
  const cp = String(a.contact_person ?? '').trim();
  const ph = String(a.phone ?? '').trim();
  note.textContent = 'Kirim ke: ' + (alamat || '(alamat lokasi belum diisi)')
    + (cp ? ' — Up: ' + cp : '')
    + (ph ? ' — Telp: ' + ph : '');
}

// v11.93.1 — pembungkus RPC lokasi kirim. Kegagalan di sini TIDAK boleh
// membatalkan SO yang sudah tersimpan (draft tetap ada; hanya catatan lokasi
// kirimnya belum tersimpan). Pesan dari RPC sudah Bahasa Indonesia.
// v11.94.2 — fungsi data layer diambil lewat import dinamis + dicek dulu, supaya
// halaman tetap hidup kalau js/sales-order.js di server belum versi v11.93.1.
async function simpanLokasiKirim(soId, shipAddrId) {
  try {
    const mod = await import('./sales-order.js');
    if (typeof mod.setSOShipAddress !== 'function') {
      throw new Error('js/sales-order.js di server masih versi lama '
        + '(belum ada setSOShipAddress). Deploy ulang file js/sales-order.js.');
    }
    await mod.setSOShipAddress(soId, shipAddrId);
    return true;
  } catch (err) {
    toast('SO tersimpan, tetapi lokasi pengiriman gagal disimpan: '
      + (err?.message || err), true);
    return false;
  }
}

// v11.137 — pembungkus RPC perlakuan PPN (harga include PPN). Sama seperti
// simpanLokasiKirim: kegagalan di sini TIDAK membatalkan draft yang sudah
// tersimpan, tetapi diberitahukan ke operator karena artinya SO akan dihitung
// PPN normal (bukan include PPN) saat submit.
// Import dinamis supaya halaman tetap hidup bila js/sales-order.js di server
// belum versi v11.137.
async function simpanPpnIncluded(soId, ppnIncluded) {
  try {
    const mod = await import('./sales-order.js');
    if (typeof mod.setSOPpnIncluded !== 'function') {
      throw new Error('js/sales-order.js di server masih versi lama '
        + '(belum ada setSOPpnIncluded). Deploy ulang file js/sales-order.js.');
    }
    await mod.setSOPpnIncluded(soId, ppnIncluded);
    return true;
  } catch (err) {
    toast('SO tersimpan, tetapi perlakuan PPN (include PPN) gagal disimpan: '
      + (err?.message || err), true);
    return false;
  }
}

// Label partner dipakai dropdown pelanggan di form SO.
// Partner lama `code`-nya NULL → tampilkan nama saja (tanpa " — " menggantung).
function partnerLabel(p) {
  const base = esc(p.code ? `${p.code} — ${p.name}` : p.name);
  const tanda = p.type === 'both' ? ' (customer &amp; vendor)' : '';
  return base + tanda;
}

// ============================================================
// v11.94.1 — PENCARIAN PELANGGAN
// Dropdown pelanggan berisi ratusan baris sehingga sulit dicari dengan scroll.
// Solusi: kotak cari #partnerSearch MENYARING opsi <select> (bukan membuat
// dropdown baru), jadi nilai form, atribut `required`, dan kode simpan tidak
// berubah sama sekali.
// ============================================================

// Normalisasi untuk pencarian: huruf kecil + buang aksen, supaya
// "SURYA" / "surya" / "Súrya" sama-sama cocok.
function normalizeSearch(s) {
  return String(s ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

// Satu pelanggan cocok kalau SEMUA kata kunci muncul di kode/nama/nama dokumen/
// telepon. Jadi "surya bitung" hanya menampilkan pelanggan yang cocok keduanya.
function partnerMatchesQuery(p, qWords) {
  if (!qWords.length) return true;
  const hay = normalizeSearch([p.code, p.name, p.legal_name, p.phone].filter(Boolean).join(' '));
  return qWords.every(w => hay.includes(w));
}

function partnerSearchWords(query) {
  return normalizeSearch(query).split(/\s+/).filter(Boolean);
}

// Pelanggan yang lolos kata kunci saat ini (dipakai juga oleh tombol Enter).
function filterPartners(query) {
  const qWords = partnerSearchWords(query);
  return state.partners.filter(p => partnerMatchesQuery(p, qWords));
}

function syncPartnerSearchClear() {
  const input = document.getElementById('partnerSearch');
  const btn = document.getElementById('partnerSearchClear');
  if (!input || !btn) return;
  btn.style.display = input.value ? 'block' : 'none';
}

// Bangun ulang opsi <select> sesuai kata kunci. Pilihan yang sedang aktif
// SELALU dipertahankan walau tidak cocok kata kunci, supaya pelanggan pada
// draft yang sedang diedit tidak hilang diam-diam.
function renderPartnerOptions(query = '') {
  const sel = document.getElementById('partnerSelect');
  if (!sel) return;

  const current = sel.value;
  const list = filterPartners(query);

  let html = '<option value="">— pilih pelanggan —</option>';
  if (current && !list.some(p => String(p.id) === current)) {
    const cur = state.partnersById[current];
    if (cur) html += `<option value="${cur.id}">${partnerLabel(cur)} • terpilih</option>`;
  }
  html += list.map(p => `<option value="${p.id}">${partnerLabel(p)}</option>`).join('');
  sel.innerHTML = html;
  sel.value = current;   // pertahankan pilihan lama kalau opsinya masih ada

  const info = document.getElementById('partnerSearchInfo');
  if (info) {
    const total = state.partners.length;
    if (!partnerSearchWords(query).length) {
      info.textContent = total
        ? `${total} pelanggan — ketik untuk menyaring`
        : 'Belum ada pelanggan yang bisa dipilih.';
    } else if (!list.length) {
      info.innerHTML = `Tidak ada pelanggan cocok dengan “${esc(query.trim())}”.`;
    } else if (list.length === 1) {
      info.innerHTML = `1 pelanggan cocok — tekan <b>Enter</b> untuk memilih.`;
    } else {
      info.textContent = `${list.length} dari ${total} pelanggan cocok`;
    }
  }
  syncPartnerSearchClear();
}

// Kosongkan kotak cari + tampilkan lagi seluruh daftar pelanggan.
// Param `resetSelection = true` juga mengosongkan pilihan pelanggan (dipakai saat
// form di-reset, saat draft dibuka lewat Ubah, dan setelah pelanggan baru dibuat).
// Tombol × memakai default (false) supaya pilihan yang sudah dibuat tidak hilang.
function clearPartnerSearch(resetSelection = false) {
  const input = document.getElementById('partnerSearch');
  if (input) input.value = '';
  const sel = document.getElementById('partnerSelect');
  // Pilihan dikosongkan SEBELUM render supaya opsi "• terpilih" milik pelanggan
  // sebelumnya tidak tertinggal di daftar.
  if (resetSelection && sel) sel.value = '';
  renderPartnerOptions('');
}

// Satu kali pasang event: ketik = saring, Enter = pilih kalau hasilnya satu,
// Escape = bersihkan, tombol × = bersihkan.
function bindPartnerSearch() {
  const input = document.getElementById('partnerSearch');
  if (input && !input.dataset.searchBound) {
    input.addEventListener('input', () => renderPartnerOptions(input.value));
    input.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();   // jangan men-submit form SO
        const sel = document.getElementById('partnerSelect');
        if (!sel) return;
        const list = filterPartners(input.value);
        if (list.length === 1 && sel.value !== String(list[0].id)) {
          sel.value = String(list[0].id);
          sel.dispatchEvent(new Event('change'));
        }
      } else if (e.key === 'Escape') {
        input.value = '';
        renderPartnerOptions('');
      }
    });
    input.dataset.searchBound = '1';
  }
  const clearBtn = document.getElementById('partnerSearchClear');
  if (clearBtn && !clearBtn.dataset.searchBound) {
    clearBtn.addEventListener('click', () => {
      clearPartnerSearch();
      const input2 = document.getElementById('partnerSearch');
      if (input2) input2.focus();
    });
    clearBtn.dataset.searchBound = '1';
  }
}

// ============================================================
// BARIS ITEM
// ============================================================
function addLine() {
  state.lineCount++;
  const tbody = document.getElementById('soLines');
  const ph = tbody.querySelector('.so-line-placeholder');
  if (ph) ph.remove();

  const tr = document.createElement('tr');
  tr.className = 'so-line-row';
  tr.dataset.lineId = state.lineCount;
  tr.innerHTML = `
    <td data-label="Item">
      <select class="line-item" required>
        <option value="">— pilih item —</option>
        ${state.itemOptions.map(o =>
          `<option value="${o.item_id}"
                   data-display-source="${esc(o.display_source)}"
                   data-display-name="${esc(o.display_name)}">
             ${esc(optionLabel(o))}
           </option>`
        ).join('')}
      </select>
      <div class="line-display-preview">Cetak: —</div>
    </td>
    <td data-label="Satuan">
      <select class="line-unit" title="Satuan jual baris ini (kg/liter atau kemasan)">
        <option value="base">—</option>
      </select>
      <div class="line-pack-hint is-empty">—</div>
    </td>
    <td class="num" data-label="Qty">
      <input type="number" class="line-qty" placeholder="0" min="0.0001" step="0.0001" required
             style="text-align:right;">
    </td>
    <td class="num" data-label="Harga PL">
      <input type="text" class="pl-readonly" placeholder="—" readonly tabindex="-1">
    </td>
    <td class="num" data-label="Harga Diajukan">
      <input type="number" class="line-price" placeholder="0" min="0" step="0.01" required
             style="text-align:right;">
    </td>
    <td class="num" data-label="Diskon %">
      <input type="number" class="line-disc" placeholder="0" min="0" max="100" step="0.01"
             value="0" style="text-align:right;">
    </td>
    <td class="num" data-label="Harga Efektif">
      <input type="text" class="line-eff" placeholder="0" readonly tabindex="-1">
    </td>
    <td class="line-status" data-label="Status">
      <span class="so-badge ok" style="display:none;">—</span>
    </td>
    <td data-label="Alasan Override">
      <input type="text" class="line-override-reason" placeholder="—" maxlength="200" disabled>
    </td>
    <td data-label="Hapus">
      <button type="button" class="line-remove" title="Hapus">×</button>
    </td>
  `;
  tbody.appendChild(tr);

  tr.querySelector('.line-item').addEventListener('change', onItemChange);
  tr.querySelector('.line-unit').addEventListener('change', () => onUnitChange(tr));
  tr.querySelector('.line-qty').addEventListener('input', () => {
    updatePackHint(tr);
    recalcLine(tr);
    recalcTotals();
  });
  tr.querySelector('.line-price').addEventListener('input', () => {
    recalcLine(tr);
    recalcTotals();
  });
  tr.querySelector('.line-disc').addEventListener('input', () => {
    recalcLine(tr);
    recalcTotals();
  });
  tr.querySelector('.line-remove').addEventListener('click', () => {
    tr.remove();
    recalcTotals();
  });

  recalcLine(tr);
  recalcTotals();
}

// Saat item dipilih → siapkan pilihan satuan, ambil harga price list, auto-isi
async function onItemChange(e) {
  const tr = e.target.closest('tr');
  const sel = e.target;
  const itemId = Number(sel.value) || 0;
  const opt = sel.options[sel.selectedIndex];
  const displaySource = opt?.dataset.displaySource || SOURCE_ORIGINAL;
  const displayName = opt?.dataset.displayName || '';

  // simpan display info di dataset
  tr.dataset.displaySource = displaySource;
  tr.dataset.displayName = displayName;

  // tampilkan nama yang akan tercetak
  updateDisplayPreview(tr);

  // v11.88 — pilihan satuan: satuan dasar item + kemasan (kalau ada isinya)
  fillUnitOptions(tr, 'base');
  updatePackHint(tr);

  if (!itemId) {
    tr.querySelector('.pl-readonly').value = '';
    tr.querySelector('.line-price').value = '';
    tr.querySelector('.line-eff').value = '';
    recalcLine(tr);
    recalcTotals();
    return;
  }

  try {
    // v11.124 — harga price list mengikuti mata uang SO (IDR / USD).
    const pl = await getPriceForItem(itemId, state.currency);
    const plPriceEl = tr.querySelector('.pl-readonly');
    const priceEl = tr.querySelector('.line-price');

    if (!pl || pl.has_price === false) {
      // v11.106 — item tanpa price list tetap boleh dijual: harga diisi manual.
      plPriceEl.value = '—';
      plPriceEl.title = 'Item belum punya price list — isi harga jual manual';
      priceEl.placeholder = 'isi harga';
      tr.dataset.hasPrice = 'false';
      recalcLine(tr);
      recalcTotals();
      return;
    }

    tr.dataset.hasPrice = 'true';
    priceEl.placeholder = '0';
    tr.dataset.plPrice = pl.price;
    tr.dataset.plDiscount = pl.discount_pct;
    tr.dataset.plEffective = pl.effective_price;

    // Harga PL ditampilkan per SATUAN YANG DIPILIH di baris ini.
    const plUnit = targetListPricePerUnit(tr);
    tr.dataset.unitPriceHint = String(plUnit);
    plPriceEl.value = fmtCur(plUnit);
    plPriceEl.title = `Harga: ${fmtCur(pl.price)} per ${tr.dataset.baseUnit || 'satuan'} · Diskon: ${pl.discount_pct}%`;

    if (!priceEl.value || Number(priceEl.value) === 0) {
      priceEl.value = plUnit;
    }

    recalcLine(tr);
    updatePackHint(tr);
    recalcTotals();
  } catch (err) {
    console.error('getPriceForItem:', err);
    toast('Gagal ambil harga price list: ' + (err.message || err), true);
  }
}

// ------------------------------------------------------------
// SATUAN JUAL PER BARIS (v11.88)
//   'base' = satuan dasar item (kg / ltr / pcs) → qty & harga apa adanya
//   'drum' = kemasan master item (packaging_nama + isi) → qty × isi,
//            harga per drum = harga per satuan dasar × isi
// Yang dikirim ke RPC: qty & unit_price dalam satuan DASAR (supaya stok,
// jurnal, HPP, laporan tidak berubah) + sell_unit/sell_qty/sell_unit_price
// sebagai snapshot apa yang disepakati dengan pelanggan.
// ------------------------------------------------------------
function fillUnitOptions(tr, keep = 'base') {
  const sel = tr.querySelector('.line-unit');
  if (!sel) return;
  const itemId = Number(tr.querySelector('.line-item').value) || 0;
  const item = state.itemsById[itemId];
  const pack = packInfo(item);
  const baseUnit = String(item?.unit || pack.baseUnit || '').trim();

  let html = `<option value="base">${esc(baseUnit || '—')}</option>`;
  if (pack.isi > 0) {
    html += `<option value="drum">${esc(pack.label)} ${fmtNum(pack.isi, 4)} ${esc(pack.baseUnit)}</option>`;
  }
  sel.innerHTML = html;
  sel.value = (pack.isi > 0 && keep === 'drum') ? 'drum' : 'base';
  sel.disabled = !itemId;

  tr.dataset.packIsi = String(pack.isi || 0);
  tr.dataset.packLabel = pack.label || '';
  tr.dataset.baseUnit = baseUnit;
  tr.dataset.unitFactor = sel.value === 'drum' ? String(pack.isi) : '1';
}

// Faktor satuan baris → satuan dasar.
function unitFactor(tr) {
  const sellUnit = tr.querySelector('.line-unit')?.value === 'drum' ? 'drum' : 'base';
  if (sellUnit !== 'drum') return 1;
  const isi = Number(tr.dataset.packIsi) || 0;
  return isi > 0 ? isi : 1;
}

// Harga price list per satuan baris (PL master selalu per satuan dasar).
function targetListPricePerUnit(tr) {
  const factor = unitFactor(tr);
  const plEff = tr.dataset.hasPrice === 'true' ? Number(tr.dataset.plEffective) : null;
  if (plEff == null || !Number.isFinite(plEff)) return null;
  return factor === 1 ? plEff : Math.round(plEff * factor * 100) / 100;
}

// Ganti satuan → qty & harga dikonversi supaya nilai totalnya tetap sama.
function onUnitChange(tr) {
  const prevFactor = Number(tr.dataset.unitFactor) || 1;
  const factor = unitFactor(tr);

  if (prevFactor !== factor) {
    const qtyEl = tr.querySelector('.line-qty');
    const qty = Number(qtyEl.value) || 0;
    if (qty > 0) {
      qtyEl.value = Math.round((qty * prevFactor / factor) * 10000) / 10000;
    }

    const priceEl = tr.querySelector('.line-price');
    const price = Number(priceEl.value) || 0;
    const prevHint = Number(tr.dataset.unitPriceHint) || 0;
    const newHint = targetListPricePerUnit(tr);

    if (newHint != null) {
      tr.dataset.unitPriceHint = String(newHint);
      const plEl = tr.querySelector('.pl-readonly');
      const baseUnit = tr.dataset.baseUnit || 'satuan';
      plEl.value = fmtCur(newHint);
      plEl.title = factor === 1
        ? `Harga price list: ${fmtCur(Number(tr.dataset.plEffective))} per ${baseUnit}`
        : `Harga price list ${fmtCur(Number(tr.dataset.plEffective))} per ${baseUnit} × ${fmtNum(factor, 4)} = ${fmtCur(newHint)} per ${tr.dataset.packLabel}`;
      if (!price || Math.abs(price - prevHint) < 0.01) priceEl.value = newHint;
    } else if (price > 0) {
      priceEl.value = Math.round((price * prevFactor / factor) * 100) / 100;
    }

    tr.dataset.unitFactor = String(factor);
  }

  updatePackHint(tr);
  recalcLine(tr);
  recalcTotals();
}

// Hitung harga efektif + badge selisih per baris.
// Harga efektif ditampilkan per SATUAN baris; perbandingan dengan price list
// dan badge selisih memakai satuan DASAR supaya tetap sebanding.
function recalcLine(tr) {
  const hasPrice = tr.dataset.hasPrice === 'true';
  const plEff = hasPrice ? Number(tr.dataset.plEffective) : null;

  const price = Number(tr.querySelector('.line-price').value) || 0;
  const disc = Number(tr.querySelector('.line-disc').value) || 0;
  const factor = unitFactor(tr);
  const priceBase = factor === 1 ? price : Math.round((price / factor) * 100) / 100;
  const eff = price * (1 - disc / 100);
  const effBase = priceBase * (1 - disc / 100);

  const effEl = tr.querySelector('.line-eff');
  effEl.value = eff > 0 ? fmtCur(eff) : '0';
  if (eff > 0) {
    const baseUnit = tr.dataset.baseUnit || 'satuan';
    effEl.title = factor === 1
      ? `Harga efektif ${fmtCur(eff)} per ${baseUnit}`
      : `Harga efektif ${fmtCur(eff)} per ${tr.dataset.packLabel} = ${fmtCur(effBase)} per ${baseUnit}`;
  } else {
    effEl.removeAttribute('title');
  }

  const badgeEl = tr.querySelector('.line-status .so-badge');
  const reasonEl = tr.querySelector('.line-override-reason');

  badgeEl.style.display = 'none';
  badgeEl.className = 'so-badge';
  badgeEl.removeAttribute('title');

  if (!hasPrice) {
    // v11.106 — tanpa price list: baris tetap boleh disimpan, harga manual.
    if (tr.querySelector('.line-item').value) {
      badgeEl.textContent = '⚠ Tanpa PL';
      badgeEl.className = 'so-badge no-pl';
      badgeEl.style.display = 'inline-block';
      badgeEl.title = 'Item belum punya price list. Isi harga jual manual (> 0); SO tetap bisa disimpan.';
    }
    reasonEl.disabled = true;
    reasonEl.value = '';
    return;
  }

  const diff = effBase - plEff;
  const diffPct = plEff > 0 ? (diff / plEff) * 100 : 0;

  if (Math.abs(diff) < 0.01) {
    badgeEl.textContent = '✓ Sesuai';
    badgeEl.className = 'so-badge ok';
    badgeEl.style.display = 'inline-block';
    reasonEl.disabled = true;
    reasonEl.value = '';
  } else if (diff < 0) {
    badgeEl.textContent = `−${Math.abs(diffPct).toFixed(1)}%`;
    badgeEl.className = 'so-badge pending';
    badgeEl.style.display = 'inline-block';
    badgeEl.title = `Di bawah price list: ${fmtCur(diff)} (${diffPct.toFixed(2)}%). Butuh approval.`;
    reasonEl.disabled = false;
  } else {
    badgeEl.textContent = `+${diffPct.toFixed(1)}%`;
    badgeEl.className = 'so-badge pending';
    badgeEl.style.display = 'inline-block';
    badgeEl.title = `Di atas price list: ${fmtCur(diff)} (${diffPct.toFixed(2)}%). Butuh approval.`;
    reasonEl.disabled = false;
  }
}

// ============================================================
// COLLECT LINES
// ============================================================
function collectLines() {
  const rows = document.querySelectorAll('#soLines .so-line-row');
  const lines = [];
  rows.forEach(r => {
    const item_id = Number(r.querySelector('.line-item').value) || null;
    const sell_qty = Number(r.querySelector('.line-qty').value) || 0;
    const sell_unit_price = Number(r.querySelector('.line-price').value) || 0;
    const so_discount_pct = Number(r.querySelector('.line-disc').value) || 0;
    const reason = r.querySelector('.line-override-reason').value.trim() || null;
    if (!item_id && !sell_qty) return;

    // v11.88 — satuan baris dikonversi ke satuan DASAR untuk qty/unit_price
    // (yang dipakai stok, jurnal, HPP & laporan). sell_* = snapshot satuan.
    const sellUnit = r.querySelector('.line-unit')?.value === 'drum' ? 'drum' : 'base';
    const factor = unitFactor(r);
    const qty = sell_qty * factor;
    const unit_price = factor === 1
      ? sell_unit_price
      : Math.round((sell_unit_price / factor) * 100) / 100;

    lines.push({
      item_id,
      qty,
      unit_price,
      so_discount_pct,
      price_override_reason: reason,
      memo: null,
      display_name: r.dataset.displayName || null,
      display_name_source: r.dataset.displaySource || SOURCE_ORIGINAL,
      // snapshot satuan jual (kolom baru di SQL-v11.87)
      sell_unit: sellUnit,
      sell_qty,
      sell_unit_price
    });
  });
  return lines;
}

// ============================================================
// v11.124 — MATA UANG, KURS & PPN  (SQL-v11.120 / v11.121 / v11.122)
// ============================================================
// Aturan pemilik (Opsi A):
//   - Kurs default SO = kurs KMK (tabel public.tax_exchange_rates) untuk
//     tanggal SO; KMK diisi manual di Rekonsiliasi Bank → tab "Kurs Pajak (KMK)".
//   - Operator BOLEH mengubah kurs transaksi, tetapi form WAJIB memperingatkan
//     bahwa PPN (akun 2-1300) dan base jurnal akan ikut kurs transaksi, bukan KMK.
//   - v11.125 — TIDAK ADA ekspor: PPN 11% selalu dipungut, termasuk SO USD
//     (penjualan lokal). RPC submit_sales_order menghitung ppn_amount dalam mata
//     uang SO dan ppn_amount_idr = ppn_amount x kurs.
async function muatKursKmk() {
  const soDate = document.querySelector('[name=so_date]')?.value || null;
  state.kursKmk = null;
  state.kursKmkDate = null;
  state.kursKmkError = null;
  try {
    // Import dinamis: kalau js/tax-rates.js belum ter-deploy, form SO tetap hidup
    // (kurs diisi manual, dengan peringatan bahwa KMK tidak terbaca).
    const mod = await import('./tax-rates.js');
    if (typeof mod.getTaxRate !== 'function') {
      throw new Error('js/tax-rates.js belum punya getTaxRate');
    }
    const kmk = await mod.getTaxRate('USD', soDate);
    if (kmk && kmk.rate_to_idr) {
      state.kursKmk = Number(kmk.rate_to_idr);
      state.kursKmkDate = kmk.rate_date || null;
    }
  } catch (err) {
    console.error('muatKursKmk:', err);
    state.kursKmkError = err?.message || String(err);
  }
}

// Kotak peringatan di bawah grid form (#kursHint).
function renderKursHint() {
  const el = document.getElementById('kursHint');
  if (!el) return;
  if (!isUsdMode()) {
    el.style.display = 'none';
    el.innerHTML = '';
    return;
  }
  const kurs = kursTransaksi();
  const kmk = state.kursKmk;
  el.style.display = '';

  if (!kurs) {
    el.style.background = '#fef3c7';
    el.style.color = '#92400e';
    el.innerHTML = 'Kurs USD belum diisi. Isi <b>kurs transaksi</b> (rupiah per 1 USD) — sebaiknya sama dengan kurs KMK.';
    return;
  }
  if (!kmk) {
    el.style.background = '#fee2e2';
    el.style.color = '#991b1b';
    el.innerHTML = state.kursKmkError
      ? `Kurs KMK tidak bisa dibaca (${esc(state.kursKmkError)}). PPN & base jurnal akan memakai kurs transaksi ${fmtKurs(kurs)}.`
      : `Kurs KMK USD untuk tanggal ini belum ada di database. PPN & base jurnal akan memakai kurs transaksi ${fmtKurs(kurs)} — lengkapi KMK supaya nilai PPN = SPT.`;
    return;
  }
  if (Math.abs(kurs - kmk) < 0.005) {
    el.style.background = '#d1fae5';
    el.style.color = '#065f46';
    el.innerHTML = `✓ Kurs transaksi = kurs KMK ${fmtKurs(kmk)} (berlaku ${fmtDate(state.kursKmkDate)}). PPN & base jurnal memakai kurs ini.`;
    return;
  }
  const selisih = kurs - kmk;
  el.style.background = '#fef3c7';
  el.style.color = '#92400e';
  el.innerHTML = `⚠ Kurs transaksi ${fmtKurs(kurs)} BERBEDA dari kurs KMK ${fmtKurs(kmk)} (berlaku ${fmtDate(state.kursKmkDate)}; selisih ${selisih > 0 ? '+' : '−'}${fmtKurs(Math.abs(selisih))}). `
    + 'PPN yang dipungut dan base jurnal akan memakai <b>kurs transaksi</b>, bukan KMK — nilai PPN di SPT bisa berbeda.';
}

// Sinkronkan seluruh UI sesuai mata uang terpilih + ambil kurs KMK bila USD.
// resetKurs=true → kurs transaksi diisi ulang dari KMK (dipakai saat mata uang
// atau tanggal SO berubah, dan saat form di-reset).
async function syncCurrencyUI({ resetKurs = false } = {}) {
  const selCur = document.getElementById('soCurrency');
  if (!selCur) return;
  state.currency = String(selCur.value || 'IDR').trim().toUpperCase() === 'USD' ? 'USD' : 'IDR';

  const kursEl = document.getElementById('soKurs');
  const kmkEl = document.getElementById('soKursKmkInfo');
  const noteEl = document.getElementById('soKursKmkNote');

  if (kursEl) kursEl.disabled = !isUsdMode();

  if (!isUsdMode()) {
    state.kursKmk = null;
    state.kursKmkDate = null;
    if (kursEl) kursEl.value = '';
    if (kmkEl) {
      kmkEl.value = '—';
      kmkEl.style.color = '';
    }
    if (noteEl) noteEl.textContent = 'Tidak dipakai untuk SO rupiah (kurs = 1).';
  } else {
    await muatKursKmk();
    if (kmkEl) {
      kmkEl.value = state.kursKmk ? fmtKurs(state.kursKmk) : '— belum ada —';
      kmkEl.style.color = state.kursKmk ? '' : '#b91c1c';
    }
    if (noteEl) {
      noteEl.textContent = state.kursKmk
        ? `KMK berlaku ${fmtDate(state.kursKmkDate)}`
        : 'Isi di Rekonsiliasi Bank → tab "Kurs Pajak (KMK)".';
    }
    if (kursEl && (resetKurs || !kursTransaksi()) && state.kursKmk) {
      kursEl.value = String(state.kursKmk);
    }
  }
  renderKursHint();
  recalcTotals();
}

function applyCurrencyUI(opts) {
  syncCurrencyUI(opts).catch(err => console.error('syncCurrencyUI:', err));
}

// ============================================================
// RECALC TOTAL
// ============================================================

// v11.135 — nilai baris dihitung dari SATUAN JUAL (qty & harga yang diketik
// operator), bukan dari qty_dasar x harga_dasar.
//   Satuan dasar (kg/ltr/pcs): sell_qty x sell_unit_price = qty x unit_price
//   Satuan Drum              : sudah pasti harga per drum, jadi tidak perlu
//                              dibagi isi kemasan (pembagian itulah sumber
//                              selisih pembulatan).
// Hasilnya dibulatkan 2 desimal per baris supaya sama dengan tipe kolom
// sales_order_lines.subtotal di database.
function lineAmount(tr) {
  const qty   = Number(tr.querySelector('.line-qty')?.value) || 0;
  const price = Number(tr.querySelector('.line-price')?.value) || 0;
  const disc  = Number(tr.querySelector('.line-disc')?.value) || 0;
  if (qty <= 0 || price <= 0) return 0;
  return Math.round(qty * price * (1 - disc / 100) * 100) / 100;
}

// v11.137 — blok "Perhitungan PPN" pada form (khusus harga include PPN).
// Rumusnya SAMA dengan so_recalc_totals() v11.137 di database:
//   DPP         = round(total / (1 + tarif/100), 2)
//   PPN         = total - DPP      (selisih pembulatan ditampung di PPN)
//   Grand Total = DPP + PPN = total   -> persis sama dengan nilai dibayar.
// Angka ini hanya administrasi pajak; nominal SO tetap total (harga x qty).
function renderPpnCalc({ includePpn, ppnRate, dpp, ppn, cur }) {
  const box = document.getElementById('ppnCalcBox');
  if (!box) return;
  if (!includePpn) {
    box.style.display = 'none';
    return;
  }
  box.style.display = '';

  const set = (id, val) => {
    const el = document.getElementById(id);
    if (el) el.textContent = val;
  };
  const totalPajak = Math.round((dpp + ppn) * 100) / 100;

  set('ppnCalcGrand', fmtCur(totalPajak, cur));
  set('ppnCalcDpp', fmtCur(dpp, cur));
  set('ppnCalcPpn', fmtCur(ppn, cur));
  set('ppnCalcTotal', fmtCur(totalPajak, cur));

  const lbl = document.getElementById('ppnCalcPpnLabel');
  if (lbl) lbl.textContent = `PPN ${ppnRate}% = ${ppnRate}% × DPP`;
  // v11.137 — label DPP ikut tarif dari app_settings (default 11%), bukan
  // angka 111% yang ditulis mati di HTML.
  const dppLbl = document.getElementById('ppnCalcDppLabel');
  if (dppLbl) {
    dppLbl.textContent = ppnRate > 0
      ? `Dasar Pengenaan Pajak (DPP) = grand total / (1 + ${ppnRate}%)`
      : 'Dasar Pengenaan Pajak (DPP) = grand total';
  }

  // Setara rupiah untuk SO valas (info bantu operator, bukan nilai tersimpan).
  const idrNote = document.getElementById('ppnCalcIdrNote');
  if (idrNote) {
    if (cur === 'USD') {
      const kurs = kursTransaksi() || state.kursKmk || 0;
      idrNote.style.display = '';
      idrNote.textContent = kurs > 0
        ? `Setara rupiah @ ${fmtKurs(kurs)}: DPP ${fmt(dpp * kurs)} · PPN ${fmt(ppn * kurs)} · grand total ${fmt(totalPajak * kurs)}`
        : 'Isi kurs transaksi untuk melihat setara rupiah perhitungan pajak.';
    } else {
      idrNote.style.display = 'none';
      idrNote.textContent = '';
    }
  }
}

function recalcTotals() {
  let total = 0;
  document.querySelectorAll('#soLines .so-line-row').forEach(r => {
    // v11.135 — sama dengan RPC create/edit SO: round(sell_qty x
    // sell_unit_price x (1 - diskon/100), 2).
    total += lineAmount(r);
  });

  // v11.124 — semua angka dihitung dalam mata uang SO (IDR atau USD).
  // v11.131 — perlakuan PPN mengikuti select #soPpnMode.
  // v11.137 — TIGA mode:
  //   ppn         -> PPN = DPP x tarif (perilaku v11.125, regresi aman)
  //   non_ppn     -> PPN = 0, grand total = DPP
  //   include_ppn -> harga jual SUDAH termasuk PPN:
  //                  DPP = round(total / (1+tarif/100), 2),
  //                  PPN = total - DPP, grand total = total (nilai dibayar).
  // Nilai rupiah yang disimpan tetap dihitung RPC submit dengan kurs transaksi.
  const cur = state.currency;
  const ppnRate = state.ppnRate;
  const nonPpn = isNonPpn();
  const includePpn = isIncludePpn() && !nonPpn;

  let dpp = total;
  let ppn = 0;
  let grand = total;

  if (includePpn && ppnRate > 0) {
    // v11.137 — PPN dihitung DI DALAM harga; sisa pembulatan masuk PPN
    // supaya DPP + PPN = total persis (sama dengan so_recalc_totals).
    dpp = Math.round((total / (1 + ppnRate / 100)) * 100) / 100;
    ppn = Math.round((total - dpp) * 100) / 100;
    grand = Math.round((dpp + ppn) * 100) / 100 === Math.round(total * 100) / 100
      ? total
      : Math.round((dpp + ppn) * 100) / 100;
  } else if (!nonPpn) {
    // v11.135 — PPN dibulatkan 2 desimal seperti so_recalc_totals()
    // (round(v_total * v_rate / 100, 2)) supaya angka form = angka tersimpan.
    ppn = Math.round(total * ppnRate) / 100;
    grand = total + ppn;
    dpp = total;
  }

  document.getElementById('totalAmount').textContent = fmtCur(total, cur);
  document.getElementById('ppnInfo').innerHTML = nonPpn
    ? `Tanpa PPN (non-PPN) · Grand Total: <b>${fmtCur(grand, cur)}</b>`
    : (includePpn
      ? `Harga sudah termasuk PPN ${ppnRate}% · Grand Total dibayar customer: <b>${fmtCur(grand, cur)}</b>`
      : `PPN ${ppnRate}%: ${fmtCur(ppn, cur)} · Grand Total: <b>${fmtCur(grand, cur)}</b>`);

  // v11.137 — blok "Perhitungan PPN" (hanya mode include PPN).
  renderPpnCalc({ includePpn, ppnRate, dpp, ppn, cur });

  // Setara rupiah = info bantu untuk operator (bukan nilai yang disimpan;
  // nilai rupiah yang tersimpan dihitung RPC dengan kurs SO).
  const idrEl = document.getElementById('totalIdrInfo');
  if (idrEl) {
    if (cur === 'USD') {
      const kurs = kursTransaksi() || state.kursKmk || 0;
      idrEl.style.display = '';
      idrEl.innerHTML = kurs > 0
        ? (nonPpn
          ? `Setara rupiah @ ${fmtKurs(kurs)}: DPP ${fmt(total * kurs)} · grand total ${fmt(grand * kurs)} (tanpa PPN)`
          : (includePpn
            ? `Setara rupiah @ ${fmtKurs(kurs)}: DPP ${fmt(dpp * kurs)} · PPN ${fmt(ppn * kurs)} · grand total ${fmt(grand * kurs)}`
            : `Setara rupiah @ ${fmtKurs(kurs)}: DPP ${fmt(total * kurs)} · PPN ${fmt(ppn * kurs)} · grand total ${fmt(grand * kurs)}`))
        : 'Isi kurs transaksi untuk melihat setara rupiah.';
    } else {
      idrEl.style.display = 'none';
      idrEl.innerHTML = '';
    }
  }
}

// ============================================================
// RESET FORM
// ============================================================
function resetForm() {
  document.getElementById('form-so').reset();
  // v11.94.1 — form.reset() mengosongkan kotak cari, tetapi opsi dropdown
  // masih tersaring; bangun ulang supaya seluruh pelanggan tampil lagi.
  clearPartnerSearch(true);
  document.querySelector('[name=so_date]').value = new Date().toISOString().slice(0, 10);
  document.getElementById('soLines').innerHTML = '';
  state.lineCount = 0;
  state.editingId = null;
  document.getElementById('formTitle').textContent = 'Sales Order Baru';
  document.getElementById('saveBtn').textContent = 'Simpan Draft';
  document.getElementById('cancelBtn').style.display = 'none';
  state.previewPartner = null;               // v11.92 — buang pratinjau draft lama
  renderPartnerPreview();   // v11.92 — sembunyikan pratinjau pelanggan

  // v11.93.1 — kembalikan dropdown lokasi kirim ke keadaan awal.
  state.shipAddresses = [];
  state.shipAddrPartnerId = null;
  state.shipAddrOriginal = null;
  const shipRow = document.getElementById('shipAddrRow');
  if (shipRow) shipRow.style.display = 'none';
  const shipSel = document.getElementById('soShipAddr');
  if (shipSel) {
    shipSel.innerHTML = '<option value="">Alamat utama partner (tanpa lokasi khusus)</option>';
  }
  const shipNote = document.getElementById('soShipAddrNote');
  if (shipNote) shipNote.textContent = '';

  // v11.125 — kembalikan ke IDR (kurs dinonaktifkan lagi).
  // v11.131 — perlakuan PPN kembali ke "Kena PPN (normal)".
  // form.reset() sudah memilih opsi pertama (IDR & PPN normal).
  const ppnSelReset = document.getElementById('soPpnMode');
  if (ppnSelReset) ppnSelReset.value = 'ppn';
  applyCurrencyUI({ resetKurs: true });

  addLine();
}

// ============================================================
// SUBMIT
// ============================================================
async function onSubmit(e) {
  e.preventDefault();
  const f = e.target;
  const btn = document.getElementById('saveBtn');
  const isEditing = state.editingId !== null;

  if (isEditing && !state.perms.edit) {
    toast('Tidak ada akses edit SO. Minta admin mengaktifkan izin "Edit SO draft" (sales.order.edit) untuk role Anda.', true);
    return;
  }
  if (!isEditing && !state.perms.create) { toast('Tidak ada akses buat SO', true); return; }

  btn.disabled = true;
  btn.textContent = isEditing ? 'Mengupdate...' : 'Menyimpan...';
  try {
    const lines = collectLines();
    if (lines.length === 0) throw new Error('Minimal 1 item');

    // v11.106 — item tanpa price list BOLEH dijual; harga diisi manual.
    // Yang tetap wajib: harga jual > 0 supaya SO tidak bernilai nol.
    const rows = document.querySelectorAll('#soLines .so-line-row');
    for (const r of rows) {
      const itemId = Number(r.querySelector('.line-item').value);
      if (!itemId) continue;
      const it = state.itemsById[itemId];
      const sku = it?.sku || itemId;
      const price = Number(r.querySelector('.line-price').value) || 0;
      if (price <= 0) {
        throw new Error(r.dataset.hasPrice === 'false'
          ? `Item ${sku} belum punya price list. Isi harga jual manual (> 0) dulu.`
          : `Harga jual item ${sku} masih 0. Isi harga dulu sebelum simpan.`);
      }
    }

    // v11.124 — SO USD wajib punya kurs; kalau kurs ≠ KMK, operator harus
    // menyetujui peringatan (PPN & base jurnal akan ikut kurs transaksi).
    if (isUsdMode()) {
      const kurs = kursTransaksi();
      if (!(kurs > 1)) {
        throw new Error('Kurs USD belum diisi. Isi kurs transaksi (rupiah per 1 USD), sebaiknya sama dengan kurs KMK.');
      }
      if (!state.kursKmk) {
        if (!confirm(`Kurs KMK USD untuk tanggal ini belum ada di database. SO tetap disimpan dengan kurs transaksi ${fmtKurs(kurs)}; PPN & jurnal memakai kurs ini. Lanjutkan?`)) {
          return;
        }
      } else if (Math.abs(kurs - state.kursKmk) > 0.005) {
        if (!confirm(`Kurs transaksi ${fmtKurs(kurs)} berbeda dari kurs KMK ${fmtKurs(state.kursKmk)}. PPN & base jurnal akan memakai kurs transaksi. Lanjutkan?`)) {
          return;
        }
      }
    }

    // v11.131 — konfirmasi sekali agar "Tanpa PPN" tidak terpilih tanpa sadar.
    // PPN 0 ikut terbawa ke invoice, jurnal DO, dan piutang (RPC submit).
    if (isNonPpn() && !confirm('SO ini disimpan TANPA PPN: PPN tidak dipungut pada SO, invoice, maupun jurnal transaksi ini. Lanjutkan?')) {
      return;
    }

    const payload = {
      so_date: f.so_date.value,
      partner_id: Number(f.partner_id.value),
      description: f.description.value.trim() || null,
      payment_terms_days: Number(f.payment_terms_days.value) || 30,
      // v11.124 — mata uang SO.
      // v11.131 — is_export = true berarti TANPA PPN (bukan ekspor lagi).
      // Flag ini dibaca so_recalc_totals saat submit → ppn_amount 0, dan
      // mark_do_delivered melewati baris Cr 2-1300.
      // v11.137 — mode "harga sudah termasuk PPN" TIDAK lewat flag ini
      // (is_export tetap false); ditandai sesudah simpan lewat RPC
      // set_so_ppn_included → sales_orders.ppn_included = true.
      currency: state.currency,
      exchange_rate: isUsdMode() ? kursTransaksi() : 1,
      is_export: isNonPpn(),
      lines
    };

    // v11.93.1 — lokasi pengiriman dari form (kosong = alamat utama partner).
    // Disimpan SESUDAH draft berhasil dibuat/diupdate, karena RPC
    // set_so_ship_address() butuh SO yang sudah ada dan berstatus draft.
    const shipSel = document.getElementById('soShipAddr');
    const shipId = (shipSel && shipSel.value) ? Number(shipSel.value) : null;

    if (isEditing) {
      await editSO(state.editingId, payload);
      // v11.137 — perlakuan PPN include/normal disimpan lewat RPC terpisah
      // (signature edit_sales_order tidak memuat flag ini).
      await simpanPpnIncluded(state.editingId, isIncludePpn());
      // Hanya panggil RPC kalau pilihan berubah, supaya SO yang lokasi lamanya
      // sudah non-aktif tidak kehilangan catatan lokasi tanpa sengaja.
      if (shipId !== (state.shipAddrOriginal ?? null)) {
        if (await simpanLokasiKirim(state.editingId, shipId)) {
          state.shipAddrOriginal = shipId;
        }
      }
      toast('✓ SO diupdate');
    } else {
      const result = await createSO(payload);
      // v11.137 — tanda harga include PPN. RPC menolak bila SO non-PPN.
      await simpanPpnIncluded(result.id, isIncludePpn());
      if (shipId) await simpanLokasiKirim(result.id, shipId);
      toast(`✓ SO ${result.so_no} dibuat (draft)`);
    }
    resetForm();
    await renderSOList();
  } catch (err) {
    toast('Gagal: ' + (err.message || err), true);
  } finally {
    btn.disabled = false;
    btn.textContent = state.editingId ? 'Update Draft' : 'Simpan Draft';
  }
}

// ============================================================
// DAFTAR SO
// ============================================================
async function renderSOList() {
  const wrap = document.getElementById('soList');
  wrap.innerHTML = '<div style="color:#9ca3af;font-size:13px;">Memuat...</div>';
  try {
    const list = await listSOs({ limit: 50 });
    state.soList = list;   // v11.133 — dipakai konfirmasi submit ulang
    if (!list.length) {
      wrap.innerHTML = '<div style="color:#9ca3af;font-size:13px;">Belum ada SO.</div>';
      return;
    }
    const statusBadge = s => {
      const colors = {
        draft:            '#e5e7eb|#374151',
        pending_approval: '#fef3c7|#92400e',
        approved:         '#dbeafe|#1e40af',
        rejected:         '#fee2e2|#991b1b',
        cancelled:        '#f3f4f6|#6b7280',
        delivered:        '#d1fae5|#065f46',
        posted:           '#d1fae5|#065f46'
      };
      const [bg, fg] = (colors[s] || '#e5e7eb|#374151').split('|');
      return `<span style="background:${bg};color:${fg};padding:2px 8px;border-radius:4px;font-size:11px;font-weight:600;text-transform:uppercase;">${esc(s)}</span>`;
    };

    wrap.innerHTML = list.map(so => {
      const actions = [];
      if (so.status === 'draft') {
        if (state.perms.edit)   actions.push(`<button class="btn btn-secondary" style="padding:4px 10px;font-size:12px;" data-edit="${so.id}">Edit</button>`);
        if (state.perms.submit) actions.push(`<button class="btn btn-primary" style="padding:4px 10px;font-size:12px;" data-submit="${so.id}">Submit Approval</button>`);
        if (state.perms.cancel) actions.push(`<button class="btn btn-danger" style="padding:4px 10px;font-size:12px;" data-cancel="${so.id}">Batal</button>`);
      }
      // v11.107 — invoice boleh dicetak sejak SO approved (barang belum
      // dikirim), tidak harus menunggu posted (delivered).
      if (so.status === 'approved' || so.status === 'delivered' || so.status === 'posted') {
        actions.push(`<button class="btn btn-secondary" style="padding:4px 10px;font-size:12px;" data-invoice="${so.id}">🖨 Invoice</button>`);
      }
      const actHtml = actions.length
        ? `<div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap;">${actions.join('')}</div>`
        : '';

      const terms = so.payment_terms_days ?? 30;
      const dueDate = so.due_date || '—';

      return `
        <div class="journal-list-item">
          <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <div>
              <b>${esc(so.so_no)}</b> ${statusBadge(so.status)}${includePpnBadge(so)}${nonPpnBadge(so)}<br>
              <span style="font-size:13px;">${esc(so.partners?.name || '')}</span><br>
              <span style="font-size:11px;color:#6b7280;">
                Jatuh tempo: ${terms} hari · Due: ${fmtDate(dueDate)}
              </span>
            </div>
            <div style="text-align:right;font-size:13px;">
              <div>${fmtCur(so.grand_total, so.currency)}</div>
              ${String(so.currency || 'IDR').trim().toUpperCase() === 'USD'
                ? `<div style="color:#6b7280;font-size:11px;">@ ${fmtKurs(so.exchange_rate)} · ${fmt(so.grand_total_idr)}</div>`
                : ''}
              <div style="color:#6b7280;font-size:12px;">${so.so_date}</div>
            </div>
          </div>
          ${rejectNote(so)}
          ${actHtml}
        </div>`;
    }).join('');

    wrap.querySelectorAll('[data-edit]').forEach(btn => {
      btn.addEventListener('click', () => onEdit(Number(btn.dataset.edit)));
    });
    wrap.querySelectorAll('[data-submit]').forEach(btn => {
      btn.addEventListener('click', () => onSubmitApproval(Number(btn.dataset.submit)));
    });
    wrap.querySelectorAll('[data-cancel]').forEach(btn => {
      btn.addEventListener('click', () => onCancel(Number(btn.dataset.cancel)));
    });
    wrap.querySelectorAll('[data-invoice]').forEach(btn => {
      btn.addEventListener('click', () => onInvoice(Number(btn.dataset.invoice)));
    });
  } catch (err) {
    wrap.innerHTML = `<div style="color:#b91c1c;font-size:13px;">${esc(err.message)}</div>`;
  }
}

// ============================================================
// EDIT SO
// ============================================================
async function onEdit(soId) {
  if (!state.perms.edit) {
    toast('Tidak ada akses edit SO. Minta admin mengaktifkan izin "Edit SO draft" (sales.order.edit) untuk role Anda.', true);
    return;
  }
  try {
    const so = await getSO(soId);
    if (so.status !== 'draft') throw new Error('Hanya draft yang bisa diedit');
    state.editingId = soId;

    const f = document.getElementById('form-so');
    f.so_date.value = so.so_date;
    // v11.94.1 — buang sisa kata kunci pencarian pelanggan supaya opsi dropdown
    // lengkap lagi sebelum nilai pelanggan draft ini dipasang.
    clearPartnerSearch(true);
    f.partner_id.value = so.partner_id;
    // v11.89 — pelanggan SO ini bisa saja sudah tidak ada di daftar relasi
    // sales (dropdown dibatasi sales_partners). Tetap tampilkan supaya draft
    // bisa dibuka/diupdate; validasi akhir tetap di RPC edit_sales_order().
    if (String(f.partner_id.value) !== String(so.partner_id)) {
      const opt = document.createElement('option');
      opt.value = String(so.partner_id);
      opt.textContent = `${so.partners?.name || `#${so.partner_id}`} (di luar relasi)`;
      f.partner_id.appendChild(opt);
      f.partner_id.value = String(so.partner_id);
    }
    f.description.value = so.description || '';
    f.payment_terms_days.value = String(so.payment_terms_days ?? 30);

    // v11.124 — mata uang & kurs yang tersimpan pada draft.
    // SO lama (sebelum SQL-v11.120) tidak punya kolom ini → dianggap IDR.
    // v11.131 — perlakuan PPN tersimpan di sales_orders.is_export
    // (true = tanpa PPN). Dipasang SEBELUM syncCurrencyUI karena fungsi itu
    // memanggil recalcTotals().
    // v11.137 — urutan prioritas: ppn_included (harga sudah termasuk PPN)
    // lebih dulu, lalu is_export (tanpa PPN), sisanya normal.
    const curSelEdit = document.getElementById('soCurrency');
    if (curSelEdit) curSelEdit.value = String(so.currency || 'IDR').trim().toUpperCase() === 'USD' ? 'USD' : 'IDR';
    const ppnSelEdit = document.getElementById('soPpnMode');
    if (ppnSelEdit) {
      ppnSelEdit.value = so.ppn_included
        ? 'include_ppn'
        : (so.is_export ? 'non_ppn' : 'ppn');
    }
    const kursSelEdit = document.getElementById('soKurs');
    // Kurs diisi SEBELUM syncCurrencyUI supaya kurs tersimpan tidak ditimpa KMK
    // (kurs SO lama boleh berbeda dari KMK — lihat peringatan di form).
    if (kursSelEdit) {
      kursSelEdit.value = String(so.currency || 'IDR').trim().toUpperCase() === 'USD' && so.exchange_rate
        ? String(Number(so.exchange_rate))
        : '';
    }
    await syncCurrencyUI();

    // v11.92 — pratinjau data cetak (nama lengkap + 3 baris alamat + kontak).
    // so.partners ikut terbawa dari getSO() sehingga draft lama yang pelanggannya
    // sudah di luar relasi sales tetap bisa ditampilkan.
    state.previewPartner = so.partners || null;
    renderPartnerPreview();

    // v11.93.1 — lokasi pengiriman yang tersimpan pada draft ini. Dropdown
    // hanya memuat lokasi AKTIF milik pelanggan SO; kalau lokasi lama sudah
    // dinonaktifkan, nilainya dibiarkan apa adanya (tidak ikut dihapus).
    state.shipAddrOriginal = so.ship_addr_id ? Number(so.ship_addr_id) : null;
    await renderShipAddrSelect(so.partner_id, state.shipAddrOriginal);
    const shipSelEdit = document.getElementById('soShipAddr');
    if (state.shipAddrOriginal && shipSelEdit && shipSelEdit.value === '') {
      state.shipAddrOriginal = null;
    }

    document.getElementById('soLines').innerHTML = '';
    state.lineCount = 0;

    for (const l of so.lines) {
      addLine();
      const row = document.querySelector(`#soLines .so-line-row[data-line-id="${state.lineCount}"]`);

      // match option by item_id + display_source (+ display_name kalau custom)
      const targetSource = l.display_name_source || SOURCE_ORIGINAL;
      const targetName = l.display_name || '';
      const opts = [...row.querySelector('.line-item').options];
      let opt = opts.find(o =>
        Number(o.value) === l.item_id &&
        o.dataset.displaySource === targetSource &&
        (targetSource === 'custom' ? o.dataset.displayName === targetName : true)
      );
      if (!opt) {
        // fallback: opsi nama asli (atau opsi pertama) dengan item_id sama
        opt = opts.find(o => Number(o.value) === l.item_id && o.dataset.displaySource === SOURCE_ORIGINAL)
           || opts.find(o => Number(o.value) === l.item_id);
      }
      if (opt) {
        row.querySelector('.line-item').value = opt.value;
        row.dataset.displaySource = opt.dataset.displaySource || SOURCE_ORIGINAL;
        row.dataset.displayName = opt.dataset.displayName || '';
      }

      // tampilkan nama yang akan tercetak untuk baris ini
      updateDisplayPreview(row);

      // v11.88 — satuan jual tersimpan (SO lama tanpa sell_unit -> 'base')
      const sellUnit = l.sell_unit === 'drum' ? 'drum' : 'base';
      fillUnitOptions(row, sellUnit);
      const factor = unitFactor(row);

      if (l.price_list_price != null) {
        row.dataset.hasPrice = 'true';
        row.dataset.plPrice = l.price_list_price;
        row.dataset.plDiscount = l.price_list_discount_pct;
        row.dataset.plEffective = l.price_list_effective_price;
        const plUnit = factor === 1
          ? Number(l.price_list_effective_price)
          : Math.round(Number(l.price_list_effective_price) * factor * 100) / 100;
        row.dataset.unitPriceHint = String(plUnit);
        row.querySelector('.pl-readonly').value = fmtCur(plUnit);
        row.querySelector('.pl-readonly').title = factor === 1
          ? `Harga: ${fmtCur(l.price_list_price)} per ${row.dataset.baseUnit || 'satuan'} · Diskon: ${l.price_list_discount_pct || 0}%`
          : `Harga PL ${fmtCur(l.price_list_price)} × ${fmtNum(factor, 4)} = ${fmtCur(plUnit)} per ${row.dataset.packLabel}`;
      } else {
        row.dataset.hasPrice = 'false';
        row.querySelector('.pl-readonly').value = '—';
      }
      row.querySelector('.line-qty').value =
        sellUnit === 'drum' && l.sell_qty != null ? l.sell_qty : l.qty;
      row.querySelector('.line-price').value =
        sellUnit === 'drum' && l.sell_unit_price != null ? l.sell_unit_price : l.unit_price;
      row.querySelector('.line-disc').value = l.so_discount_pct || 0;
      row.querySelector('.line-override-reason').value = l.price_override_reason || '';
      updatePackHint(row);
      recalcLine(row);
    }
    recalcTotals();

    document.getElementById('formTitle').textContent = `Edit SO — ${so.so_no}`;
    document.getElementById('saveBtn').textContent = 'Update Draft';
    document.getElementById('cancelBtn').style.display = 'inline-block';
    f.scrollIntoView({ behavior: 'smooth' });
  } catch (err) {
    toast('Gagal muat: ' + err.message, true);
  }
}

// ============================================================
// SUBMIT APPROVAL
// ============================================================
async function onSubmitApproval(soId) {
  if (!state.perms.submit) { toast('Tidak ada akses submit', true); return; }
  // v11.133 — bila SO ini sebelumnya ditolak, ingatkan bahwa alasan reject
  // harus sudah diperbaiki sebelum diajukan ulang.
  const so = (state.soList || []).find(r => Number(r.id) === Number(soId)) || null;
  const pesan = so && so.reject_reason
    ? `SO ini sebelumnya DITOLAK:\n"${so.reject_reason}"\n\n`
      + 'Pastikan perbaikannya sudah disimpan. Submit lagi untuk approval?'
    : 'Submit SO ini untuk approval?';
  if (!confirm(pesan)) return;
  try {
    await submitSO(soId);
    toast('✓ SO submitted untuk approval');
    await renderSOList();
  } catch (err) {
    toast('Gagal submit: ' + (err.message || err), true);
  }
}

// ============================================================
// CANCEL
// ============================================================
async function onCancel(soId) {
  if (!state.perms.cancel) { toast('Tidak ada akses batal SO', true); return; }
  const reason = prompt('Alasan batal:');
  if (!reason) return;
  try {
    await cancelSO(soId, reason);
    toast('✓ SO dibatalkan');
    await renderSOList();
  } catch (err) {
    toast('Gagal batal: ' + (err.message || err), true);
  }
}

// ============================================================
// INVOICE
// ============================================================
function onInvoice(soId) {
  window.open(`./invoice-print.html?id=${soId}`, '_blank');
}
