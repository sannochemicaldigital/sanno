// js/access.js
import { getCurrentRole, checkSessionState } from './auth.js';
import { supabase } from './supabase-client.js';
import { hasPermission, preloadPermissions } from './permissions.js';

// ============================================================
// BANNER GANGGUAN KONEKSI (DNS / offline / server mati)
//   Dipakai bila query/RPC Supabase gagal karena jaringan, supaya
//   pengguna melihat pesan jelas, bukan halaman kosong tanpa penjelasan.
//   Contoh pemicu: console "net::ERR_NAME_NOT_RESOLVED" pada
//   rpc/get_my_permissions atau REST /page_access.
// ============================================================
let connBannerShown = false;

export function showConnBanner(msg) {
  if (connBannerShown || typeof document === 'undefined' || !document.body) return;
  connBannerShown = true;
  const bar = document.createElement('div');
  bar.className = 'conn-banner';
  const txt = document.createElement('span');
  txt.textContent = msg || 'Koneksi ke server bermasalah. Periksa jaringan, lalu muat ulang.';
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = 'Muat ulang';
  btn.addEventListener('click', () => window.location.reload());
  bar.append(txt, btn);
  document.body.prepend(bar);
  document.body.style.paddingTop = '44px';
}

// ============================================================
// CACHE PAGE ACCESS
// ============================================================
let pageAccessCache = null;
let pageAccessLoading = null;

export async function getAccessMap() {
  if (pageAccessCache) return pageAccessCache;
  if (pageAccessLoading) return pageAccessLoading;

  pageAccessLoading = (async () => {
    try {
      const { data, error } = await supabase.from('page_access').select('page, role');
      if (error) throw error;
      const map = {};
      (data || []).forEach(r => {
        map[r.page] = map[r.page] || new Set();
        map[r.page].add(r.role);
      });
      pageAccessCache = map;
      return map;
    } finally {
      pageAccessLoading = null;
    }
  })();

  return pageAccessLoading;
}

export async function canAccess(page, role = null) {
  const r = role || await getCurrentRole();
  if (!r) return false;
  // Superadmin = akses penuh ke SEMUA halaman, tanpa perlu baris page_access.
  // Selaras dengan bypass role_permissions di SQL/SQL-v11.54.4-superadmin-full-access.sql.
  if (r === 'superadmin') return true;
  const map = await getAccessMap();
  return map[page]?.has(r) === true;
}

export function resetPageAccessCache() {
  pageAccessCache = null;
  pageAccessLoading = null;
}

// ============================================================
// GUARD HALAMAN
// ============================================================
export async function requirePageAccess(pageName) {
  const role = await getCurrentRole();
  if (!role) {
    window.location.href = './index.html';
    return null;
  }

  // v11.81 — status akun sebelum halaman dimuat:
  //   * akun dinonaktifkan admin -> sesi dicabut, kembali ke login
  //   * masih memakai password sementara -> wajib ganti dulu
  try {
    const state = await checkSessionState();
    if (state.status === 'inactive') {
      window.location.href = './index.html?msg=nonaktif';
      return null;
    }
    if (state.status === 'ok' && state.account?.must_change_password) {
      window.location.href = './ubah-password.html?wajib=1';
      return null;
    }
  } catch (e) {
    // Jangan blokir halaman hanya karena pemeriksaan status gagal
    console.error('requirePageAccess(status akun):', e?.message || e);
  }

  let allowed = false;
  try {
    allowed = await canAccess(pageName, role);
  } catch (e) {
    // Gagal jaringan (DNS/offline): JANGAN redirect — kalau diarahkan ke
    // dashboard yang juga butuh jaringan, halaman akan kosong/berputar.
    console.error('requirePageAccess:', e?.message || e);
    showConnBanner('Tidak bisa menghubungi server (jaringan/DNS). Halaman belum dimuat.');
    return null;
  }
  if (!allowed) {
    const fallback = await defaultPageFor(role);
    window.location.href = fallback && fallback !== pageName
      ? `./${fallback}.html`
      : './dashboard.html';
    return null;
  }
  return role;
}

async function defaultPageFor(role) {
  if (role === 'sales')  return 'sales-order';
  if (role === 'kasir')  return 'kasir';
  if (role === 'gudang') return 'inventory';
  return 'dashboard';
}

