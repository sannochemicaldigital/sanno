// js/piutang-page.js
import { supabase } from './supabase-client.js';
import { requireAuth, logout } from './auth.js';
import { renderNav, requirePageAccess, canAccess } from './access.js';
import { hasPermission, hasAnyPermission, preloadPermissions } from './permissions.js';
// v11.169 — format tanggal tampilan: dd-mmm-yyyy / dd-mm-yyyy (js/date-format.js)
import { fmtTglMmm, fmtTglWaktu } from './date-format.js?v=11.175';
import { agingPiutang } from './reports.js';
// v11.90 — form mini "Tambah Pelanggan Baru" (finance & supervisor).
import { mountQuickAddPartner } from './partner-quick-add.js?v=11.92.3';

// Penanda build: muncul di console + atribut <body data-build>.
// Dipakai untuk memastikan browser TIDAK memuat versi lama dari cache.
const BUILD = 'v11.175';
document.body.dataset.build = BUILD;
console.info('[piutang-page] build ' + BUILD +
  ' — v11.90: tombol "+ Pelanggan Baru" (finance/supervisor; Master tetap admin)' +
  ' · Simpan: add_sales_receipt_detail (memo: partner + no invoice)' +
  ' · Hapus: delete_sales_receipt' +
  ' · Cari invoice: kolom teks (no invoice / partner) + tombol Bayar di detail' +
  ' · Detail invoice: kolom Jurnal pada riwayat pembayaran' +
  ' · v11.92.3: modal pelanggan baru punya "Nama di dokumen" (legal_name)' +
  ' · v11.108.1: tab "Invoice Lama" (historical_invoices) + tab "Invoice Baru"' +
  ' (view v_sales_invoice — invoice penjualan SO/DO)' +
  ' · v11.111: invoice SO ikut ledger piutang (source/so_id) -> tombol Bayar' +
  ' di tab Invoice Baru, status/sisa live dari ledger, badge SO di Invoice Lama' +
  ' · v11.112.1: kolom "No. Urut SO" di tab Invoice Baru (nomor DO lama memakai' +
  ' counter terpisah do_seq — generator DO baru sudah sepadan, SQL-v11.112)' +
  ' · v11.136: tombol "📝 Catatan" di tab Invoice Baru (izin invoice.note,' +
  ' RPC set_invoice_note — tercetak di blok Catatan invoice)' +
  ' · v11.166: select baris invoice lama tidak lagi mengambil items.nama_jual' +
  ' (fitur nama di dokumen jual dihentikan; nama tampil = items.name)');


