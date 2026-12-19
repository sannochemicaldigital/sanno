// js/payment-request-page.js
// Page logic: Payment Request — SQL-v11.54 (alur dasar) + SQL-v11.74 (akun
// penampung / distribusi 2 tahap: tarik dana -> penampung -> rincian).
// Setiap kali file ini diubah: naikkan BUILD di bawah + query string
// di payment-request.html (mis. ?v=11.75.0) supaya browser tidak pakai cache lama.
import { requireAuth, logout } from './auth.js';
import { renderNav, requirePageAccess } from './access.js';
import { hasPermission } from './permissions.js';
// v11.169 — format tanggal tampilan: dd-mm-yyyy (js/date-format.js)
import { fmtTgl, fmtTglWaktu } from './date-format.js?v=11.175';
import {
  listPaymentRequests,
  getPaymentRequest,
  createPaymentRequest,
  savePaymentRequest,
  submitPaymentRequest,
  approvePaymentRequest,
  rejectPaymentRequest,
  cancelPaymentRequest,
  deletePaymentRequest,
  previewPaymentRequest,
  executePaymentRequest,
  unpostPaymentRequest,
  listSourceAccounts,
  listHoldingAccounts,
  listLineAccounts,
  listCurrencies,
  getExchangeRate,
  getVendorRequestInfo,
  listPayableInvoices,
  createVendorPaymentRequest,
  saveVendorPaymentRequest,
  executeVendorPaymentRequest,
  unpostVendorPaymentRequest
} from './payment-request.js';

const BUILD = 'v11.175';
document.body.dataset.build = BUILD;
console.log('[payment-request-page] build', BUILD);

const PAGE_SIZE = 100;

const state = {
  perms: { view: false, create: false, approve: false, execute: false },
  userId: null,       // id user login — dipakai aturan maker-checker
  isSuperadmin: false, // superadmin = akses penuh (SQL-v11.54.4)
  sources: [],
  holdings: [],
  accounts: [],
  currencies: [],
  rows: [],
  offset: 0,
  hasMore: false,
  currentId: null,
  detail: null,
  preview: null,
  formId: null,
  saving: false,
  // SQL-v11.76 — pembayaran hutang vendor
  invoices: [],          // invoice hutang belum lunas (cache)
  invoicesLoaded: false,
  vendorMap: new Map(),  // request_id -> {pr_type, invoice_no, ...}
  vendorInfo: null       // data vendor PR yang sedang dibuka di detail
};


// ---------------- helper tampilan (pola sama dengan cash-opname-page) ----------------
function toast(msg, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = 'toast show' + (isError ? ' error' : '');
  setTimeout(() => el.className = 'toast', 3600);
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
  }[c]));
}
function fmt(n) {
  return Number(n || 0).toLocaleString('id-ID', { maximumFractionDigits: 2 });
}
// v11.169 — dd-mm-yyyy (contoh 18-12-2026), sebelumnya dd/mm/yyyy.
function fmtDate(iso) {
  if (!iso) return '—';
  return fmtTgl(iso, String(iso));
}
// Tanggal + jam lokal -> 18-12-2026 14:05
function fmtDateTime(ts) {
  if (!ts) return '—';
  return fmtTglWaktu(ts, esc(ts));
}
function todayISO() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
// angka untuk atribut value input type=number (titik desimal)
function numInput(v) {
  if (v === null || v === undefined || v === '') return '';
  const n = Number(v);
  return Number.isFinite(n) ? String(n) : '';
}
function errMsg(e) {
  const raw = (e && (e.message || e.details || e.hint)) ? (e.message || e.details || e.hint) : String(e || '');
  let m = String(raw || '').trim();
  m = m.replace(/^(ERROR|error|Error)\s*:\s*/, '');
  return m || 'Terjadi kesalahan';
}
// ---------------- CSV (ekspor detail) ----------------
// Pola sama dengan js/hutang-page.js: BOM UTF-8 + pemisah koma, angka mentah
// (tanpa pemisah ribuan) supaya Excel/LibreOffice membacanya sebagai angka.
function csvEscape(v) {
  if (v === null || v === undefined) return '';
  const s = String(v);
  if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}
