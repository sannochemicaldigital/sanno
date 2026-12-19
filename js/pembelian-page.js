// js/pembelian-page.js
// ============================================================
// HALAMAN PEMBELIAN — Purchase Order + Penerimaan Barang (GRN)
// Build: v11.162.1  (RPC: SQL-v11.70 skema, v11.71 PO, v11.72 GRN,
//                  v11.162 harga sudah termasuk PPN / include PPN)
//                  v11.162.1: badge "INCL. PPN" ditulis inline style
//                  (class .pb-incl-badge tidak ada di css/style.css)
// Semua query lewat js/purchase.js (data layer). File ini hanya DOM.
//
// v11.162 — OPSI HARGA "SUDAH TERMASUK PPN" (include PPN)
//   Checkbox #poPpnIncluded: harga satuan yang diketik = harga BRUTO (yang
//   dibayar ke supplier), PPN dihitung DI DALAM harga:
//     DPP      = round(subtotal / (1 + tarif), 2)
//     PPN      = subtotal - DPP
//     Total PO = subtotal (nilai dibayar = bruto)
//   OPSI A (keputusan pemilik): subtotal PO = NILAI TAGIHAN BRUTO,
//   ppn_amount_idr = bagian PPN di dalam harga, total_idr = subtotal_idr.
//   RPC _po_recalc() v11.162 yang menyimpan angkanya; halaman ini hanya
//   menampilkan. PO USD tidak boleh include (PPN impor dibayar terpisah).
//   Saat GRN, server (receive_purchase_order v11.162) memecah nilai terima:
//   Dr Persediaan 1-1300 = DPP, Dr PPN Masukan 1-1400 = bagian PPN,
//   Cr Hutang 2-1100 = nilai bruto.
// ============================================================
import { requireAuth, logout, getSetting } from './auth.js';
import { renderNav, requirePageAccess } from './access.js';
import { hasPermission } from './permissions.js';
// v11.169 — format tanggal tampilan: dd-mmm-yyyy (js/date-format.js)
import { fmtTglMmm } from './date-format.js?v=11.175';
import { listPartners } from './partners.js';
import { listItems } from './items.js';
import { listBankCoaAccounts } from './bank-accounts.js';
import {
  listPurchaseOrders, getPurchaseOrder,
  createPurchaseOrder, savePurchaseOrder, submitPurchaseOrder,
  approvePurchaseOrder, rejectPurchaseOrder, cancelPurchaseOrder, deletePurchaseOrder,
  receivePurchaseOrder, listPurchaseReceipts,
  defaultReceiveLines, toReceivePayload
} from './purchase.js?v=11.164';

console.log('[pembelian-page] build v11.164');
document.body.dataset.build = 'v11.164';