// ============================================================
// UTIL
// ============================================================
function toast(msg, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = 'toast show' + (isError ? ' error' : '');
  setTimeout(() => el.className = 'toast', 2600);
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
  }[c]));
}
function fmt(n) {
  if (n === null || n === undefined || n === '') return '—';
  const num = Number(n);
  if (isNaN(num)) return '—';
  return num.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function fmtInt(n) {
  if (n === null || n === undefined) return '—';
  return Number(n).toLocaleString('id-ID');
}
// v11.169 — dd-mmm-yyyy (contoh 18-Des-2026)
function fmtDate(d) {
  if (!d) return '—';
  return fmtTglMmm(d, String(d));
}
function statusBadge(s) {
  const map = {
    posted:  { bg: '#e5e7eb', color: '#374151', label: 'Posted' },
    partial: { bg: '#fef3c7', color: '#92400e', label: 'Partial' },
    paid:    { bg: '#d1fae5', color: '#065f46', label: 'Paid' },
    // v11.108 — invoice SO yang SO-nya dibatalkan
    void:    { bg: '#fee2e2', color: '#991b1b', label: 'Void' }
  };
  const m = map[s] || { bg: '#f3f4f6', color: '#6b7280', label: s || '—' };
  return `<span style="display:inline-block;padding:2px 8px;border-radius:999px;font-size:11px;font-weight:600;background:${m.bg};color:${m.color};">${esc(m.label)}</span>`;
}
function csvEscape(v) {
  if (v === null || v === undefined) return '';
  const s = String(v);
  if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}
function downloadCSV(filename, headers, rows) {
  const lines = [headers.map(csvEscape).join(',')];
  rows.forEach(r => lines.push(r.map(csvEscape).join(',')));
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click();
  document.body.removeChild(a); URL.revokeObjectURL(url);
}
function parseNumberId(s) {
  if (s === null || s === undefined) return NaN;
  let t = String(s).trim();
  if (!t) return NaN;
  if (t.includes(',')) t = t.replace(/\./g, '').replace(',', '.');
  else t = t.replace(/\./g, '');
  return Number(t);
}
// USD: titik = desimal (7371.50), koma = desimal bila tidak ada titik (7371,5),
// format Indonesia (7.371,50) tetap didukung.
function parseNumberUsd(s) {
  if (s === null || s === undefined) return NaN;
  let t = String(s).trim().replace(/\s/g, '');
  if (!t) return NaN;
  if (t.includes(',') && t.includes('.')) {
    t = t.replace(/\./g, '').replace(',', '.');
  } else if (t.includes(',')) {
    t = t.replace(',', '.');
  }
  return Number(t);
}

// ============================================================
// STATE
// ============================================================
const PAGE_SIZE = 50;
const state = {
  activeTab: 'invoice',
  page: 1,
  filters: { search: '', partner_id: '', sales_rep_id: '', status: '', currency: '', from: '', to: '' },
  total: 0,
  canExport: false,
  canViewInvoice: false,
  canViewAging: false,
  canViewPayment: false,
  canCreatePayment: false,
  canDeletePayment: false,
  canViewJournal: false,
  // v11.108.1 — tab "Invoice Baru" (invoice penjualan dari SO/DO)
  canViewSoInvoice: false,
  canNoteInvoice: false,      // v11.136 — tulis catatan invoice (invoice.note)
  soFilters: { search: '', status: '', from: '', to: '' },
  payFilters: { search: '', from: '', to: '' },
  payInvoicesCache: [],
  selectedInvoice: null,
  paymentsLoaded: false,
  bankAccounts: []
};

// ============================================================
// TAB SWITCHER
// ============================================================
function bindTabs() {
  document.querySelectorAll('.tabs button').forEach(btn => {
    btn.addEventListener('click', () => { activateTab(btn.dataset.tab); });
  });
}

// Aktifkan tab secara programatik (dipakai juga oleh tombol "Bayar Invoice Ini").
async function activateTab(tabName) {
  const btn = document.querySelector(`.tabs button[data-tab="${tabName}"]`);
  if (!btn || btn.style.display === 'none') return false;

  document.querySelectorAll('.tabs button').forEach(b => b.classList.remove('active'));
  btn.classList.add('active');
  document.querySelectorAll('.tab-panel').forEach(p => p.style.display = 'none');
  const panel = document.getElementById('tab-' + tabName);
  if (!panel) return false;
  panel.style.display = 'block';
  state.activeTab = tabName;

  if (tabName === 'invoice' && state.canViewInvoice) {
    await loadInvoices();
  } else if (tabName === 'invoice-so' && state.canViewSoInvoice) {
    await loadSoInvoices();
  } else if (tabName === 'aging' && state.canViewAging) {
    await loadAging();
  } else if (tabName === 'payment' && state.canViewPayment) {
    if (!state.paymentsLoaded) {
      await loadPaymentInvoices();
      state.paymentsLoaded = true;
    }
    await loadPayments();
  }
  return true;
}

// ============================================================
// FILTER OPTIONS
// ============================================================
async function loadFilterOptions() {
  await fillPartnerFilter();

  const { data: reps } = await supabase
    .from('sales_reps').select('id, code, name').order('code');
  const selS = document.getElementById('fSales');
  const prevSales = selS.value;
  selS.innerHTML = '<option value="">Semua sales</option>';
  (reps || []).forEach(r => {
    const opt = document.createElement('option');
    opt.value = r.id; opt.textContent = r.code;
    selS.appendChild(opt);
  });
  if (prevSales) selS.value = prevSales;
}

// v11.90 — daftar pelanggan untuk filter. Dipisah supaya bisa dimuat ulang
// setelah pelanggan baru ditambahkan (tanpa menduplikasi opsi).
async function fillPartnerFilter() {
  const { data: partners } = await supabase
    .from('partners').select('id, name').order('name');
  const selP = document.getElementById('fPartner');
  const prev = selP.value;
  selP.innerHTML = '<option value="">Semua partner</option>';
  (partners || []).forEach(p => {
    const opt = document.createElement('option');
    opt.value = p.id; opt.textContent = p.name;
    selP.appendChild(opt);
  });
  if (prev) selP.value = prev;
}

// ============================================================
// QUERY — PENCARIAN (dipakai filter invoice tab & picker pembayaran)
// ============================================================
// Buang karakter yang merusak sintaks filter PostgREST (koma, kurung, kutip,
// backslash, wildcard). Tanpa ini, mengetik "," atau "(" di kolom cari membuat
// query error "failed to parse logic tree".
function sanitizeTerm(s) {
  return String(s ?? '').replace(/[,()%*"\\:]/g, ' ').replace(/\s+/g, ' ').trim();
}

// Cari partner_id dari nama (PostgREST tidak bisa memfilter kolom relasi
// lewat .or() seperti "partners.name.ilike..."; cara yang benar: cari id dulu).
async function findPartnerIdsBySearch(search, limit = 100) {
  const term = sanitizeTerm(search);
  if (!term) return [];
  const { data, error } = await supabase
    .from('partners')
    .select('id')
    .ilike('name', `%${term}%`)
    .limit(limit);
  if (error) { console.warn('findPartnerIdsBySearch:', error); return []; }
  return (data || []).map(p => p.id);
}

// Cari invoice_id dari nomor invoice / nama partner (untuk filter tabel pembayaran).
async function findInvoiceIdsBySearch(search, limit = 200) {
  const term = sanitizeTerm(search);
  if (!term) return [];
  const partnerIds = await findPartnerIdsBySearch(term);
  let q = supabase.from('historical_invoices').select('id').limit(limit);
  q = partnerIds.length
    ? q.or(`invoice_no.ilike.%${term}%,partner_id.in.(${partnerIds.join(',')})`)
    : q.ilike('invoice_no', `%${term}%`);
  const { data, error } = await q;
  if (error) { console.warn('findInvoiceIdsBySearch:', error); return []; }
  return (data || []).map(r => r.id);
}

// ============================================================
// QUERY — LIST INVOICE
// ============================================================
async function applyFilters(q) {
  const f = state.filters;
  const term = sanitizeTerm(f.search);
  if (term) {
    const partnerIds = await findPartnerIdsBySearch(term);
    if (partnerIds.length > 0) {
      q = q.or(`invoice_no.ilike.%${term}%,partner_id.in.(${partnerIds.join(',')})`);
    } else {
      q = q.ilike('invoice_no', `%${term}%`);
    }
  }
  if (f.partner_id) q = q.eq('partner_id', f.partner_id);
  if (f.sales_rep_id) q = q.eq('sales_rep_id', f.sales_rep_id);
  if (f.status) q = q.eq('status', f.status);
  if (f.currency) q = q.eq('currency', f.currency);
  if (f.from) q = q.gte('dev_date', f.from);
  if (f.to) q = q.lte('dev_date', f.to);
  return q;
}

async function loadInvoices() {
  const tbody = document.getElementById('tbody-invoices');
  tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;color:#9ca3af;padding:16px;">Memuat...</td></tr>';

  const from = (state.page - 1) * PAGE_SIZE;
  const to = from + PAGE_SIZE - 1;

  let q = supabase
    .from('historical_invoices')
    .select(`
      id, invoice_no, dev_date, due_date, currency, exchange_rate,
      subtotal, ppn_amount_idr, total_idr, status, source,
      partner:partners!inner(id, name),
      sales_rep:sales_reps(id, code)
    `, { count: 'exact' })
    .order('dev_date', { ascending: false })
    .order('invoice_no', { ascending: false })
    .range(from, to);

  q = await applyFilters(q);

  const { data, error, count } = await q;
  if (error) {
    console.error(error);
    tbody.innerHTML = `<tr><td colspan="10" style="text-align:center;color:#dc2626;padding:16px;">Error: ${esc(error.message)}</td></tr>`;
    return;
  }
  state.total = count || 0;
  renderTable(data || []);
  renderPagination();
  await loadSummary();
}

function renderTable(rows) {
  const tbody = document.getElementById('tbody-invoices');
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;color:#9ca3af;padding:16px;">Tidak ada invoice.</td></tr>';
    return;
  }
  tbody.innerHTML = rows.map(r => `
    <tr data-id="${r.id}" style="cursor:pointer;">
      <td data-label="Invoice No" style="font-family:monospace;font-size:12px;">${esc(r.invoice_no)}${r.source === 'so'
        ? ' <span style="font-family:inherit;font-size:10px;background:#e0f2fe;color:#0369a1;border-radius:4px;padding:1px 5px;margin-left:4px;">SO</span>'
        : ''}</td>
      <td data-label="Partner">${esc(r.partner?.name || '—')}</td>
      <td data-label="Sales">${esc(r.sales_rep?.code || '—')}</td>
      <td data-label="Dev Date">${fmtDate(r.dev_date)}</td>
      <td data-label="Due Date">${fmtDate(r.due_date)}</td>
      <td data-label="Curr">${esc(r.currency)}</td>
      <td data-label="Subtotal" class="num">${fmt(r.subtotal)}</td>
      <td data-label="PPN (IDR)" class="num">${fmt(r.ppn_amount_idr)}</td>
      <td data-label="Total IDR" class="num" style="font-weight:600;">${fmt(r.total_idr)}</td>
      <td data-label="Status">${statusBadge(r.status)}</td>
    </tr>
  `).join('');
  tbody.querySelectorAll('tr[data-id]').forEach(tr => {
    tr.addEventListener('click', () => openDetail(tr.dataset.id));
  });
}

// ============================================================
// SUMMARY
// ============================================================
async function loadSummary() {
  let q = supabase
    .from('historical_invoices')
    .select('subtotal, ppn_amount_idr, total_idr, currency', { count: 'exact' });
  const f = state.filters;
  const term = sanitizeTerm(f.search);
  if (term) {
    const partnerIds = await findPartnerIdsBySearch(term);
    if (partnerIds.length > 0) {
      q = q.or(`invoice_no.ilike.%${term}%,partner_id.in.(${partnerIds.join(',')})`);
    } else {
      q = q.ilike('invoice_no', `%${term}%`);
    }
  }
  if (f.partner_id) q = q.eq('partner_id', f.partner_id);
  if (f.sales_rep_id) q = q.eq('sales_rep_id', f.sales_rep_id);
  if (f.status) q = q.eq('status', f.status);
  if (f.currency) q = q.eq('currency', f.currency);
  if (f.from) q = q.gte('dev_date', f.from);
  if (f.to) q = q.lte('dev_date', f.to);

  const { data, error } = await q;
  if (error) { console.warn(error); return; }

  let subIdr = 0, subUsd = 0, ppn = 0, total = 0;
  (data || []).forEach(r => {
    if (r.currency === 'USD') subUsd += Number(r.subtotal || 0);
    else subIdr += Number(r.subtotal || 0);
    ppn   += Number(r.ppn_amount_idr || 0);
    total += Number(r.total_idr || 0);
  });

  document.getElementById('sumInvoices').textContent = fmtInt(state.total);
  document.getElementById('sumLines').textContent = fmtInt(data?.length || 0);
  document.getElementById('sumSubtotal').textContent =
    'IDR ' + fmt(subIdr) + (subUsd ? ' + USD ' + fmt(subUsd) : '');
  document.getElementById('sumPpn').textContent = 'IDR ' + fmt(ppn);
  document.getElementById('sumTotalIdr').textContent = 'IDR ' + fmt(total);
}

// ============================================================
// PAGINATION
// ============================================================
function renderPagination() {
  const totalPages = Math.max(1, Math.ceil(state.total / PAGE_SIZE));
  const info = document.getElementById('paginationInfo');
  const from = state.total ? (state.page - 1) * PAGE_SIZE + 1 : 0;
  const to = Math.min(state.page * PAGE_SIZE, state.total);
  info.textContent = `Menampilkan ${from}–${to} dari ${state.total} invoice`;

  const wrap = document.getElementById('pagination');
  if (totalPages <= 1) { wrap.innerHTML = ''; return; }

  const btn = (label, page, disabled, active) => {
    const style = active
      ? 'padding:6px 12px;border-radius:6px;border:1px solid #0891b2;background:#0891b2;color:#fff;font-size:12px;cursor:pointer;'
      : 'padding:6px 12px;border-radius:6px;border:1px solid #d0d5dd;background:#fff;font-size:12px;cursor:pointer;';
    return `<button data-page="${page}" ${disabled ? 'disabled' : ''} style="${style}${disabled ? 'opacity:.5;cursor:not-allowed;' : ''}">${label}</button>`;
  };

  let html = '';
  html += btn('« Prev', state.page - 1, state.page <= 1, false);
  const start = Math.max(1, state.page - 3);
  const end = Math.min(totalPages, state.page + 3);
  for (let i = start; i <= end; i++) html += btn(String(i), i, false, i === state.page);
  if (end < totalPages) html += `<span style="padding:6px 4px;color:#6b7280;">…</span>`;
  html += btn('Next »', state.page + 1, state.page >= totalPages, false);

  wrap.innerHTML = html;
  wrap.querySelectorAll('button[data-page]').forEach(b => {
    b.addEventListener('click', () => {
      const p = Number(b.dataset.page);
      if (p >= 1 && p <= totalPages && p !== state.page) {
        state.page = p;
        loadInvoices();
      }
    });
  });
}

// ============================================================
// DETAIL MODAL
// ============================================================
async function openDetail(invoiceId) {
  const modal = document.getElementById('detailModal');
  const headerEl = document.getElementById('detailHeader');
  const linesEl = document.getElementById('detailLines');
  const paySection = document.getElementById('detailPaymentsSection');
  const payBody = document.getElementById('detailPaymentsBody');
  const paySummary = document.getElementById('detailPaymentsSummary');
  modal.style.display = 'flex';
  document.getElementById('detailPayBtn').style.display = 'none';
  headerEl.innerHTML = '<div style="color:#9ca3af;">Memuat...</div>';
  linesEl.innerHTML = '';
  paySection.style.display = 'none';
  payBody.innerHTML = '';
  paySummary.innerHTML = '';

  const { data: inv, error: e1 } = await supabase
    .from('historical_invoices')
    .select(`*, partner:partners!inner(id, name), sales_rep:sales_reps(id, code)`)
    .eq('id', invoiceId)
    .single();

  if (e1) {
    headerEl.innerHTML = `<div style="color:#dc2626;">Error: ${esc(e1.message)}</div>`;
    return;
  }

  // Tombol "Bayar Invoice Ini": hanya untuk role yang boleh mencatat penerimaan
  // dan invoice masih bisa dibayar (posted / partial).
  const payBtn = document.getElementById('detailPayBtn');
  const statusInv = String(inv.status || '').toLowerCase();
  const bisaBayar = state.canCreatePayment && (statusInv === 'posted' || statusInv === 'partial');
  payBtn.style.display = bisaBayar ? 'inline-block' : 'none';
  payBtn.onclick = bisaBayar ? () => bayarDariDetail(inv.id) : null;

  document.getElementById('detailTitle').textContent = `Invoice ${inv.invoice_no}`;
  headerEl.innerHTML = `
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:12px;background:#f9fafb;padding:12px;border-radius:8px;">
      <div><div style="font-size:11px;color:#6b7280;">Partner</div><div style="font-weight:600;">${esc(inv.partner?.name || '—')}</div></div>
      <div><div style="font-size:11px;color:#6b7280;">Sales</div><div style="font-weight:600;">${esc(inv.sales_rep?.code || '—')}</div></div>
      <div><div style="font-size:11px;color:#6b7280;">Dev Date</div><div>${fmtDate(inv.dev_date)}</div></div>
      <div><div style="font-size:11px;color:#6b7280;">Due Date</div><div>${fmtDate(inv.due_date)}</div></div>
      <div><div style="font-size:11px;color:#6b7280;">Terms</div><div>${inv.terms_days_actual} hari (std ${inv.terms_days_standard})</div></div>
      <div><div style="font-size:11px;color:#6b7280;">Currency</div><div>${esc(inv.currency)}${inv.exchange_rate ? ' @ ' + fmt(inv.exchange_rate) : ''}</div></div>
      <div><div style="font-size:11px;color:#6b7280;">Status</div><div>${statusBadge(inv.status)}</div></div>
      <div><div style="font-size:11px;color:#6b7280;">Subtotal</div><div style="font-weight:600;">${fmt(inv.subtotal)}</div></div>
      <div><div style="font-size:11px;color:#6b7280;">PPN (IDR)</div><div>${fmt(inv.ppn_amount_idr)}</div></div>
      <div><div style="font-size:11px;color:#6b7280;">Total IDR</div><div style="font-weight:600;color:#0891b2;">${fmt(inv.total_idr)}</div></div>
      ${inv.partial_payment_idr ? `<div style="grid-column:span 2;"><div style="font-size:11px;color:#6b7280;">Titip (DP)</div><div>${fmt(inv.partial_payment_idr)}</div>${inv.partial_payment_note ? `<div style="font-size:11px;color:#6b7280;">${esc(inv.partial_payment_note)}</div>` : ''}</div>` : ''}
      ${inv.commission_type ? `<div style="grid-column:span 2;"><div style="font-size:11px;color:#6b7280;">Titipan (komisi)</div><div>${esc(inv.commission_type)}${inv.commission_idr ? ' — ' + fmt(inv.commission_idr) : ''}</div>${inv.commission_note ? `<div style="font-size:11px;color:#6b7280;">${esc(inv.commission_note)}</div>` : ''}</div>` : ''}
      ${inv.paid_date ? `<div style="grid-column:span 2;"><div style="font-size:11px;color:#6b7280;">Paid</div><div>${fmtDate(inv.paid_date)}</div>${inv.paid_note ? `<div style="font-size:11px;color:#6b7280;">${esc(inv.paid_note)}</div>` : ''}</div>` : ''}
    </div>
  `;

  const { data: lines, error: e2 } = await supabase
    .from('historical_invoice_lines')
    .select(`*, item:items!inner(sku, name)`)
    .eq('invoice_id', invoiceId)
    .order('line_no');

  if (e2) {
    linesEl.innerHTML = `<tr><td colspan="9" style="color:#dc2626;">Error: ${esc(e2.message)}</td></tr>`;
    return;
  }
  if (!lines || !lines.length) {
    linesEl.innerHTML = '<tr><td colspan="9" style="text-align:center;color:#9ca3af;padding:8px;">Tidak ada line.</td></tr>';
  } else {
    linesEl.innerHTML = lines.map(l => {
      const isi = l.packaging_isi_kg
        ? fmt(l.packaging_isi_kg) + ' kg'
        : (l.packaging_isi_ltr ? fmt(l.packaging_isi_ltr) + ' ltr' : '—');
      return `
        <tr>
          <td data-label="Line">${l.line_no}</td>
          <td data-label="SKU" style="font-family:monospace;font-size:12px;">${esc(l.item?.sku || '—')}</td>
          <td data-label="Nama">${esc(l.display_name || l.item?.name || '—')}</td>
          <td data-label="Qty" class="num">${fmtInt(l.qty)}</td>
          <td data-label="Isi" class="num">${isi}</td>
          <td data-label="Harga" class="num">${fmt(l.unit_price)}</td>
          <td data-label="Total" class="num">${fmt(l.line_total)}</td>
          <td data-label="PPN (IDR)" class="num">${fmt(l.ppn_amount_idr)}</td>
          <td data-label="Remark" style="font-size:12px;color:#6b7280;">${esc(l.remark || '')}</td>
        </tr>
      `;
    }).join('');
  }

  // Section Pembayaran
  const { data: pays, error: e3 } = await supabase
    .from('historical_invoice_payments')
    .select(`id, payment_date, amount_idr, amount_usd, exchange_rate_buy, method, reference_no, note, journal_id, created_at, created_by, account:accounts(code, name)`)
    .eq('invoice_id', invoiceId)
    .order('payment_date', { ascending: true })
    .order('id', { ascending: true });

  // v11.66 — nomor jurnal asli tiap pembayaran (REC-YYYYMM-NNNN / JV-*).
  // Diambil terpisah dari tabel journals supaya jurnal yang sudah hilang tetap
  // bisa ditandai (bukan tampak seperti pembayaran tanpa jurnal).
  const jMap = new Map();
  const jIds = [...new Set((pays || []).map(p => p.journal_id).filter(v => v != null))];
  if (jIds.length) {
    const { data: js, error: jErr } = await supabase
      .from('journals')
      .select('id, journal_no')
      .in('id', jIds);
    if (jErr) console.warn('openDetail/journals:', jErr);
    (js || []).forEach(j => jMap.set(Number(j.id), j.journal_no));
  }

  // Sel "Jurnal": tautan bila jurnal ada & role boleh buka halaman Jurnal.
  const jurnalCell = (p) => {
    if (p.journal_id == null) {
      return '<span style="color:#b45309;font-size:12px;">tanpa jurnal</span>';
    }
    const jn = jMap.get(Number(p.journal_id));
    if (!jn) {
      return `<span title="journal_id ${esc(p.journal_id)}" style="color:#b91c1c;font-size:12px;">jurnal hilang</span>`;
    }
    if (!state.canViewJournal) {
      return `<span style="font-family:monospace;font-size:12px;">${esc(jn)}</span>`;
    }
    return `<a href="./journal.html?q=${encodeURIComponent(jn)}&id=${p.journal_id}&back=piutang.html"
      title="Buka jurnal ${esc(jn)}"
      style="font-family:monospace;font-size:12px;background:#dbeafe;color:#1e40af;padding:2px 6px;border-radius:4px;text-decoration:none;">${esc(jn)}</a>`;
  };

  if (!e3 && pays && pays.length) {
    paySection.style.display = 'block';
    const isUsd = String(inv.currency || 'IDR').toUpperCase() === 'USD';
    const totalManual = pays.reduce((s, p) => s + Number(p.amount_idr || 0), 0);
    const paidUsd = pays.reduce((s, p) => s + Number(p.amount_usd || 0), 0);
    const partial = Number(inv.partial_payment_idr || 0);
    const totalPaid = partial + totalManual;
    const sisa = Number(inv.total_idr || 0) - totalPaid;
    const sisaUsd = Number(inv.subtotal || 0) - paidUsd;

    payBody.innerHTML = pays.map(p => `
      <tr>
        <td data-label="Tanggal">${fmtDate(p.payment_date)}</td>
        <td data-label="Jumlah" class="num">${
          p.amount_usd !== null && p.amount_usd !== undefined
            ? `USD ${fmt(p.amount_usd)}<div style="font-size:11px;color:#6b7280;">Rp ${fmt(p.amount_idr)} @ ${fmt(p.exchange_rate_buy)}</div>`
            : `Rp ${fmt(p.amount_idr)}`
        }</td>
        <td data-label="Metode">${esc(p.method)}</td>
        <td data-label="Rekening" style="font-size:12px;">${esc(p.account?.code || '')} ${esc(p.account?.name || '')}</td>
        <td data-label="Ref" style="font-size:12px;">${esc(p.reference_no || '')}</td>
        <td data-label="Catatan" style="font-size:12px;">${esc(p.note || '')}</td>
        <td data-label="Jurnal">${jurnalCell(p)}</td>
        <td data-label="Oleh" style="font-size:11px;color:#6b7280;">${p.created_at ? fmtTglWaktu(p.created_at) : '—'}</td>
      </tr>
    `).join('');

    paySummary.innerHTML = `
      <div style="display:flex;gap:16px;flex-wrap:wrap;background:#f9fafb;padding:10px 12px;border-radius:8px;">
        <div><span style="color:#6b7280;">Total dibayar:</span> <strong>${fmt(totalPaid)}</strong></div>
        ${isUsd ? `<div><span style="color:#6b7280;">Diterima USD:</span> <strong>${fmt(paidUsd)}</strong></div>` : ''}
        <div><span style="color:#6b7280;">Excel (Titip):</span> ${fmt(partial)}</div>
        <div><span style="color:#6b7280;">Manual:</span> ${fmt(totalManual)}</div>
        <div><span style="color:#6b7280;">Sisa:</span> <strong style="color:${(isUsd ? sisaUsd : sisa) > 0 ? '#dc2626' : '#059669'};">${isUsd ? 'USD ' + fmt(sisaUsd) : fmt(sisa)}</strong></div>
      </div>
      <div style="margin-top:6px;font-size:12px;color:#6b7280;">Koreksi / hapus pembayaran dilakukan dari tab <b>Pembayaran</b>. JANGAN menghapus jurnal <b>REC-*</b> / <b>JV-*</b> di halaman Jurnal: hapus jurnal tidak ikut membatalkan pembayaran sehingga status invoice menjadi tidak sinkron.</div>
    `;
  } else if (pays && pays.length === 0) {
    const isUsd = String(inv.currency || 'IDR').toUpperCase() === 'USD';
    const partial = Number(inv.partial_payment_idr || 0);
    if (partial > 0 || isUsd) {
      paySection.style.display = 'block';
      payBody.innerHTML = '<tr><td colspan="8" style="text-align:center;color:#9ca3af;padding:8px;">Belum ada pembayaran manual (hanya titip Excel).</td></tr>';
      paySummary.innerHTML = `<div style="background:#f9fafb;padding:10px 12px;border-radius:8px;">
        <span style="color:#6b7280;">Excel (Titip):</span> <strong>${fmt(partial)}</strong> ·
        <span style="color:#6b7280;">Sisa:</span> <strong style="color:#dc2626;">${isUsd ? 'USD ' + fmt(Number(inv.subtotal || 0) - Number(inv.paid_usd || 0)) : fmt(Number(inv.total_idr||0) - partial)}</strong>
      </div>`;
    }
  }
}

function closeDetail() {
  document.getElementById('detailModal').style.display = 'none';
}

// ============================================================
// BANK ACCOUNTS
// ============================================================
async function loadBankAccounts() {
  const { data, error } = await supabase
    .from('accounts')
    .select('id, code, name')
    .eq('is_active', true)
    .like('code', '1-1%')
    .order('code');
  if (error) { console.error(error); return; }
  state.bankAccounts = (data || []).filter(a => !a.code.startsWith('1-12'));

  const sel = document.getElementById('pAccount');
  sel.innerHTML = '<option value="">— pilih rekening —</option>' +
    state.bankAccounts.map(a =>
      `<option value="${esc(a.code)}">${esc(a.code)} — ${esc(a.name)}</option>`
    ).join('');
}

// Kurs USD terakhir dari master kurs (dipakai sebagai default kurs beli).
async function latestUsdRate() {
  const { data, error } = await supabase
    .from('exchange_rates')
    .select('rate_to_base, rate_date')
    .eq('currency_code', 'USD')
    .order('rate_date', { ascending: false })
    .limit(1);
  if (error || !data || !data.length) return null;
  const r = Number(data[0].rate_to_base);
  return isNaN(r) || r <= 0 ? null : r;
}

// ============================================================
// TAB PEMBAYARAN — PILIH INVOICE (pencarian, bukan dropdown ribuan baris)
// ============================================================
const PICKER_LIMIT = 30;
let pickerTimer = null;

function setPickerHint(text) {
  const el = document.getElementById('pInvoiceHint');
  if (el) el.textContent = text;
}

function hidePickerList() {
  const box = document.getElementById('pInvoiceResults');
  if (box) box.style.display = 'none';
}

function resetInvoicePicker(hintText) {
  state.selectedInvoice = null;
  state.payInvoicesCache = [];
  document.getElementById('pInvoice').value = '';
  document.getElementById('pInvoiceSearch').value = '';
  hidePickerList();
  document.getElementById('paymentSummaryCard').style.display = 'none';
  document.getElementById('pRateBuyWrap').style.display = 'none';
  document.getElementById('pAmountLabel').textContent = 'Jumlah (IDR)';
  document.getElementById('pAmountHint').textContent = '';
  setPickerHint(hintText || 'Ketik untuk mencari, lalu klik invoice yang muncul.');
}

// Hanya invoice yang masih bisa dibayar (posted / partial) yang ditampilkan.
async function searchInvoicesForPicker(term) {
  const t = sanitizeTerm(term);
  let q = supabase
    .from('historical_invoices')
    .select('id, invoice_no, currency, status, total_idr, partner:partners!inner(name)')
    .in('status', ['posted', 'partial'])
    .order('invoice_no', { ascending: false })
    .limit(PICKER_LIMIT);
  if (t) {
    const partnerIds = await findPartnerIdsBySearch(t);
    q = partnerIds.length
      ? q.or(`invoice_no.ilike.%${t}%,partner_id.in.(${partnerIds.join(',')})`)
      : q.ilike('invoice_no', `%${t}%`);
  }
  const { data, error } = await q;
  if (error) {
    console.error('searchInvoicesForPicker:', error);
    setPickerHint('Gagal memuat daftar invoice: ' + error.message);
    return [];
  }
  return data || [];
}

function renderPickerList(rows, term) {
  const box = document.getElementById('pInvoiceResults');
  state.payInvoicesCache = rows;
  if (!rows.length) {
    box.innerHTML = `<div class="combo-empty">Tidak ada invoice (posted/partial) yang cocok` +
      `${term ? ' dengan "' + esc(term) + '"' : ''}.</div>`;
    box.style.display = 'block';
    setPickerHint('Tidak ada hasil.');
    return;
  }
  box.innerHTML = rows.map(r => `
    <div class="combo-item" data-inv-id="${r.id}">
      <span class="combo-item-main">${esc(r.invoice_no)}</span>
      <span class="combo-item-sub">${esc(r.partner?.name || '—')} · ${esc(r.currency)}${r.status === 'partial' ? ' · Partial' : ''}</span>
    </div>
  `).join('');
  box.dataset.hasResult = '1';
  box.style.display = 'block';
  box.querySelectorAll('.combo-item').forEach(el => {
    // cegah blur pada input sebelum event click terdaftar
    el.addEventListener('mousedown', ev => ev.preventDefault());
    el.addEventListener('click', () => chooseInvoiceFromPicker(Number(el.dataset.invId)));
  });
  setPickerHint(`${rows.length} invoice ditampilkan` +
    `${rows.length >= PICKER_LIMIT ? ' (maks ' + PICKER_LIMIT + ', perjelas kata kunci)' : ''}` +
    ` — klik untuk memilih.`);
}

async function loadPaymentInvoices(term = '', show = false) {
  const rows = await searchInvoicesForPicker(term);
  renderPickerList(rows, sanitizeTerm(term));
  if (!show) {
    hidePickerList();
    setPickerHint('Ketik nomor invoice / nama partner untuk mencari.');
  }
  return rows;
}

async function chooseInvoiceFromPicker(invoiceId) {
  const row = state.payInvoicesCache.find(i => Number(i.id) === Number(invoiceId));
  document.getElementById('pInvoice').value = String(invoiceId);
  document.getElementById('pInvoiceSearch').value = row
    ? `${row.invoice_no} — ${row.partner?.name || ''}`
    : '';
  hidePickerList();
  setPickerHint('Invoice terpilih. Ketik ulang untuk mengganti.');
  await onInvoiceSelect(invoiceId);
}

// Dipakai tombol "Bayar Invoice Ini" pada modal detail tab Piutang.
async function preselectInvoice(invoiceId) {
  const { data, error } = await supabase
    .from('historical_invoices')
    .select('id, invoice_no, currency, status, partner:partners!inner(name)')
    .eq('id', invoiceId)
    .single();
  if (error) { toast('Gagal memuat invoice: ' + error.message, true); return; }
  state.payInvoicesCache = [data];
  document.getElementById('pInvoice').value = String(data.id);
  document.getElementById('pInvoiceSearch').value = `${data.invoice_no} — ${data.partner?.name || ''}`;
  hidePickerList();
  setPickerHint('Invoice dipilih dari tab Piutang. Ketik ulang untuk mengganti.');
  await onInvoiceSelect(data.id);
}

async function bayarDariDetail(invoiceId) {
  closeDetail();
  const ok = await activateTab('payment');
  if (!ok) { toast('Tab Pembayaran tidak tersedia untuk role Anda', true); return; }
  state.paymentsLoaded = true;
  await preselectInvoice(invoiceId);
  document.getElementById('paymentFormCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function onInvoiceSelect(invoiceId) {
  if (!invoiceId) {
    state.selectedInvoice = null;
    document.getElementById('paymentSummaryCard').style.display = 'none';
    return null;
  }
  const { data: inv, error } = await supabase
    .from('historical_invoices')
    .select(`id, invoice_no, currency, subtotal, exchange_rate, paid_usd,
             total_idr, partial_payment_idr, manual_payment_idr, status,
             partner:partners!inner(name)`)
    .eq('id', invoiceId)
    .single();
  if (error) { toast('Gagal memuat invoice: ' + error.message, true); return null; }
  state.selectedInvoice = inv;

  const isUsd   = String(inv.currency || 'IDR').toUpperCase() === 'USD';
  const total   = Number(inv.total_idr || 0);
  const partial = Number(inv.partial_payment_idr || 0);
  const manual  = Number(inv.manual_payment_idr || 0);
  const sisa    = total - partial - manual;
  // USD: sisa dihitung dalam mata uang asli (subtotal - SUM(amount_usd)), sama seperti RPC
  const sisaUsd = Number(inv.subtotal || 0) - Number(inv.paid_usd || 0);

  document.getElementById('psInvNo').textContent = inv.invoice_no;
  document.getElementById('psPartner').textContent = inv.partner?.name || '';
  document.getElementById('psTotal').textContent = isUsd
    ? `USD ${fmt(inv.subtotal)} @ ${fmt(inv.exchange_rate)}`
    : 'Rp ' + fmt(total);
  document.getElementById('psPartial').textContent = 'Rp ' + fmt(partial);
  document.getElementById('psManual').textContent = isUsd
    ? `USD ${fmt(inv.paid_usd)} (Rp ${fmt(manual)})`
    : 'Rp ' + fmt(manual);
  document.getElementById('psSisa').textContent = isUsd ? 'USD ' + fmt(sisaUsd) : 'Rp ' + fmt(sisa);
  document.getElementById('psStatus').innerHTML = statusBadge(inv.status);
  document.getElementById('paymentSummaryCard').style.display = 'block';

  // Form menyesuaikan mata uang invoice
  const lbl      = document.getElementById('pAmountLabel');
  const hint     = document.getElementById('pAmountHint');
  const rateWrap = document.getElementById('pRateBuyWrap');
  lbl.textContent = isUsd ? 'Jumlah (USD)' : 'Jumlah (IDR)';
  document.getElementById('pAmount').value = isUsd
    ? (sisaUsd > 0 ? sisaUsd.toFixed(2) : '')
    : (sisa > 0 ? String(Math.round(sisa)) : '');

  if (isUsd) {
    rateWrap.style.display = '';
    hint.textContent = `Sisa USD ${fmt(sisaUsd)} · kurs invoice ${fmt(inv.exchange_rate)}. ` +
      `Isi kurs beli (kurs realisasi) — selisih kurs otomatis ke 5-9100.`;
    const r = await latestUsdRate();
    const rate = r || Number(inv.exchange_rate || 0);
    document.getElementById('pRateBuy').value = rate > 0 ? String(Math.round(rate)) : '';
  } else {
    rateWrap.style.display = 'none';
    hint.textContent = '';
  }

  return { isUsd, sisa, sisaUsd, status: inv.status };
}

async function loadPayments() {
  const tbody = document.getElementById('tbody-payments');
  tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;color:#9ca3af;padding:16px;">Memuat...</td></tr>';

  let q = supabase
    .from('historical_invoice_payments')
    .select(`
      id, payment_date, amount_idr, amount_usd, exchange_rate_buy, selisih_kurs_idr,
      method, reference_no, note, created_at, journal_id,
      account:accounts(id, code, name),
      invoice:historical_invoices!inner(
        id, invoice_no,
        partner:partners!inner(name)
      )
    `)
    .order('payment_date', { ascending: false })
    .order('id', { ascending: false })
    .limit(500);

  const pf = state.payFilters;
  if (pf.from) q = q.gte('payment_date', pf.from);
  if (pf.to) q = q.lte('payment_date', pf.to);

  // Pencarian: nomor invoice ATAU nama partner. Filter relasi bersarang
  // ("invoice.invoice_no") rapuh di PostgREST, jadi invoice_id dicari dulu.
  const term = sanitizeTerm(pf.search);
  if (term) {
    const invIds = await findInvoiceIdsBySearch(term);
    if (!invIds.length) {
      tbody.innerHTML = `<tr><td colspan="10" style="text-align:center;color:#9ca3af;padding:16px;">Tidak ada pembayaran yang cocok dengan "${esc(term)}".</td></tr>`;
      document.getElementById('payTotalInfo').textContent = '';
      return;
    }
    q = q.in('invoice_id', invIds);
  }

  const { data, error } = await q;
  if (error) {
    tbody.innerHTML = `<tr><td colspan="10" style="text-align:center;color:#dc2626;padding:16px;">Error: ${esc(error.message)}</td></tr>`;
    return;
  }
  const rows = data || [];
  await attachJournalNos(rows);
  renderPaymentsTable(rows);
}

// Lengkapi journal_no tanpa bergantung pada embed FK: supaya tabel menampilkan
// awalan jurnal ASLI (REC-* = RPC v10.2, JV-* = add_historical_payment lama),
// bukan badge "JV" statis yang menyesatkan. Query dipecah agar URL tidak kepanjangan.
async function attachJournalNos(rows) {
  const ids = [...new Set(rows.map(r => r.journal_id).filter(v => v != null))];
  if (!ids.length) return;
  const map = new Map();
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const { data, error } = await supabase
      .from('journals')
      .select('id, journal_no')
      .in('id', chunk);
    if (error) return;              // badge tetap tampil sebagai JV#<id>
    (data || []).forEach(j => map.set(j.id, j.journal_no));
  }
  rows.forEach(r => {
    r.journal_no = r.journal_id != null ? (map.get(r.journal_id) || null) : null;
  });
}

function journalBadge(r) {
  if (r.journal_id == null) return '—';
  const jn = r.journal_no || '';
  if (!jn) {
    return `<span title="journal_id ${esc(r.journal_id)}" style="background:#e5e7eb;color:#374151;padding:2px 6px;border-radius:4px;">JV#${esc(r.journal_id)}</span>`;
  }
  const isRec = jn.toUpperCase().startsWith('REC-');
  const style = isRec
    ? 'background:#dbeafe;color:#1e40af;'
    : 'background:#e5e7eb;color:#374151;';
  return `<span title="${esc(jn)}" style="${style}padding:2px 6px;border-radius:4px;font-family:monospace;">${esc(jn)}</span>`;
}

function renderPaymentsTable(rows) {
  const tbody = document.getElementById('tbody-payments');
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;color:#9ca3af;padding:16px;">Belum ada pembayaran.</td></tr>';
    document.getElementById('payTotalInfo').textContent = '';
    return;
  }
  const total = rows.reduce((s, r) => s + Number(r.amount_idr || 0), 0);

  tbody.innerHTML = rows.map(r => `
    <tr>
      <td data-label="Invoice" style="font-family:monospace;font-size:12px;">${esc(r.invoice?.invoice_no || '—')}</td>
      <td data-label="Partner">${esc(r.invoice?.partner?.name || '—')}</td>
      <td data-label="Tanggal">${fmtDate(r.payment_date)}</td>
      <td data-label="Jumlah" class="num" style="font-weight:600;">${
        r.amount_usd !== null && r.amount_usd !== undefined
          ? `USD ${fmt(r.amount_usd)}<div style="font-size:11px;color:#6b7280;font-weight:400;">Rp ${fmt(r.amount_idr)} @ ${fmt(r.exchange_rate_buy)}</div>`
          : `Rp ${fmt(r.amount_idr)}`
      }</td>
      <td data-label="Metode">${esc(r.method)}</td>
      <td data-label="Rekening" style="font-size:12px;">${esc(r.account?.code || '')} ${esc(r.account?.name || '')}</td>
      <td data-label="Ref" style="font-size:12px;">${esc(r.reference_no || '')}</td>
      <td data-label="Oleh" style="font-size:11px;color:#6b7280;">${r.created_at ? fmtTglWaktu(r.created_at) : '—'}</td>
      <td data-label="Jurnal" style="font-size:11px;">${journalBadge(r)}</td>
      <td data-label="Aksi">
        ${state.canDeletePayment
          ? `<button type="button" class="btn btn-danger" data-del-pay="${r.id}" data-del-jv="${r.journal_id || ''}" style="padding:4px 10px;font-size:12px;">Hapus</button>`
          : '—'}
      </td>
    </tr>
  `).join('');

  document.getElementById('payTotalInfo').textContent =
    `Menampilkan ${rows.length} pembayaran · Total: Rp ${fmt(total)}`;

  tbody.querySelectorAll('button[data-del-pay]').forEach(btn => {
    btn.addEventListener('click', () => deletePayment(Number(btn.dataset.delPay), btn.dataset.delJv || null));
  });
}

async function submitPayment() {
  const inv       = state.selectedInvoice;
  const date      = document.getElementById('pDate').value;
  const amountRaw = document.getElementById('pAmount').value;
  const method    = document.getElementById('pMethod').value;
  const bankCode  = document.getElementById('pAccount').value;
  const rateRaw   = document.getElementById('pRateBuy').value;
  const ref       = document.getElementById('pRef').value.trim() || null;
  const note      = document.getElementById('pNote').value.trim() || null;

  if (!inv)      { toast('Pilih invoice dulu', true); return; }
  if (!date)     { toast('Tanggal wajib diisi', true); return; }
  if (!bankCode) { toast('Pilih rekening dulu (wajib untuk auto-jurnal)', true); return; }

  const isUsd  = String(inv.currency || 'IDR').toUpperCase() === 'USD';
  // USD: jumlah diisi dalam USD (sisa dihitung dalam USD oleh RPC)
  const amount = isUsd ? parseNumberUsd(amountRaw) : parseNumberId(amountRaw);
  if (!amount || amount <= 0) { toast('Jumlah tidak valid', true); return; }

  let rateBuy = null;
  if (isUsd) {
    rateBuy = parseNumberId(rateRaw);
    if (!rateBuy || rateBuy <= 0) { toast('Kurs beli wajib diisi (> 0)', true); return; }
    if (!String(bankCode).startsWith('1-112') &&
        !confirm(`Rekening ${bankCode} bukan rekening USD. Tetap simpan penerimaan USD ke rekening ini?`)) {
      return;
    }
  }

  const btn = document.getElementById('pSaveBtn');
  btn.disabled = true;
  btn.textContent = 'Menyimpan...';

  const payload = {
    receipt_date: date,
    currency: isUsd ? 'USD' : 'IDR',
    bank_coa_code: bankCode,
    method,
    reference_no: ref,
    note,
    allocations: [{ invoice_no: inv.invoice_no, amount }]
  };
  if (isUsd) payload.exchange_rate_buy = rateBuy;

  const { data, error } = await supabase.rpc('add_sales_receipt_detail', { p_payload: payload });

  btn.disabled = false;
  btn.textContent = 'Simpan';

  if (error) { toast('Gagal: ' + error.message, true); return; }

  const jn = data?.journal_no ? ` · Jurnal ${data.journal_no}` : '';
  const fx = data && Math.abs(Number(data.selisih_kurs_idr || 0)) > 0.01
    ? ` · selisih kurs Rp ${fmt(data.selisih_kurs_idr)}`
    : '';
  toast('✓ Penerimaan tersimpan' + jn + fx);

  document.getElementById('pAmount').value = '';
  document.getElementById('pRef').value = '';
  document.getElementById('pNote').value = '';

  await loadPayments();

  // Pertahankan invoice terpilih: refresh sisa. Bila sudah lunas, kosongkan picker.
  const keepId = state.selectedInvoice?.id;
  if (!keepId) return;
  const res = await onInvoiceSelect(keepId);
  const sisaBaru = res ? (res.isUsd ? res.sisaUsd : res.sisa) : 0;
  if (!res || sisaBaru <= 0.005) {
    resetInvoicePicker('Invoice sudah lunas — ketik untuk memilih invoice lain.');
  }
}

async function deletePayment(paymentId, journalId) {
  const jv = journalId ? Number(journalId) : null;
  const msg = jv
    ? 'Hapus penerimaan ini? Jurnal REC-* beserta SELURUH pembayaran dalam jurnal tersebut akan dihapus dan status invoice dihitung ulang.'
    : 'Hapus pembayaran lama ini (tanpa jurnal)? Status invoice akan dihitung ulang.';
  if (!confirm(msg)) return;

  let error = null;
  if (jv) {
    const res = await supabase.rpc('delete_sales_receipt', { p_journal_id: jv });
    error = res.error;
    // Baris LAMA (add_historical_payment) memakai jurnal JV-*, bukan REC-*.
    // delete_sales_receipt menolaknya -> jatuh ke RPC lama (hapus 1 baris).
    if (error && /bukan jurnal penerimaan piutang/i.test(error.message || '')) {
      const res2 = await supabase.rpc('delete_historical_payment', { p_payment_id: paymentId });
      error = res2.error;
    }
  } else {
    const res2 = await supabase.rpc('delete_historical_payment', { p_payment_id: paymentId });
    error = res2.error;
  }

  if (error) { toast('Gagal: ' + error.message, true); return; }
  toast('✓ Pembayaran & jurnal dihapus');
  await loadPayments();
  if (state.selectedInvoice?.id) {
    await onInvoiceSelect(state.selectedInvoice.id);
  } else {
    await loadPaymentInvoices();
  }
}

function bindPaymentTab() {
  // --- Pencarian invoice (menggantikan <select> berisi ribuan opsi) ---
  const searchEl = document.getElementById('pInvoiceSearch');
  const box      = document.getElementById('pInvoiceResults');

  searchEl.addEventListener('input', () => {
    clearTimeout(pickerTimer);
    const term = searchEl.value;
    // Mengetik = melepas pilihan sebelumnya (id lama tidak boleh terbawa).
    document.getElementById('pInvoice').value = '';
    if (state.selectedInvoice) {
      state.selectedInvoice = null;
      document.getElementById('paymentSummaryCard').style.display = 'none';
      document.getElementById('pAmount').value = '';
    }
    setPickerHint('Mencari...');
    pickerTimer = setTimeout(() => { loadPaymentInvoices(term, true); }, 250);
  });

  searchEl.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { hidePickerList(); return; }
    if (e.key === 'Enter') {
      e.preventDefault();
      const first = box.querySelector('.combo-item');
      if (first) first.click();
    }
  });

  searchEl.addEventListener('focus', () => {
    if (box.innerHTML && box.dataset.hasResult === '1') box.style.display = 'block';
  });

  // Klik di luar picker menutup daftar hasil.
  document.addEventListener('click', (e) => {
    if (!box.contains(e.target) && e.target !== searchEl) hidePickerList();
  });

  // Rekening selalu wajib: add_sales_receipt butuh bank_coa_code untuk semua metode,
  // karena setiap penerimaan membuat jurnal Dr Bank / Cr Piutang.
  document.getElementById('pAccountWrap').style.display = '';

  document.getElementById('pSaveBtn').addEventListener('click', submitPayment);

  let timer;
  document.getElementById('paySearch').addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      state.payFilters.search = document.getElementById('paySearch').value;
      loadPayments();
    }, 350);
  });
  document.getElementById('payFrom').addEventListener('change', () => {
    state.payFilters.from = document.getElementById('payFrom').value;
    loadPayments();
  });
  document.getElementById('payTo').addEventListener('change', () => {
    state.payFilters.to = document.getElementById('payTo').value;
    loadPayments();
  });
  document.getElementById('payResetBtn').addEventListener('click', () => {
    state.payFilters = { search:'', from:'', to:'' };
    document.getElementById('paySearch').value = '';
    document.getElementById('payFrom').value = '';
    document.getElementById('payTo').value = '';
    loadPayments();
  });

  document.getElementById('pDate').value = new Date().toISOString().slice(0,10);
}

