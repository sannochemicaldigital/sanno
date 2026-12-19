// js/approval-page.js
import { requireAuth, logout, getCurrentRole, getSetting } from './auth.js';
import { renderNav, requirePageAccess } from './access.js';
import { hasPermission } from './permissions.js';
import {
  listPendingApprovals, approveSO, rejectSO, voidSO, getSOLines,
  listPendingPaymentRequests, getPRDetail,
  approvePaymentRequest, rejectPaymentRequest,
  listPendingPurchaseOrders, getPODetail,
  approvePurchaseOrder, rejectPurchaseOrder,
  getApprovalBadges
} from './approval.js?v=11.167';
import { getVendorRequestInfo } from './payment-request.js';
// v11.169 — format tanggal tampilan: dd-mm-yyyy / dd-mmm-yyyy (lihat js/date-format.js)
import { fmtTgl, fmtTglWaktu } from './date-format.js?v=11.175';

// v11.133 — reject SO mengembalikan status ke DRAFT (bisa diedit & diajukan
// ulang oleh sales); lihat SQL-v11.133. Label PPN tetap seperti v11.126.
// v11.137 — badge/panel SO harga include PPN (sales_orders.ppn_included):
// tarif PPN dihitung terhadap DPP (grand total - PPN), bukan total_amount.
// v11.167 — tab ke-3 "Pembelian": daftar PO berstatus pending_approval,
// panel detail PO (termasuk DPP/PPN include PPN & kurs USD), tombol
// Setujui/Tolak. Data dari RPC pembelian v11.71/v11.73 (js/purchase.js),
// badge menu & tab dari get_approval_badges() (SQL/SQL-v11.167).
const BUILD = 'v11.175';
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
// v11.169 — dd-mm-yyyy (contoh 18-12-2026), sebelumnya dd/mm/yyyy.
function fmtDate(iso) {
  if (!iso) return '—';
  return fmtTgl(iso, String(iso));
}
// Tanggal + jam lokal -> 18-12-2026 14:05
function fmtDateTime(ts) {
  if (!ts) return '—';
  return fmtTglWaktu(ts, String(ts));
}