// ============================================================
// RENDER NAV (preload sekali, lalu instan)
// ============================================================
export async function renderNav(navEl, activePage = null) {
  const role = await getCurrentRole();
  if (!role) return;

  // Preload paralel: permission + page_access
  try {
    await Promise.all([preloadPermissions(), getAccessMap()]);
  } catch (e) {
    console.error('renderNav:', e?.message || e);
    showConnBanner('Menu belum bisa dimuat: koneksi ke server bermasalah.');
    return;
  }

  const menuDefs = [
    { page: 'dashboard',   href: './dashboard.html',   label: 'Dashboard',    perm: 'dashboard.view' },
    { page: 'sales-order', href: './sales-order.html', label: 'Sales Order',  perm: 'sales.order.view' },
    { page: 'approval',    href: './approval.html',    label: 'Approval',     perm: 'sales.order.approve' },
    { page: 'delivery',    href: './delivery.html',    label: 'Delivery',     perm: 'delivery.view' },
    { page: 'piutang',     href: './piutang.html',     label: 'Piutang',      perm: 'historical.view' },
    { page: 'pembelian',   href: './pembelian.html',   label: 'Pembelian',    perm: 'purchase.order.view' },  // ← v11.70
    { page: 'hutang',      href: './hutang.html',      label: 'Hutang',       perm: 'finance.hutang.view' },  // ← BARU
    { page: 'inventory',   href: './inventory.html',   label: 'Inventory',    perm: 'inventory.view' },
    { page: 'kasir',       href: './kasir.html',       label: 'Kasir',        perm: 'kasir.view' },
    { page: 'master',      href: './master.html',      label: 'Master',       perm: 'master.accounts.view' },
    { page: 'journal',     href: './journal.html',     label: 'Jurnal',       perm: 'finance.journal.view' },
    { page: 'rekonsiliasi-bank', href: './rekonsiliasi-bank.html', label: 'Rekonsiliasi Bank', perm: 'finance.bank.view' },
    { page: 'cash-opname', href: './cash-opname.html', label: 'Opname Kas & Bank', perm: 'finance.cash_opname.view' },
    { page: 'payment-request', href: './payment-request.html', label: 'Payment Request', perm: 'finance.payment_request.view' },
    { page: 'reports',     href: './reports.html',     label: 'Laporan',      perm: 'reports.view' },
    { page: 'settings',    href: './settings.html',    label: 'Pengaturan',   perm: 'admin.settings.view' },
    // v11.173 — KHUSUS SUPERADMIN: peta dampak koreksi (baca-saja). Halaman
    //          hanya muncul untuk role superadmin karena page_access + permission
    //          'koreksi.darurat.view' hanya diberikan ke superadmin (SQL-v11.173).
    { page: 'koreksi',     href: './koreksi.html',     label: 'Koreksi Darurat', perm: 'koreksi.darurat.view' }
  ];

  const allowed = [];
  for (const m of menuDefs) {
    const pageOk = await canAccess(m.page, role);
    const permOk = await hasPermission(m.perm);
    if (pageOk && permOk) allowed.push(m);
  }

  // Badge notifikasi Approval = jumlah SO pending + PR submitted + PO pending
  // (v11.167 — purchase_orders.status = 'pending_approval').
  // Sumber RPC get_approval_badges() (SQL/SQL-v11.54.2-pr-admin-approval.sql,
  // diperluas SQL/SQL-v11.167-approval-pembelian-badge.sql -> kunci total).
  // Bila RPC belum ada / error → badge tidak ditampilkan, menu tetap normal.
  let approvalBadge = 0;
  if (allowed.some(m => m.page === 'approval')) {
    try {
      const { data, error } = await supabase.rpc('get_approval_badges');
      if (!error && data) approvalBadge = Number(data.total || 0) || 0;
    } catch (e) {
      approvalBadge = 0;
    }
  }

  // v11.148 — tab "Akun Saya" DIHAPUS. Ganti password, lihat profil, dan
  // (untuk admin) edit profil sekarang lewat ikon profil di topbar
  // (js/profile-chip.js). Halaman ubah-password.html tetap ada karena dipakai
  // pengalihan wajib-ganti-password (js/access.js baris guard di atas).
  navEl.innerHTML = allowed.map(m => {
    const badge = (m.page === 'approval' && approvalBadge > 0)
      ? ` <span class="nav-badge">${approvalBadge}</span>`
      : '';
    return `<a href="${m.href}" class="${m.page === activePage ? 'active' : ''}">${m.label}${badge}</a>`;
  }).join('');
}