// ============================================================
// AGING
// ============================================================
async function loadAging() {
  const tbody = document.getElementById('tbody-aging');
  tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;color:#9ca3af;padding:16px;">Memuat...</td></tr>';
  try {
    const rows = await agingPiutang({});
    if (!rows.length) {
      tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;color:#9ca3af;padding:16px;">Tidak ada piutang.</td></tr>';
      return;
    }
    let t0 = 0, t31 = 0, t60 = 0, tAll = 0;
    tbody.innerHTML = rows.map(r => {
      t0 += r.b0_30; t31 += r.b31_60; t60 += r.b60p; tAll += r.total;
      return `
        <tr>
          <td data-label="Pelanggan">${esc(r.name)}</td>
          <td data-label="0–30 hari" class="num">${fmt(r.b0_30)}</td>
          <td data-label="31–60 hari" class="num">${fmt(r.b31_60)}</td>
          <td data-label="60+ hari" class="num">${fmt(r.b60p)}</td>
          <td data-label="Total" class="num" style="font-weight:600;">${fmt(r.total)}</td>
        </tr>`;
    }).join('') + `
      <tr style="background:#f9fafb;font-weight:600;">
        <td data-label="Pelanggan">TOTAL</td>
        <td data-label="0–30 hari" class="num">${fmt(t0)}</td>
        <td data-label="31–60 hari" class="num">${fmt(t31)}</td>
        <td data-label="60+ hari" class="num">${fmt(t60)}</td>
        <td data-label="Total" class="num">${fmt(tAll)}</td>
      </tr>`;
  } catch (err) {
    tbody.innerHTML = `<tr><td colspan="5" style="color:#dc2626;">${esc(err.message)}</td></tr>`;
  }
}