// ============================================================
// v11.167 — FORMAT & BADGE KHUSUS PURCHASE ORDER (PO)
// Gaya mengikuti js/pembelian-page.js: USD ditulis "US$ 1.234,56",
// IDR "Rp 1.234"; badge INCL. PPN berbentuk pill inline style.
// ============================================================
function poCur(po) {
  const c = String(po?.currency || 'IDR').trim().toUpperCase();
  return c === 'USD' ? 'USD' : 'IDR';
}
function fmtPoMoney(n, cur = 'IDR') {
  const v = Number(n || 0);
  if (String(cur || 'IDR').trim().toUpperCase() === 'USD') {
    return 'US$ ' + v.toLocaleString('id-ID', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }
  return 'Rp ' + v.toLocaleString('id-ID');
}
// v11.162 — PO dengan harga satuan sudah termasuk PPN (purchase_orders.ppn_included).
function poIncludePpnBadge(flag) {
  if (!flag) return '';
  return ' <span style="font-family:system-ui,sans-serif;display:inline-block;'
    + 'padding:1px 6px;border-radius:999px;font-size:10px;font-weight:600;'
    + 'background:#eff6ff;color:#1e40af;border:1px solid #bfdbfe;'
    + 'white-space:nowrap;vertical-align:middle;" '
    + 'title="Harga satuan sudah termasuk PPN — PPN ada di dalam harga">INCL. PPN</span>';
}
function poPaymentLabel(pt) {
  return pt === 'cash' ? 'Cash (bayar saat terima)' : 'Kredit (hutang)';
}
// Label singkat PO untuk dialog confirm/prompt.
function poLabel(po) {
  if (!po?.po_no) return 'PO ini';
  const cur = poCur(po);
  if (cur !== 'USD') return String(po.po_no);
  const usd = Number(po.total || 0).toLocaleString('id-ID', { maximumFractionDigits: 2 });
  return `${po.po_no} (US$ ${usd} @ ${fmtKurs(po.exchange_rate)})`;
}
// Maker-checker PO: true bila PO dibuat ATAU diajukan oleh user login.
// Superadmin tetap boleh menyetujui PO sendiri (aturan RPC v11.71).
function isMyOwnPO(header) {
  if (!header || !myUserId) return false;
  if (currentRole === 'superadmin') return false;
  const uid = String(myUserId);
  return String(header.created_by || '') === uid || String(header.submitted_by || '') === uid;
}

let currentRole = null;
let myUserId = null;    // id user login — aturan maker-checker PR & PO
let currentMode = 'supervisor_only';
let perms = {
  approve: false, reject: false, void: false,
  prView: false, prApprove: false,
  poView: false, poApprove: false     // v11.167 — pembelian (PO)
};

// Tab aktif: 'so' (Sales Order), 'pr' (Payment Request), 'po' (Pembelian/PO)
let activeTab = 'so';
let soRows = [];        // baris SO terakhir yang dimuat
let prRows = [];        // baris Payment Request terakhir yang dimuat
let poRows = [];        // baris PO pending_approval terakhir yang dimuat
let poBadgeCount = 0;   // angka badge tab Pembelian (dari RPC badge, sudah maker-checker)
const prCache = {};     // { prId: { header, lines, summary } }
const poCache = {};     // { poId: { header, lines, receipts, summary } }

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
  // v11.167 — izin pembelian (PO): lihat daftar & approve/reject PO.
  perms.poView = await hasPermission('purchase.order.view');
  perms.poApprove = await hasPermission('purchase.order.approve');

  // Tab Payment Request hanya untuk yang punya izin lihat / approve PR.
  if (!perms.prView && !perms.prApprove) {
    const tabPr = document.querySelector('#approvalTabs button[data-tab="pr"]');
    if (tabPr) tabPr.style.display = 'none';
  }
  // Tab Pembelian hanya untuk yang punya izin lihat / approve PO.
  if (!perms.poView && !perms.poApprove) {
    const tabPo = document.querySelector('#approvalTabs button[data-tab="po"]');
    if (tabPo) tabPo.style.display = 'none';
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
// TAB: Sales Order / Payment Request / Pembelian (PO)
// ============================================================
function wireTabs() {
  document.querySelectorAll('#approvalTabs button[data-tab]').forEach(btn => {
    btn.addEventListener('click', () => showTab(btn.dataset.tab));
  });
}

function showTab(tab) {
  activeTab = tab === 'pr' ? 'pr' : (tab === 'po' ? 'po' : 'so');
  document.querySelectorAll('#approvalTabs button[data-tab]').forEach(b => {
    b.classList.toggle('active', b.dataset.tab === activeTab);
  });
  document.getElementById('approvalList').style.display = activeTab === 'so' ? '' : 'none';
  document.getElementById('prApprovalList').style.display = activeTab === 'pr' ? '' : 'none';
  document.getElementById('poApprovalList').style.display = activeTab === 'po' ? '' : 'none';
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
  // v11.167 — badge PO memakai hasil RPC badge (maker-checker sudah dihitung:
  // PO buat/ajukan sendiri tidak dihitung). Bila SQL-v11.167 belum dieksekusi,
  // pakai jumlah baris agar badge tetap informatif.
  setTabBadge('badgePo', poBadgeCount);
}

// Muat ulang SO + PR + PO, segarkan badge tab & badge menu nav.
async function refreshAll() {
  await Promise.all([renderList(), loadPRList(), loadPOList()]);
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
              <div style="color:#6b7280;font-size:12px;">${fmtDate(so.so_date)}</div>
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


// ============================================================
// TAB PEMBELIAN (PO) — daftar PO pending_approval + setujui/tolak
// v11.167 — data dari RPC list_purchase_orders (SQL-v11.73) lewat
// js/approval.js -> js/purchase.js; badge dari get_approval_badges().
// ============================================================
async function loadPOList() {
  const wrap = document.getElementById('poApprovalList');
  if (!wrap) return;
  if (!perms.poView && !perms.poApprove) {
    poRows = []; poBadgeCount = 0;
    wrap.innerHTML = '';
    return;
  }
  if (!perms.poView) {
    poRows = []; poBadgeCount = 0;
    wrap.innerHTML = '<div style="color:#6b7280;font-size:13px;">Anda tidak punya izin melihat pembelian (purchase.order.view).</div>';
    return;
  }
  wrap.innerHTML = '<div style="color:#9ca3af;font-size:13px;">Memuat...</div>';
  try {
    poRows = await listPendingPurchaseOrders();
    // Badge tab = angka RPC badge (maker-checker sudah dihitung), fallback
    // jumlah baris bila SQL-v11.167 belum dieksekusi.
    try {
      const b = await getApprovalBadges();
      poBadgeCount = b.purchase_orders_supported ? b.purchase_orders : poRows.length;
    } catch (e) {
      poBadgeCount = poRows.length;
    }
    renderPOList();
  } catch (err) {
    poRows = []; poBadgeCount = 0;
    wrap.innerHTML = `<div style="color:#b91c1c;font-size:13px;">
      Gagal memuat pembelian (PO): ${esc(err.message || err)}<br>
      <span style="font-size:12px;color:#6b7280;">Pastikan SQL/SQL-v11.70, SQL/SQL-v11.71,
      dan SQL/SQL-v11.73 (list_purchase_orders) sudah dieksekusi di Supabase serta
      Anda punya izin purchase.order.view.</span>
    </div>`;
  }
}

function renderPOList() {
  const wrap = document.getElementById('poApprovalList');
  if (!wrap) return;

  if (!poRows.length) {
    wrap.innerHTML = '<div style="color:#9ca3af;font-size:13px;">Tidak ada PO yang menunggu persetujuan.</div>';
    return;
  }

  wrap.innerHTML = poRows.map(po => {
    const cur = poCur(po);
    const actions = [
      `<button class="btn btn-secondary" style="padding:6px 12px;font-size:12px;" data-po-detail="${po.po_id}">📋 Lihat detail</button>`
    ];
    if (perms.poApprove) {
      actions.push(`<button class="btn btn-primary" style="padding:6px 12px;font-size:12px;" data-po-approve="${po.po_id}">Setujui</button>`);
      actions.push(`<button class="btn btn-danger" style="padding:6px 12px;font-size:12px;" data-po-reject="${po.po_id}">Tolak</button>`);
    }
    const kurs = cur === 'USD'
      ? `<div style="color:#6b7280;font-size:11px;white-space:nowrap;">@ ${fmtKurs(po.exchange_rate)} · ${fmt(po.total_idr)}</div>`
      : '';
    return `
      <div class="journal-list-item" data-po-id="${po.po_id}">
        <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;">
          <div>
            <b>${esc(po.po_no)}</b>${poIncludePpnBadge(po.ppn_included)}
            <span style="background:#fef3c7;color:#92400e;padding:2px 8px;border-radius:4px;font-size:11px;font-weight:600;text-transform:uppercase;margin-left:4px;">menunggu approval</span><br>
            <span style="font-size:13px;">${esc(po.partner_name || '—')} · ${esc(po.payment_type === 'cash' ? 'Cash' : 'Kredit')}</span><br>
            <span style="font-size:12px;color:#6b7280;">Dibuat: ${esc(po.created_by_name || '—')}${po.submitted_by_name ? ' · Diajukan: ' + esc(po.submitted_by_name) : ''}</span>
          </div>
          <div style="text-align:right;font-size:13px;">
            <div style="font-weight:600;">${fmtPoMoney(po.total, cur)}</div>
            ${kurs}
            <div style="color:#6b7280;font-size:12px;">${fmtDate(po.po_date)}</div>
            <div style="color:#6b7280;font-size:12px;">${Number(po.line_count || 0)} baris</div>
          </div>
        </div>
        <div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
          ${actions.join('')}
          ${perms.poApprove ? '' : '<span style="font-size:12px;color:#6b7280;">Mode lihat saja — butuh izin purchase.order.approve untuk menyetujui.</span>'}
        </div>
        <div class="po-detail-panel" data-po-panel="${po.po_id}" style="display:none;margin-top:10px;"></div>
      </div>`;
  }).join('');

  wrap.querySelectorAll('[data-po-approve]').forEach(btn => {
    btn.addEventListener('click', () => onApprovePO(Number(btn.dataset.poApprove)));
  });
  wrap.querySelectorAll('[data-po-reject]').forEach(btn => {
    btn.addEventListener('click', () => onRejectPO(Number(btn.dataset.poReject)));
  });
  wrap.querySelectorAll('[data-po-detail]').forEach(btn => {
    btn.addEventListener('click', () => togglePODetail(Number(btn.dataset.poDetail), btn));
  });
}


// ============================================================
// DETAIL PO — header + baris PO
// ============================================================
async function togglePODetail(poId, btn) {
  const panel = document.querySelector(`[data-po-panel="${poId}"]`);
  if (!panel) return;

  if (panel.style.display !== 'none') {
    panel.style.display = 'none';
    btn.textContent = '📋 Lihat detail';
    return;
  }

  panel.style.display = 'block';
  btn.textContent = '▼ Tutup detail';

  if (poCache[poId]) {
    renderPODetailPanel(panel, poCache[poId]);
    applyOwnPoGuard(panel, poCache[poId]);
    return;
  }

  panel.innerHTML = '<div style="color:#9ca3af;font-size:12px;padding:6px 0;">Memuat detail...</div>';

  try {
    const res = await getPODetail(poId);
    poCache[poId] = res;
    renderPODetailPanel(panel, res);
    applyOwnPoGuard(panel, res);
  } catch (err) {
    panel.innerHTML = `<div style="color:#b91c1c;font-size:12px;">Gagal load detail: ${esc(err.message || err)}</div>`;
  }
}

// Maker-checker: setelah detail termuat, tombol Setujui/Tolak pada kartu
// dilepas bila PO dibuat ATAU diajukan oleh user login (kecuali superadmin).
// Daftar PO (RPC v11.73) tidak mengirim created_by uuid, jadi kepastian
// diambil dari header PO di RPC detail.
function applyOwnPoGuard(panel, res) {
  const h = res?.header || {};
  if (!isMyOwnPO(h)) return;
  const card = panel.closest('[data-po-id]');
  if (!card) return;
  card.querySelectorAll('[data-po-approve],[data-po-reject]').forEach(b => b.remove());
  if (card.querySelector('.po-own-note')) return;
  const note = document.createElement('span');
  note.className = 'po-own-note';
  note.style.cssText = 'font-size:12px;color:#b45309;';
  note.textContent = 'Dibuat/diajukan oleh Anda — tidak bisa menyetujui PO sendiri (maker-checker).';
  const btnDetail = card.querySelector('[data-po-detail]');
  if (btnDetail) btnDetail.insertAdjacentElement('afterend', note);
}



function renderPODetailPanel(panel, res) {
  const h = res?.header || {};
  const lines = res?.lines || [];
  const cur = poCur(h);
  const money = n => fmtPoMoney(n, cur);

  // v11.162 — PO harga sudah termasuk PPN: approver melihat DPP & PPN yang
  // "tersembunyi" di dalam harga sebelum menyetujui.
  const includeBanner = h.ppn_included
    ? `<div style="background:#dbeafe;color:#1e40af;padding:8px 10px;border-radius:6px;margin-bottom:8px;font-size:12px;line-height:1.6;">
        <b>HARGA SUDAH TERMASUK PPN</b> — total PO ${money(h.total)} adalah nilai yang
        dibayar ke supplier. Rincian pajaknya: DPP <b>${fmt(h.dpp_idr)}</b>
        + PPN <b>${fmt(h.ppn_amount_idr)}</b> = total <b>${fmt(h.total_idr)}</b>.
        Harga satuan di bawah ini sudah termasuk PPN.
      </div>`
    : '';

  // PO USD: approver wajib sadar kurs yang dipakai jurnal penerimaan barang.
  const usdBanner = cur === 'USD'
    ? `<div style="background:#eef2ff;color:#312e81;padding:8px 10px;border-radius:6px;margin-bottom:8px;font-size:12px;line-height:1.7;">
        <b>Mata uang: USD</b> · Kurs transaksi <b>${fmtKurs(h.exchange_rate)}</b>
        · Total <b>${money(h.total)}</b> · Setara rupiah <b>${fmt(h.total_idr)}</b>
        <div style="font-size:11px;color:#4338ca;">Harga di bawah ini dalam USD.
        Penerimaan barang (GRN) memakai kurs ini untuk nilai rupiah (base) jurnal.</div>
      </div>`
    : '';

  const info = [
    ['Supplier', `${esc(h.partner_code || '')} — ${esc(h.partner_name || '')}`],
    ['Tanggal PO', fmtDate(h.po_date)],
    ['Perkiraan Datang', fmtDate(h.expected_date)],
    ['Mata Uang', `${esc(cur)}${cur === 'USD' ? ' @ ' + fmtNum(h.exchange_rate) : ''}`],
    ['Cara Bayar', esc(poPaymentLabel(h.payment_type))],
    ['PPN', cur === 'USD'
      ? 'Tidak dipungut di PO'
      : fmtNum(Number(h.ppn_rate || 0) * 100) + ' %' + (h.ppn_included ? ' — sudah termasuk harga' : '')],
    ['Total PO', fmtPoMoney(h.total, cur)],
    ['Dalam Rupiah', fmt(h.total_idr)]
  ];
  if (h.ppn_included) {
    const at = info.findIndex(([k]) => k === 'Dalam Rupiah');
    const extra = [
      ['DPP (Dasar Pengenaan Pajak)', fmt(h.dpp_idr)],
      ['PPN di dalam harga', fmt(h.ppn_amount_idr)]
    ];
    if (at >= 0) info.splice(at + 1, 0, ...extra); else info.push(...extra);
  }
  if (h.note) info.push(['Catatan', esc(h.note)]);
  if (h.review_note) info.push(['Catatan Review', esc(h.review_note)]);
  info.push(['Dibuat / Diajukan', `${esc(h.created_by_name || '—')} / ${esc(h.submitted_by_name || '—')}`]);
  if (h.submitted_at) info.push(['Diajukan pada', esc(fmtDateTime(h.submitted_at))]);

  const infoHtml = '<div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(220px,1fr));'
    + 'gap:6px 14px;background:#f9fafb;border:1px solid #e5e7eb;border-radius:6px;'
    + 'padding:8px 10px;margin-bottom:8px;font-size:12px;color:#374151;">'
    + info.map(([k, v]) =>
        `<div><div style="color:#6b7280;font-size:11px;">${esc(k)}</div><div>${v}</div></div>`
      ).join('')
    + '</div>';

  const rows = lines.map(l => `
    <tr>
      <td data-label="#" style="padding:6px 4px;font-size:12px;text-align:right;color:#6b7280;">${l.line_no ?? ''}</td>
      <td data-label="Item" style="padding:6px 4px;font-size:12px;">
        <b>${esc(l.item_sku || '')}</b> — ${esc(l.display_name || l.item_name || '')}
        ${l.remark ? `<div style="font-size:11px;color:#6b7280;">${esc(l.remark)}</div>` : ''}
      </td>
      <td data-label="Qty" style="padding:6px 4px;font-size:12px;text-align:right;">${fmtNum(l.qty)}</td>
      <td data-label="Satuan" style="padding:6px 4px;font-size:12px;">${esc(l.qty_unit || '')}</td>
      <td data-label="Harga" style="padding:6px 4px;font-size:12px;text-align:right;font-family:'Courier New',monospace;">${money(l.unit_price)}</td>
      <td data-label="Jumlah" style="padding:6px 4px;font-size:12px;text-align:right;font-family:'Courier New',monospace;">${money(l.line_total)}</td>
    </tr>`).join('');

  panel.innerHTML = `
    ${includeBanner}
    ${usdBanner}
    ${infoHtml}
    ${!lines.length
      ? '<div style="color:#9ca3af;font-size:12px;">Tidak ada baris PO.</div>'
      : `<div class="scroll-head">
      <table style="width:100%;border-collapse:collapse;background:#fff;border-radius:6px;overflow:hidden;">
        <thead>
          <tr style="background:#f3f4f6;">
            <th style="padding:6px 4px;text-align:right;font-size:11px;color:#6b7280;font-weight:600;border-bottom:1px solid #e5e7eb;">#</th>
            <th style="padding:6px 4px;text-align:left;font-size:11px;color:#6b7280;font-weight:600;border-bottom:1px solid #e5e7eb;">Item</th>
            <th style="padding:6px 4px;text-align:right;font-size:11px;color:#6b7280;font-weight:600;border-bottom:1px solid #e5e7eb;">Qty</th>
            <th style="padding:6px 4px;text-align:left;font-size:11px;color:#6b7280;font-weight:600;border-bottom:1px solid #e5e7eb;">Satuan</th>
            <th style="padding:6px 4px;text-align:right;font-size:11px;color:#6b7280;font-weight:600;border-bottom:1px solid #e5e7eb;">Harga</th>
            <th style="padding:6px 4px;text-align:right;font-size:11px;color:#6b7280;font-weight:600;border-bottom:1px solid #e5e7eb;">Jumlah</th>
          </tr>
        </thead>
        <tbody>${rows}</tbody>
      </table>
    </div>`}`;
}



// ============================================================
// APPROVE / REJECT PURCHASE ORDER (v11.167)
// RPC: approve_purchase_order(p_po_id, p_note) / reject_purchase_order(p_po_id, p_reason)
// (SQL-v11.71). Maker-checker ditegakkan server; UI menolak lebih awal.
// ============================================================
async function onApprovePO(poId) {
  if (!perms.poApprove) { toast('Tidak ada akses approve pembelian', true); return; }
  const row = poRows.find(r => Number(r.po_id) === Number(poId)) || {};

  // Detail dipakai untuk maker-checker (created_by / submitted_by) & ringkasan.
  let d = poCache[poId];
  if (!d) {
    try {
      d = await getPODetail(poId);
      poCache[poId] = d;
    } catch (err) {
      toast('Gagal memuat detail PO: ' + (err.message || err), true);
      return;
    }
  }
  const h = d?.header || {};
  if (isMyOwnPO(h)) {
    toast('PO ini Anda buat/ajukan sendiri — maker-checker: harus disetujui user lain.', true);
    return;
  }

  const cur = poCur(h);
  const total = cur === 'USD'
    ? `${fmtPoMoney(h.total, 'USD')} = ${fmt(h.total_idr)} (kurs ${fmtKurs(h.exchange_rate)})`
    : fmtPoMoney(h.total, 'IDR');
  const catatanPpn = h.ppn_included
    ? `\nHarga SUDAH termasuk PPN: DPP ${fmt(h.dpp_idr)} + PPN ${fmt(h.ppn_amount_idr)} = ${fmt(h.total_idr)}.`
    : '';
  const msg = `Setujui PO ${poLabel(h || row)}?\n\n`
    + `Supplier: ${h.partner_name || row.partner_name || '—'}\n`
    + `Total: ${total}`
    + catatanPpn
    + `\n\nCatatan approval (opsional):`;
  const note = window.prompt(msg, '');
  if (note === null) return;
  try {
    await approvePurchaseOrder(poId, note.trim() || null);
    toast('✓ PO ' + (h.po_no || row.po_no || '') + ' disetujui — siap diterima gudang');
    delete poCache[poId];
    await refreshAll();
  } catch (err) {
    toast('Gagal menyetujui PO: ' + (err.message || err), true);
  }
}

async function onRejectPO(poId) {
  if (!perms.poApprove) { toast('Tidak ada akses menolak pembelian', true); return; }
  const row = poRows.find(r => Number(r.po_id) === Number(poId)) || {};

  let d = poCache[poId];
  if (!d) {
    try {
      d = await getPODetail(poId);
      poCache[poId] = d;
    } catch (err) {
      toast('Gagal memuat detail PO: ' + (err.message || err), true);
      return;
    }
  }
  const h = d?.header || {};
  if (isMyOwnPO(h)) {
    toast('PO ini Anda buat/ajukan sendiri — maker-checker: harus ditolak/disetujui user lain.', true);
    return;
  }

  const reason = window.prompt(
    `Alasan menolak PO ${poLabel(h || row)} (wajib):\n\n` +
    'PO akan berstatus Ditolak dan pembuat dapat memperbaiki & mengajukan ulang.'
  );
  if (reason === null) return;
  if (!reason.trim()) { toast('Alasan penolakan wajib diisi', true); return; }
  try {
    await rejectPurchaseOrder(poId, reason.trim());
    toast('✓ PO ' + (h.po_no || row.po_no || '') + ' ditolak');
    delete poCache[poId];
    await refreshAll();
  } catch (err) {
    toast('Gagal menolak PO: ' + (err.message || err), true);
  }
}