function downloadCSV(filename, rows) {
  const text = rows.map(r => r.map(csvEscape).join(',')).join('\r\n');
  const blob = new Blob(['\uFEFF' + text], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click();
  document.body.removeChild(a); URL.revokeObjectURL(url);
}

function statusBadge(status) {
  const map = {
    draft:     { bg:'#e5e7eb', fg:'#374151', label:'Draft' },
    submitted: { bg:'#fef3c7', fg:'#92400e', label:'Submitted' },
    approved:  { bg:'#dbeafe', fg:'#1e40af', label:'Approved' },
    executed:  { bg:'#d1fae5', fg:'#065f46', label:'Executed' },
    cancelled: { bg:'#fee2e2', fg:'#991b1b', label:'Cancelled' }
  };
  const s = map[status] || { bg:'#e5e7eb', fg:'#374151', label: status || '—' };
  return `<span style="background:${s.bg};color:${s.fg};padding:2px 8px;border-radius:4px;font-weight:600;font-size:12px;">${esc(s.label)}</span>`;
}

// ---------------- init ----------------
(async function init() {
  const user = await requireAuth();
  if (!user) return;

  const role = await requirePageAccess('payment-request');
  if (!role) return;

  document.getElementById('logoutBtn').addEventListener('click', logout);
  await renderNav(document.getElementById('mainNav'), 'payment-request');

  state.perms.view    = await hasPermission('finance.payment_request.view');
  state.perms.create  = await hasPermission('finance.payment_request.create');
  state.perms.approve = await hasPermission('finance.payment_request.approve');
  state.perms.execute = await hasPermission('finance.payment_request.execute');
  state.userId = user.id;
  state.isSuperadmin = role === 'superadmin';   // SQL-v11.54.4: akses penuh

  console.log('[payment-request-page] role', role,
              'superadmin', state.isSuperadmin, 'perms', state.perms);

  if (!state.perms.view) {
    toast('Anda tidak punya izin melihat payment request.', true);
    return;
  }

  const btnNew = document.getElementById('btnNew');
  btnNew.style.display = state.perms.create ? '' : 'none';
  btnNew.title = state.perms.create
    ? 'Buat payment request baru'
    : 'Butuh izin finance.payment_request.create';

  // SQL-v11.76 — tombol pengajuan pembayaran hutang vendor (izin sama: create)
  const btnNewVendor = document.getElementById('btnNewVendor');
  if (btnNewVendor) {
    btnNewVendor.style.display = state.perms.create ? '' : 'none';
    btnNewVendor.title = state.perms.create
      ? 'Ajukan pembayaran hutang vendor (1 PR = 1 invoice)'
      : 'Butuh izin finance.payment_request.create';
  }


  wireEvents();
  await loadMaster();
  await loadList(true);

  const qid = new URLSearchParams(location.search).get('id');
  if (qid && Number(qid) > 0) openDetail(Number(qid));
  const editId = new URLSearchParams(location.search).get('edit');
  if (editId && Number(editId) > 0) openForm(Number(editId));
})();

function wireEvents() {
  const byId = (id) => document.getElementById(id);

  byId('btnNew').addEventListener('click', () => openForm(null));
  byId('btnCancelForm').addEventListener('click', () => {
    byId('formCard').style.display = 'none';
    state.formId = null;
  });
  byId('prForm').addEventListener('submit', onSave);
  byId('btnAddLine').addEventListener('click', () => addLineRow());

  byId('btnReload').addEventListener('click', () => loadList(true));
  byId('btnReloadTop').addEventListener('click', () => loadList(true));
  byId('btnMore').addEventListener('click', () => loadList(false));
  byId('histStatus').addEventListener('change', () => loadList(true));
  byId('histQ').addEventListener('keydown', (ev) => { if (ev.key === 'Enter') loadList(true); });

  byId('fSourceAccount').addEventListener('change', updateSourceHint);
  byId('fSourceCurrency').addEventListener('change', () => {
    const idr = byId('fSourceCurrency').value === 'IDR';
    byId('fSourceRate').value = idr ? '1' : byId('fSourceRate').value;
    byId('fSourceRate').disabled = idr;
  });

  // ---- akun penampung (SQL-v11.74) ----
  byId('fHoldingAccount').addEventListener('change', () => {
    updateHoldingHint();
    recalcForm();
  });
  byId('fHoldingCurrency').addEventListener('change', () => {
    const idr = byId('fHoldingCurrency').value === 'IDR';
    const rate = byId('fHoldingRate');
    if (idr) rate.value = '1';
    rate.disabled = idr;
    recalcForm();
  });
  byId('fHoldingRate').addEventListener('input', recalcForm);
  // Jumlah tarik dana: begitu user mengetik, matikan mode "otomatis = total".
  byId('fTransferAmount').addEventListener('input', () => {
    const el = byId('fTransferAmount');
    el.dataset.manual = el.value.trim() ? '1' : '';
    recalcForm();
  });

  byId('btnCancelPreview').addEventListener('click', () => {
    state.preview = null;
    byId('previewCard').style.display = 'none';
  });
  byId('btnConfirmExecute').addEventListener('click', onExecuteConfirm);

  // ---- pembayaran hutang vendor (SQL-v11.76) ----
  byId('btnNewVendor').addEventListener('click', () => openVendorForm(null));
  byId('vCancelBtn').addEventListener('click', () => {
    byId('vendorCard').style.display = 'none';
    state.formId = null;
  });
  byId('vendorForm').addEventListener('submit', (ev) => onVendorSave(ev, false));
  byId('vSaveSubmitBtn').addEventListener('click', (ev) => onVendorSave(ev, true));
  byId('vSourceAccount').addEventListener('change', () => {
    updateVendorSourceHint();
    recalcVendor();
  });
  byId('vInvoiceSearch').addEventListener('input', () => fillInvoiceOptions(null));
  byId('vInvoice').addEventListener('change', () => {
    // ganti invoice -> jumlah kembali otomatis ke sisa invoice baru
    const amt = document.getElementById('vAmount');
    amt.value = '';
    amt.dataset.touched = '';
    recalcVendor();
  });
  byId('vAmount').addEventListener('input', () => {
    // begitu user mengetik, jangan isi ulang otomatis (kecuali dikosongkan)
    const el = document.getElementById('vAmount');
    el.dataset.touched = el.value.trim() ? '1' : '';
    recalcVendor();
  });
  byId('vRateBuy').addEventListener('input', recalcVendor);
}

// ---------------- master data ----------------
async function loadMaster() {
  try {
    const [src, hold, acc, cur] = await Promise.all([
      listSourceAccounts(),
      listHoldingAccounts(),
      listLineAccounts(),
      listCurrencies()
    ]);
    state.sources = src;
    state.holdings = hold;
    state.accounts = acc;
    state.currencies = cur;
  } catch (e) {
    toast('Gagal memuat master data: ' + errMsg(e), true);
    return;
  }

  const selSrc = document.getElementById('fSourceAccount');
  selSrc.innerHTML = '<option value="">— pilih akun kas/bank —</option>'
    + state.sources.map(a => `<option value="${esc(a.code)}">${esc(a.code)} — ${esc(a.name)}</option>`).join('');

  const selCur = document.getElementById('fSourceCurrency');
  selCur.innerHTML = state.currencies.map(c =>
    `<option value="${esc(c.code)}"${c.code === 'IDR' ? ' selected' : ''}>${esc(c.code)}</option>`
  ).join('') || '<option value="IDR" selected>IDR</option>';

  const selHold = document.getElementById('fHoldingAccount');
  selHold.innerHTML = '<option value="">— tanpa penampung (bayar langsung) —</option>'
    + state.holdings.map(a => `<option value="${esc(a.code)}">${esc(a.code)} — ${esc(a.name)}</option>`).join('');

  const selHoldCur = document.getElementById('fHoldingCurrency');
  selHoldCur.innerHTML = state.currencies.map(c =>
    `<option value="${esc(c.code)}"${c.code === 'IDR' ? ' selected' : ''}>${esc(c.code)}</option>`
  ).join('') || '<option value="IDR" selected>IDR</option>';

  document.getElementById('fSourceRate').disabled = true;
  document.getElementById('fHoldingRate').disabled = true;

  // SQL-v11.76 — bank sumber untuk form pembayaran hutang (daftar sama)
  const selVSrc = document.getElementById('vSourceAccount');
  if (selVSrc) {
    selVSrc.innerHTML = '<option value="">— pilih akun kas/bank —</option>'
      + state.sources.map(a => `<option value="${esc(a.code)}">${esc(a.code)} — ${esc(a.name)}</option>`).join('');
  }
}

function accountOptions(selected) {
  return '<option value="">— pilih akun —</option>' + state.accounts.map(a =>
    `<option value="${esc(a.code)}"${a.code === selected ? ' selected' : ''}>${esc(a.code)} — ${esc(a.name)}</option>`
  ).join('');
}

function currencyOptions(selected) {
  const cur = selected || 'IDR';
  return state.currencies.map(c =>
    `<option value="${esc(c.code)}"${c.code === cur ? ' selected' : ''}>${esc(c.code)}</option>`
  ).join('') || `<option value="IDR">IDR</option>`;
}

function updateSourceHint() {
  const code = document.getElementById('fSourceAccount').value;
  const box = document.getElementById('fSourceBalance');
  if (!code) {
    box.textContent = '';
    if (document.getElementById('fHoldingAccount')) updateHoldingHint();
    return;
  }
  const a = state.sources.find(x => x.code === code);
  if (!a) {
    box.textContent = '';
    if (document.getElementById('fHoldingAccount')) updateHoldingHint();
    return;
  }
  box.innerHTML = `Saldo buku: <b>Rp ${esc(fmt(a.balance))}</b>`
    + (a.balance < 0 ? ' <span style="color:#991b1b;">(minus)</span>' : '');
  updateHoldingHint();   // kotak penampung ikut menampilkan peringatan akun kembar
}

// Keterangan saldo akun penampung (SQL-v11.74).
function updateHoldingHint() {
  const code = document.getElementById('fHoldingAccount').value;
  const box = document.getElementById('fHoldingBalance');
  if (!code) {
    box.innerHTML = 'Opsional. Kosongkan bila dana langsung dibayarkan ke penerima.';
    return;
  }
  const a = state.holdings.find(x => x.code === code);
  if (!a) { box.textContent = ''; return; }
  const srcCode = document.getElementById('fSourceAccount').value;
  box.innerHTML = `Saldo buku: <b>Rp ${esc(fmt(a.balance))}</b>`
    + (a.balance < 0 ? ' <span style="color:#991b1b;">(minus)</span>' : '')
    + (srcCode && srcCode === code
        ? '<br><span style="color:#991b1b;">Akun penampung tidak boleh sama dengan bank sumber dana.</span>'
        : '');
}

// ---------------- daftar ----------------
async function loadList(reset = true) {
  if (reset) { state.offset = 0; state.rows = []; state.vendorMap.clear(); }
  const btnMore = document.getElementById('btnMore');
  btnMore.disabled = true;
  try {
    const rows = await listPaymentRequests({
      from: document.getElementById('histFrom').value || null,
      to: document.getElementById('histTo').value || null,
      status: document.getElementById('histStatus').value || null,
      q: document.getElementById('histQ').value.trim() || null,
      limit: PAGE_SIZE,
      offset: state.offset
    });
    const seen = new Set(state.rows.map(r => Number(r.request_id)));
    const add = rows.filter(r => !seen.has(Number(r.request_id)));
    state.rows = reset ? rows : state.rows.concat(add);
    state.hasMore = rows.length === PAGE_SIZE;
    state.offset += rows.length;
    await mergeVendorFlags(state.rows);
    renderList();
  } catch (e) {
    let msg = errMsg(e);
    if (/structure of query does not match/i.test(msg)) {
      msg += ' — jalankan SQL/SQL-v11.54.1-fix-list-payment-requests.sql di Supabase SQL Editor.';
    }
    document.getElementById('tbodyList').innerHTML =
      `<tr><td colspan="11" style="text-align:center;color:#dc2626;padding:12px;">${esc(msg)}</td></tr>`;
    document.getElementById('listInfo').textContent = '';
    document.getElementById('btnMore').style.display = 'none';
  } finally {
    btnMore.disabled = false;
  }
}

// SQL-v11.76 — tandai baris daftar yang merupakan PR pembayaran hutang.
// list_payment_requests belum mengembalikan pr_type / invoice_no, jadi kolom
// tambahan diambil sekali untuk semua baris yang belum ada di cache.
async function mergeVendorFlags(rows) {
  const need = (rows || []).filter(r => !state.vendorMap.has(Number(r.request_id)));
  if (!need.length) return;
  try {
    const info = await getVendorRequestInfo(need.map(r => r.request_id));
    info.forEach(v => state.vendorMap.set(Number(v.id), v));
  } catch (e) {
    console.warn('[payment-request-page] gagal memuat tipe PR:', errMsg(e));
    return;
  }
  // PR yang tidak muncul di hasil = PR biasa (dianggap 'general').
  need.forEach(r => {
    const id = Number(r.request_id);
    if (!state.vendorMap.has(id)) state.vendorMap.set(id, { id, pr_type: 'general' });
  });
}

function renderList() {
  const tb = document.getElementById('tbodyList');
  if (!state.rows.length) {
    tb.innerHTML = '<tr><td colspan="11" style="text-align:center;color:#6b7280;padding:16px;">Belum ada payment request pada filter ini.</td></tr>';
  } else {
    tb.innerHTML = state.rows.map(r => {
      const active = Number(r.request_id) === Number(state.currentId);
      const v = state.vendorMap.get(Number(r.request_id));
      const isVendor = !!v && v.pr_type === 'vendor_payment';
      return `<tr data-id="${r.request_id}" style="cursor:pointer;${active ? 'background:#eff6ff;' : ''}">
        <td data-label="No. PR"><b>${esc(r.pr_no)}</b>
          ${isVendor ? '<div style="margin-top:2px;"><span style="background:#fef3c7;color:#92400e;padding:1px 6px;border-radius:4px;font-size:11px;font-weight:600;">Hutang</span></div>' : ''}
        </td>
        <td data-label="Tanggal">${fmtDate(r.pr_date)}</td>
        <td data-label="Dibutuhkan">${r.needed_date ? fmtDate(r.needed_date) : '—'}</td>
        <td data-label="Status">${statusBadge(r.status)}</td>
        <td data-label="Penerima">${esc(r.payee || '—')}
          ${isVendor && v.invoice_no ? `<div style="font-size:11px;color:#6b7280;">Inv. ${esc(v.invoice_no)}</div>` : ''}
        </td>
        <td data-label="Kategori">${esc(r.category || '—')}</td>
        <td data-label="Sumber Dana">${r.source_account_code
          ? `${esc(r.source_account_code)} ${esc(r.source_account_name || '')}` : '—'}</td>
        <td data-label="Penampung">${r.holding_account_code
          ? `${esc(r.holding_account_code)} ${esc(r.holding_account_name || '')}`
            + (Number(r.transfer_amount_idr || 0) > 0
                ? `<div style="font-size:11px;color:#6b7280;">tarik Rp ${fmt(r.transfer_amount_idr)}</div>`
                : '')
          : '—'}</td>
        <td class="num" data-label="Total (Rp)" style="font-weight:600;">${fmt(r.total_amount)}</td>
        <td data-label="Jurnal">${r.journal_no ? esc(r.journal_no) : '—'}
          ${r.reversal_journal_id ? '<br><span style="font-size:11px;color:#991b1b;">reversal</span>' : ''}</td>
        <td data-label="Aksi">
          <button type="button" class="btn btn-secondary" data-open="${r.request_id}"
                  style="padding:4px 10px;font-size:12px;">Buka</button>
        </td>
      </tr>`;
    }).join('');

    tb.querySelectorAll('tr[data-id]').forEach(tr => {
      tr.addEventListener('click', (ev) => {
        if (ev.target.closest('button[data-open]')) return;
        openDetail(Number(tr.dataset.id));
      });
    });
    tb.querySelectorAll('button[data-open]').forEach(b => {
      b.addEventListener('click', () => openDetail(Number(b.dataset.open)));
    });
  }

  document.getElementById('btnMore').style.display = state.hasMore ? '' : 'none';

  const info = state.rows.length
    ? `Menampilkan ${state.rows.length} payment request${state.hasMore ? ' (masih ada lagi)' : ''}.`
    : '';
  document.getElementById('listInfo').textContent = state.perms.create
    ? info
    : (info ? info + ' ' : '') + 'Mode lihat saja — akun ini tidak punya izin membuat payment request.';
}

// ---------------- form (buat / edit draft) ----------------
function addLineRow(line = {}) {
  const tb = document.getElementById('tbodyFormLines');
  const tr = document.createElement('tr');
  tr.innerHTML = `
    <td class="line-no"></td>
    <td><select class="line-account">${accountOptions(line.account_code)}</select></td>
    <td><input class="line-desc" maxlength="200" value="${esc(line.description || '')}"
               placeholder="mis. bayar listrik"></td>
    <td><select class="line-cur">${currencyOptions(line.currency_code)}</select></td>
    <td class="num"><input class="line-rate" type="number" step="0.000001" min="0.000001"
               value="${numInput(line.exchange_rate ?? 1)}"></td>
    <td class="num"><input class="line-amount" type="number" step="0.01" min="0"
               value="${numInput(line.amount)}"></td>
    <td class="num line-idr">0</td>
    <td><button type="button" class="btn btn-secondary line-del"
                style="padding:4px 8px;font-size:12px;">&times;</button></td>`;
  tb.appendChild(tr);
  wireLineRow(tr);
  renumberFormLines();
  recalcForm();
  return tr;
}

function wireLineRow(tr) {
  const cur  = tr.querySelector('.line-cur');
  const rate = tr.querySelector('.line-rate');
  const acc  = tr.querySelector('.line-account');

  // Kolom Akun hanya 110px (CSS #tblFormLines), jadi teks opsi terpotong.
  // Tooltip menampilkan kode + nama akun lengkap saat kursor diarahkan.
  const syncAccTitle = () => {
    acc.title = acc.options[acc.selectedIndex]?.text || '';
  };
  syncAccTitle();
  acc.addEventListener('change', syncAccTitle);

  const syncRateState = () => {
    if (cur.value === 'IDR') {
      rate.value = '1';
      rate.disabled = true;
    } else {
      rate.disabled = false;
    }
  };
  syncRateState();

  cur.addEventListener('change', async () => {
    syncRateState();
    if (cur.value !== 'IDR' && (!rate.value || Number(rate.value) <= 1)) {
      const prDate = document.getElementById('fPrDate').value || null;
      try {
        const r = await getExchangeRate(cur.value, prDate);
        if (r) rate.value = numInput(r);
      } catch { /* biarkan user mengisi kurs manual */ }
    }
    recalcForm();
  });

  rate.addEventListener('input', recalcForm);
  tr.querySelector('.line-amount').addEventListener('input', recalcForm);
  tr.querySelector('.line-del').addEventListener('click', () => {
    tr.remove();
    renumberFormLines();
    recalcForm();
  });
}

function renumberFormLines() {
  document.querySelectorAll('#tbodyFormLines tr').forEach((tr, i) => {
    tr.querySelector('.line-no').textContent = String(i + 1);
  });
}

// Data akun penampung dari form (null bila tidak dipakai).
function formHolding() {
  const code = document.getElementById('fHoldingAccount').value;
  if (!code) return null;
  const cur = document.getElementById('fHoldingCurrency').value || 'IDR';
  const rate = cur === 'IDR' ? 1 : Number(document.getElementById('fHoldingRate').value || 0);
  return { code, cur, rate };
}

// Total distribusi (RUPIAH) dari baris rincian di form.
function linesTotalIdr() {
  let total = 0;
  document.querySelectorAll('#tbodyFormLines tr').forEach(tr => {
    const amt  = Number(tr.querySelector('.line-amount').value || 0);
    const rate = Number(tr.querySelector('.line-rate').value || 0);
    if (amt > 0 && rate > 0) total += amt * rate;
  });
  return Math.round(total * 100) / 100;
}

function recalcForm() {
  let total = 0;
  let count = 0;
  document.querySelectorAll('#tbodyFormLines tr').forEach(tr => {
    const amt  = Number(tr.querySelector('.line-amount').value || 0);
    const rate = Number(tr.querySelector('.line-rate').value || 0);
    const idr  = amt > 0 && rate > 0 ? amt * rate : 0;
    tr.querySelector('.line-idr').textContent = fmt(idr);
    total += idr;
    if (amt > 0) count += 1;
  });
  total = Math.round(total * 100) / 100;

  const tf = document.getElementById('tfootFormLines');
  tf.innerHTML = `<tr>
      <td colspan="6" style="text-align:right;font-weight:600;">Total (Rp)</td>
      <td class="num" style="font-weight:700;">${fmt(total)}</td>
      <td></td>
    </tr>
    <tr>
      <td colspan="8" style="font-size:12px;color:#6b7280;">${count} baris bernilai</td>
    </tr>`;

  // ---- ringkasan tarik dana / akun penampung (SQL-v11.74) ----
  const box = document.getElementById('holdSummary');
  if (!box) return;
  const h = formHolding();
  if (!h) {
    box.style.display = 'none';
    box.innerHTML = '';
    document.getElementById('fTransferAmount').disabled = true;
    return;
  }
  document.getElementById('fTransferAmount').disabled = false;

  const rate = h.rate > 0 ? h.rate : 0;
  const input = document.getElementById('fTransferAmount');
  const manual = input.dataset.manual === '1' && input.value.trim() !== '';
  const transferNative = manual
    ? Number(input.value || 0)
    : (rate > 0 ? Math.round((total / rate) * 100) / 100 : 0);
  if (!manual && rate > 0) input.value = numInput(transferNative);

  const transferIdr = Math.round(transferNative * rate * 100) / 100;
  const remaining = Math.round((transferIdr - total) * 100) / 100;
  const warn = remaining < -0.004;

  box.style.display = '';
  box.innerHTML = `
    <div style="font-weight:600;margin-bottom:2px;">Alur dana (2 tahap)</div>
    <div>1. Tarik dari <b>${esc(document.getElementById('fSourceAccount').value || '—')}</b>
      ke penampung <b>${esc(h.code)}</b>:
      <b>${fmt(transferNative)} ${esc(h.cur)}</b> = <b>Rp ${fmt(transferIdr)}</b></div>
    <div>2. Distribusi ke ${count} akun rincian: <b>Rp ${fmt(total)}</b></div>
    <div style="margin-top:2px;">Sisa dana di penampung:
      <b style="color:${warn ? '#991b1b' : '#065f46'};">Rp ${fmt(remaining)}</b>
      ${warn ? '<span style="color:#991b1b;"> — distribusi melebihi dana yang ditarik</span>' : ''}</div>`;
}

function collectLines() {
  const lines = [];
  const rows = Array.from(document.querySelectorAll('#tbodyFormLines tr'));
  for (let i = 0; i < rows.length; i++) {
    const tr = rows[i];
    const accountCode = tr.querySelector('.line-account').value;
    const amount = Number(tr.querySelector('.line-amount').value || 0);
    const cur = tr.querySelector('.line-cur').value || 'IDR';
    const rate = cur === 'IDR' ? 1 : Number(tr.querySelector('.line-rate').value || 0);

    if (!accountCode && amount <= 0) continue;  // baris kosong diabaikan
    if (!accountCode) throw new Error(`Baris ${i + 1}: akun belum dipilih`);
    if (!(amount > 0)) throw new Error(`Baris ${i + 1}: jumlah harus lebih besar dari 0`);
    if (!(rate > 0)) throw new Error(`Baris ${i + 1}: kurs ${cur} harus lebih besar dari 0`);

    lines.push({
      account_code: accountCode,
      description: tr.querySelector('.line-desc').value.trim() || null,
      currency_code: cur,
      exchange_rate: rate,
      amount
    });
  }
  return lines;
}

function resetFormHeader() {
  document.getElementById('fPrDate').value = todayISO();
  document.getElementById('fNeededDate').value = '';
  document.getElementById('fSourceAccount').value = '';
  document.getElementById('fSourceCurrency').value = 'IDR';
  const rate = document.getElementById('fSourceRate');
  rate.value = '1';
  rate.disabled = true;
  document.getElementById('fPayee').value = '';
  document.getElementById('fCategory').value = '';
  document.getElementById('fNotes').value = '';
  document.getElementById('fSourceBalance').textContent = '';
  // akun penampung (SQL-v11.74)
  document.getElementById('fHoldingAccount').value = '';
  document.getElementById('fHoldingCurrency').value = 'IDR';
  const hrate = document.getElementById('fHoldingRate');
  hrate.value = '1';
  hrate.disabled = true;
  const trIn = document.getElementById('fTransferAmount');
  trIn.value = '';
  trIn.dataset.manual = '';
  trIn.disabled = true;
  document.getElementById('fHoldingBalance').innerHTML =
    'Opsional. Kosongkan bila dana langsung dibayarkan ke penerima.';
  document.getElementById('holdSummary').style.display = 'none';
  document.getElementById('holdSummary').innerHTML = '';
  document.getElementById('tbodyFormLines').innerHTML = '';
  document.getElementById('tfootFormLines').innerHTML = '';
}

async function openForm(id = null) {
  if (!state.perms.create) {
    toast('Anda tidak punya izin membuat payment request.', true);
    return;
  }
  state.formId = id ? Number(id) : null;

  // Kalau master data gagal dimuat saat init, coba sekali lagi sebelum form dibuka.
  if (!state.sources.length || !state.accounts.length || !state.currencies.length) {
    await loadMaster();
  }
  if (!state.sources.length) {
    toast('Daftar akun kas/bank belum termuat — cek koneksi lalu "Muat ulang".', true);
    return;
  }

  resetFormHeader();
  document.getElementById('formTitle').textContent = id
    ? 'Ubah Payment Request (draft)'
    : 'Payment Request Baru';
  document.getElementById('formCard').style.display = '';
  // SQL-v11.76 — pastikan form pembayaran hutang tidak tertinggal terbuka
  const vc = document.getElementById('vendorCard');
  if (vc) vc.style.display = 'none';

  if (id) {
    try {
      const res = await getPaymentRequest(id);
      const h = res.header;
      if (h.status !== 'draft') {
        toast('Hanya payment request berstatus draft yang bisa diubah.', true);
        document.getElementById('formCard').style.display = 'none';
        state.formId = null;
        return;
      }
      document.getElementById('fPrDate').value = String(h.pr_date || '').slice(0, 10);
      document.getElementById('fNeededDate').value =
        h.needed_date ? String(h.needed_date).slice(0, 10) : '';
      document.getElementById('fSourceAccount').value = h.source_account_code || '';
      const srcCur = String(h.source_currency || 'IDR').trim();
      document.getElementById('fSourceCurrency').value = srcCur;
      const rate = document.getElementById('fSourceRate');
      rate.value = numInput(h.source_rate ?? 1);
      rate.disabled = srcCur === 'IDR';
      document.getElementById('fPayee').value = h.payee || '';
      document.getElementById('fCategory').value = h.category || '';
      document.getElementById('fNotes').value = h.notes || '';
      updateSourceHint();
      // akun penampung (SQL-v11.74) — diisi bila PR memang memakai penampung
      const holdCode = String(h.holding_account_code || '').trim();
      document.getElementById('fHoldingAccount').value = holdCode;
      const holdCur = String(h.holding_currency || 'IDR').trim().toUpperCase() || 'IDR';
      document.getElementById('fHoldingCurrency').value = holdCur;
      const hrate = document.getElementById('fHoldingRate');
      hrate.value = numInput(h.holding_rate ?? 1);
      hrate.disabled = holdCur === 'IDR' || !holdCode;
      const trIn = document.getElementById('fTransferAmount');
      trIn.value = Number(h.transfer_amount || 0) > 0 ? numInput(h.transfer_amount) : '';
      trIn.dataset.manual = trIn.value ? '1' : '';
      trIn.disabled = !holdCode;
      updateHoldingHint();
      (res.lines || []).forEach(l => addLineRow(l));
    } catch (e) {
      toast(errMsg(e), true);
      document.getElementById('formCard').style.display = 'none';
      state.formId = null;
      return;
    }
  }

  if (!document.querySelectorAll('#tbodyFormLines tr').length) addLineRow();
  recalcForm();
  document.getElementById('formCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function onSave(ev) {
  ev.preventDefault();
  if (state.saving) return;

  const btnSave = document.getElementById('btnSave');
  const prDate = document.getElementById('fPrDate').value;
  if (!prDate) { toast('Tanggal PR wajib diisi.', true); return; }

  const sourceCode = document.getElementById('fSourceAccount').value;
  if (!sourceCode) { toast('Akun sumber dana (kas/bank) wajib dipilih.', true); return; }

  let lines;
  try {
    lines = collectLines();
  } catch (e) {
    toast(errMsg(e), true);
    return;
  }
  if (!lines.length) { toast('Minimal satu baris rincian bernilai.', true); return; }
  if (lines.some(l => l.account_code === sourceCode)) {
    toast('Akun baris rincian tidak boleh sama dengan akun sumber dana.', true);
    return;
  }

  const srcCur = document.getElementById('fSourceCurrency').value || 'IDR';
  const srcRate = srcCur === 'IDR'
    ? 1
    : Number(document.getElementById('fSourceRate').value || 0);
  if (!(srcRate > 0)) { toast('Kurs sumber dana harus lebih besar dari 0.', true); return; }

  // ---- akun penampung (SQL-v11.74) ----
  const hold = formHolding();
  let transferNative = null;
  if (hold) {
    const trRaw = document.getElementById('fTransferAmount').value.trim();
    transferNative = trRaw === '' ? null : Number(trRaw);

    if (hold.code === sourceCode) {
      toast('Akun penampung tidak boleh sama dengan bank sumber dana.', true);
      return;
    }
    if (!(hold.rate > 0)) {
      toast('Kurs penampung harus lebih besar dari 0.', true);
      return;
    }
    if (hold.cur !== 'IDR' && !(hold.rate > 1)) {
      toast(`Kurs penampung ${hold.cur} wajib diisi (lebih dari 1).`, true);
      return;
    }
    if (transferNative !== null && !(transferNative > 0)) {
      toast('Jumlah tarik dana harus lebih besar dari 0, atau kosongkan agar otomatis.', true);
      return;
    }
    if (lines.some(l => l.account_code === hold.code)) {
      toast('Akun penampung tidak boleh dipakai sebagai akun distribusi.', true);
      return;
    }
    if (transferNative !== null) {
      const totalDist = linesTotalIdr();
      const transferIdr = Math.round(transferNative * hold.rate * 100) / 100;
      if (transferIdr + 0.004 < totalDist) {
        const lanjut = confirm(
          `Distribusi Rp ${fmt(totalDist)} melebihi dana yang ditarik (Rp ${fmt(transferIdr)}).\n` +
          `Sisa penampung menjadi minus Rp ${fmt(totalDist - transferIdr)}.\n\n` +
          `Lanjutkan? (hanya bila saldo penampung masih mencukupi)`);
        if (!lanjut) return;
      }
    }
  }

  const payload = {
    pr_date: prDate,
    needed_date: document.getElementById('fNeededDate').value || null,
    source_account_code: sourceCode,
    source_currency: srcCur,
    source_rate: srcRate,
    holding_account_code: hold ? hold.code : null,
    holding_currency: hold ? hold.cur : 'IDR',
    holding_rate: hold ? hold.rate : 1,
    transfer_amount: hold ? transferNative : null,
    payee: document.getElementById('fPayee').value.trim() || null,
    category: document.getElementById('fCategory').value.trim() || null,
    notes: document.getElementById('fNotes').value.trim() || null,
    lines
  };

  state.saving = true;
  btnSave.disabled = true;
  try {
    const res = state.formId
      ? await savePaymentRequest(state.formId, payload)
      : await createPaymentRequest(payload);
    const newId = Number(res && res.request_id);
    toast(`Draft ${res.pr_no} tersimpan (Rp ${fmt(res.total_amount)}).`);
    document.getElementById('formCard').style.display = 'none';
    state.formId = null;
    await loadList(true);
    if (newId) await openDetail(newId);
  } catch (e) {
    toast(errMsg(e), true);
  } finally {
    state.saving = false;
    btnSave.disabled = false;
  }
}

// ---------------- form pembayaran hutang vendor (SQL-v11.76) ----------------
async function ensureInvoices(force = false) {
  if (state.invoicesLoaded && !force) return;
  try {
    state.invoices = await listPayableInvoices();
    state.invoicesLoaded = true;
  } catch (e) {
    state.invoices = [];
    throw e;
  }
}

function vendorInvoicesFiltered() {
  const termEl = document.getElementById('vInvoiceSearch');
  const term = (termEl ? termEl.value : '').trim().toLowerCase();
  const list = state.invoices || [];
  if (!term) return list;
  return list.filter(i =>
    String(i.invoice_no || '').toLowerCase().includes(term) ||
    String(i.partner_name || '').toLowerCase().includes(term));
}

function vendorInvoice() {
  const sel = document.getElementById('vInvoice');
  const no = sel ? sel.value : '';
  if (!no) return null;
  return (state.invoices || []).find(i => String(i.invoice_no) === String(no)) || null;
}

function fillInvoiceOptions(selected) {
  const sel = document.getElementById('vInvoice');
  const hint = document.getElementById('vInvoiceHint');
  if (!sel) return;
  const list = vendorInvoicesFiltered();
  const keep = selected !== null && selected !== undefined && selected !== ''
    ? String(selected)
    : String(sel.value || '');
  sel.innerHTML = '<option value="">— pilih invoice hutang —</option>' + list.map(i =>
    `<option value="${esc(i.invoice_no)}">${esc(i.invoice_no)} — ${esc(i.partner_name || '')}`
    + ` (${esc(i.currency)} · sisa ${fmt(i.sisa)})</option>`
  ).join('');
  if (keep && list.some(i => String(i.invoice_no) === keep)) sel.value = keep;
  if (hint) {
    hint.innerHTML = list.length
      ? `${list.length} invoice belum lunas${list.length === (state.invoices || []).length ? '' : ' (hasil pencarian)'}.`
      : 'Tidak ada invoice belum lunas yang cocok.';
  }
}

function updateVendorSourceHint() {
  const code = document.getElementById('vSourceAccount').value;
  const box = document.getElementById('vSourceBalance');
  if (!box) return;
  if (!code) { box.textContent = ''; return; }
  const a = state.sources.find(x => x.code === code);
  if (!a) { box.textContent = ''; return; }
  box.innerHTML = `Saldo buku: <b>Rp ${esc(fmt(a.balance))}</b>`
    + (a.balance < 0 ? ' <span style="color:#991b1b;">(minus)</span>' : '');
}

// Ringkasan invoice terpilih + pratinjau 3 sisi (Dr hutang, selisih kurs, Cr bank).
function recalcVendor() {
  const infoBox = document.getElementById('vInvoiceInfo');
  const sumBox  = document.getElementById('vSummary');
  const rateWrap = document.getElementById('vRateWrap');
  if (!infoBox || !sumBox || !rateWrap) return;

  const inv = vendorInvoice();
  if (!inv) {
    infoBox.style.display = 'none';
    infoBox.innerHTML = '';
    sumBox.style.display = 'none';
    sumBox.innerHTML = '';
    rateWrap.style.display = 'none';
    document.getElementById('vAmountCur').textContent = '—';
    return;
  }

  const cur      = String(inv.currency || 'IDR').toUpperCase();
  const isUsd    = cur === 'USD';
  const bookRate = Number(inv.exchange_rate || 1) || 1;
  const amountEl = document.getElementById('vAmount');
  if (!amountEl.value && amountEl.dataset.touched !== '1' && Number(inv.sisa) > 0) {
    amountEl.value = numInput(inv.sisa);
  }

  const amount  = Number(amountEl.value || 0);
  const rateIn  = Number(document.getElementById('vRateBuy').value || 0);
  const buyRate = isUsd ? rateIn : 1;
  const total   = Math.round((Number(inv.sisa) + Number(inv.paid_amount || 0)) * 100) / 100;
  const idrBook = Math.round(amount * bookRate * 100) / 100;
  const idrBuy  = Math.round(amount * (isUsd ? buyRate : 1) * 100) / 100;
  const selisih = Math.round((idrBuy - idrBook) * 100) / 100;

  rateWrap.style.display = isUsd ? '' : 'none';
  document.getElementById('vAmountCur').textContent = cur;

  infoBox.style.display = '';
  infoBox.innerHTML = `
    <div><b>${esc(inv.invoice_no)}</b> · ${esc(inv.partner_name || '—')} · ${esc(cur)}
      · status ${esc(inv.status || '—')}</div>
    <div>Jatuh tempo <b>${inv.due_date ? fmtDate(inv.due_date) : '—'}</b>
      · total invoice ${fmt(total)} ${esc(cur)}
      · sudah dibayar ${fmt(inv.paid_amount)} ${esc(cur)}
      · <b>sisa hutang ${fmt(inv.sisa)} ${esc(cur)}</b></div>
    <div>Kurs buku invoice ${fmt(bookRate)}${isUsd
      ? ` &middot; kurs beli ${buyRate > 0 ? fmt(buyRate) : '<span style="color:#991b1b;">(isi)</span>'}`
      : ''}</div>`;

  sumBox.style.display = '';
  const acctCode = isUsd ? '2-1101' : '2-1100';
  const acctName = isUsd ? 'Hutang Dagang USD' : 'Hutang Dagang';
  const over = amount > Number(inv.sisa) + 0.01;
  sumBox.innerHTML = `
    <div style="font-weight:600;margin-bottom:2px;">Pratinjau jurnal saat dieksekusi</div>
    <div>Dr <b>${acctCode} ${acctName}</b> — pelunasan ${esc(inv.invoice_no)}:
      <b>${fmt(amount)} ${esc(cur)}</b> = Rp ${fmt(idrBook)}</div>
    ${isUsd && selisih !== 0
      ? `<div>${selisih > 0 ? 'Dr' : 'Cr'} <b>5-9100 Beban Selisih Kurs</b> Rp ${fmt(Math.abs(selisih))}
           <span style="color:#6b7280;">(${selisih > 0 ? 'rugi' : 'laba'} kurs: kurs beli ${fmt(buyRate)} vs buku ${fmt(bookRate)})</span></div>`
      : ''}
    <div>Cr <b>${esc(document.getElementById('vSourceAccount').value || 'bank sumber')}</b>:
      <b>${fmt(amount)} ${esc(cur)}</b> = Rp ${fmt(idrBuy)}</div>
    ${over ? '<div style="color:#991b1b;">Jumlah melebihi sisa hutang — server akan menolak.</div>' : ''}
    ${isUsd && !(buyRate > 0) ? '<div style="color:#991b1b;">Kurs beli wajib diisi untuk invoice USD.</div>' : ''}
    ${amount <= 0 ? '<div style="color:#991b1b;">Jumlah bayar belum diisi.</div>' : ''}`;
}

// Buka form pengajuan pembayaran hutang (baru atau ubah draft).
async function openVendorForm(id = null) {
  if (!state.perms.create) {
    toast('Anda tidak punya izin membuat payment request.', true);
    return;
  }
  state.formId = id ? Number(id) : null;

  if (!state.sources.length || !state.currencies.length) await loadMaster();
  if (!state.sources.length) {
    toast('Daftar akun kas/bank belum termuat — cek koneksi lalu "Muat ulang".', true);
    return;
  }

  try {
    await ensureInvoices(true);
  } catch (e) {
    toast('Gagal memuat invoice hutang: ' + errMsg(e), true);
    return;
  }

  // reset form
  document.getElementById('vPrDate').value = todayISO();
  document.getElementById('vNeededDate').value = '';
  document.getElementById('vSourceAccount').value = '';
  document.getElementById('vSourceBalance').textContent = '';
  document.getElementById('vInvoiceSearch').value = '';
  document.getElementById('vAmount').value = '';
  document.getElementById('vAmount').dataset.touched = '';
  document.getElementById('vRateBuy').value = '';
  document.getElementById('vNotes').value = '';
  document.getElementById('vInvoiceInfo').style.display = 'none';
  document.getElementById('vSummary').style.display = 'none';
  document.getElementById('vRateWrap').style.display = 'none';
  document.getElementById('vAmountCur').textContent = '—';
  document.getElementById('vFormTitle').textContent = id
    ? 'Ubah Pengajuan Pembayaran Hutang (draft)'
    : 'Ajukan Pembayaran Hutang Vendor';
  document.getElementById('formCard').style.display = 'none';
  document.getElementById('vendorCard').style.display = '';

  if (id) {
    try {
      const res = await getPaymentRequest(id);
      const h = res.header || {};
      if (h.status !== 'draft') {
        toast('Hanya pengajuan pembayaran hutang berstatus draft yang bisa diubah.', true);
        document.getElementById('vendorCard').style.display = 'none';
        state.formId = null;
        return;
      }
      document.getElementById('vPrDate').value = String(h.pr_date || '').slice(0, 10);
      document.getElementById('vNeededDate').value =
        h.needed_date ? String(h.needed_date).slice(0, 10) : '';
      document.getElementById('vSourceAccount').value = h.source_account_code || '';
      document.getElementById('vNotes').value = h.notes || '';

      const info = await getVendorRequestInfo([id]);
      const v = info[0] || null;
      if (v && v.pr_type === 'vendor_payment' && v.invoice_no) {
        // Invoice bisa sudah tidak ada di cache (mis. statusnya berubah) —
        // tambahkan supaya tetap tampil dan bisa disimpan ulang.
        if (!state.invoices.some(i => String(i.invoice_no) === String(v.invoice_no))) {
          state.invoices.unshift({
            id: v.invoice_id,
            invoice_no: v.invoice_no,
            currency: String(h.source_currency || 'IDR').trim().toUpperCase() || 'IDR',
            exchange_rate: Number(v.invoice_rate_book || 1) || 1,
            sisa: Number(v.invoice_amount || 0),
            paid_amount: 0,
            partner_name: h.payee || '',
            due_date: h.needed_date || null,
            status: 'draft'
          });
        }
        fillInvoiceOptions(v.invoice_no);
        document.getElementById('vAmount').value = numInput(v.invoice_amount);
        document.getElementById('vAmount').dataset.touched = '1';
        document.getElementById('vRateBuy').value =
          Number(v.invoice_rate_buy || 0) > 1 ? numInput(v.invoice_rate_buy) : '';
      }
      updateVendorSourceHint();
    } catch (e) {
      toast(errMsg(e), true);
      document.getElementById('vendorCard').style.display = 'none';
      state.formId = null;
      return;
    }
  } else {
    fillInvoiceOptions('');
  }

  recalcVendor();
  document.getElementById('vendorCard').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

// Simpan (dan opsional submit) pengajuan pembayaran hutang.
async function onVendorSave(ev, submitAfter = false) {
  if (ev && ev.preventDefault) ev.preventDefault();
  if (state.saving) return;

  const btn = document.getElementById(submitAfter ? 'vSaveSubmitBtn' : 'vSaveBtn');
  const prDate = document.getElementById('vPrDate').value;
  if (!prDate) { toast('Tanggal PR wajib diisi.', true); return; }

  const sourceCode = document.getElementById('vSourceAccount').value;
  if (!sourceCode) { toast('Bank sumber dana wajib dipilih.', true); return; }

  const inv = vendorInvoice();
  if (!inv) { toast('Pilih invoice hutang yang akan dibayar.', true); return; }

  const amount = Number(document.getElementById('vAmount').value || 0);
  if (!(amount > 0)) { toast('Jumlah bayar harus lebih besar dari 0.', true); return; }
  if (amount > Number(inv.sisa) + 0.01) {
    toast(`Jumlah melebihi sisa hutang invoice (${inv.currency} ${fmt(inv.sisa)}).`, true);
    return;
  }

  const isUsd = String(inv.currency).toUpperCase() === 'USD';
  const rateBuy = isUsd ? Number(document.getElementById('vRateBuy').value || 0) : 1;
  if (isUsd && !(rateBuy > 0)) {
    toast('Kurs beli (rupiah per USD) wajib diisi untuk invoice USD.', true);
    return;
  }

  const payload = {
    pr_date: prDate,
    needed_date: document.getElementById('vNeededDate').value || null,
    source_account_code: sourceCode,
    invoice_no: inv.invoice_no,
    amount,
    exchange_rate_buy: isUsd ? rateBuy : 1,
    notes: document.getElementById('vNotes').value.trim() || null
  };

  state.saving = true;
  btn.disabled = true;
  try {
    const res = state.formId
      ? await saveVendorPaymentRequest(state.formId, payload)
      : await createVendorPaymentRequest(payload);
    const newId = Number(res && res.request_id);
    toast(`${res.pr_no || 'PR'} tersimpan — invoice ${res.invoice_no || inv.invoice_no} `
      + `(${inv.currency} ${fmt(amount)}).`);

    if (submitAfter && newId) {
      await submitPaymentRequest(newId);
      toast(`${res.pr_no} disubmit untuk persetujuan.`);
    }

    document.getElementById('vendorCard').style.display = 'none';
    state.formId = null;
    state.invoicesLoaded = false;   // sisa hutang bisa berubah setelah eksekusi
    state.vendorMap.clear();
    await loadList(true);
    if (newId) await openDetail(newId);
  } catch (e) {
    toast(errMsg(e), true);
  } finally {
    state.saving = false;
    btn.disabled = false;
  }
}

async function openDetail(id) {
  try {
    // SQL-v11.76 — PR pembayaran hutang: ambil juga kolom invoice/vendor.
    const [res, vinfo] = await Promise.all([
      getPaymentRequest(id),
      getVendorRequestInfo([id]).catch((e) => {
        console.warn('[payment-request-page] vendor info:', errMsg(e));
        return [];
      })
    ]);
    const v = (vinfo || [])[0] || null;
    state.vendorInfo = v && v.pr_type === 'vendor_payment' ? v : null;

    state.currentId = Number(id);
    state.detail = res;
    state.preview = null;
    document.getElementById('previewCard').style.display = 'none';
    renderDetail();
    renderList();
    document.getElementById('detailCard').style.display = '';
    document.getElementById('detailCard').scrollIntoView({ behavior: 'smooth', block: 'start' });

  } catch (e) {
    toast(errMsg(e), true);
  }
}

function renderDetail() {
  const res = state.detail;
  if (!res) return;
  const h = res.header || {};
  const sum = res.summary || {};

  const src = h.source_account_id
    ? `${esc(h.source_account_code || '')} — ${esc(h.source_account_name || '')}`
    : '<span style="color:#991b1b;">(belum dipilih)</span>';
  const srcNative = Number(h.source_rate || 1) > 1
    ? `<div style="font-size:12px;color:#6b7280;">Valas ${esc(String(h.source_currency || '').trim())} @ ${fmt(h.source_rate)}</div>`
    : '';

  // ---- akun penampung (SQL-v11.74) ----
  const holdCur = String(h.holding_currency || 'IDR').trim().toUpperCase() || 'IDR';
  const holdHtml = h.holding_account_id
    ? `<div style="font-size:13px;margin-top:2px;">Penampung: <b>${esc(h.holding_account_code || '')} — ${esc(h.holding_account_name || '')}</b></div>
        <div style="font-size:12px;color:#6b7280;">
          Saldo buku penampung: Rp ${fmt(h.holding_balance)}${holdCur !== 'IDR' ? ` &middot; valas ${esc(holdCur)} @ ${fmt(h.holding_rate)}` : ''}
        </div>
        <div style="font-size:12px;color:#6b7280;">
          Tarik dana <b>${fmt(h.transfer_amount)} ${esc(holdCur)}</b> = Rp ${fmt(h.transfer_amount_idr)}
          &middot; distribusi Rp ${fmt(sum.total_amount ?? h.total_amount)}
          &middot; sisa di penampung <b>Rp ${fmt(h.remaining_idr)}</b>
        </div>`
    : '';

  // ---- pembayaran hutang vendor (SQL-v11.76) ----
  const v = state.vendorInfo;
  const vCur = String(h.source_currency || 'IDR').trim().toUpperCase() || 'IDR';
  const vendorHtml = v
    ? `<div style="margin-top:8px;padding:10px 12px;border:1px solid #fde68a;background:#fffbeb;border-radius:8px;font-size:13px;line-height:1.75;">
        <div style="font-weight:600;">Pembayaran hutang vendor</div>
        <div>Invoice <b>${esc(v.invoice_no || '—')}</b> &middot; vendor <b>${esc(h.payee || '—')}</b></div>
        <div>Jumlah bayar <b>${fmt(v.invoice_amount)} ${esc(vCur)}</b>
          ${Number(v.invoice_rate_buy || 1) > 1 ? `@ kurs beli ${fmt(v.invoice_rate_buy)}` : ''}
          = <b>Rp ${fmt(v.invoice_amount_idr)}</b>
          ${Number(v.invoice_rate_book || 1) > 0
            ? `<span style="color:#6b7280;">(kurs buku invoice ${fmt(v.invoice_rate_book)})</span>` : ''}</div>
        ${v.vendor_payment_no
          ? `<div>Pembayaran hutang: <b>${esc(v.vendor_payment_no)}</b> — sisa hutang invoice
               sudah dikurangi saat eksekusi.</div>`
          : '<div style="color:#6b7280;">Sisa hutang invoice baru berkurang setelah PR dieksekusi.</div>'}
      </div>`
    : '';

  document.getElementById('detailHeader').innerHTML = `
    <div style="display:flex;justify-content:space-between;gap:16px;flex-wrap:wrap;">
      <div style="min-width:260px;">
        <div style="font-size:18px;font-weight:700;display:flex;align-items:center;gap:8px;">
          ${esc(h.pr_no || '—')} ${statusBadge(h.status)}
        </div>
        <div style="font-size:13px;color:#475467;margin-top:4px;">
          Tanggal PR <b>${fmtDate(h.pr_date)}</b>
          &middot; Dibutuhkan ${h.needed_date ? '<b>' + fmtDate(h.needed_date) + '</b>' : '—'}
          &middot; Kategori ${esc(h.category || '—')}
        </div>
        <div style="font-size:13px;margin-top:4px;">Dibayarkan kepada: <b>${esc(h.payee || '—')}</b></div>
        <div style="font-size:13px;">Sumber dana: <b>${src}</b></div>
        <div style="font-size:12px;color:#6b7280;margin-top:2px;">
          Saldo buku akun sumber: Rp ${fmt(h.source_balance)}
        </div>
        ${srcNative}
        ${holdHtml}
        ${vendorHtml}
        <div style="font-size:12px;color:#6b7280;margin-top:6px;">
          Dibuat ${esc(h.created_by_name || '—')} &middot; ${fmtDateTime(h.created_at)}<br>
          Submit ${esc(h.submitted_by_name || '—')} &middot; ${fmtDateTime(h.submitted_at)}<br>
          Approve ${esc(h.approved_by_name || '—')} &middot; ${fmtDateTime(h.approved_at)}<br>
          Eksekusi ${esc(h.executed_by_name || '—')} &middot; ${fmtDateTime(h.executed_at)}
        </div>
      </div>
      <div style="text-align:right;min-width:200px;">
        <div style="font-size:12px;color:#6b7280;">Total (Rp)</div>
        <div style="font-size:22px;font-weight:700;">Rp ${fmt(sum.total_amount ?? h.total_amount)}</div>
        <div style="font-size:12px;color:#6b7280;">${fmt(sum.line_count ?? h.line_count)} baris rincian</div>
        <div style="font-size:12px;margin-top:6px;">
          Jurnal: <b>${h.journal_no ? esc(h.journal_no) : '—'}</b>
          ${h.reversal_journal_id ? '<br><span style="color:#991b1b;">sudah di-reversal</span>' : ''}
        </div>
      </div>
    </div>
    ${h.notes ? `<div style="font-size:13px;margin-top:10px;padding:8px 10px;background:#f9fafb;border-radius:6px;">
        <b>Keterangan:</b> ${esc(h.notes)}</div>` : ''}
    ${h.review_note ? `<div style="font-size:13px;margin-top:8px;padding:8px 10px;background:#fef3c7;border-radius:6px;">
        <b>Catatan review:</b> ${esc(h.review_note)}</div>` : ''}
    ${h.cancel_reason ? `<div style="font-size:13px;margin-top:8px;padding:8px 10px;background:#fee2e2;border-radius:6px;">
        <b>Alasan batal:</b> ${esc(h.cancel_reason)}</div>` : ''}`;

  const lines = res.lines || [];
  const tb = document.getElementById('tbodyLines');
  tb.innerHTML = lines.length
    ? lines.map(l => `<tr>
        <td>${l.line_no}</td>
        <td>${esc(l.account_code)} — ${esc(l.account_name)}</td>
        <td>${esc(l.description || '—')}</td>
        <td>${esc(l.partner_name || '—')}</td>
        <td>${esc(l.currency_code || 'IDR')}</td>
        <td class="num">${fmt(l.exchange_rate)}</td>
        <td class="num">${fmt(l.amount)}</td>
        <td class="num">${fmt(l.amount_idr)}</td>
      </tr>`).join('')
    : '<tr><td colspan="8" style="text-align:center;color:#6b7280;padding:12px;">Belum ada rincian.</td></tr>';

  document.getElementById('tfootLines').innerHTML = `<tr>
      <td colspan="7" style="text-align:right;font-weight:600;">Total (Rp)</td>
      <td class="num" style="font-weight:700;">${fmt(sum.total_amount ?? h.total_amount)}</td>
    </tr>`;

  const note = [];
  if (state.vendorInfo) {
    note.push('PR pembayaran hutang: eksekusi membuat pembayaran PAY-YYYYMM-NNNN dan '
      + 'mengurangi sisa hutang invoice; unpost mengembalikan sisa hutang tersebut.');
  }
  if (h.period_locked) note.push('Periode ' + String(h.pr_date || '').slice(0, 7) + ' sudah dikunci — eksekusi diblokir.');
  if (h.status === 'executed') note.push('Jurnal sudah diposting. Untuk membatalkan, gunakan Unpost (membuat jurnal reversal).');
  if (h.status === 'approved') note.push('Sudah disetujui. Klik Pratinjau Jurnal untuk melihat baris debit/kredit sebelum posting.');
  if (h.status === 'draft') note.push('Masih draft. Klik Ubah untuk melengkapi rincian, lalu Submit.');
  if (h.status === 'cancelled') note.push('Payment request dibatalkan dan tidak bisa diaktifkan kembali.');
  if (h.status === 'submitted' && isOwnPR(h)) {
    note.push('PR ini Anda buat sendiri — menunggu persetujuan user lain (maker-checker: pembuat tidak boleh menyetujui PR sendiri).');
  }
  if (state.isSuperadmin && h.journal_id) {
    note.push('Superadmin: tombol Hapus (paksa) akan menghapus PR ini BESERTA jurnal ' +
      (h.journal_no || '') + (h.reversal_journal_id ? ' dan jurnal reversal-nya' : '') +
      ' dari buku besar — hanya untuk membersihkan data uji.');
  }
  document.getElementById('detailNote').textContent = note.join(' ');

  renderActions();
}

// ---------------- ekspor CSV detail PR ----------------
// Struktur: blok identitas (label,nilai) -> baris kosong -> tabel rincian ->
// baris TOTAL. Angka dikirim mentah agar bisa dijumlahkan di Excel.
function exportDetailCSV() {
  const res = state.detail;
  const h = res && res.header;
  if (!h) { toast('Buka detail payment request dulu.', true); return; }

  const lines = res.lines || [];
  const sum = res.summary || {};
  const total = Number(sum.total_amount ?? h.total_amount ?? 0);
  const srcCur = String(h.source_currency || 'IDR').trim().toUpperCase();
  // "Nama — waktu" hanya bila waktunya ada.
  const who = (name, ts) => [name || '', ts ? fmtDateTime(ts) : ''].filter(Boolean).join(' — ');

  const rows = [];
  rows.push(['PAYMENT REQUEST', h.pr_no || '']);
  rows.push(['Status', String(h.status || '').toUpperCase()]);
  rows.push(['Tanggal PR', fmtDate(h.pr_date)]);
  rows.push(['Dibutuhkan tanggal', fmtDate(h.needed_date)]);
  rows.push(['Kategori', h.category || '']);
  rows.push(['Dibayarkan kepada', h.payee || '']);
  rows.push(['Sumber dana', `${h.source_account_code || ''} ${h.source_account_name || ''}`.trim()]);
  rows.push(['Mata uang sumber', srcCur]);
  if (srcCur !== 'IDR') rows.push(['Kurs sumber', Number(h.source_rate || 1)]);
  // pembayaran hutang vendor (SQL-v11.76)
  const vv = state.vendorInfo;
  if (vv) {
    rows.push(['Tipe', 'Pembayaran Hutang Vendor']);
    rows.push(['Invoice hutang', vv.invoice_no || '']);
    rows.push([`Jumlah bayar (${srcCur})`, Number(vv.invoice_amount || 0)]);
    if (Number(vv.invoice_rate_buy || 1) > 1) rows.push(['Kurs beli', Number(vv.invoice_rate_buy)]);
    rows.push(['Kurs buku invoice', Number(vv.invoice_rate_book || 1)]);
    rows.push(['Nilai rupiah keluar', Number(vv.invoice_amount_idr || 0)]);
    if (vv.vendor_payment_no) rows.push(['Pembayaran hutang (PAY)', vv.vendor_payment_no]);
  }
  rows.push(['Saldo buku sumber', Number(h.source_balance ?? sum.source_balance ?? 0)]);
  // akun penampung (SQL-v11.74)
  const holdCurCsv = String(h.holding_currency || 'IDR').trim().toUpperCase() || 'IDR';
  if (h.holding_account_id) {
    rows.push(['Akun penampung', `${h.holding_account_code || ''} ${h.holding_account_name || ''}`.trim()]);
    rows.push(['Mata uang penampung', holdCurCsv]);
    if (holdCurCsv !== 'IDR') rows.push(['Kurs penampung', Number(h.holding_rate || 1)]);
    rows.push(['Saldo buku penampung', Number(h.holding_balance ?? 0)]);
    rows.push(['Jumlah tarik dana', Number(h.transfer_amount ?? 0)]);
    rows.push(['Jumlah tarik dana (Rp)', Number(h.transfer_amount_idr ?? 0)]);
  }
  rows.push(['Total (Rp)', total]);
  if (h.holding_account_id) rows.push(['Sisa dana di penampung (Rp)', Number(h.remaining_idr ?? 0)]);
  rows.push(['Jumlah baris', Number(sum.line_count ?? h.line_count ?? lines.length)]);
  if (h.journal_no) rows.push(['Jurnal', h.journal_no]);
  if (h.reversal_journal_id) rows.push(['Jurnal reversal (id)', h.reversal_journal_id]);
  if (h.status === 'cancelled' && h.cancel_reason) rows.push(['Alasan pembatalan', h.cancel_reason]);
  if (h.notes) rows.push(['Catatan pemohon', h.notes]);
  if (h.review_note) rows.push(['Catatan persetujuan', h.review_note]);
  rows.push(['Dibuat oleh', who(h.created_by_name, h.created_at)]);
  rows.push(['Diajukan oleh', who(h.submitted_by_name, h.submitted_at)]);
  rows.push(['Disetujui oleh', who(h.approved_by_name, h.approved_at)]);
  rows.push(['Dieksekusi oleh', who(h.executed_by_name, h.executed_at)]);
  if (h.cancelled_at) rows.push(['Dibatalkan oleh', who(h.cancelled_by_name, h.cancelled_at)]);
  rows.push([]);
  rows.push(['No', 'Kode Akun', 'Nama Akun', 'Keterangan', 'Partner', 'Valas', 'Kurs', 'Jumlah', 'Jumlah (Rp)']);
  lines.forEach((l, i) => {
    rows.push([
      Number(l.line_no ?? (i + 1)),
      l.account_code || '',
      l.account_name || '',
      l.description || '',
      l.partner_name || '',
      String(l.currency_code || 'IDR').trim().toUpperCase(),
      Number(l.exchange_rate || 1),
      Number(l.amount || 0),
      Number(l.amount_idr || 0)
    ]);
  });
  rows.push(['', '', '', '', '', '', 'TOTAL', '', total]);

  const filename = `${(h.pr_no || 'payment-request').replace(/[^A-Za-z0-9_-]+/g, '-')}.csv`;
  downloadCSV(filename, rows);
  toast(`CSV ${filename} diunduh.`);
}

// Maker-checker: true bila PR ini dibuat oleh user yang sedang login.
function isOwnPR(h) {
  return !!state.userId && !!h && String(h.created_by || '') === String(state.userId);
}

function renderActions() {
  const res = state.detail;
  const h = res && res.header;
  const bar = document.getElementById('actionBar');
  if (!h) { bar.innerHTML = ''; return; }

  const btns = [];
  const add = (act, label, cls) =>
    btns.push(`<button type="button" class="btn ${cls}" data-act="${act}">${label}</button>`);

  if (h.status === 'draft' && state.perms.create) {
    add('edit', 'Ubah', 'btn-secondary');
    add('submit', 'Submit', 'btn-primary');
  }
  if (h.status === 'submitted' && state.perms.approve && !isOwnPR(h)) {
    add('approve', 'Setujui', 'btn-primary');
    add('reject', 'Tolak', 'btn-secondary');
  }
  if (['draft', 'submitted', 'approved'].includes(h.status) && state.perms.create) {
    add('cancel', 'Batalkan', 'btn-secondary');
  }
  if (h.status === 'approved' && state.perms.execute) {
    add('preview', state.vendorInfo ? 'Pratinjau & Posting' : 'Pratinjau Jurnal', 'btn-primary');
  }
  if (h.status === 'executed') {
    if (h.journal_id) add('view-journal', 'Lihat Jurnal', 'btn-secondary');
    if (state.perms.execute) add('unpost', 'Unpost (Reversal)', 'btn-secondary');
  }
  // Cetak (A4, halaman payment-request-print.html) & ekspor CSV detail —
  // tersedia untuk siapa pun yang boleh melihat detail PR ini.
  if (state.perms.view) {
    add('print', '🖨 Cetak', 'btn-secondary');
    add('csv', 'Export CSV', 'btn-secondary');
  }
  // Hapus: superadmin boleh semua status (SQL-v11.54.4 — jurnal ikut terhapus);
  // role lain tetap hanya draft/cancelled tanpa jurnal (aturan DB v11.54).
  // v11.76 — PR pembayaran hutang yang SUDAH dieksekusi tidak boleh dihapus:
  // gunakan Unpost agar alokasi pembayaran & sisa hutang invoice ikut kembali.
  const vendorExecuted = !!state.vendorInfo && h.status === 'executed';
  if (state.perms.create && !vendorExecuted) {
    if (state.isSuperadmin) {
      add('delete', h.journal_id ? 'Hapus (paksa)' : 'Hapus', 'btn-danger');
    } else if (h.status === 'draft' || h.status === 'cancelled') {
      add('delete', 'Hapus', 'btn-secondary');
    }
  }

  bar.innerHTML = btns.join('');
  bar.querySelectorAll('button[data-act]').forEach(b => {
    b.addEventListener('click', () => onAction(b.dataset.act));
  });
}

async function refreshDetail(id = state.currentId) {
  await loadList(true);
  if (id) {
    await openDetail(id);
  } else {
    state.currentId = null;
    state.detail = null;
    document.getElementById('detailCard').style.display = 'none';
    renderList();
  }
}

async function onAction(act) {
  const res = state.detail;
  const h = res && res.header;
  const id = state.currentId;
  if (!h || !id) return;

  try {
    if (act === 'edit') {
      // SQL-v11.76 — PR pembayaran hutang pakai form khusus
      if (state.vendorInfo) { await openVendorForm(id); return; }
      openForm(id);
      return;
    }

    if (act === 'print') {
      window.open(`./payment-request-print.html?id=${id}&v=11.169`, '_blank');
      return;
    }

    if (act === 'csv') {
      exportDetailCSV();
      return;
    }

    if (act === 'view-journal') {
      if (h.journal_id) window.open(`./journal.html?id=${h.journal_id}`, '_blank');
      else toast('Jurnal belum terbentuk.', true);
      return;
    }

    if (act === 'submit') {
      if (!confirm(`Submit ${h.pr_no} (Rp ${fmt(h.total_amount)}) untuk persetujuan?`)) return;
      await submitPaymentRequest(id);
      toast(`${h.pr_no} disubmit.`);
      await refreshDetail(id);
      return;
    }

    if (act === 'approve') {
      if (isOwnPR(h)) {
        toast('PR ini Anda buat sendiri — maker-checker: harus disetujui user lain.', true);
        return;
      }
      if (!confirm(`Setujui ${h.pr_no} (Rp ${fmt(h.total_amount)})?`)) return;
      await approvePaymentRequest(id);
      toast(`${h.pr_no} disetujui.`);
      await refreshDetail(id);
      return;
    }

    if (act === 'reject') {
      const reason = prompt(`Alasan menolak ${h.pr_no}:`);
      if (reason === null) return;
      if (!reason.trim()) { toast('Alasan penolakan wajib diisi.', true); return; }
      await rejectPaymentRequest(id, reason.trim());
      toast(`${h.pr_no} ditolak.`);
      await refreshDetail(id);
      return;
    }

    if (act === 'cancel') {
      const reason = prompt(`Alasan membatalkan ${h.pr_no} (opsional):`, '');
      if (reason === null) return;
      await cancelPaymentRequest(id, reason.trim() || null);
      toast(`${h.pr_no} dibatalkan.`);
      await refreshDetail(id);
      return;
    }

    if (act === 'unpost') {
      // SQL-v11.76 — PR pembayaran hutang: reversal lewat delete_purchase_payment
      // supaya sisa hutang invoice ikut kembali.
      if (state.vendorInfo) {
        if (!confirm(
          `Unpost ${h.pr_no}?\n\nPembayaran ${state.vendorInfo.vendor_payment_no || ''} untuk invoice ` +
          `${state.vendorInfo.invoice_no || ''} akan di-reversal dan sisa hutang invoice kembali.`
        )) return;
        const reasonV = prompt('Alasan unpost (opsional):', '');
        if (reasonV === null) return;
        const outV = await unpostVendorPaymentRequest(id, reasonV.trim() || null);
        toast(`Unpost selesai. Jurnal reversal: ${outV.reversal_journal_no || '(dibuat)'}.`);
        state.invoicesLoaded = false;
        state.vendorMap.clear();
        await refreshDetail(id);
        return;
      }
      if (!confirm(`Unpost ${h.pr_no}? Jurnal ${h.journal_no || ''} akan dibuat jurnal REVERSAL (tanggal hari ini) dan status menjadi cancelled.`)) return;
      const reason = prompt('Alasan unpost (opsional):', '');
      if (reason === null) return;
      const out = await unpostPaymentRequest(id, reason.trim() || null);
      toast(`Unpost selesai. Jurnal reversal: ${out.reversal_journal_no || '(dibuat)'}.`);
      await refreshDetail(id);
      return;
    }

    if (act === 'delete') {
      const adaJurnal = !!h.journal_id;
      if (adaJurnal) {
        // Jalur hapus paksa: hanya superadmin (ditegakkan juga di DB v11.54.4).
        if (!state.isSuperadmin) {
          toast('PR ini sudah punya jurnal. Hanya superadmin yang boleh menghapus paksa.', true);
          return;
        }
        if (!confirm(
          `HAPUS PAKSA ${h.pr_no}?\n\n` +
          `Jurnal ${h.journal_no || '(lihat detail)'}` +
          (h.reversal_journal_id ? ' dan jurnal reversal-nya' : '') +
          ` akan IKUT DIHAPUS dari buku besar.\n` +
          `Tindakan ini tidak bisa dibatalkan.`)) return;
        if (!confirm(`Konfirmasi terakhir: hapus ${h.pr_no} beserta jurnalnya?`)) return;
      } else {
        if (!confirm(`Hapus permanen ${h.pr_no}? Tindakan ini tidak bisa dibatalkan.`)) return;
      }
      const out = await deletePaymentRequest(id);
      const jmlJurnal = Number(out && out.journals_deleted) || 0;
      toast(`${h.pr_no} dihapus${jmlJurnal > 0 ? ` beserta ${jmlJurnal} jurnal` : ''}.`);
      state.currentId = null;
      state.detail = null;
      document.getElementById('previewCard').style.display = 'none';
      await refreshDetail(null);
      return;
    }

    if (act === 'preview') {
      if (state.vendorInfo) { showVendorPreview(); return; }
      const pv = await previewPaymentRequest(id);
      state.preview = pv;
      setPreviewIntro(false);
      renderPreview();
      return;
    }
  } catch (e) {
    toast(errMsg(e), true);
  }
}

// ---------------- pratinjau (dry run) + eksekusi ----------------
// Teks pengantar kartu pratinjau — dibedakan PR biasa vs pembayaran hutang.
function setPreviewIntro(isVendor) {
  const el = document.getElementById('previewIntro');
  if (!el) return;
  el.innerHTML = isVendor
    ? 'Belum ada yang diposting. Saat dieksekusi, server memanggil RPC pembayaran hutang: '
      + '<b>Dr hutang (2-1100 / 2-1101)</b> sebesar nilai pelunasan, <b>selisih kurs 5-9100</b> bila kurs beli '
      + 'berbeda dari kurs buku invoice, dan <b>Cr bank sumber</b>. Jurnal bernomor <b>PUR-</b> '
      + 'dan sisa hutang invoice langsung berkurang.'
    : 'Belum ada yang diposting. Bila memakai akun penampung, urutan baris: '
      + '<b>Dr penampung</b> (tarik dana) &rarr; <b>Cr bank sumber</b> &rarr; '
      + '<b>Dr tiap rincian</b> &rarr; <b>Cr penampung</b> (distribusi). Periksa baris jurnal di bawah, '
      + 'lalu klik <b>Posting Sekarang</b> untuk membuat jurnal <b>PRJ-</b>.';
}

// Pratinjau pembayaran hutang dihitung lokal dari header PR + data invoice
// (server memakai add_purchase_payment, jadi susunan barisnya identik).
function showVendorPreview() {
  const h = state.detail && state.detail.header;
  const v = state.vendorInfo;
  if (!h || !v) {
    toast('Data invoice PR ini belum termuat — buka ulang detail PR.', true);
    return;
  }
  state.preview = { kind: 'vendor', header: h, vendor: v };
  renderVendorPreview();
}

function renderVendorPreview() {
  const pv = state.preview;
  if (!pv || pv.kind !== 'vendor') return;
  const h = pv.header;
  const v = pv.vendor;

  const cur      = String(h.source_currency || 'IDR').trim().toUpperCase() || 'IDR';
  const isUsd    = cur === 'USD';
  const amount   = Number(v.invoice_amount || 0);
  const bookRate = Number(v.invoice_rate_book || 1) || 1;
  const buyRate  = isUsd ? (Number(v.invoice_rate_buy || 0) || 1) : 1;
  const idrBook  = Math.round(amount * bookRate * 100) / 100;
  const idrBuy   = Math.round(amount * buyRate * 100) / 100;
  const selisih  = Math.round((idrBuy - idrBook) * 100) / 100;

  const acctCode = isUsd ? '2-1101' : '2-1100';
  const acctName = isUsd ? 'Hutang Dagang USD' : 'Hutang Dagang';

  let dNative = 0, cNative = 0, dBase = 0, cBase = 0;
  const body = [];
  const row = (code, name, desc, rate, dn, db, cn, cb, bg) => {
    dNative += dn; dBase += db; cNative += cn; cBase += cb;
    body.push(`<tr${bg ? ` style="background:${bg};"` : ''}>
      <td>${bg ? '<b>' : ''}${esc(code || '')} — ${esc(name || '')}${bg ? '</b>' : ''}</td>
      <td>${esc(desc || '—')}
        <div style="font-size:11px;color:#6b7280;">${esc(cur)} @ ${fmt(rate)}</div></td>
      <td class="num">${dn ? fmt(dn) : '—'}</td>
      <td class="num">${cn ? fmt(cn) : '—'}</td>
      <td class="num">${db ? fmt(db) : '—'}</td>
      <td class="num">${cb ? fmt(cb) : '—'}</td>
    </tr>`);
  };

  row(acctCode, acctName, `Pelunasan ${v.invoice_no}`, bookRate, amount, idrBook, 0, 0, '#eff6ff');
  if (selisih !== 0) {
    row('5-9100', 'Beban Selisih Kurs',
      selisih > 0 ? 'Rugi selisih kurs' : 'Laba selisih kurs',
      buyRate, 0, selisih > 0 ? selisih : 0, 0, selisih < 0 ? -selisih : 0, '#fffbeb');
  }
  row(h.source_account_code, h.source_account_name, `Dana keluar — ${h.pr_no}`,
    buyRate, 0, 0, amount, idrBuy, '#f9fafb');

  const diff = Math.round((dBase - cBase) * 100) / 100;
  body.push(`<tr style="font-weight:700;background:#eef2ff;">
      <td colspan="2" style="text-align:right;">TOTAL</td>
      <td class="num">${fmt(dNative)}</td>
      <td class="num">${fmt(cNative)}</td>
      <td class="num">${fmt(dBase)}</td>
      <td class="num">${fmt(cBase)}</td>
    </tr>`);

  document.getElementById('tbodyPreview').innerHTML = body.join('');
  setPreviewIntro(true);

  document.getElementById('previewMeta').innerHTML = `
    <div style="display:flex;gap:20px;flex-wrap:wrap;">
      <div>PR: <b>${esc(h.pr_no || '')}</b></div>
      <div>Tanggal: <b>${fmtDate(h.pr_date)}</b></div>
      <div>Invoice: <b>${esc(v.invoice_no || '')}</b> (${esc(cur)})</div>
      <div>Jumlah bayar: <b>${fmt(amount)} ${esc(cur)}</b></div>
      <div>Rupiah keluar: <b>Rp ${fmt(idrBuy)}</b></div>
      <div>Selisih debit-kredit: <b style="color:${diff === 0 ? '#065f46' : '#991b1b'};">${fmt(diff)}</b></div>
    </div>
    <div style="margin-top:6px;color:#6b7280;font-size:12px;">
      Kurs buku invoice ${fmt(bookRate)}${isUsd ? ` &middot; kurs beli ${fmt(buyRate)}` : ''} &middot;
      jurnal dibuat oleh RPC pembayaran hutang (PUR-YYYYMM-NNNN); invoice otomatis
      menjadi partial/paid.
    </div>
    ${h.period_locked ? '<div style="margin-top:8px;padding:8px 10px;background:#fee2e2;border-radius:6px;color:#991b1b;">Periode sudah dikunci — eksekusi akan ditolak server.</div>' : ''}`;

  const card = document.getElementById('previewCard');
  card.style.display = '';
  card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  document.getElementById('btnConfirmExecute').disabled =
    !!h.period_locked || !(amount > 0) || diff !== 0;
}

function renderPreview() {
  const pv = state.preview;
  if (!pv) return;
  const lines = pv.lines || [];
  const src = pv.source || {};
  const hold = pv.holding || null;

  let dNative = 0, cNative = 0, dBase = 0, cBase = 0;
  const body = [];

  // Satu baris jurnal. bg diisi untuk baris akun penampung (disorot).
  const pushRow = (code, name, desc, cur, rate, dn, db, cn, cb, bg) => {
    dNative += dn; dBase += db; cNative += cn; cBase += cb;
    body.push(`<tr${bg ? ` style="background:${bg};"` : ''}>
      <td>${bg ? '<b>' : ''}${esc(code || '')} — ${esc(name || '')}${bg ? '</b>' : ''}</td>
      <td>${esc(desc || '—')}
        <div style="font-size:11px;color:#6b7280;">${esc(cur || 'IDR')} @ ${fmt(rate)}</div></td>
      <td class="num">${dn ? fmt(dn) : '—'}</td>
      <td class="num">${cn ? fmt(cn) : '—'}</td>
      <td class="num">${db ? fmt(db) : '—'}</td>
      <td class="num">${cb ? fmt(cb) : '—'}</td>
    </tr>`);
  };

  // 1) Dr akun penampung — dana masuk hasil tarik dari bank sumber
  if (hold) {
    pushRow(hold.account_code, hold.account_name,
      `Dana masuk dari ${src.account_code || ''} — ${pv.pr_no || ''}`,
      hold.currency_code, hold.exchange_rate,
      Number(hold.debit || 0), Number(hold.debit_base || 0), 0, 0, '#f0fdf4');
  }

  // 2) Cr bank sumber (hanya sebesar jumlah tarik bila ada penampung)
  pushRow(src.account_code, src.account_name,
    hold ? `Dana keluar ke ${hold.account_code || ''} — ${pv.pr_no || ''}`
         : `Dana keluar — ${pv.pr_no || ''}`,
    src.currency_code, src.exchange_rate,
    0, 0, Number(src.credit || 0), Number(src.credit_base || 0), '#f9fafb');

  // 3) Dr tiap baris distribusi
  lines.forEach(l => pushRow(l.account_code, l.account_name, l.description,
    l.currency_code, l.exchange_rate,
    Number(l.debit || 0), Number(l.debit_base || 0), 0, 0, null));

  // 4) Cr akun penampung — distribusi ke akun rincian
  if (hold) {
    pushRow(hold.account_code, hold.account_name,
      `Distribusi dana — ${pv.pr_no || ''}`,
      hold.currency_code, hold.exchange_rate,
      0, 0, Number(hold.credit || 0), Number(hold.credit_base || 0), '#f0fdf4');
  }

  const diff = Math.round((dBase - cBase) * 100) / 100;
  body.push(`<tr style="font-weight:700;background:#eef2ff;">
      <td colspan="2" style="text-align:right;">TOTAL</td>
      <td class="num">${fmt(dNative)}</td>
      <td class="num">${fmt(cNative)}</td>
      <td class="num">${fmt(dBase)}</td>
      <td class="num">${fmt(cBase)}</td>
    </tr>`);

  document.getElementById('tbodyPreview').innerHTML = body.join('');

  const holdMeta = hold
    ? `<div>Penampung: <b>${esc(hold.account_code || '')} ${esc(hold.account_name || '')}</b></div>
      <div>Tarik dana: <b>${fmt(pv.transfer_amount)} ${esc(String(hold.currency_code || 'IDR').trim())}</b> = Rp ${fmt(pv.transfer_amount_idr)}</div>
      <div>Sisa di penampung: <b>Rp ${fmt(pv.remaining_idr)}</b></div>`
    : '';

  document.getElementById('previewMeta').innerHTML = `
    <div style="display:flex;gap:20px;flex-wrap:wrap;">
      <div>PR: <b>${esc(pv.pr_no || '')}</b></div>
      <div>Tanggal: <b>${fmtDate(pv.pr_date)}</b></div>
      <div>Total distribusi: <b>Rp ${fmt(pv.total_amount)}</b></div>
      <div>Sumber: <b>${esc(src.account_code || '')} ${esc(src.account_name || '')}</b></div>
      ${holdMeta}
      <div>Selisih debit-kredit: <b style="color:${diff === 0 ? '#065f46' : '#991b1b'};">${fmt(diff)}</b></div>
    </div>
    ${pv.period_locked ? '<div style="margin-top:8px;padding:8px 10px;background:#fee2e2;border-radius:6px;color:#991b1b;">Periode sudah dikunci — eksekusi akan ditolak server.</div>' : ''}
    ${!lines.length ? '<div style="margin-top:8px;padding:8px 10px;background:#fee2e2;border-radius:6px;color:#991b1b;">Belum ada baris rincian.</div>' : ''}`;

  const card = document.getElementById('previewCard');
  card.style.display = '';
  card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  document.getElementById('btnConfirmExecute').disabled =
    !!pv.period_locked || !lines.length || diff !== 0;
}

async function onExecuteConfirm() {
  const pv = state.preview;
  const h = state.detail && state.detail.header;
  const id = state.currentId;
  if (!pv || !id || !h) return;
  if (!state.perms.execute) {
    toast('Anda tidak punya izin eksekusi payment request.', true);
    return;
  }

  // SQL-v11.76 — PR pembayaran hutang: eksekusi memakai RPC khusus yang
  // memanggil add_purchase_payment (jurnal PUR-* + sisa hutang berkurang).
  if (pv.kind === 'vendor') {
    const v = pv.vendor;
    const cur = String(pv.header.source_currency || 'IDR').trim().toUpperCase() || 'IDR';
    if (!confirm(
      `Posting pembayaran hutang ${h.pr_no}?\n\n` +
      `Invoice ${v.invoice_no || ''} — ${cur} ${fmt(v.invoice_amount)}\n` +
      `= Rp ${fmt(v.invoice_amount_idr)}\n\n` +
      `Jurnal PUR- dibuat dan sisa hutang invoice langsung berkurang.`
    )) return;

    const btnV = document.getElementById('btnConfirmExecute');
    btnV.disabled = true;
    try {
      const out = await executeVendorPaymentRequest(id);
      state.preview = null;
      document.getElementById('previewCard').style.display = 'none';
      toast(out.already_executed
        ? `${out.pr_no} sudah pernah dieksekusi (${out.payment_no || out.journal_no || ''}).`
        : `Pembayaran ${out.payment_no || ''} dibuat (jurnal ${out.journal_no}, Rp ${fmt(out.total_amount)}).`);
      state.invoicesLoaded = false;
      state.vendorMap.clear();
      await refreshDetail(id);
    } catch (e) {
      toast('Eksekusi pembayaran hutang gagal: ' + errMsg(e), true);
    } finally {
      btnV.disabled = false;
    }
    return;
  }

  if (!confirm(`Posting jurnal PRJ- untuk ${h.pr_no} sebesar Rp ${fmt(pv.total_amount)}?`)) return;

  const btn = document.getElementById('btnConfirmExecute');
  btn.disabled = true;
  try {
    const out = await executePaymentRequest(id);
    state.preview = null;
    document.getElementById('previewCard').style.display = 'none';
    toast(out.already_executed
      ? `${out.pr_no} sudah pernah dieksekusi (jurnal ${out.journal_no}).`
      : `Jurnal ${out.journal_no} dibuat (${fmt(out.line_count)} baris, Rp ${fmt(out.total_amount)}).`);
    await refreshDetail(id);
  } catch (e) {
    const msg = errMsg(e);
    const missing = /schema cache|does not exist|Could not find the function|PGRST20\d/i.test(msg);
    toast(missing
      ? 'Fungsi execute_payment_request belum ada di database. Jalankan SQL/SQL-v11.54.3-fix-execute-and-maker-checker.sql di Supabase SQL Editor, lalu reload halaman ini.'
      : 'Posting gagal: ' + msg, true);
  } finally {
    btn.disabled = false;
  }
}