// ============================================================
// EXPORT CSV
// ============================================================
async function exportInvoices() {
  toast('Menyiapkan export invoice...');
  let q = supabase.from('historical_invoices')
    .select(`
      invoice_no, dev_date, due_date, terms_days_actual, terms_days_standard,
      currency, exchange_rate, subtotal, ppn_amount_idr, total_idr,
      partial_payment_idr, partial_payment_note,
      paid_date, paid_note, commission_idr, commission_note, commission_type,
      status, partner:partners!inner(name), sales_rep:sales_reps(code)
    `)
    .order('dev_date', { ascending: true })
    .order('invoice_no', { ascending: true });
  q = applyFilters(q);
  const { data, error } = await q;
  if (error) { toast('Gagal: ' + error.message, true); return; }

  const headers = [
    'invoice_no','partner','sales','dev_date','due_date',
    'terms_actual','terms_std','currency','exchange_rate',
    'subtotal','ppn_idr','total_idr',
    'partial_payment_idr','partial_payment_note',
    'paid_date','paid_note','commission_idr','commission_note','commission_type','status'
  ];
  const rows = (data || []).map(r => [
    r.invoice_no, r.partner?.name, r.sales_rep?.code, r.dev_date, r.due_date,
    r.terms_days_actual, r.terms_days_standard, r.currency, r.exchange_rate,
    r.subtotal, r.ppn_amount_idr, r.total_idr,
    r.partial_payment_idr, r.partial_payment_note,
    r.paid_date, r.paid_note, r.commission_idr, r.commission_note, r.commission_type, r.status
  ]);
  const ts = new Date().toISOString().slice(0,10).replace(/-/g,'');
  downloadCSV(`historical-invoices-${ts}.csv`, headers, rows);
  toast(`✓ Export ${rows.length} invoice`);
}

