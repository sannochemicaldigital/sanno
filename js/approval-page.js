// js/approval-page.js
import { requireAuth, logout, getCurrentRole, getSetting } from './auth.js';
import { renderNav, requirePageAccess } from './access.js';
import { hasPermission } from './permissions.js';
import {
  listPendingApprovals, approveSO, rejectSO, voidSO, getSOLines,
  listPendingPaymentRequests, getPRDetail,
  approvePaymentRequest, rejectPaymentRequest
} from './approval.js';
import { getVendorRequestInfo } from './payment-request.js';

// v11.133 — reject SO mengembalikan status ke DRAFT (bisa diedit & diajukan
// ulang oleh sales); lihat SQL-v11.133. Label PPN tetap seperti v11.126.
// v11.137 — badge/panel SO harga include PPN (sales_orders.ppn_included):
// tarif PPN dihitung terhadap DPP (grand total - PPN), bukan total_amount.
const BUILD = 'v11.137';
document.body.dataset.build = BUILD;
console.log('[approval-page] build', BUILD);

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
function fmtNum(n) { return Number(n || 0).toLocaleString('id-ID', { maximumFractionDigits: 2 }); }

// ============================================================
// v11.124 — SO multi-valuta (USD).
// Nominal SO ditampilkan dalam mata uangnya sendiri (grand_total), sedangkan
// nilai rupiah setara memakai grand_total_idr yang dihitung RPC (v11.121).
// Approver WAJIB melihat kurs: jangan approve SO USD tanpa tahu kursnya.
// ============================================================
function soCur(so) {
  const c = String(so?.currency || 'IDR').trim().toUpperCase();
  return c === 'USD' ? 'USD' : 'IDR';
}
function fmtCur(n, cur = 'IDR') {
  const v = Number(n || 0);
  if (String(cur || 'IDR').trim().toUpperCase() === 'USD') {
    return 'USD ' + v.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  return 'Rp ' + v.toLocaleString('id-ID');
}
function fmtKurs(n) {
  return 'Rp ' + Number(n || 0).toLocaleString('id-ID', { maximumFractionDigits: 4 });
}
function curBadge(so) {
  const cur = soCur(so);
  if (cur !== 'USD') return '';
  // v11.125 — badge EKSPOR dihapus: semua penjualan lokal, PPN tetap dipungut.
  return ` <span style="background:#dbeafe;color:#1e40af;padding:2px 6px;border-radius:4px;font-size:11px;font-weight:600;">USD</span>`;
}
// v11.131 — badge untuk SO tanpa PPN (sales_orders.is_export dipakai kembali
// sebagai penanda "tanpa PPN"; berlaku untuk IDR maupun USD).
function nonPpnBadge(so) {
  if (!so?.is_export) return '';
  return ` <span style="background:#fef3c7;color:#92400e;padding:2px 6px;border-radius:4px;font-size:11px;font-weight:600;">TANPA PPN</span>`;
}
// v11.137 — badge SO dengan harga jual SUDAH termasuk PPN
// (sales_orders.ppn_included; lihat SQL-v11.137).
function includePpnBadge(so) {
  if (!so?.ppn_included) return '';
  return ` <span style="background:#dbeafe;color:#1e40af;padding:2px 6px;border-radius:4px;font-size:11px;font-weight:600;" title="Harga jual sudah termasuk PPN">INCL. PPN</span>`;
}
// Baris kecil "kurs + setara rupiah" untuk SO valas.
// grand_total_idr = 0 (data lama) → hitung sendiri grand_total × kurs.
function idrEquiv(so) {
  const v = Number(so?.grand_total_idr || 0);
  if (v) return v;
  return Number(so?.grand_total || 0) * Number(so?.exchange_rate || 1);
}
// v11.125 — PPN dalam rupiah: kolom ppn_amount_idr (SQL-v11.120) hasil
// ppn_amount × kurs; data lama tanpa kolom itu dihitung sendiri.
function ppnIdr(so) {
  const v = Number(so?.ppn_amount_idr || 0);
  if (v) return v;
  return Number(so?.ppn_amount || 0) * Number(so?.exchange_rate || 1);
}
// v11.126 — TARIF PPN UNTUK LABEL.
// sales_orders TIDAK punya kolom ppn_rate (DDL SQL-06; SQL-v11.120 hanya
// menambah currency / exchange_rate / is_export / *_idr). Kolom ppn_rate hanya
// ada di purchase_orders dan historical_invoice_lines, sehingga
// Number(so.ppn_rate || 0) SELALU 0 -> panel approval menulis "PPN 0%"
// padahal ppn_amount sudah 11%. Tarif di bawah HANYA untuk label; nominal
// tetap memakai ppn_amount / ppn_amount_idr (tidak ada angka yang berubah).
let ppnRateSetting = 0;   // app_settings.ppn_rate, dimuat sekali saat init
// v11.137 — dasar tarif = DPP, bukan total_amount. Untuk SO harga include PPN
// total_amount SUDAH termasuk PPN, sehingga ppn/total hanya 9,91%.
function dppOf(so) {
  const grand = Number(so?.grand_total || 0);
  const ppn   = Number(so?.ppn_amount || 0);
  if (so?.ppn_included) return Math.max(Math.round((grand - ppn) * 100) / 100, 0);
  return Number(so?.total_amount || 0);
}
function ppnRateOf(so) {
  const total = dppOf(so);
  const ppn   = Number(so?.ppn_amount || 0);
  if (!(total > 0) || !(ppn > 0)) return 0;   // PPN 0 / belum dihitung: jangan mengarang tarif
  const derived = (ppn / total) * 100;
  // Pembulatan nominal bisa memunculkan "11,11%" -> pakai tarif pengaturan
  // bila selisihnya hanya pembulatan.
  if (ppnRateSetting > 0 && Math.abs(derived - ppnRateSetting) <= 0.5) return ppnRateSetting;
  return Math.round(derived * 100) / 100;
}
function ppnLabel(so) {
  const r = ppnRateOf(so);
  if (!(r > 0)) return 'PPN';
  return 'PPN ' + r.toLocaleString('id-ID', { maximumFractionDigits: 2 }) + '%';
}
function kursInfoHtml(so) {
  if (soCur(so) !== 'USD') return '';
  return `<div style="color:#6b7280;font-size:11px;white-space:nowrap;">@ ${fmtKurs(so.exchange_rate)} · ${fmt(idrEquiv(so))}</div>`;
}
// Label singkat untuk dialog confirm/prompt: "SO-… (USD 11,10 @ Rp 18.263)".
function soLabel(so) {
  if (!so?.so_no) return 'SO ini';
  if (soCur(so) !== 'USD') return String(so.so_no);
  const usd = Number(so.grand_total || 0).toLocaleString('id-ID', { maximumFractionDigits: 2 });
  return `${so.so_no} (USD ${usd} @ ${fmtKurs(so.exchange_rate)})`;
}
function fmtDate(iso) {
  if (!iso) return '—';
  const p = String(iso).slice(0, 10).split('-');
  return p.length === 3 ? `${p[2]}/${p[1]}/${p[0]}` : String(iso);
}
function fmtDateTime(ts) {
  if (!ts) return '—';
  try { return new Date(ts).toLocaleString('id-ID'); } catch { return String(ts); }
}

let currentRole = null;
let myUserId = null;    // id user login — aturan maker-checker PR
let currentMode = 'supervisor_only';
let perms = { approve: false, reject: false, void: false, prView: false, prApprove: false };

// Tab aktif: 'so' (Sales Order) atau 'pr' (Payment Request)
let activeTab = 'so';
let soRows = [];        // baris SO terakhir yang dimuat
let prRows = [];        // baris Payment Request terakhir yang dimuat
const prCache = {};     // { prId: { header, lines, summary } }

// Cache lines per SO: { soId: { loading, lines, error } }
const linesCache = {};

(async () => {
  const user = await requireAuth();
  if (!user) return;
  myUserId = user.id;

  currentRole = await requirePageAccess('approval');
  if (!currentRole) return;

  document.getElementById('logoutBtn').addEventListener('click', logout);
  await renderNav(document.getElementById('mainNav'), 'approval');

  perms.approve = await hasPermission('sales.order.approve');
  perms.reject  = await hasPermission('sales.order.reject');
  perms.void    = await hasPermission('sales.order.void');
  perms.prView = await hasPermission('finance.payment_request.view');
  perms.prApprove = await hasPermission('finance.payment_request.approve');

  // Tab Payment Request hanya untuk yang punya izin lihat / approve PR.
  if (!perms.prView && !perms.prApprove) {
    const tabPr = document.querySelector('#approvalTabs button[data-tab="pr"]');
    if (tabPr) tabPr.style.display = 'none';
  }

  currentMode = await getSetting('so_approval_mode') || 'supervisor_only';
  // v11.126 — tarif PPN dari pengaturan, dipakai hanya untuk LABEL (ppnLabel()).
  // Nominal PPN tetap dari ppn_amount / ppn_amount_idr.
  ppnRateSetting = Number(await getSetting('ppn_rate')) || 0;
  document.getElementById('approvalModeInfo').innerHTML =
    currentMode === 'supervisor_only'
      ? '<b>Mode:</b> Supervisor saja — cukup 1 supervisor approve.'
      : '<b>Mode:</b> Finance + Supervisor (paralel) — kedua role harus approve.';

  wireTabs();
  showTab('so');
  await refreshAll();
})();

// ============================================================
// TAB: Sales Order / Payment Request
// ============================================================
function wireTabs() {
  document.querySelectorAll('#approvalTabs button[data-tab]').forEach(btn => {
    btn.addEventListener('click', () => showTab(btn.dataset.tab));
  });
}

function showTab(tab) {
  activeTab = tab === 'pr' ? 'pr' : 'so';
  document.querySelectorAll('#approvalTabs button[data-tab]').forEach(b => {
    b.classList.toggle('active', b.dataset.tab === activeTab);
  });
  document.getElementById('approvalList').style.display = activeTab === 'so' ? '' : 'none';
  document.getElementById('prApprovalList').style.display = activeTab === 'pr' ? '' : 'none';
  document.getElementById('approvalModeInfo').style.display = activeTab === 'so' ? '' : 'none';
}

function setTabBadge(id, n) {
  const el = document.getElementById(id);
  if (!el) return;
  el.textContent = String(n || 0);
  el.style.display = (n || 0) > 0 ? '' : 'none';
}

function updateTabBadges() {
  setTabBadge('badgeSo', soRows.filter(s => s.status === 'pending_approval').length);
  setTabBadge('badgePr', prRows.length);
}

// Muat ulang SO + PR, segarkan badge tab & badge menu nav.
async function refreshAll() {
  await Promise.all([renderList(), loadPRList()]);
  updateTabBadges();
  try {
    await renderNav(document.getElementById('mainNav'), 'approval');
  } catch (e) {
    // badge nav hanya pelengkap; kegagalan di sini tidak boleh memblokir halaman
  }
}

// ============================================================
// RENDER LIST
// ============================================================
async function renderList() {
  const wrap = document.getElementById('approvalList');
  wrap.innerHTML = '<div style="color:#9ca3af;font-size:13px;">Memuat...</div>';
  try {
    const list = await listPendingApprovals();
    const filtered = list.filter(so =>
      so.status === 'pending_approval' || so.status === 'approved'
    );
    soRows = filtered;

    if (!filtered.length) {
      wrap.innerHTML = '<div style="color:#9ca3af;font-size:13px;">Tidak ada SO yang perlu diproses.</div>';
      return;
    }

    const statusBadge = s => {
      const colors = {
        pending_approval: '#fef3c7|#92400e',
        approved:         '#dbeafe|#1e40af'
      };
      const [bg, fg] = (colors[s] || '#e5e7eb|#374151').split('|');
      return `<span style="background:${bg};color:${fg};padding:2px 8px;border-radius:4px;font-size:11px;font-weight:600;text-transform:uppercase;">${esc(s)}</span>`;
    };

    wrap.innerHTML = filtered.map(so => {
      // v11.124 — nominal & setara rupiah mengikuti mata uang SO.
      const cur = soCur(so);
      const buttons = [];
      if (so.status === 'pending_approval') {
        const financeApproved = so.approved_finance_at != null;
        const supervisorApproved = so.approved_supervisor_at != null;
        const needFinance = currentMode === 'finance_and_supervisor';

        let canApproveThis = false;
        if (perms.approve) {
          if (currentRole === 'finance' && needFinance && !financeApproved) canApproveThis = true;
          if (currentRole !== 'finance' && !supervisorApproved) canApproveThis = true;
        }

        if (canApproveThis) {
          buttons.push(`<button class="btn btn-primary" style="padding:6px 12px;font-size:12px;" data-approve="${so.id}">Approve</button>`);
        }
        if (perms.reject) {
          buttons.push(`<button class="btn btn-danger" style="padding:6px 12px;font-size:12px;" data-reject="${so.id}">Reject</button>`);
        }

        const info = [];
        if (needFinance) info.push(`Finance: ${financeApproved ? '✓' : '⏳'}`);
        info.push(`Supervisor: ${supervisorApproved ? '✓' : '⏳'}`);
        buttons.unshift(`<span style="font-size:12px;color:#6b7280;">${info.join(' · ')}</span>`);
      } else if (so.status === 'approved') {
        if (perms.void) {
          buttons.push(`<button class="btn btn-secondary" style="padding:6px 12px;font-size:12px;background:#fef3c7;color:#92400e;" data-void="${so.id}">Void</button>`);
        }
      }

      return `
        <div class="journal-list-item" data-so-id="${so.id}">
          <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;">
            <div>
              <b>${esc(so.so_no)}</b> ${statusBadge(so.status)}${curBadge(so)}${includePpnBadge(so)}${nonPpnBadge(so)}<br>
              <span style="font-size:13px;">${esc(so.partners?.name || '')} · ${esc(so.profiles?.full_name || so.profiles?.email || '')}</span>
            </div>
            <div style="text-align:right;font-size:13px;">
              <div>${fmtCur(so.grand_total, cur)}</div>
              ${kursInfoHtml(so)}
              <div style="color:#6b7280;font-size:12px;">${so.so_date}</div>
            </div>
          </div>
          ${so.status === 'approved' ? '<div style="font-size:12px;color:#6b7280;margin-top:4px;">Menunggu gudang mark delivered.</div>' : ''}
          <div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
            <button class="btn btn-secondary" style="padding:6px 12px;font-size:12px;" data-detail="${so.id}">📋 Lihat detail</button>
            ${buttons.join('')}
          </div>
          <div class="so-detail-panel" data-so-detail="${so.id}" style="display:none;margin-top:10px;"></div>
        </div>`;
    }).join('');

    // Bind tombol
    wrap.querySelectorAll('[data-approve]').forEach(btn => {
      btn.addEventListener('click', () => onApprove(Number(btn.dataset.approve)));
    });
    wrap.querySelectorAll('[data-reject]').forEach(btn => {
      btn.addEventListener('click', () => onReject(Number(btn.dataset.reject)));
    });
    wrap.querySelectorAll('[data-void]').forEach(btn => {
      btn.addEventListener('click', () => onVoid(Number(btn.dataset.void)));
    });
    wrap.querySelectorAll('[data-detail]').forEach(btn => {
      btn.addEventListener('click', () => toggleDetail(Number(btn.dataset.detail), btn));
    });
  } catch (err) {
    soRows = [];
    wrap.innerHTML = `<div style="color:#b91c1c;font-size:13px;">${esc(err.message)}</div>`;
  }
}

// ============================================================
// TOGGLE DETAIL — lihat lines + selisih harga
// ============================================================
async function toggleDetail(soId, btn) {
  const panel = document.querySelector(`[data-so-detail="${soId}"]`);
  if (!panel) return;

  // v11.124 — header SO (mata uang & kurs) ikut dikirim ke panel detail.
  const so = soRows.find(r => Number(r.id) === Number(soId)) || {};

  // Kalau sudah terbuka → tutup
  if (panel.style.display !== 'none') {
    panel.style.display = 'none';
    btn.textContent = '📋 Lihat detail';
    return;
  }

  // Buka
  panel.style.display = 'block';
  btn.textContent = '▼ Tutup detail';

  // Kalau sudah ada cache → render dari cache
  if (linesCache[soId]?.lines) {
    renderDetailPanel(panel, linesCache[soId].lines, so);
    return;
  }

  panel.innerHTML = '<div style="color:#9ca3af;font-size:12px;padding:6px 0;">Memuat detail...</div>';

  try {
    const lines = await getSOLines(soId);
    linesCache[soId] = { lines };
    renderDetailPanel(panel, lines, so);
  } catch (err) {
    panel.innerHTML = `<div style="color:#b91c1c;font-size:12px;">Gagal load detail: ${esc(err.message)}</div>`;
  }
}

function renderDetailPanel(panel, lines, so = {}) {
  // v11.124 — semua nominal baris dicetak dalam mata uang SO.
  const cur = soCur(so);
  const money = n => fmtCur(n, cur);
  if (!lines.length) {
    panel.innerHTML = '<div style="color:#9ca3af;font-size:12px;">Tidak ada line.</div>';
    return;
  }

  const pendingCount = lines.filter(l =>
    l.price_override_status === 'pending' && l.price_diff != null && Math.abs(Number(l.price_diff)) > 0.01
  ).length;

  // v11.106 — baris yang itemnya belum punya price list (harga diisi manual).
  const noPlCount = lines.filter(l => l.price_list_price == null).length;

  const warningBanner = pendingCount > 0
    ? `<div style="background:#fef3c7;color:#92400e;padding:8px 10px;border-radius:6px;margin-bottom:8px;font-size:12px;font-weight:600;">
        ⚠ ${pendingCount} line harganya berbeda dari price list. Periksa sebelum approve.
      </div>`
    : (noPlCount > 0
      ? `<div style="background:#e0f2fe;color:#075985;padding:8px 10px;border-radius:6px;margin-bottom:8px;font-size:12px;font-weight:600;">
        ℹ ${noPlCount} line belum punya price list (harga diisi manual). Cek kewajaran harganya.
      </div>`
      : `<div style="background:#d1fae5;color:#065f46;padding:8px 10px;border-radius:6px;margin-bottom:8px;font-size:12px;font-weight:600;">
        ✓ Semua harga sesuai price list.
      </div>`);

  // v11.131 — SO tanpa PPN: approver WAJIB melihat ini sebelum menyetujui,
  // karena jurnal DO tidak akan membentuk baris PPN (akun 2-1300).
  const nonPpnBanner = so.is_export
    ? `<div style="background:#fef3c7;color:#92400e;padding:8px 10px;border-radius:6px;margin-bottom:8px;font-size:12px;line-height:1.6;">
        <b>TANPA PPN (non-PPN)</b> — PPN tidak dipungut pada SO ini. Jurnal DO tidak
        membentuk baris PPN (2-1300) dan invoice dicetak tanpa baris PPN.
        Grand total <b>${money(so.grand_total)}</b>${cur === 'USD' ? ` (setara ${fmt(idrEquiv(so))})` : ''}.
      </div>`
    : '';

  // v11.137 — SO harga SUDAH termasuk PPN: approver melihat DPP & PPN yang
  // "tersembunyi" di dalam harga jual sebelum menyetujui.
  const includePpnBanner = (!so.is_export && so.ppn_included)
    ? `<div style="background:#dbeafe;color:#1e40af;padding:8px 10px;border-radius:6px;margin-bottom:8px;font-size:12px;line-height:1.6;">
        <b>HARGA SUDAH TERMASUK PPN</b> — harga jual ${money(so.total_amount)} adalah
        nilai yang dibayar customer. Rincian pajaknya:
        DPP <b>${money(dppOf(so))}</b> + ${ppnLabel(so)}
        <b>${money(so.ppn_amount)}</b>${cur === 'USD' ? ` (setara ${fmt(ppnIdr(so))})` : ''}
        = grand total <b>${money(so.grand_total)}</b>.
        Jurnal DO mencatat pendapatan (4-1000) sebesar DPP, bukan harga jual.
      </div>`
    : '';

  const rows = lines.map(l => {
    const plPrice = l.price_list_price != null ? money(l.price_list_price) : '—';
    const plEff   = l.price_list_effective_price != null ? money(l.price_list_effective_price) : '—';
    const soEff   = l.so_effective_price != null ? money(l.so_effective_price) : money(l.unit_price);
    const diff    = Number(l.price_diff || 0);
    const diffPct = Number(l.price_diff_pct || 0);
    const hasDiff = l.price_diff != null && Math.abs(diff) > 0.01;

    let diffHtml = '<span style="color:#9ca3af;">—</span>';
    if (hasDiff) {
      const color = diff < 0 ? '#b91c1c' : '#059669';
      const sign = diff > 0 ? '+' : '';
      diffHtml = `<span style="color:${color};font-weight:600;white-space:nowrap;">
        ${sign}${money(diff)} (${sign}${diffPct.toFixed(2)}%)
      </span>`;
    }

    let statusBadge = '';
    if (l.price_list_price == null) {
      // v11.106 — item tanpa price list: harga diisi manual, bukan "Sesuai".
      statusBadge = '<span style="background:#e5e7eb;color:#374151;padding:2px 6px;border-radius:4px;font-size:11px;font-weight:600;">Tanpa PL</span>';
    } else {
      switch (l.price_override_status) {
        case 'ok':       statusBadge = '<span style="background:#d1fae5;color:#065f46;padding:2px 6px;border-radius:4px;font-size:11px;font-weight:600;">Sesuai</span>'; break;
        case 'pending':  statusBadge = '<span style="background:#fef3c7;color:#92400e;padding:2px 6px;border-radius:4px;font-size:11px;font-weight:600;">Pending</span>'; break;
        case 'approved': statusBadge = '<span style="background:#dbeafe;color:#1e40af;padding:2px 6px;border-radius:4px;font-size:11px;font-weight:600;">Approved</span>'; break;
        case 'rejected': statusBadge = '<span style="background:#fee2e2;color:#991b1b;padding:2px 6px;border-radius:4px;font-size:11px;font-weight:600;">Rejected</span>'; break;
        default:         statusBadge = '—';
      }
    }

    return `
      <tr>
        <td data-label="SKU" style="padding:6px 4px;font-size:12px;white-space:nowrap;">
          <b>${esc(l.items?.sku || '')}</b>
        </td>
        <td data-label="Nama" style="padding:6px 4px;font-size:12px;">${esc(l.items?.name || '')}</td>
        <td data-label="Qty" style="padding:6px 4px;font-size:12px;text-align:right;">${Number(l.qty).toLocaleString('id-ID')}</td>
        <td data-label="Harga PL" style="padding:6px 4px;font-size:12px;text-align:right;font-family:'Courier New',monospace;">${plPrice}</td>
        <td data-label="Harga Diajukan" style="padding:6px 4px;font-size:12px;text-align:right;font-family:'Courier New',monospace;">${soEff}</td>
        <td data-label="Selisih" style="padding:6px 4px;font-size:12px;text-align:right;">${diffHtml}</td>
        <td data-label="Status" style="padding:6px 4px;text-align:center;">${statusBadge}</td>
        <td data-label="Alasan Sales" style="padding:6px 4px;font-size:11px;color:#6b7280;max-width:180px;word-break:break-word;">
          ${l.price_override_reason ? esc(l.price_override_reason) : '<span style="color:#9ca3af;">—</span>'}
        </td>
      </tr>`;
  }).join('');

  panel.innerHTML = `
    ${nonPpnBanner}
    ${includePpnBanner}
    ${cur === 'USD' ? `
    <div style="background:#eef2ff;color:#312e81;padding:8px 10px;border-radius:6px;margin-bottom:8px;font-size:12px;line-height:1.7;">
      <b>Mata uang: USD</b>
      · Kurs transaksi <b>${fmtKurs(so.exchange_rate)}</b><br>
      ${so.ppn_included ? 'DPP' : 'Penjualan'} ${money(so.ppn_included ? dppOf(so) : so.total_amount)}
      ${so.is_export
        ? '· Tanpa PPN (non-PPN)'
        : `· ${ppnLabel(so)} ${money(so.ppn_amount)} (setara ${fmt(ppnIdr(so))})`}
      · Grand total <b>${money(so.grand_total)}</b>
      · Setara rupiah <b>${fmt(idrEquiv(so))}</b>
      <div style="font-size:11px;color:#4338ca;">${so.is_export
        ? 'Harga di bawah ini dalam USD. SO ini TANPA PPN: jurnal DO hanya mencatat piutang & pendapatan pada kurs di atas, tanpa baris PPN 2-1300.'
        : (so.ppn_included
          ? 'Harga di bawah ini dalam USD dan SUDAH termasuk PPN: jurnal DO mencatat pendapatan sebesar DPP (harga - PPN) dan PPN Keluaran senilai rupiah kurs di atas.'
          : 'Harga di bawah ini dalam USD. PPN tetap dipungut (penjualan lokal) dan dicatat dalam rupiah memakai kurs di atas; jurnal DO memakai kurs ini untuk nilai rupiah (base).')}</div>
    </div>` : ''}
    ${warningBanner}
    <!-- v11.140 — scroll-head: judul kolom tetap menempel saat rincian digulir
         (desktop); di HP max-height dimatikan oleh css/style.css sehingga tetap
         mode kartu + label dari data-label di setiap sel. -->
    <div class="scroll-head">
      <table style="width:100%;border-collapse:collapse;background:#fff;border-radius:6px;overflow:hidden;">
        <thead>
          <tr style="background:#f3f4f6;">
            <th style="padding:6px 4px;text-align:left;font-size:11px;color:#6b7280;font-weight:600;border-bottom:1px solid #e5e7eb;">SKU</th>
            <th style="padding:6px 4px;text-align:left;font-size:11px;color:#6b7280;font-weight:600;border-bottom:1px solid #e5e7eb;">Nama</th>
            <th style="padding:6px 4px;text-align:right;font-size:11px;color:#6b7280;font-weight:600;border-bottom:1px solid #e5e7eb;">Qty</th>
            <th style="padding:6px 4px;text-align:right;font-size:11px;color:#6b7280;font-weight:600;border-bottom:1px solid #e5e7eb;">Harga PL</th>
            <th style="padding:6px 4px;text-align:right;font-size:11px;color:#6b7280;font-weight:600;border-bottom:1px solid #e5e7eb;">Harga Diajukan</th>
            <th style="padding:6px 4px;text-align:right;font-size:11px;color:#6b7280;font-weight:600;border-bottom:1px solid #e5e7eb;">Selisih</th>
            <th style="padding:6px 4px;text-align:center;font-size:11px;color:#6b7280;font-weight:600;border-bottom:1px solid #e5e7eb;">Status</th>
            <th style="padding:6px 4px;text-align:left;font-size:11px;color:#6b7280;font-weight:600;border-bottom:1px solid #e5e7eb;">Alasan Sales</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`;
}

// ============================================================
// APPROVE / REJECT / VOID
// ============================================================
async function onApprove(soId) {
  if (!perms.approve) { toast('Tidak ada akses approve', true); return; }
  // v11.124 — SO valas: approver harus sadar kurs yang dipakai jurnal.
  const so = soRows.find(r => Number(r.id) === Number(soId)) || {};
  // v11.131 — SO tanpa PPN diberi catatan tambahan di dialog approval.
  // v11.137 — SO harga include PPN juga diberi catatan (DPP vs nilai dibayar).
  const catatanNonPpn = so.is_export
    ? '\n\nSO ini TANPA PPN: PPN tidak dipungut dan jurnal DO tidak membentuk baris PPN (2-1300).'
    : (so.ppn_included
      ? `\n\nSO ini harganya SUDAH termasuk PPN: DPP ${fmtCur(dppOf(so), soCur(so))} + PPN ${fmtCur(so.ppn_amount, soCur(so))} = grand total ${fmtCur(so.grand_total, soCur(so))}. Jurnal DO mencatat pendapatan sebesar DPP.`
      : '');
  const msg = soCur(so) === 'USD'
    ? `Approve ${soLabel(so)}?\n\nTotal ${fmtCur(so.grand_total, 'USD')} = ${fmt(idrEquiv(so))}`
      + (so.is_export
        ? '\nTanpa PPN (non-PPN)'
        : `\n${ppnLabel(so)} = ${fmtCur(so.ppn_amount, 'USD')} (setara ${fmt(ppnIdr(so))})`)
      + '\n\nJurnal DO akan dinilai rupiah (base) memakai kurs ini.' + catatanNonPpn
    : ('Approve SO ini?' + catatanNonPpn);
  if (!confirm(msg)) return;
  try {
    const newStatus = await approveSO(soId);
    if (newStatus === 'approved') {
      toast('✓ Approved — DO otomatis terbit, menunggu gudang mark delivered');
    } else {
      toast(`✓ Approved sebagian (status: ${newStatus})`);
    }
    // Invalidate cache & reload
    delete linesCache[soId];
    await refreshAll();
  } catch (err) {
    toast('Gagal approve: ' + (err.message || err), true);
  }
}

async function onReject(soId) {
  if (!perms.reject) { toast('Tidak ada akses reject', true); return; }
  const so = soRows.find(r => Number(r.id) === Number(soId)) || {};
  // v11.133 — reject mengembalikan SO ke DRAFT (bukan 'rejected' mati), jadi
  // alasan ini wajib jelas: sales akan membacanya di daftar Sales Order.
  const reason = prompt(
    `Alasan reject ${soLabel(so)}:\n\n` +
    'SO akan dikembalikan ke DRAFT agar bisa diperbaiki & diajukan ulang ' +
    '(nomor SO tetap). Alasan ini tampil ke sales.'
  );
  if (!reason || !reason.trim()) return;
  try {
    await rejectSO(soId, reason.trim());
    toast('✓ SO ditolak — dikembalikan ke draft');
    delete linesCache[soId];
    await refreshAll();
  } catch (err) {
    toast('Gagal reject: ' + (err.message || err), true);
  }
}

async function onVoid(soId) {
  if (!perms.void) { toast('Tidak ada akses void', true); return; }
  const so = soRows.find(r => Number(r.id) === Number(soId)) || {};
  const reason = prompt(`Alasan void ${soLabel(so)} (barang belum keluar):`);
  if (!reason) return;
  try {
    await voidSO(soId, reason);
    toast('✓ SO divoid');
    delete linesCache[soId];
    await refreshAll();
  } catch (err) {
    toast('Gagal void: ' + (err.message || err), true);
  }
}

// ============================================================
// TAB PAYMENT REQUEST — daftar PR submitted + approve/reject
// ============================================================
async function loadPRList() {
  const wrap = document.getElementById('prApprovalList');
  if (!wrap) return;
  if (!perms.prView) {
    prRows = [];
    wrap.innerHTML = '<div style="color:#6b7280;font-size:13px;">Anda tidak punya izin melihat payment request (finance.payment_request.view).</div>';
    return;
  }
  wrap.innerHTML = '<div style="color:#9ca3af;font-size:13px;">Memuat...</div>';
  try {
    prRows = await listPendingPaymentRequests();
    renderPRList();
  } catch (err) {
    prRows = [];
    wrap.innerHTML = `<div style="color:#b91c1c;font-size:13px;">
      Gagal memuat payment request: ${esc(err.message || err)}<br>
      <span style="font-size:12px;color:#6b7280;">Pastikan SQL/SQL-v11.54.1-fix-list-payment-requests.sql,
      SQL/SQL-v11.54.2-pr-admin-approval.sql, dan SQL/SQL-v11.54.3-fix-execute-and-maker-checker.sql
      sudah dieksekusi di Supabase.</span>
    </div>`;
  }
}

function renderPRList() {
  const wrap = document.getElementById('prApprovalList');
  if (!wrap) return;

  if (!prRows.length) {
    wrap.innerHTML = '<div style="color:#9ca3af;font-size:13px;">Tidak ada payment request yang perlu di-approve.</div>';
    return;
  }

  wrap.innerHTML = prRows.map(pr => {
    const sumber = [pr.source_account_code, pr.source_account_name].filter(Boolean).join(' — ');
    const actions = [
      `<button class="btn btn-secondary" style="padding:6px 12px;font-size:12px;" data-pr-detail="${pr.request_id}">📋 Lihat detail</button>`
    ];
    if (isMyOwnPR(pr)) {
      actions.push('<span style="font-size:12px;color:#b45309;">Dibuat oleh Anda — tidak bisa menyetujui PR sendiri (maker-checker).</span>');
    }
    if (perms.prApprove && !isMyOwnPR(pr)) {
      actions.push(`<button class="btn btn-primary" style="padding:6px 12px;font-size:12px;" data-pr-approve="${pr.request_id}">Setujui</button>`);
      actions.push(`<button class="btn btn-danger" style="padding:6px 12px;font-size:12px;" data-pr-reject="${pr.request_id}">Tolak</button>`);
    }

    return `
      <div class="journal-list-item" data-pr-id="${pr.request_id}">
        <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <div>
            <b>${esc(pr.pr_no)}</b>
            <span style="background:#fef3c7;color:#92400e;padding:2px 8px;border-radius:4px;font-size:11px;font-weight:600;text-transform:uppercase;margin-left:4px;">menunggu approve</span><br>
            <span style="font-size:13px;">${esc(pr.payee || '—')} · ${esc(pr.category || 'tanpa kategori')}</span><br>
            <span style="font-size:12px;color:#6b7280;">Sumber dana: ${esc(sumber || '—')}</span>
          </div>
          <div style="text-align:right;font-size:13px;">
            <div style="font-weight:600;">${fmt(pr.total_amount)}</div>
            <div style="color:#6b7280;font-size:12px;">Tanggal ${fmtDate(pr.pr_date)}</div>
            ${pr.needed_date ? `<div style="color:#6b7280;font-size:12px;">Butuh ${fmtDate(pr.needed_date)}</div>` : ''}
            <div style="color:#6b7280;font-size:12px;">${Number(pr.line_count || 0)} baris</div>
          </div>
        </div>
        <div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
          ${actions.join('')}
          ${perms.prApprove ? '' : '<span style="font-size:12px;color:#6b7280;">Mode lihat saja — butuh izin finance.payment_request.approve untuk menyetujui.</span>'}
        </div>
        <div class="pr-detail-panel" data-pr-panel="${pr.request_id}" style="display:none;margin-top:10px;"></div>
      </div>`;
  }).join('');

  wrap.querySelectorAll('[data-pr-approve]').forEach(btn => {
    btn.addEventListener('click', () => onApprovePR(Number(btn.dataset.prApprove)));
  });
  wrap.querySelectorAll('[data-pr-reject]').forEach(btn => {
    btn.addEventListener('click', () => onRejectPR(Number(btn.dataset.prReject)));
  });
  wrap.querySelectorAll('[data-pr-detail]').forEach(btn => {
    btn.addEventListener('click', () => togglePRDetail(Number(btn.dataset.prDetail), btn));
  });
}

// Maker-checker: true bila PR dibuat oleh user yang sedang login.
function isMyOwnPR(pr) {
  return !!myUserId && !!pr && String(pr.created_by || '') === String(myUserId);
}

// ============================================================
// DETAIL PAYMENT REQUEST — header + rincian akun
// ============================================================
async function togglePRDetail(prId, btn) {
  const panel = document.querySelector(`[data-pr-panel="${prId}"]`);
  if (!panel) return;

  if (panel.style.display !== 'none') {
    panel.style.display = 'none';
    btn.textContent = '📋 Lihat detail';
    return;
  }

  panel.style.display = 'block';
  btn.textContent = '▼ Tutup detail';

  if (prCache[prId]) {
    renderPRDetailPanel(panel, prCache[prId]);
    return;
  }

  panel.innerHTML = '<div style="color:#9ca3af;font-size:12px;padding:6px 0;">Memuat detail...</div>';

  try {
    // SQL-v11.76 — sertakan info pembayaran hutang (invoice + kurs) bila ada.
    const [res, vinfo] = await Promise.all([
      getPRDetail(prId),
      getVendorRequestInfo([prId]).catch(() => [])
    ]);
    const v = (vinfo || [])[0] || null;
    res.vendorInfo = v && v.pr_type === 'vendor_payment' ? v : null;
    prCache[prId] = res;
    renderPRDetailPanel(panel, res);
  } catch (err) {
    panel.innerHTML = `<div style="color:#b91c1c;font-size:12px;">Gagal load detail: ${esc(err.message || err)}</div>`;
  }
}

function renderPRDetailPanel(panel, res) {
  const h = res?.header || {};
  const lines = res?.lines || [];
  const v = res?.vendorInfo || null;
  const vCur = String(h.source_currency || 'IDR').trim().toUpperCase() || 'IDR';

  const vendorBlock = v ? `
      <div style="margin-top:6px;padding:6px 8px;background:#fffbeb;border:1px solid #fde68a;border-radius:6px;">
        <div><b>Pembayaran hutang vendor</b> — invoice <b>${esc(v.invoice_no || '—')}</b></div>
        <div>Jumlah bayar <b>${esc(fmtNum(v.invoice_amount))} ${esc(vCur)}</b>
          ${Number(v.invoice_rate_buy || 1) > 1 ? `@ kurs beli ${esc(fmtNum(v.invoice_rate_buy))}` : ''}
          = <b>Rp ${esc(fmtNum(v.invoice_amount_idr))}</b>
          · kurs buku invoice ${esc(fmtNum(v.invoice_rate_book))}</div>
        <div style="color:#92400e;">Eksekusi akan membuat pembayaran PAY-YYYYMM-NNNN
          dan mengurangi sisa hutang invoice ini.</div>
      </div>` : '';

  const meta = `
    <div style="background:#f9fafb;border:1px solid #e5e7eb;border-radius:6px;padding:8px 10px;margin-bottom:8px;font-size:12px;color:#374151;">
      <div><b>Sumber dana:</b> ${esc(h.source_account_code || '—')} — ${esc(h.source_account_name || '')}
        · saldo buku Rp ${esc(fmtNum(h.source_balance))}</div>
      ${h.holding_account_id ? `<div><b>Penampung:</b> ${esc(h.holding_account_code || '—')} — ${esc(h.holding_account_name || '')}
        · tarik Rp ${esc(fmtNum(h.transfer_amount_idr))} · sisa Rp ${esc(fmtNum(h.remaining_idr))}</div>` : ''}
      <div><b>Penerima:</b> ${esc(h.payee || '—')} · <b>Kategori:</b> ${esc(h.category || '—')}</div>
      ${vendorBlock}
      ${h.notes ? `<div><b>Keterangan:</b> ${esc(h.notes)}</div>` : ''}
      <div><b>Diajukan:</b> ${esc(h.created_by_name || '—')}
        ${h.submitted_at ? ' · ' + esc(fmtDateTime(h.submitted_at)) : ''}</div>
    </div>`;


  if (!lines.length) {
    panel.innerHTML = meta + '<div style="color:#9ca3af;font-size:12px;">Tidak ada baris rincian.</div>';
    return;
  }

  const rows = lines.map((l, i) => `
    <tr>
      <td data-label="#" style="padding:6px 4px;font-size:12px;text-align:right;color:#6b7280;">${i + 1}</td>
      <td data-label="Akun Debit" style="padding:6px 4px;font-size:12px;white-space:nowrap;">
        <b>${esc(l.account_code || '')}</b> ${esc(l.account_name || '')}
      </td>
      <td data-label="Keterangan" style="padding:6px 4px;font-size:12px;">${esc(l.description || '')}
        ${l.partner_name ? `<div style="font-size:11px;color:#6b7280;">${esc(l.partner_name)}</div>` : ''}
      </td>
      <td data-label="Valas" style="padding:6px 4px;font-size:12px;text-align:center;">${esc(l.currency_code || 'IDR')}</td>
      <td data-label="Kurs" style="padding:6px 4px;font-size:12px;text-align:right;font-family:'Courier New',monospace;">${esc(fmtNum(l.exchange_rate))}</td>
      <td data-label="Jumlah" style="padding:6px 4px;font-size:12px;text-align:right;font-family:'Courier New',monospace;">${esc(fmtNum(l.amount))}</td>
      <td data-label="Rupiah" style="padding:6px 4px;font-size:12px;text-align:right;font-family:'Courier New',monospace;">${esc(fmtNum(l.amount_idr))}</td>
    </tr>`).join('');

  const totalIdr = lines.reduce((s, l) => s + Number(l.amount_idr || 0), 0);

  panel.innerHTML = `
    ${meta}
    <!-- v11.140 — sama seperti panel detail SO: judul kolom menempel saat digulir. -->
    <div class="scroll-head">
      <table style="width:100%;border-collapse:collapse;background:#fff;border-radius:6px;overflow:hidden;">
        <thead>
          <tr style="background:#f3f4f6;">
            <th style="padding:6px 4px;text-align:right;font-size:11px;color:#6b7280;font-weight:600;border-bottom:1px solid #e5e7eb;">#</th>
            <th style="padding:6px 4px;text-align:left;font-size:11px;color:#6b7280;font-weight:600;border-bottom:1px solid #e5e7eb;">Akun Debit</th>
            <th style="padding:6px 4px;text-align:left;font-size:11px;color:#6b7280;font-weight:600;border-bottom:1px solid #e5e7eb;">Keterangan</th>
            <th style="padding:6px 4px;text-align:center;font-size:11px;color:#6b7280;font-weight:600;border-bottom:1px solid #e5e7eb;">Valas</th>
            <th style="padding:6px 4px;text-align:right;font-size:11px;color:#6b7280;font-weight:600;border-bottom:1px solid #e5e7eb;">Kurs</th>
            <th style="padding:6px 4px;text-align:right;font-size:11px;color:#6b7280;font-weight:600;border-bottom:1px solid #e5e7eb;">Jumlah</th>
            <th style="padding:6px 4px;text-align:right;font-size:11px;color:#6b7280;font-weight:600;border-bottom:1px solid #e5e7eb;">Rupiah</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
        <tfoot>
          <tr style="background:#f9fafb;">
            <td colspan="6" style="padding:8px 4px;font-size:12px;font-weight:600;text-align:right;">Total</td>
            <td style="padding:8px 4px;font-size:13px;font-weight:700;text-align:right;font-family:'Courier New',monospace;">${esc(fmtNum(totalIdr))}</td>
          </tr>
        </tfoot>
      </table>
    </div>`;
}

// ============================================================
// APPROVE / REJECT PAYMENT REQUEST
// ============================================================
async function onApprovePR(prId) {
  if (!perms.prApprove) { toast('Tidak ada akses approve payment request', true); return; }
  const row = prRows.find(r => Number(r.request_id) === Number(prId));
  if (isMyOwnPR(row)) {
    toast('PR ini Anda buat sendiri — maker-checker: harus disetujui user lain.', true);
    return;
  }
  if (!confirm('Setujui payment request ini? Setelah disetujui, finance dapat mengeksekusi pembayaran.')) return;
  try {
    await approvePaymentRequest(prId);
    toast('✓ Payment request disetujui — siap dieksekusi finance');
    delete prCache[prId];
    await refreshAll();
  } catch (err) {
    toast('Gagal menyetujui: ' + (err.message || err), true);
  }
}

async function onRejectPR(prId) {
  if (!perms.prApprove) { toast('Tidak ada akses menolak payment request', true); return; }
  const row = prRows.find(r => Number(r.request_id) === Number(prId));
  if (isMyOwnPR(row)) {
    toast('PR ini Anda buat sendiri — maker-checker: harus ditolak/disetujui user lain.', true);
    return;
  }
  const reason = prompt('Alasan menolak payment request:');
  if (!reason) return;
  try {
    await rejectPaymentRequest(prId, reason);
    toast('✓ Payment request ditolak — dikembalikan ke draft');
    delete prCache[prId];
    await refreshAll();
  } catch (err) {
    toast('Gagal menolak: ' + (err.message || err), true);
  }
}