// ============================================================
// UTIL
// ============================================================
function toast(msg, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = 'toast show' + (isError ? ' error' : '');
  setTimeout(() => el.className = 'toast', 3200);
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}
const CUR_SYM = { IDR: 'Rp', USD: 'US$' };
function fmtNum(n, dec = 2) {
  const v = Number(n || 0);
  return v.toLocaleString('id-ID', { minimumFractionDigits: dec, maximumFractionDigits: dec });
}
// Nominal uang: IDR tanpa desimal, USD 2 desimal.
function fmtMoney(n, cur = 'IDR') {
  const sym = CUR_SYM[cur] || cur || '';
  return sym + ' ' + fmtNum(n, cur === 'IDR' ? 0 : 2);
}
function fmtQty(n) {
  return Number(n || 0).toLocaleString('id-ID', { maximumFractionDigits: 4 });
}
// Nilai untuk <input type="text">: pakai koma desimal (parser numId).
function inputNum(n) {
  const v = Number(n || 0);
  if (!Number.isFinite(v) || v === 0) return '';
  return String(v).replace('.', ',');
}
// v11.169 — dd-mmm-yyyy (contoh 18-Des-2026)
function fmtDate(d) {
  if (!d) return '—';
  return fmtTglMmm(d, String(d).slice(0, 10));
}
function todayStr() {
  const d = new Date();
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
// Parser angka tahan format campuran: "1500000", "1.500.000", "1500,5",
// "7,371.50". Pemisah desimal ditentukan posisi pemisah terakhir.
function parseAmountSmart(raw, defaultDecimal) {
  let t = String(raw ?? '').trim().replace(/[\s']/g, '');
  if (!t) return NaN;
  t = t.replace(/^(rp|usd|\$)/i, '').replace(/(rp|usd)$/i, '');
  if (!t) return NaN;

  const lastDot = t.lastIndexOf('.');
  const lastComma = t.lastIndexOf(',');
  let decSep = null;

  if (lastDot >= 0 && lastComma >= 0) {
    decSep = lastDot > lastComma ? '.' : ',';
  } else if (lastDot >= 0 || lastComma >= 0) {
    const sep = lastDot >= 0 ? '.' : ',';
    const sepPos = lastDot >= 0 ? lastDot : lastComma;
    const digitsAfter = t.length - sepPos - 1;
    const occurrences = t.split(sep).length - 1;
    if (occurrences > 1) decSep = null;
    else if (digitsAfter === 3 && sep !== defaultDecimal) decSep = null;
    else decSep = sep;
  }

  let norm = t;
  if (decSep) {
    const thousands = decSep === '.' ? ',' : '.';
    norm = norm.split(thousands).join('');
    if (decSep === ',') norm = norm.replace(',', '.');
  } else {
    norm = norm.replace(/[.,]/g, '');
  }
  return Number(norm);
}
function numId(s) { return parseAmountSmart(s, ','); }   // titik = ribuan
function numUsd(s) { return parseAmountSmart(s, '.'); }  // titik = desimal

const STATUS_LABEL = {
  draft: 'Draft',
  pending_approval: 'Menunggu Approval',
  approved: 'Disetujui',
  partial_received: 'Diterima Sebagian',
  received: 'Selesai Diterima',
  rejected: 'Ditolak',
  cancelled: 'Dibatalkan'
};
const STATUS_STYLE = {
  draft:            { bg: '#e5e7eb', color: '#374151' },
  pending_approval: { bg: '#fef3c7', color: '#92400e' },
  approved:         { bg: '#dbeafe', color: '#1e40af' },
  partial_received: { bg: '#ede9fe', color: '#5b21b6' },
  received:         { bg: '#d1fae5', color: '#065f46' },
  rejected:         { bg: '#fee2e2', color: '#991b1b' },
  cancelled:        { bg: '#f3f4f6', color: '#6b7280' }
};
function statusBadge(s) {
  const st = STATUS_STYLE[s] || { bg: '#f3f4f6', color: '#6b7280' };
  const label = STATUS_LABEL[s] || s || '—';
  return `<span style="display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;background:${st.bg};color:${st.color};">${esc(label)}</span>`;
}
function btn(act, label, cls) {
  return `<button type="button" class="btn ${cls} btn-xs" data-act="${act}">${esc(label)}</button>`;
}
// v11.162 — badge PO dengan harga yang sudah termasuk PPN.
// Dipakai di daftar PO (kolom No. PO) dan judul detail PO.
// Gaya ditulis inline (sama dengan badge "INCL. PPN" di hutang-page.js) supaya
// tidak bergantung pada css/style.css — modul pembelian memang memakai inline
// style untuk semua badge/kolom khususnya.
function includePpnBadge(flag) {
  if (!flag) return '';
  return ' <span style="font-family:system-ui,sans-serif;display:inline-block;'
    + 'padding:1px 6px;border-radius:999px;font-size:10px;font-weight:600;'
    + 'background:#eff6ff;color:#1e40af;border:1px solid #bfdbfe;'
    + 'white-space:nowrap;vertical-align:middle;" '
    + 'title="Harga sudah termasuk PPN — harga satuan = nilai dibayar, '
    + 'PPN ada di dalam harga">INCL. PPN</span>';
}

// ============================================================
// STATE
// ============================================================
const state = {
  role: null,
  perms: { view: false, create: false, edit: false, submit: false,
           approve: false, cancel: false, receive: false },
  activeTab: 'po',
  vendors: [],
  items: [],
  itemsById: {},
  banks: [],
  po: [],
  editingId: null,
  detailId: null,
  grnPoId: null,
  grnDetail: null,
  grnLines: [],
  ppnDefault: 11,
  ppnIncluded: false,  // v11.162 — cermin checkbox #poPpnIncluded
  reapproval: false    // v11.164 — PO approved yang diubah wajib disetujui ulang
};

// ============================================================
// INIT
// ============================================================
(async () => {
  const user = await requireAuth();
  if (!user) return;

  state.role = await requirePageAccess('pembelian');
  if (!state.role) return;

  document.getElementById('logoutBtn').addEventListener('click', logout);
  await renderNav(document.getElementById('mainNav'), 'pembelian');

  const [v, c, e, s, a, x, r] = await Promise.all([
    hasPermission('purchase.order.view'),
    hasPermission('purchase.order.create'),
    hasPermission('purchase.order.edit'),
    hasPermission('purchase.order.submit'),
    hasPermission('purchase.order.approve'),
    hasPermission('purchase.order.cancel'),
    hasPermission('purchase.receipt.create')
  ]);
  state.perms = { view: v, create: c, edit: e, submit: s, approve: a, cancel: x, receive: r };

  if (!state.perms.create) {
    const nb = document.getElementById('poNew');
    nb.disabled = true;
    nb.title = 'Butuh izin purchase.order.create';
  }

  // PPN default dari pengaturan (bisa 11 atau 0.11)
  try {
    const raw = await getSetting('ppn_rate');
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) state.ppnDefault = n <= 1 ? n * 100 : n;
  } catch (err) {
    console.warn('[pembelian-page] gagal baca setting ppn_rate:', err?.message || err);
  }

  bindEvents();
  await loadMaster();
  await loadPOs();
})();

// ============================================================
// EVENT BINDING
// ============================================================
function bindEvents() {
  document.getElementById('mainTabs').addEventListener('click', ev => {
    const b = ev.target.closest('button[data-tab]');
    if (b) switchTab(b.dataset.tab);
  });

  // --- tab PO ---
  document.getElementById('poNew').addEventListener('click', () => openForm(null));
  document.getElementById('poReload').addEventListener('click', loadPOs);
  document.getElementById('poQ').addEventListener('keydown', ev => {
    if (ev.key === 'Enter') { ev.preventDefault(); loadPOs(); }
  });
  document.getElementById('poRows').addEventListener('click', onPORowClick);

  // form PO
  document.getElementById('poForm').addEventListener('submit', onSubmitForm);
  document.getElementById('poAddLine').addEventListener('click', () => addFormLine());
  document.getElementById('poCancelForm').addEventListener('click', () => {
    resetForm();
    document.getElementById('poFormCard').style.display = 'none';
  });
  document.getElementById('poCurrency').addEventListener('change', onCurrencyChange);
  document.getElementById('poPaymentType').addEventListener('change', updateFormHint);
  document.getElementById('poPpn').addEventListener('input', onPpnRateInput);
  // v11.162 — centang "Harga satuan sudah termasuk PPN"
  document.getElementById('poPpnIncluded').addEventListener('change', onPpnIncludedChange);
  document.getElementById('poRate').addEventListener('input', recalcForm);
  document.getElementById('poLines').addEventListener('input', recalcForm);
  document.getElementById('poLines').addEventListener('change', ev => {
    if (ev.target.closest('.fl-item')) onItemPick(ev.target.closest('.fl-item'));
  });
  document.getElementById('poLines').addEventListener('click', ev => {
    const rm = ev.target.closest('.pb-line-remove');
    if (!rm) return;
    const tr = rm.closest('tr');
    tr.remove();
    if (!document.getElementById('poLines').querySelector('tr')) addFormLine();
    recalcForm();
  });

  // detail PO
  document.getElementById('poDetailClose').addEventListener('click', closeDetail);
  document.getElementById('poDetailBody').addEventListener('click', ev => {
    const b = ev.target.closest('button[data-act]');
    if (!b) return;
    const parts = b.dataset.act.split(':');
    runPoAction(parts[0], Number(parts[1] || state.detailId));
  });

  // --- tab terima ---
  document.getElementById('rcReload').addEventListener('click', loadReceipts);
  document.getElementById('rcSearch').addEventListener('click', loadReceipts);
  document.getElementById('rcQ').addEventListener('keydown', ev => {
    if (ev.key === 'Enter') { ev.preventDefault(); loadReceipts(); }
  });
  document.getElementById('grnCancel').addEventListener('click', closeReceive);
  document.getElementById('grnSave').addEventListener('click', saveGrn);
  document.getElementById('grnLines').addEventListener('input', recalcGrn);

  // --- tab ringkasan ---
  document.getElementById('sumReload').addEventListener('click', loadPOs);
  document.getElementById('sumRows').addEventListener('click', ev => {
    const b = ev.target.closest('button[data-act]');
    const tr = ev.target.closest('tr[data-po]');
    if (!tr) return;
    const poId = Number(tr.dataset.po);
    if (!b) { switchTab('po'); openDetail(poId); return; }
    runPoAction(b.dataset.act, poId);
  });
}


function switchTab(tab) {
  state.activeTab = tab;
  document.querySelectorAll('#mainTabs button').forEach(b => {
    b.classList.toggle('active', b.dataset.tab === tab);
  });
  document.getElementById('tab-po').style.display = tab === 'po' ? '' : 'none';
  document.getElementById('tab-terima').style.display = tab === 'terima' ? '' : 'none';
  document.getElementById('tab-ringkasan').style.display = tab === 'ringkasan' ? '' : 'none';
  if (tab === 'terima') loadReceipts();
}

// ============================================================
// MASTER (supplier, item, rekening)
// ============================================================
async function loadMaster() {
  try {
    const [parts, its, banks] = await Promise.all([
      listPartners(),
      listItems(),
      listBankCoaAccounts({ activeOnly: true })
    ]);
    state.vendors = (parts || []).filter(p => p.type === 'vendor' || p.type === 'third_party');
    state.items = its || [];
    state.itemsById = Object.fromEntries(state.items.map(i => [i.id, i]));
    state.banks = banks || [];
  } catch (err) {
    toast('Gagal memuat data master: ' + (err.message || err), true);
  }

  document.getElementById('poPartner').innerHTML =
    '<option value="">— pilih supplier —</option>' +
    state.vendors.map(p =>
      `<option value="${p.id}">${esc(p.code || '')} — ${esc(p.name)}</option>`
    ).join('');

  document.getElementById('grnBank').innerHTML =
    '<option value="">— pilih rekening —</option>' +
    state.banks.map(a =>
      `<option value="${esc(a.code)}">${esc(a.code)} — ${esc(a.name)}</option>`
    ).join('');
}

// ============================================================
// DAFTAR PO
// ============================================================
async function loadPOs() {
  const from = document.getElementById('poFrom').value || null;
  const to = document.getElementById('poTo').value || null;
  const status = document.getElementById('poStatus').value || null;
  const q = document.getElementById('poQ').value.trim() || null;

  const tbody = document.getElementById('poRows');
  tbody.innerHTML = '<tr><td colspan="9" class="pb-muted">Memuat…</td></tr>';

  try {
    const rows = await listPurchaseOrders({ from, to, status, q, limit: 300 });
    state.po = rows;
    renderPOs(rows);
  } catch (err) {
    state.po = [];
    tbody.innerHTML = `<tr><td colspan="9" class="pb-muted">Gagal memuat PO: ${esc(err.message || err)}</td></tr>`;
    document.getElementById('poEmpty').style.display = 'none';
  }
  renderSummary();
}

function poRowActions(r) {
  const st = r.status;
  const out = [];
  // v11.164 — PO approved juga boleh diubah selama belum ada penerimaan barang
  // (setelah disimpan status kembali Menunggu Approval).
  const bisaUbah = st === 'draft' || st === 'rejected'
    || (st === 'approved' && !r.invoice_id && Number(r.qty_received || 0) === 0);
  if (bisaUbah && state.perms.edit) out.push(btn('edit', 'Ubah', 'btn-secondary'));
  if ((st === 'draft' || st === 'rejected') && state.perms.submit) out.push(btn('submit', 'Ajukan', 'btn-primary'));
  if (st === 'pending_approval' && state.perms.approve) {
    out.push(btn('approve', 'Setujui', 'btn-primary'));
    out.push(btn('reject', 'Tolak', 'btn-danger'));
  }
  if ((st === 'approved' || st === 'partial_received') && state.perms.receive) {
    out.push(btn('receive', 'Terima', 'btn-primary'));
  }
  if (['draft', 'pending_approval', 'approved', 'rejected'].includes(st)
      && !r.invoice_id && state.perms.cancel) {
    out.push(btn('cancel', 'Batal', 'btn-secondary'));
  }
  if ((st === 'draft' || st === 'cancelled') && state.perms.create) {
    out.push(btn('delete', 'Hapus', 'btn-danger'));
  }
  return `<div class="pb-actions">${out.join('')}</div>`;
}

function renderPOs(rows) {
  const tbody = document.getElementById('poRows');
  const empty = document.getElementById('poEmpty');
  if (!rows.length) {
    tbody.innerHTML = '';
    empty.style.display = 'block';
    return;
  }
  empty.style.display = 'none';

  tbody.innerHTML = rows.map(r => {
    const pct = Math.min(Math.max(Number(r.received_pct || 0), 0), 100);
    const cur = r.currency || 'IDR';
    const jurnal = r.invoice_no || r.last_journal_no || '—';
    return `<tr data-po="${r.po_id}" class="pb-click">
      <td><b>${esc(r.po_no)}</b>${includePpnBadge(r.ppn_included)}
        <div class="pb-muted" style="font-size:11px;">${esc(r.created_by_name || '—')}</div></td>
      <td>${fmtDate(r.po_date)}</td>
      <td>${esc(r.partner_name || '—')}
        <div class="pb-muted" style="font-size:11px;">${esc(r.partner_code || '')} • ${esc(r.payment_type || 'credit')}</div></td>
      <td class="num">${fmtMoney(r.total, cur)}${cur !== 'IDR'
        ? `<div class="pb-muted" style="font-size:11px;">kurs ${fmtNum(r.exchange_rate, 2)}</div>` : ''}</td>
      <td class="num">${fmtMoney(r.total_idr, 'IDR')}</td>
      <td>
        <div class="pb-progress"><i style="width:${pct}%"></i></div>
        <div class="pb-muted" style="font-size:11px;">${fmtNum(pct, 0)}% • ${fmtQty(r.qty_received)}/${fmtQty(r.qty_ordered)}</div>
      </td>
      <td>${statusBadge(r.status)}</td>
      <td class="pb-muted" style="font-size:11px;">${esc(jurnal)}</td>
      <td>${poRowActions(r)}</td>
    </tr>`;
  }).join('');
}


// ============================================================
// AKSI PO (ajukan / setujui / tolak / batal / hapus / terima)
// ============================================================
async function onPORowClick(ev) {
  const tr = ev.target.closest('tr[data-po]');
  if (!tr) return;
  const poId = Number(tr.dataset.po);
  const b = ev.target.closest('button[data-act]');
  if (!b) { openDetail(poId); return; }
  ev.stopPropagation();
  await runPoAction(b.dataset.act, poId);
}

function poById(poId) {
  return state.po.find(r => Number(r.po_id) === Number(poId)) || {};
}

async function runPoAction(act, poId) {
  const row = poById(poId);
  const no = row.po_no || ('#' + poId);
  try {
    if (act === 'edit')    { await openForm(poId); return; }
    if (act === 'receive') { await openReceive(poId); return; }

    if (act === 'submit') {
      await submitPurchaseOrder(poId);
      toast('PO ' + no + ' diajukan untuk approval');
    } else if (act === 'approve') {
      const note = window.prompt('Catatan approval (opsional):', '');
      if (note === null) return;
      await approvePurchaseOrder(poId, note.trim() || null);
      toast('PO ' + no + ' disetujui');
    } else if (act === 'reject') {
      const reason = window.prompt('Alasan penolakan PO ' + no + ':', '');
      if (reason === null) return;
      if (!reason.trim()) { toast('Alasan penolakan wajib diisi', true); return; }
      await rejectPurchaseOrder(poId, reason.trim());
      toast('PO ' + no + ' ditolak');
    } else if (act === 'cancel') {
      const reason = window.prompt('Alasan pembatalan PO ' + no + ' (opsional):', '');
      if (reason === null) return;
      await cancelPurchaseOrder(poId, reason.trim() || null);
      toast('PO ' + no + ' dibatalkan');
    } else if (act === 'delete') {
      const ok = window.confirm('Hapus PO ' + no + '? Semua barisnya ikut terhapus dan tidak bisa dikembalikan.');
      if (!ok) return;
      await deletePurchaseOrder(poId);
      toast('PO ' + no + ' dihapus');
    } else {
      return;
    }

    closeDetail();
    await loadPOs();
  } catch (err) {
    toast(err.message || 'Gagal memproses PO', true);
  }
}

function closeDetail() {
  state.detailId = null;
  const card = document.getElementById('poDetailCard');
  card.style.display = 'none';
  document.getElementById('poDetailBody').innerHTML = '';
}

// ============================================================
// FORM PO
// ============================================================
const UNIT_CHOICES = ['kg', 'ltr', 'pcs'];

function itemOptions(selectedId) {
  return state.items.map(i =>
    `<option value="${i.id}"${Number(selectedId) === Number(i.id) ? ' selected' : ''}>${esc(i.sku || '')} — ${esc(i.name)}</option>`
  ).join('');
}
function unitOptions(selected) {
  const s = String(selected || '').toLowerCase();
  return UNIT_CHOICES.map(u =>
    `<option value="${u}"${s === u ? ' selected' : ''}>${u}</option>`
  ).join('');
}

function addFormLine(line = null) {
  const tr = document.createElement('tr');
  tr.innerHTML = `
    <td><select class="fl-item"><option value="">— pilih item —</option>${itemOptions(line?.item_id)}</select></td>
    <td class="num"><input type="text" class="fl-qty" inputmode="decimal" style="text-align:right;" value="${line ? inputNum(line.qty) : ''}"></td>
    <td><select class="fl-unit">${unitOptions(line?.qty_unit)}</select></td>
    <td class="num"><input type="text" class="fl-price" inputmode="decimal" style="text-align:right;" value="${line ? inputNum(line.unit_price) : ''}"></td>
    <td class="num"><input type="text" class="fl-total" readonly value="0"></td>
    <td><button type="button" class="pb-line-remove" title="Hapus baris">×</button></td>`;
  document.getElementById('poLines').appendChild(tr);
}

// Satuan otomatis mengikuti master item saat item dipilih.
function onItemPick(sel) {
  const tr = sel.closest('tr');
  const it = state.itemsById[Number(sel.value)];
  if (!it) return;
  const unit = String(it.unit || '').toLowerCase();
  if (UNIT_CHOICES.includes(unit)) tr.querySelector('.fl-unit').value = unit;
  recalcForm();
}

function resetForm() {
  state.editingId = null;
  state.reapproval = false;
  document.getElementById('poFormTitle').textContent = 'Purchase Order Baru';
  document.getElementById('poSaveBtn').textContent = 'Simpan Draft';
  document.getElementById('poDate').value = todayStr();
  document.getElementById('poExpected').value = '';
  document.getElementById('poPartner').value = '';
  document.getElementById('poCurrency').value = 'IDR';
  const rate = document.getElementById('poRate');
  rate.value = 1;
  rate.disabled = true;
  const ppn = document.getElementById('poPpn');
  ppn.disabled = false;
  ppn.value = state.ppnDefault;
  // v11.162 — PO baru selalu mulai tanpa include PPN.
  const incl = document.getElementById('poPpnIncluded');
  incl.checked = false;
  incl.disabled = false;
  state.ppnIncluded = false;
  document.getElementById('poPaymentType').value = 'credit';
  document.getElementById('poNote').value = '';
  document.getElementById('poLines').innerHTML = '';
  addFormLine();
  updateFormHint();
  recalcForm();
}


// v11.164 — PO boleh diubah: draft / ditolak, ATAU approved yang belum ada
// penerimaan barang & belum ada invoice hutang. Cadangan bila RPC di server
// belum versi v11.164 (server tetap penentu akhir lewat save_purchase_order).
function canEditPo(d) {
  if (d.summary?.can_edit) return true;
  return d.header?.status === 'approved'
    && !d.header?.invoice_id
    && Number(d.summary?.receipt_count || 0) === 0;
}

// Buka form: poId = null → PO baru; poId = N → ubah draft/ditolak/approved
// (v11.164: approved hanya bila belum ada penerimaan barang).
async function openForm(poId) {
  resetForm();
  const card = document.getElementById('poFormCard');
  card.style.display = 'block';

  if (poId) {
    try {
      const d = await getPurchaseOrder(poId);
      if (!canEditPo(d)) {
        toast('PO ' + d.header.po_no + ' tidak bisa diubah (status ' + d.header.status + ')', true);
        return;
      }
      state.editingId = poId;
      // v11.164 — PO approved: setelah disimpan status kembali Menunggu Approval.
      state.reapproval = d.header.status === 'approved';
      document.getElementById('poFormTitle').textContent = 'Ubah PO ' + d.header.po_no;
      document.getElementById('poSaveBtn').textContent = 'Simpan Perubahan';
      document.getElementById('poDate').value = d.header.po_date || todayStr();
      document.getElementById('poExpected').value = d.header.expected_date || '';
      document.getElementById('poPartner').value = String(d.header.partner_id || '');
      document.getElementById('poCurrency').value = d.header.currency || 'IDR';
      const rate = document.getElementById('poRate');
      rate.value = d.header.exchange_rate || 1;
      rate.disabled = (d.header.currency || 'IDR') === 'IDR';
      const ppn = document.getElementById('poPpn');
      ppn.value = d.header.currency === 'USD' ? 0 : Number(d.header.ppn_rate || 0) * 100;
      ppn.disabled = d.header.currency === 'USD';
      // v11.162 — prefill centang include PPN dari PO tersimpan (PO USD
      // selalu false dan checkbox dinonaktifkan).
      const incl = document.getElementById('poPpnIncluded');
      incl.checked = !!d.header.ppn_included && d.header.currency !== 'USD';
      incl.disabled = d.header.currency === 'USD';
      state.ppnIncluded = incl.checked;
      document.getElementById('poPaymentType').value = d.header.payment_type || 'credit';
      document.getElementById('poNote').value = d.header.note || '';

      document.getElementById('poLines').innerHTML = '';
      (d.lines || []).forEach(l => addFormLine(l));
      if (!(d.lines || []).length) addFormLine();

      updateFormHint();
      recalcForm();
    } catch (err) {
      toast(err.message || 'Gagal memuat PO', true);
      card.style.display = 'none';
      return;
    }
  }

  card.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function onCurrencyChange() {
  const cur = document.getElementById('poCurrency').value;
  const rate = document.getElementById('poRate');
  const ppn = document.getElementById('poPpn');
  const incl = document.getElementById('poPpnIncluded');

  if (cur === 'IDR') {
    rate.value = 1;
    rate.disabled = true;
    ppn.disabled = false;
    ppn.value = state.ppnDefault;
    incl.disabled = false;                       // v11.162 — IDR boleh include PPN
  } else {
    rate.disabled = false;
    if (!numId(rate.value) || Number(rate.value) === 1) rate.value = '';
    ppn.value = 0;
    ppn.disabled = true;
    // v11.162 — PO USD tidak boleh include PPN (PPN impor dibayar terpisah).
    incl.checked = false;
    incl.disabled = true;
    state.ppnIncluded = false;
  }
  updateFormHint();
  recalcForm();
}

// v11.162 — tarif PPN diubah pengguna: bila tarif jadi 0/kosong, mode harga
// sudah termasuk PPN otomatis dilepas (harga include tanpa tarif tidak
// mengandung PPN; server juga menolak kombinasi ini).
function onPpnRateInput() {
  const ppnPct = Number(document.getElementById('poPpn').value) || 0;
  const incl = document.getElementById('poPpnIncluded');
  if (incl.checked && ppnPct <= 0) {
    incl.checked = false;
    state.ppnIncluded = false;
  }
  updateFormHint();
  recalcForm();
}

// v11.162 — centang include PPN diubah pengguna.
// Tarif PPN 0 ditolak: harga include tanpa tarif tidak ada PPN di dalamnya.
function onPpnIncludedChange() {
  const incl = document.getElementById('poPpnIncluded');
  const cur = document.getElementById('poCurrency').value;
  const ppnPct = Number(document.getElementById('poPpn').value) || 0;

  if (incl.checked && cur === 'IDR' && ppnPct <= 0) {
    incl.checked = false;
    toast('Isi tarif PPN lebih dulu (lebih besar dari 0) sebelum mencentang include PPN', true);
  }
  state.ppnIncluded = incl.checked && cur === 'IDR';
  updateFormHint();
  recalcForm();
}

// v11.162 — apakah form PO sedang dalam mode harga sudah termasuk PPN?
function isIncludePpnForm() {
  const incl = document.getElementById('poPpnIncluded');
  const cur = document.getElementById('poCurrency').value;
  const ppnPct = Number(document.getElementById('poPpn').value) || 0;
  return !!(incl && incl.checked) && cur === 'IDR' && ppnPct > 0;
}

function updateFormHint() {
  const el = document.getElementById('poFormHint');
  const cur = document.getElementById('poCurrency').value;
  const pay = document.getElementById('poPaymentType').value;
  const incl = document.getElementById('poPpnIncluded').checked;
  const msgs = [];
  // v11.164 — PO approved yang diedit wajib disetujui ulang.
  if (state.reapproval) {
    msgs.push('PO ini sudah DISETUJUI. Setelah disimpan, status kembali ke Menunggu Approval dan wajib disetujui ulang (bukan oleh pembuat/pengaju PO) sebelum barang bisa diterima.');
  }
  if (cur === 'USD') {
    msgs.push('PO USD: PPN tidak dibebankan di PO, isi kurs sesuai invoice supplier. Hutang masuk akun 2-1101 dan pembelian cash dibayar dari rekening USD (1-1120). Opsi harga sudah termasuk PPN tidak tersedia untuk PO USD.');
  }
  if (pay === 'cash') {
    msgs.push('PO cash: saat penerimaan barang, sistem otomatis membuat pembayaran (PAY-*) — rekening kas/bank wajib dipilih di form penerimaan.');
  }
  // v11.162 — penjelasan mode harga sudah termasuk PPN.
  if (incl && cur === 'IDR') {
    msgs.push('Harga sudah termasuk PPN: harga satuan yang diketik = harga dibayar ke supplier. Sistem memecahnya menjadi DPP + PPN Masukan saat penerimaan barang; Persediaan (1-1300) masuk sebesar DPP dan hutang supplier tetap sebesar nilai dibayar.');
  }
  el.innerHTML = msgs.map(m => esc(m)).join('<br>');
  el.style.display = msgs.length ? 'block' : 'none';
}

function recalcForm() {
  const cur = document.getElementById('poCurrency').value;
  const rate = cur === 'IDR' ? 1 : (numId(document.getElementById('poRate').value) || 0);
  const ppnPct = cur === 'IDR' ? (Number(document.getElementById('poPpn').value) || 0) : 0;
  const priceFn = cur === 'USD' ? numUsd : numId;
  // v11.162 — mode harga sudah termasuk PPN (hanya IDR + tarif > 0).
  const incl = isIncludePpnForm();

  let sub = 0;
  document.querySelectorAll('#poLines tr').forEach(tr => {
    const qty = numId(tr.querySelector('.fl-qty').value);
    const price = priceFn(tr.querySelector('.fl-price').value);
    const line = (Number.isFinite(qty) ? qty : 0) * (Number.isFinite(price) ? price : 0);
    tr.querySelector('.fl-total').value = fmtNum(line, 2);
    sub += line;
  });

  // v11.162 — dua mode:
  //   normal  -> PPN = subtotal x tarif, total = subtotal + PPN (regresi v11.72)
  //   include -> PPN dihitung DI DALAM harga (sama dengan _po_recalc v11.162):
  //              DPP = round(subtotal / (1 + tarif), 2), PPN = subtotal - DPP,
  //              total = subtotal (nilai dibayar ke supplier).
  let dpp = sub;
  let ppn = 0;
  let total = sub;
  if (incl) {
    dpp = Math.round((sub / (1 + ppnPct / 100)) * 100) / 100;
    ppn = Math.round((sub - dpp) * 100) / 100;
    total = sub;
  } else {
    ppn = sub * ppnPct / 100;
    total = sub + ppn;
  }
  const totalIdr = cur === 'IDR' ? total : total * rate;

  // v11.162 — label mengikuti mode (subtotal = bruto bila include).
  document.getElementById('poSubLbl').textContent = incl ? 'Subtotal (sudah termasuk PPN)' : 'Subtotal';
  document.getElementById('poPpnLbl').textContent = incl ? 'PPN (di dalam harga)' : 'PPN';
  document.getElementById('poTotalLbl').textContent = incl ? 'Total PO (nilai dibayar)' : 'Total PO';

  document.getElementById('poSub').textContent = fmtMoney(sub, cur);
  document.getElementById('poPpnVal').textContent = fmtMoney(ppn, cur);
  document.getElementById('poTotal').textContent = fmtMoney(total, cur);
  document.getElementById('poTotalIdr').textContent = fmtMoney(totalIdr, 'IDR');

  // v11.162 — blok "Perhitungan PPN" (hanya mode include).
  const box = document.getElementById('poPpnCalc');
  if (box) {
    box.style.display = incl ? '' : 'none';
    if (incl) {
      document.getElementById('poCalcGross').textContent = fmtMoney(sub, cur);
      document.getElementById('poCalcDpp').textContent = fmtMoney(dpp, cur);
      document.getElementById('poCalcPpn').textContent = fmtMoney(ppn, cur);
      document.getElementById('poCalcTotal').textContent = fmtMoney(total, cur);
      document.getElementById('poCalcDppLbl').textContent =
        `Dasar Pengenaan Pajak (DPP) = subtotal / (1 + ${ppnPct}%)`;
      document.getElementById('poCalcPpnLbl').textContent =
        `PPN ${ppnPct}% = ${ppnPct}% × DPP`;
    }
  }
}


function buildPoPayload() {
  const cur = document.getElementById('poCurrency').value;
  const payload = {
    po_date: document.getElementById('poDate').value,
    expected_date: document.getElementById('poExpected').value || null,
    partner_id: Number(document.getElementById('poPartner').value) || null,
    currency: cur,
    payment_type: document.getElementById('poPaymentType').value,
    ppn_rate: cur === 'IDR' ? (Number(document.getElementById('poPpn').value) || 0) / 100 : 0,
    // v11.162 — harga satuan sudah termasuk PPN (hanya PO IDR; USD dipaksa false).
    ppn_included: cur === 'IDR' && document.getElementById('poPpnIncluded').checked,
    note: document.getElementById('poNote').value.trim() || null,
    lines: []
  };

  if (!payload.po_date) throw new Error('Tanggal PO wajib diisi');
  if (!payload.partner_id) throw new Error('Supplier wajib dipilih');
  if (payload.ppn_included && !(payload.ppn_rate > 0)) {
    throw new Error('Harga include PPN hanya untuk PO yang dikenai PPN. Isi tarif PPN lebih dulu atau hilangkan centang include PPN.');
  }

  if (cur === 'USD') {
    const rate = numId(document.getElementById('poRate').value);
    if (!Number.isFinite(rate) || rate <= 0) throw new Error('Kurs USD wajib diisi (lebih besar dari 0)');
    payload.exchange_rate = rate;
  }

  const priceFn = cur === 'USD' ? numUsd : numId;
  let n = 0;
  document.querySelectorAll('#poLines tr').forEach(tr => {
    const sel = tr.querySelector('.fl-item');
    const qtyRaw = tr.querySelector('.fl-qty').value.trim();
    const priceRaw = tr.querySelector('.fl-price').value.trim();
    const itemId = Number(sel.value);

    // Baris yang benar-benar kosong diabaikan (draft boleh tanpa baris).
    if (!itemId && !qtyRaw && !priceRaw) return;

    n++;
    if (!itemId) throw new Error('Baris ' + n + ': item wajib dipilih');
    const qty = numId(qtyRaw);
    if (!Number.isFinite(qty) || qty <= 0) throw new Error('Baris ' + n + ': qty harus lebih besar dari 0');
    const price = priceFn(priceRaw);
    if (!Number.isFinite(price)) throw new Error('Baris ' + n + ': harga satuan wajib diisi');
    if (price < 0) throw new Error('Baris ' + n + ': harga satuan tidak boleh negatif');

    payload.lines.push({
      item_id: itemId,
      qty: qty,
      qty_unit: tr.querySelector('.fl-unit').value,
      unit_price: price,
      display_name: null,
      remark: null
    });
  });

  return payload;
}

async function onSubmitForm(ev) {
  ev.preventDefault();
  const saveBtn = document.getElementById('poSaveBtn');
  try {
    saveBtn.disabled = true;
    const payload = buildPoPayload();

    if (state.editingId) {
      const res = await savePurchaseOrder(state.editingId, payload);
      // v11.164 — PO approved yang diubah kembali ke Menunggu Approval.
      toast(res?.reapproval
        ? 'Perubahan PO tersimpan — status kembali Menunggu Approval (wajib disetujui ulang)'
        : 'Perubahan PO tersimpan');
    } else {
      const res = await createPurchaseOrder(payload);
      toast('PO ' + (res?.po_no || 'baru') + ' dibuat sebagai draft');
    }

    resetForm();
    document.getElementById('poFormCard').style.display = 'none';
    await loadPOs();
  } catch (err) {
    toast(err.message || 'Gagal menyimpan PO', true);
  } finally {
    saveBtn.disabled = false;
  }
}


// ============================================================
// DETAIL PO
// ============================================================
async function openDetail(poId) {
  try {
    const d = await getPurchaseOrder(poId);
    state.detailId = poId;
    renderDetail(d);
    const card = document.getElementById('poDetailCard');
    card.style.display = 'block';
    card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    toast(err.message || 'Gagal memuat detail PO', true);
  }
}

function renderDetail(d) {
  const h = d.header || {};
  const cur = h.currency || 'IDR';

  document.getElementById('poDetailTitle').innerHTML =
    'Detail PO ' + esc(h.po_no || '') + includePpnBadge(h.ppn_included);

  const info = [
    ['Supplier', `${esc(h.partner_code || '')} — ${esc(h.partner_name || '')}`],
    ['Tanggal PO', fmtDate(h.po_date)],
    ['Perkiraan Datang', fmtDate(h.expected_date)],
    ['Mata Uang', `${esc(cur)}${cur === 'USD' ? ' @ ' + fmtNum(h.exchange_rate, 2) : ''}`],
    ['Cara Bayar', h.payment_type === 'cash' ? 'Cash (bayar saat terima)' : 'Kredit (hutang)'],
    ['Status', statusBadge(h.status)],
    // v11.162 — PO include PPN: tarif dicantumkan sebagai "sudah termasuk harga".
    ['PPN', cur === 'USD'
      ? 'Tidak dipungut di PO'
      : fmtNum(Number(h.ppn_rate || 0) * 100, 2) + ' %' + (h.ppn_included ? ' — sudah termasuk harga' : '')],
    ['Total PO', fmtMoney(h.total, cur)],
    ['Dalam Rupiah', fmtMoney(h.total_idr, 'IDR')],
    ['Invoice Hutang', h.invoice_no ? `${esc(h.invoice_no)} (${esc(h.invoice_status || '')})` : '—'],
    ['Jatuh Tempo', fmtDate(h.invoice_due_date)],
    ['Dibuat / Disetujui', `${esc(h.created_by_name || '—')} / ${esc(h.approved_by_name || '—')}`]
  ];
  // v11.162 — rincian include PPN dari ringkasan server (dpp_idr = total_idr - ppn).
  if (h.ppn_included) {
    const extra = [
      ['DPP (Dasar Pengenaan Pajak)', fmtMoney(h.dpp_idr, 'IDR')],
      ['PPN di dalam harga', fmtMoney(h.ppn_amount_idr, 'IDR')]
    ];
    const at = info.findIndex(([k]) => k === 'Dalam Rupiah');
    if (at >= 0) info.splice(at + 1, 0, ...extra); else info.push(...extra);
  }
  if (h.review_note) info.push(['Catatan Review', esc(h.review_note)]);

  const infoHtml = '<div class="pb-detail-grid">' + info.map(([k, v]) =>
    `<div><div class="k">${esc(k)}</div><div>${v}</div></div>`
  ).join('') + '</div>';

  const lineRows = (d.lines || []).map(l => `
    <tr>
      <td>${l.line_no}</td>
      <td>${esc(l.item_sku || '')} — ${esc(l.display_name || l.item_name)}</td>
      <td class="num">${fmtQty(l.qty)}</td>
      <td>${esc(l.qty_unit)}</td>
      <td class="num">${fmtMoney(l.unit_price, cur)}</td>
      <td class="num">${fmtMoney(l.line_total, cur)}</td>
      <td class="num">${fmtQty(l.qty_received)}</td>
      <td class="num">${fmtQty(l.qty_remaining)}</td>
    </tr>`).join('') ||
    '<tr><td colspan="8" class="pb-muted">Belum ada baris.</td></tr>';

  const rcRows = (d.receipts || []).map(r => `
    <tr>
      <td><b>${esc(r.receipt_no)}</b></td>
      <td>${fmtDate(r.receipt_date)}</td>
      <td>${esc(r.invoice_no || '—')}</td>
      <td class="num">${fmtMoney(r.total, r.currency || cur)}</td>
      <td class="num">${fmtMoney(r.total_idr, 'IDR')}</td>
      <td>${esc(r.journal_no || '—')}</td>
      <td>${r.payment_id ? 'Lunas (PAY)' : '—'}</td>
    </tr>`).join('') ||
    '<tr><td colspan="7" class="pb-muted">Belum ada penerimaan.</td></tr>';

  const acts = poRowActions(h);

  document.getElementById('poDetailBody').innerHTML = `
    ${infoHtml}
    <!-- v11.140 scroll-head: rincian PO bisa panjang, judul kolom ikut menempel -->
    <div class="table-wrap scroll-head">
      <table class="pb-table">
        <thead>
          <tr>
            <th>#</th><th>Item</th><th class="num">Qty</th><th>Satuan</th>
            <th class="num">Harga</th><th class="num">Jumlah</th>
            <th class="num">Diterima</th><th class="num">Sisa</th>
          </tr>
        </thead>
        <tbody>${lineRows}</tbody>
      </table>
    </div>
    <h4 style="margin:16px 0 6px;font-size:14px;">Riwayat Penerimaan</h4>
    <div class="table-wrap scroll-head">
      <table class="pb-table">
        <thead>
          <tr>
            <th>No. GRN</th><th>Tanggal</th><th>Invoice Supplier</th>
            <th class="num">Total</th><th class="num">Rupiah</th>
            <th>Jurnal</th><th>Pembayaran</th>
          </tr>
        </thead>
        <tbody>${rcRows}</tbody>
      </table>
    </div>
    <div class="pb-actions" style="margin-top:12px;justify-content:flex-start;">${acts}</div>
    ${h.period_locked ? '<div class="pb-note">Periode PO ini sudah dikunci — aksi yang membuat jurnal akan ditolak server.</div>' : ''}
  `;
}


// ============================================================
// PENERIMAAN BARANG (GRN)
// ============================================================
async function openReceive(poId) {
  try {
    const d = await getPurchaseOrder(poId);
    if (!d.summary?.can_receive) {
      toast('PO ' + d.header.po_no + ' tidak bisa diterima (status ' + d.header.status + ')', true);
      return;
    }

    state.grnPoId = poId;
    state.grnDetail = d;
    state.grnLines = defaultReceiveLines(d);

    const h = d.header || {};
    const cash = h.payment_type === 'cash';

    document.getElementById('grnTitle').textContent = 'Terima Barang — ' + (h.po_no || '');
    document.getElementById('grnDate').value = todayStr();
    document.getElementById('grnInvNo').value = '';
    document.getElementById('grnDue').value = '';
    document.getElementById('grnNote').value = '';

    document.getElementById('grnBankWrap').style.display = cash ? '' : 'none';
    const bankSel = document.getElementById('grnBank');
    bankSel.value = '';
    if (cash && h.currency === 'USD' && state.banks.some(b => b.code === '1-1120')) {
      bankSel.value = '1-1120';
    }

    const info = [];
    info.push('Supplier: ' + (h.partner_name || '—'));
    info.push('Mata uang: ' + (h.currency || 'IDR') +
      (h.currency === 'USD' ? ' (kurs ' + fmtNum(h.exchange_rate, 2) + ')' : ''));
    info.push(cash
      ? 'Cara bayar CASH — sistem otomatis membuat pembayaran (PAY-*) dari rekening yang dipilih.'
      : 'Cara bayar KREDIT — nilai penerimaan masuk hutang ' + (h.currency === 'USD' ? '2-1101' : '2-1100') + '.');
    // v11.162 — PO harga sudah termasuk PPN: nilai terima = nilai BRUTO.
    if (h.ppn_included) {
      info.push('Harga sudah termasuk PPN — nilai terima di bawah adalah nilai BRUTO (yang dibayar ke supplier). '
        + 'Server memecahnya: Persediaan 1-1300 sebesar DPP, PPN Masukan 1-1400 sebesar bagian PPN, '
        + 'hutang ' + (h.currency === 'USD' ? '2-1101' : '2-1100') + ' sebesar nilai bruto. '
        + 'PPN dihitung dari selisih kumulatif, jadi penerimaan bertahap tetap pas '
        + '(contoh 111.000 → DPP 100.000 + PPN 11.000).');
    }
    if (h.invoice_no) info.push('Invoice hutang berjalan: ' + h.invoice_no);
    if (h.period_locked) {
      info.push('PERIODE TERKUNCI — penerimaan akan ditolak server. Ubah tanggal terima ke periode terbuka.');
    }
    const infoEl = document.getElementById('grnInfo');
    infoEl.innerHTML = info.map(x => esc(x)).join('<br>');
    infoEl.style.display = 'block';

    renderGrnLines();
    switchTab('terima');
    const card = document.getElementById('grnCard');
    card.style.display = 'block';
    card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    toast(err.message || 'Gagal menyiapkan form penerimaan', true);
  }
}

function closeReceive() {
  state.grnPoId = null;
  state.grnDetail = null;
  state.grnLines = [];
  const card = document.getElementById('grnCard');
  if (card) card.style.display = 'none';
  const body = document.getElementById('grnLines');
  if (body) body.innerHTML = '';
}

function renderGrnLines() {
  const cur = state.grnDetail?.header?.currency || 'IDR';
  const tbody = document.getElementById('grnLines');

  if (!state.grnLines.length) {
    tbody.innerHTML = '<tr><td colspan="6" class="pb-muted">Tidak ada sisa qty untuk diterima.</td></tr>';
    recalcGrn();
    return;
  }

  tbody.innerHTML = state.grnLines.map((l, idx) => `
    <tr data-idx="${idx}">
      <td>${esc(l.item_name)}
        <div class="pb-muted" style="font-size:11px;">${esc(l.item_sku || '')}</div></td>
      <td class="num">${fmtQty(l.qty_remaining)}</td>
      <td>${esc(l.qty_unit)}</td>
      <td class="num"><input type="text" class="gl-qty" inputmode="decimal" style="text-align:right;" value="${inputNum(l.qty)}"></td>
      <td class="num">${fmtMoney(l.unit_price, cur)}</td>
      <td class="num gl-total">0</td>
    </tr>`).join('');

  recalcGrn();
}

function recalcGrn() {
  const cur = state.grnDetail?.header?.currency || 'IDR';
  let total = 0;

  document.querySelectorAll('#grnLines tr[data-idx]').forEach(tr => {
    const idx = Number(tr.dataset.idx);
    const line = state.grnLines[idx];
    if (!line) return;
    const qty = numId(tr.querySelector('.gl-qty').value);
    line.qty = Number.isFinite(qty) ? qty : 0;
    const amount = line.qty * Number(line.unit_price || 0);
    tr.querySelector('.gl-total').textContent = fmtMoney(amount, cur);
    total += amount;
  });

  const rate = cur === 'USD' ? Number(state.grnDetail?.header?.exchange_rate || 0) : 1;
  // v11.162 — PO harga sudah termasuk PPN: nilai terima = nilai BRUTO.
  const incl = !!state.grnDetail?.header?.ppn_included;
  const totalLbl = document.getElementById('grnTotalLbl');
  if (totalLbl) {
    totalLbl.textContent = incl ? 'Total Terima (bruto, sudah termasuk PPN)' : 'Total Terima';
  }
  document.getElementById('grnTotal').textContent = fmtMoney(total, cur);
  document.getElementById('grnTotalIdr').textContent = fmtMoney(total * rate, 'IDR');
}


async function saveGrn() {
  const btn = document.getElementById('grnSave');
  if (!state.grnPoId) {
    toast('Pilih PO yang akan diterima dulu (tombol Terima di daftar PO)', true);
    return;
  }

  try {
    btn.disabled = true;
    const cash = state.grnDetail?.header?.payment_type === 'cash';

    const receipt = {
      receipt_date: document.getElementById('grnDate').value,
      invoice_no: document.getElementById('grnInvNo').value.trim(),
      due_date: document.getElementById('grnDue').value,
      note: document.getElementById('grnNote').value.trim(),
      bank_coa_code: cash ? document.getElementById('grnBank').value : null
    };

    if (!receipt.receipt_date) throw new Error('Tanggal terima wajib diisi');
    if (cash && !receipt.bank_coa_code) throw new Error('PO cash: rekening kas/bank wajib dipilih');

    const over = state.grnLines.filter(l => Number(l.qty || 0) > Number(l.qty_remaining || 0) + 1e-9);
    if (over.length) {
      throw new Error('Qty melebihi sisa PO: ' + over.map(l => l.item_name).join(', '));
    }

    const payload = toReceivePayload(receipt, state.grnLines);
    const res = await receivePurchaseOrder(state.grnPoId, payload);

    const msg = [
      (res.receipt_no || 'GRN') + ' tersimpan',
      'jurnal ' + (res.journal_no || '—'),
      'status PO: ' + (STATUS_LABEL[res.status_po] || res.status_po || '—')
    ];
    if (res.payment_no) msg.push('pembayaran ' + res.payment_no);
    // v11.162 — PO include PPN: PPN Masukan yang dibukukan pada GRN ini
    // (selisih kumulatif dari RPC). state.grnDetail masih ada di baris ini.
    if (state.grnDetail?.header?.ppn_included && res.ppn_idr != null) {
      msg.push('PPN Masukan ' + fmtMoney(res.ppn_idr, 'IDR'));
    }
    toast(msg.join(' • '));

    closeReceive();
    closeDetail();
    await loadPOs();
    await loadReceipts();
  } catch (err) {
    toast(err.message || 'Gagal menyimpan penerimaan', true);
  } finally {
    btn.disabled = false;
  }
}

// ============================================================
// DAFTAR PENERIMAAN (tab Penerimaan)
// ============================================================
async function loadReceipts() {
  const tbody = document.getElementById('rcRows');
  if (!tbody) return;

  // Baris riwayat bisa diklik → buka detail PO terkait (sekali pasang saja).
  if (!tbody.dataset.bound) {
    tbody.dataset.bound = '1';
    tbody.addEventListener('click', ev => {
      const tr = ev.target.closest('tr[data-po-id]');
      if (!tr) return;
      switchTab('po');
      openDetail(Number(tr.dataset.poId));
    });
  }

  const from = document.getElementById('rcFrom').value || null;
  const to = document.getElementById('rcTo').value || null;
  const q = document.getElementById('rcQ').value.trim() || null;
  tbody.innerHTML = '<tr><td colspan="10" class="pb-muted">Memuat…</td></tr>';

  try {
    const rows = await listPurchaseReceipts({ from, to, q, limit: 300 });
    const empty = document.getElementById('rcEmpty');
    if (!rows.length) {
      tbody.innerHTML = '';
      empty.style.display = 'block';
      return;
    }
    empty.style.display = 'none';
    tbody.innerHTML = rows.map(r => `
      <tr data-rc="${r.receipt_id}" data-po-id="${r.po_id}" class="pb-click">
        <td><b>${esc(r.receipt_no)}</b>
          <div class="pb-muted" style="font-size:11px;">${esc(r.created_by_name || '—')}</div></td>
        <td>${fmtDate(r.receipt_date)}</td>
        <td>${esc(r.po_no)}</td>
        <td>${esc(r.partner_name || '')}
          <div class="pb-muted" style="font-size:11px;">${esc(r.partner_code || '')}</div></td>
        <td>${esc(r.supplier_invoice_no || '—')}</td>
        <td class="num">${fmtMoney(r.total, r.currency || 'IDR')}</td>
        <td class="num">${fmtMoney(r.total_idr, 'IDR')}</td>
        <td>${esc(r.journal_no || '—')}</td>
        <td>${esc(r.payment_no || '—')}</td>
        <td>${statusBadge(r.status_po)}</td>
      </tr>`).join('');
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="10" class="pb-muted">Gagal memuat penerimaan: ${esc(err.message || err)}</td></tr>`;
  }
}

// ============================================================
// RINGKASAN (tab Ringkasan)
// ============================================================
function renderSummary() {
  const rows = state.po || [];
  const count = st => rows.filter(r => r.status === st).length;
  const sumIdr = list => list.reduce((a, r) => a + Number(r.total_idr || 0), 0);
  const open = rows.filter(r => r.status === 'approved' || r.status === 'partial_received');
  const done = rows.filter(r => r.status === 'received');

  const cards = [
    ['Total Dokumen', String(rows.length), fmtMoney(sumIdr(rows), 'IDR')],
    ['Menunggu Approval', String(count('pending_approval')), 'Belum masuk hutang'],
    ['Siap Diterima', String(open.length), fmtMoney(sumIdr(open), 'IDR')],
    ['Selesai Diterima', String(done.length), fmtMoney(sumIdr(done), 'IDR')],
    ['Draft / Ditolak', String(count('draft') + count('rejected')), 'Belum diajukan / perlu revisi'],
    ['Dibatalkan', String(count('cancelled')), '—']
  ];

  document.getElementById('sumCards').innerHTML = cards.map(c => `
    <div class="pb-kpi">
      <div class="lbl">${esc(c[0])}</div>
      <div class="val">${esc(c[1])}</div>
      <div class="sub">${esc(c[2])}</div>
    </div>`).join('');

  const tbody = document.getElementById('sumRows');
  const empty = document.getElementById('sumEmpty');
  if (!open.length) {
    tbody.innerHTML = '';
    empty.style.display = 'block';
    return;
  }
  empty.style.display = 'none';
  tbody.innerHTML = open.map(r => {
    const pct = Math.min(Math.max(Number(r.received_pct || 0), 0), 100);
    return `<tr data-po="${r.po_id}" class="pb-click">
      <td><b>${esc(r.po_no)}</b></td>
      <td>${fmtDate(r.po_date)}</td>
      <td>${esc(r.partner_name || '')}</td>
      <td class="num">${fmtMoney(r.total_idr, 'IDR')}</td>
      <td>
        <div class="pb-progress"><i style="width:${pct}%"></i></div>
        <div class="pb-muted" style="font-size:11px;">${fmtNum(pct, 0)}% • ${fmtQty(r.qty_received)}/${fmtQty(r.qty_ordered)}</div>
      </td>
      <td>${statusBadge(r.status)}</td>
      <td><div class="pb-actions">${state.perms.receive ? btn('receive', 'Terima', 'btn-primary') : ''}</div></td>
    </tr>`;
  }).join('');
}