async function exportLines() {
  toast('Menyiapkan export line...');
  let q = supabase.from('historical_invoices')
    .select('id, invoice_no, dev_date, currency, partner:partners!inner(name)')
    .order('dev_date', { ascending: true });
  q = applyFilters(q);
  const { data: invs, error: e1 } = await q;
  if (e1) { toast('Gagal: ' + e1.message, true); return; }
  if (!invs || !invs.length) { toast('Tidak ada data'); return; }

  const ids = invs.map(i => i.id);
  const allLines = [];
  for (let i = 0; i < ids.length; i += 200) {
    const chunk = ids.slice(i, i + 200);
    const { data: lines, error: e2 } = await supabase
      .from('historical_invoice_lines')
      .select(`
        invoice_id, line_no, display_name, qty, qty_unit,
        packaging_isi_kg, packaging_isi_ltr, total_kg, total_ltr,
        unit_price, line_total, exchange_rate, ppn_rate, ppn_amount_idr, remark,
        item:items!inner(sku, name)
      `)
      .in('invoice_id', chunk)
      .order('invoice_id').order('line_no');
    if (e2) { toast('Gagal: ' + e2.message, true); return; }
    allLines.push(...(lines || []));
  }

  const invMap = {};
  invs.forEach(i => { invMap[i.id] = i; });

  const headers = [
    'invoice_no','partner','dev_date','currency','line_no','sku','display_name',
    'qty','qty_unit','isi_kg','isi_ltr','total_kg','total_ltr',
    'unit_price','line_total','exchange_rate','ppn_rate','ppn_idr','remark'
  ];
  const rows = allLines.map(l => {
    const inv = invMap[l.invoice_id] || {};
    return [
      inv.invoice_no, inv.partner?.name, inv.dev_date, inv.currency,
      l.line_no, l.item?.sku, l.display_name || l.item?.name,
      l.qty, l.qty_unit,
      l.packaging_isi_kg, l.packaging_isi_ltr, l.total_kg, l.total_ltr,
      l.unit_price, l.line_total, l.exchange_rate, l.ppn_rate, l.ppn_amount_idr, l.remark
    ];
  });
  const ts = new Date().toISOString().slice(0,10).replace(/-/g,'');
  downloadCSV(`historical-lines-${ts}.csv`, headers, rows);
  toast(`✓ Export ${rows.length} line`);
}

// ============================================================
// BIND FILTER (invoice)
// ============================================================
function bindFilters() {
  const bind = (id, key) => {
    document.getElementById(id).addEventListener('change', () => {
      state.filters[key] = document.getElementById(id).value;
      state.page = 1;
      loadInvoices();
    });
  };
  bind('fPartner', 'partner_id');
  bind('fSales', 'sales_rep_id');
  bind('fStatus', 'status');
  bind('fCurrency', 'currency');
  bind('fFrom', 'from');
  bind('fTo', 'to');

  let timer;
  document.getElementById('fSearch').addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      state.filters.search = document.getElementById('fSearch').value;
      state.page = 1;
      loadInvoices();
    }, 350);
  });

  document.getElementById('fResetBtn').addEventListener('click', () => {
    state.filters = { search:'', partner_id:'', sales_rep_id:'', status:'', currency:'', from:'', to:'' };
    ['fSearch','fPartner','fSales','fStatus','fCurrency','fFrom','fTo'].forEach(id => {
      document.getElementById(id).value = '';
    });
    state.page = 1;
    loadInvoices();
  });
}

// ============================================================
// v11.108.1 — TAB "INVOICE BARU" (invoice penjualan dari SO -> DO)
// Sumber: view public.v_sales_invoice (SQL/SQL-v11.108-invoice-penjualan.sql).
// Baris invoice dibuat OTOMATIS oleh trigger saat DO di-Mark Delivered
// (jurnal penjualan saat itu juga terbentuk). Tab ini READ-ONLY:
// cetak memakai halaman invoice-print.html?id=<so_id>.
// ============================================================
const SO_PAGE_LIMIT = 500;
const SO_COLSPAN = 13;

// v11.112 — nomor urut SO/invoice (4 digit terakhir).
// Nomor DO LAMA memakai counter terpisah (do_seq) sehingga bisa berbeda dari
// nomor SO; kolom "No. Urut SO" ditampilkan agar perbedaan itu tidak
// menyesatkan. Generator DO baru sudah sepadan (SQL-v11.112).
function urutDokumen(no) {
  const m = String(no || '').match(/(\d+)\s*$/);
  return m ? m[1].padStart(4, '0') : '—';
}

async function loadSoInvoices() {
  const tbody = document.getElementById('tbody-so-invoices');
  if (!tbody) return;
  tbody.innerHTML = `<tr><td colspan="${SO_COLSPAN}" style="text-align:center;color:#9ca3af;padding:16px;">Memuat...</td></tr>`;

  const f = state.soFilters;
  let q = supabase
    .from('v_sales_invoice')
    .select('id, invoice_no, so_id, so_no, do_no, partner_name, dev_date, due_date, total_idr, paid_idr, sisa_idr, status, journal_no, hist_id', { count: 'exact' })
    .order('dev_date', { ascending: false })
    .order('invoice_no', { ascending: false })
    .limit(SO_PAGE_LIMIT);

  const term = sanitizeTerm(f.search);
  if (term) {
    q = q.or(`invoice_no.ilike.%${term}%,partner_name.ilike.%${term}%,so_no.ilike.%${term}%,do_no.ilike.%${term}%`);
  }
  if (f.status) q = q.eq('status', f.status);
  if (f.from)   q = q.gte('dev_date', f.from);
  if (f.to)     q = q.lte('dev_date', f.to);

  const { data, error, count } = await q;
  if (error) {
    console.error('[piutang-page] v_sales_invoice:', error);
    const belumAda = error.code === '42P01' || /does not exist|schema cache/i.test(error.message || '');
    tbody.innerHTML = `<tr><td colspan="${SO_COLSPAN}" style="text-align:center;color:#dc2626;padding:16px;">${
      belumAda
        ? 'Tabel invoice penjualan belum ada di database. Jalankan dulu <b>SQL/SQL-v11.108-invoice-penjualan.sql</b> di Supabase SQL Editor, lalu muat ulang halaman ini.'
        : 'Error: ' + esc(error.message)
    }</td></tr>`;
    const infoEl = document.getElementById('soInfo');
    if (infoEl) infoEl.textContent = '';
    return;
  }

  const rows = data || [];
  renderSoInvoices(rows);

  const total = rows.reduce((s, r) => s + Number(r.total_idr || 0), 0);
  const paid  = rows.reduce((s, r) => s + Number(r.paid_idr  || 0), 0);
  const sisa  = rows.reduce((s, r) => s + Number(r.sisa_idr  || 0), 0);
  const totalRow = count ?? rows.length;
  document.getElementById('soSumCount').textContent = fmtInt(totalRow);
  document.getElementById('soSumTotal').textContent = fmt(total);
  document.getElementById('soSumPaid').textContent  = fmt(paid);
  document.getElementById('soSumSisa').textContent  = fmt(sisa);
  document.getElementById('soInfo').textContent =
    `Menampilkan ${rows.length} dari ${totalRow} invoice penjualan` +
    (rows.length >= SO_PAGE_LIMIT ? ' (maksimal 500 baris — persempit filter tanggal)' : '');
}

function renderSoInvoices(rows) {
  const tbody = document.getElementById('tbody-so-invoices');
  if (!tbody) return;
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="${SO_COLSPAN}" style="text-align:center;color:#9ca3af;padding:16px;">Belum ada invoice penjualan. Invoice otomatis dibuat saat DO di-Mark Delivered.</td></tr>`;
    return;
  }
  tbody.innerHTML = rows.map(r => {
    const sisa = Number(r.sisa_idr || 0);
    const sisaColor = sisa > 0.005 ? '#dc2626' : '#065f46';
    return `
    <tr>
      <td data-label="Invoice No" style="font-family:monospace;font-size:12px;">${esc(r.invoice_no)}</td>
      <td data-label="SO" style="font-family:monospace;font-size:12px;">${esc(r.so_no || '—')}</td>
      <td data-label="No. Urut SO" style="font-family:monospace;font-size:12px;color:#374151;"
          title="Nomor urut SO/invoice. Nomor DO lama memakai counter sendiri (do_seq) sehingga bisa berbeda.">${esc(urutDokumen(r.so_no || r.invoice_no))}</td>
      <td data-label="DO" style="font-family:monospace;font-size:12px;"
          title="Nomor DO. DO lama memakai counter terpisah dari SO (lihat kolom No. Urut SO).">${esc(r.do_no || '—')}</td>
      <td data-label="Partner">${esc(r.partner_name || '—')}</td>
      <td data-label="Tanggal">${fmtDate(r.dev_date)}</td>
      <td data-label="Jatuh Tempo">${fmtDate(r.due_date)}</td>
      <td data-label="Total" class="num">${fmt(r.total_idr)}</td>
      <td data-label="Dibayar" class="num">${fmt(r.paid_idr)}</td>
      <td data-label="Sisa" class="num" style="font-weight:600;color:${sisaColor};">${fmt(r.sisa_idr)}</td>
      <td data-label="Status">${statusBadge(r.status)}</td>
      <td data-label="Jurnal" style="font-family:monospace;font-size:11px;">${esc(r.journal_no || '—')}</td>
      <td data-label="Aksi" style="white-space:nowrap;">
        ${(state.canCreatePayment && r.hist_id && ['posted','partial'].includes(String(r.status || '').toLowerCase()))
          ? `<button type="button" class="btn btn-primary" style="padding:4px 10px;font-size:12px;margin-right:4px;"
                     data-pay-hist="${r.hist_id}">💰 Bayar</button>`
          : ''}
        ${(state.canNoteInvoice && r.so_id && String(r.status || '').toLowerCase() !== 'void')
          ? `<button type="button" class="btn btn-secondary" style="padding:4px 10px;font-size:12px;margin-right:4px;background:#ede9fe;color:#5b21b6;"
                     title="Tulis catatan yang tercetak di blok Catatan invoice"
                     data-note-so="${r.so_id}">📝 Catatan</button>`
          : ''}
        <button type="button" class="btn btn-secondary" style="padding:4px 10px;font-size:12px;"
                data-print-so="${r.so_id}">🖨 Cetak</button>
      </td>
    </tr>`;
  }).join('');

  tbody.querySelectorAll('[data-pay-hist]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const histId = Number(btn.dataset.payHist);
      if (!histId) return;
      await bayarDariDetail(histId);
    });
  });

  tbody.querySelectorAll('[data-print-so]').forEach(btn => {
    btn.addEventListener('click', () => {
      const soId = Number(btn.dataset.printSo);
      if (!soId) return;
      window.open(`./invoice-print.html?id=${soId}&v=11.169`, '_blank');
    });
  });

  // v11.136 — catatan invoice (RPC set_invoice_note)
  tbody.querySelectorAll('[data-note-so]').forEach(btn => {
    btn.addEventListener('click', () => openInvoiceNote(btn));
  });
}

// ============================================================
// v11.136 — CATATAN INVOICE (sales_orders.invoice_note)
// Editor tampil sebagai baris <tr> tepat di bawah baris invoice yang diklik
// (tidak memakai modal). Disimpan lewat RPC set_invoice_note:
//   * guard izin invoice.note (gudang/finance/supervisor/admin+/superadmin)
//   * hanya SO approved/delivered/posted
//   * mirror ke sales_invoices.note bila baris invoice sudah ada
// ============================================================
const INVOICE_NOTE_MAX = 1000;

async function openInvoiceNote(btn) {
  if (!state.canNoteInvoice) { toast('Tidak ada akses menulis catatan invoice', true); return; }

  const soId = Number(btn.dataset.noteSo);
  if (!soId) return;

  const tr = btn.closest('tr');
  if (!tr) return;

  const next = tr.nextElementSibling;
  if (next && next.hasAttribute('data-note-row')) {
    const ta = next.querySelector('textarea');
    if (ta) ta.focus();
    return;
  }

  let current = '';
  try {
    const { data, error } = await supabase
      .from('sales_orders')
      .select('invoice_note')
      .eq('id', soId)
      .single();
    if (error) throw error;
    current = (data && data.invoice_note) ? data.invoice_note : '';
  } catch (err) {
    toast('Gagal memuat catatan: ' + (err.message || err), true);
    return;
  }

  const row = document.createElement('tr');
  row.setAttribute('data-note-row', '1');
  row.innerHTML = `
    <td colspan="${SO_COLSPAN}" data-label="Catatan" style="background:#f5f3ff;border-top:none;">
      <label style="display:block;font-size:12px;font-weight:600;color:#374151;margin-bottom:4px;">
        Catatan Invoice
        <span style="font-weight:400;color:#6b7280;">(tercetak di blok "Catatan" invoice, maks ${INVOICE_NOTE_MAX} karakter — kosongkan untuk menghapus)</span>
      </label>
      <textarea class="input" rows="3" maxlength="${INVOICE_NOTE_MAX}"
                style="width:100%;box-sizing:border-box;font-size:13px;resize:vertical;"
                placeholder="mis. Pembayaran via transfer BCA a.n. PT Sanno."></textarea>
      <div style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap;align-items:center;">
        <button type="button" class="btn btn-primary" style="padding:5px 12px;font-size:12px;" data-note-save>Simpan Catatan</button>
        <button type="button" class="btn btn-secondary" style="padding:5px 12px;font-size:12px;" data-note-cancel>Batal</button>
        <span style="font-size:11px;color:#6b7280;" data-note-hint></span>
      </div>
    </td>`;
  tr.after(row);

  const ta      = row.querySelector('textarea');
  const hint    = row.querySelector('[data-note-hint]');
  const btnSave = row.querySelector('[data-note-save]');

  ta.value = current;
  const updHint = () => { hint.textContent = `${ta.value.length}/${INVOICE_NOTE_MAX}`; };
  ta.addEventListener('input', updHint);
  updHint();
  ta.focus();

  row.querySelector('[data-note-cancel]').addEventListener('click', () => row.remove());

  btnSave.addEventListener('click', async () => {
    const teks = ta.value.trim();
    const labelAsli = btnSave.textContent;
    btnSave.disabled = true;
    btnSave.textContent = 'Menyimpan...';
    try {
      const { data, error } = await supabase.rpc('set_invoice_note', {
        p_so_id: soId,
        p_note: teks ? teks : null
      });
      if (error) throw error;
      if (data && data.changed === false) toast('Catatan tidak berubah');
      else toast('✓ Catatan invoice disimpan');
      await loadSoInvoices();
    } catch (err) {
      btnSave.disabled = false;
      btnSave.textContent = labelAsli;
      const msg = String((err && err.message) || err);
      const saran = /could not find the function|schema cache|does not exist/i.test(msg)
        ? ' — jalankan SQL/SQL-v11.136-note-do-invoice.sql'
        : '';
      toast('Gagal: ' + msg + saran, true);
    }
  });
}

// Filter + export tab Invoice Baru
function bindSoFilters() {
  const reload = () => loadSoInvoices();
  let timer;
  document.getElementById('soSearch').addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      state.soFilters.search = document.getElementById('soSearch').value;
      reload();
    }, 350);
  });
  document.getElementById('soStatus').addEventListener('change', () => {
    state.soFilters.status = document.getElementById('soStatus').value;
    reload();
  });
  document.getElementById('soFrom').addEventListener('change', () => {
    state.soFilters.from = document.getElementById('soFrom').value;
    reload();
  });
  document.getElementById('soTo').addEventListener('change', () => {
    state.soFilters.to = document.getElementById('soTo').value;
    reload();
  });
  document.getElementById('soResetBtn').addEventListener('click', () => {
    state.soFilters = { search: '', status: '', from: '', to: '' };
    ['soSearch', 'soStatus', 'soFrom', 'soTo'].forEach(id => {
      document.getElementById(id).value = '';
    });
    reload();
  });
  document.getElementById('soExportBtn').addEventListener('click', exportSoInvoices);
}

async function exportSoInvoices() {
  if (!state.canExport) { toast('Tidak ada akses export', true); return; }
  const { data, error } = await supabase
    .from('v_sales_invoice')
    .select('invoice_no, so_no, do_no, partner_name, dev_date, due_date, total_idr, paid_idr, sisa_idr, status, journal_no')
    .order('dev_date', { ascending: false })
    .limit(5000);
  if (error) { toast('Gagal export: ' + error.message, true); return; }
  const headers = ['invoice_no', 'so_no', 'urut_so', 'do_no', 'partner', 'dev_date', 'due_date',
                   'total_idr', 'paid_idr', 'sisa_idr', 'status', 'journal_no'];
  const rows = (data || []).map(r => [
    r.invoice_no, r.so_no, urutDokumen(r.so_no || r.invoice_no), r.do_no, r.partner_name, r.dev_date, r.due_date,
    r.total_idr, r.paid_idr, r.sisa_idr, r.status, r.journal_no
  ]);
  const ts = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  downloadCSV(`invoice-so-${ts}.csv`, headers, rows);
  toast(`✓ Export ${rows.length} invoice SO`);
}

// ============================================================
// INIT
// ============================================================

(async () => {
  const user = await requireAuth();
  if (!user) return;

  const role = await requirePageAccess('piutang');
  if (!role) return;

  document.getElementById('logoutBtn').addEventListener('click', logout);

  await preloadPermissions();
  await renderNav(document.getElementById('mainNav'), 'piutang');

  state.canViewInvoice   = await hasPermission('historical.view');
  state.canViewAging     = await hasPermission('reports.aging_piutang');
  state.canExport        = await hasPermission('historical.export');
  state.canViewPayment   = await hasPermission('historical.view');
  state.canCreatePayment = await hasPermission('historical.payment.create');
  state.canDeletePayment = await hasPermission('historical.payment.delete');
  // v11.66 — tautan jurnal di detail pembayaran hanya untuk role yang boleh
  // membuka halaman Jurnal (dicek lewat page_access, bukan tabel permissions).
  state.canViewJournal   = await canAccess('journal');
  // v11.108 — tab "Invoice Baru" memakai izin piutang yang sudah ada.
  // Dipakai hasAnyPermission supaya tab tetap muncul untuk role yang punya
  // historical.view (izin tab Invoice lama) walau role tsb belum diberi
  // finance.piutang.view (key itu hanya dipakai kartu piutang dashboard).
  state.canViewSoInvoice = await hasAnyPermission(['finance.piutang.view', 'historical.view']);
  // v11.136 — tombol "📝 Catatan" di tab Invoice Baru (RPC set_invoice_note).
  state.canNoteInvoice   = await hasPermission('invoice.note');

  const tabPerms = {
    invoice:      state.canViewInvoice,
    'invoice-so': state.canViewSoInvoice,
    payment:      state.canViewPayment,
    aging:        state.canViewAging
  };
  let firstAllowed = null;
  document.querySelectorAll('.tabs button').forEach(btn => {
    const tab = btn.dataset.tab;
    if (tab === 'commission') {
      if (!firstAllowed) firstAllowed = tab;
      return;
    }
    if (tabPerms[tab] === false) {
      btn.style.display = 'none';
    } else {
      // v11.108 — tab yang diizinkan harus DITAMPILKAN (beberapa tab punya
      // style="display:none" inline di HTML, mis. Invoice Baru).
      btn.style.display = '';
      if (tabPerms[tab] === true && !firstAllowed) firstAllowed = tab;
    }
  });

  if (!firstAllowed) {
    document.body.innerHTML = '<div style="padding:40px;text-align:center;color:#dc2626;">Anda tidak punya akses ke tab mana pun di halaman ini.</div>';
    return;
  }

  document.querySelectorAll('.tabs button').forEach(b => b.classList.remove('active'));
  document.querySelectorAll('.tab-panel').forEach(p => p.style.display = 'none');
  document.querySelector(`.tabs button[data-tab="${firstAllowed}"]`).classList.add('active');
  document.getElementById('tab-' + firstAllowed).style.display = 'block';
  state.activeTab = firstAllowed;

  bindTabs();
  bindFilters();
  bindSoFilters();
  bindPaymentTab();

  const formCard = document.getElementById('paymentFormCard');
  formCard.style.display = state.canCreatePayment ? 'block' : 'none';

  document.getElementById('exportInvBtn').style.display = state.canExport ? 'inline-block' : 'none';
  document.getElementById('exportLineBtn').style.display = state.canExport ? 'inline-block' : 'none';
  document.getElementById('soExportBtn').style.display  = state.canExport ? 'inline-block' : 'none';
  document.getElementById('exportInvBtn').addEventListener('click', exportInvoices);
  document.getElementById('exportLineBtn').addEventListener('click', exportLines);
  document.getElementById('detailCloseBtn').addEventListener('click', closeDetail);
  document.getElementById('detailModal').addEventListener('click', (e) => {
    if (e.target.id === 'detailModal') closeDetail();
  });

  await loadFilterOptions();
  await loadBankAccounts();

  // v11.90 — finance (serta admin/superadmin) boleh menambah pelanggan baru
  // langsung dari halaman ini. Master tetap hanya untuk admin/superadmin.
  mountQuickAddPartner({
    button: document.getElementById('addPartnerBtn'),
    role,
    onToast: (msg) => toast(msg),
    onCreated: async () => {
      await fillPartnerFilter();   // pelanggan baru langsung muncul di filter
    }
  });

  if (state.activeTab === 'invoice') await loadInvoices();
  else if (state.activeTab === 'invoice-so') await loadSoInvoices();
  else if (state.activeTab === 'aging') await loadAging();
  else if (state.activeTab === 'payment' && state.canViewPayment) {
    await loadPaymentInvoices();
    state.paymentsLoaded = true;
    await loadPayments();
  }
})();