// js/profile-chip.js
// ============================================================================
// v11.147 — IKON PROFIL DI TOPBAR (tepat di sebelah kiri tombol "Keluar")
// ----------------------------------------------------------------------------
// Isi:
//   * ikon orang + username di bawahnya (tombol kecil di topbar);
//   * diklik -> panel "Profil Saya": nama pengguna, nama lengkap, email
//     terdaftar (profiles.email_kontak), email login, role, status akun,
//     status password, password terakhir diubah, login terakhir,
//     plus tombol "Ganti Password" dan "Keluar".
//
// ATURAN MAIN
//   * Modul ini HANYA mengurus DOM. Data akun diambil dari lapisan data
//     js/auth.js (getAccount, getMyEmailContact, logout) yang DIKIRIM saat
//     install — sengaja tidak di-import statis supaya tidak ada import
//     melingkar auth.js <-> profile-chip.js.
//   * Dipasang sekali per halaman dari js/auth.js (dimuat semua halaman
//     aplikasi), pola sama dengan js/mobile-labels.js.
//   * Halaman yang tidak punya tombol #logoutBtn (login, ganti password,
//     halaman cetak) otomatis dilewati tanpa error.
//   * Teks Bahasa Indonesia, tanggal dd/mm/yyyy (aturan proyek).
// ============================================================================

const BUILD = 'v11.147.0';

// Label role yang dipakai di seluruh aplikasi (profiles.role)
const ROLE_LABEL = {
  viewer: 'Viewer',
  sales: 'Sales',
  kasir: 'Kasir',
  gudang: 'Gudang',
  finance: 'Finance',
  supervisor: 'Supervisor',
  admin: 'Admin',
  superadmin: 'Superadmin'
};

let deps = null;          // { getAccount, getMyEmailContact, logout }
let installed = false;
let overlay = null;
let busy = false;
let overflowSebelum = '';

// ============================================================
// HELPER KECIL
// ============================================================
function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function svgOrang(ukuran) {
  const s = Number(ukuran) || 20;
  return `<svg viewBox="0 0 24 24" width="${s}" height="${s}" fill="none"
    stroke="currentColor" stroke-width="1.9" stroke-linecap="round"
    stroke-linejoin="round" aria-hidden="true" focusable="false">
    <circle cx="12" cy="8" r="4"></circle>
    <path d="M4.5 20.5v-.7a7.5 7.5 0 0 1 15 0v.7"></path>
  </svg>`;
}

function fmtTanggal(nilai) {
  if (!nilai) return '—';
  const d = new Date(nilai);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('id-ID', { day: '2-digit', month: '2-digit', year: 'numeric' });
}

function fmtWaktu(nilai) {
  if (!nilai) return '—';
  const d = new Date(nilai);
  if (Number.isNaN(d.getTime())) return '—';
  const jam = d.toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });
  return `${fmtTanggal(nilai)} ${jam}`;
}

// ============================================================
// NAMA DI BAWAH IKON
// ============================================================
async function isiNamaChip() {
  const el = document.getElementById('userChipName');
  if (!el) return;
  try {
    const acc = deps?.getAccount ? await deps.getAccount() : null;
    const nama = String(acc?.username || acc?.email || '').trim();
    el.textContent = nama || 'Akun';
    el.title = nama || 'Akun';
  } catch (e) {
    el.textContent = 'Akun';
  }
}

// ============================================================
// PANEL PROFIL (dibuat sekali, dipakai ulang)
// ============================================================
function pastikanOverlay() {
  if (overlay) return overlay;

  overlay = document.createElement('div');
  overlay.className = 'profile-overlay';
  overlay.id = 'profileOverlay';
  overlay.innerHTML = `
    <div class="profile-dialog" role="dialog" aria-modal="true"
         aria-labelledby="profileDialogTitle">
      <button type="button" class="profile-close" id="profileCloseBtn"
              aria-label="Tutup profil">&times;</button>
      <div class="profile-head">
        <span class="profile-avatar">${svgOrang(26)}</span>
        <div class="profile-head-text">
          <h3 id="profileDialogTitle">Profil Saya</h3>
          <div class="profile-head-sub" id="profileHeadSub">Memuat…</div>
        </div>
      </div>
      <div class="profile-body" id="profileBody">
        <p class="profile-muted">Memuat data akun…</p>
      </div>
      <div class="profile-actions">
        <a class="btn btn-primary" href="./ubah-password.html">Ganti Password</a>
        <button type="button" class="btn btn-danger" id="profileLogoutBtn">Keluar</button>
      </div>
      <p class="profile-note">
        Nama lengkap, role, email terdaftar, dan status akun diubah oleh admin
        lewat menu <b>Pengaturan &rarr; Users</b>. Password hanya bisa diganti
        oleh pemilik akun (tombol Ganti Password).
      </p>
    </div>`;

  document.body.appendChild(overlay);

  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) tutupPanel();
  });
  overlay.querySelector('#profileCloseBtn').addEventListener('click', tutupPanel);
  overlay.querySelector('#profileLogoutBtn').addEventListener('click', () => {
    if (deps?.logout) deps.logout();
    else window.location.href = './index.html';
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && overlay.classList.contains('show')) tutupPanel();
  });

  return overlay;
}

function baris(label, nilaiHtml) {
  return `<div class="profile-row">` +
    `<span class="profile-key">${esc(label)}</span>` +
    `<span class="profile-val">${nilaiHtml}</span>` +
    `</div>`;
}

function isiPanel(acc, kontak) {
  const headSub = overlay.querySelector('#profileHeadSub');
  const body = overlay.querySelector('#profileBody');

  const uname = String(acc?.username || '').trim();
  const nama = String(acc?.full_name || '').trim();
  const role = String(acc?.role || '').trim();
  const emailKontak = String(kontak?.email_kontak || '').trim();
  const emailLogin = String(acc?.email || '').trim();

  headSub.innerHTML = `<b>${esc(uname || emailLogin || 'Akun')}</b>` +
    (nama ? ` &middot; ${esc(nama)}` : '');

  const rows = [
    baris('Nama pengguna', `<b>${esc(uname || '—')}</b>`),
    baris('Nama lengkap', nama ? esc(nama) : '<span class="profile-muted">belum diisi</span>'),
    baris('Email terdaftar', emailKontak
      ? `${esc(emailKontak)}` +
        (kontak?.email_enabled
          ? ' <span class="profile-tag ok">ikut email otomatis</span>'
          : '')
      : '<span class="profile-muted">belum diisi</span>' +
        ' <span class="profile-tag warn">lupa password mandiri belum aktif</span>'),
    baris('Email login', emailLogin ? esc(emailLogin) : '—'),
    baris('Role', role ? esc(ROLE_LABEL[role] || role) : '—'),
    baris('Status akun', acc?.is_active === false
      ? '<span class="profile-tag bad">Nonaktif</span>'
      : '<span class="profile-tag ok">Aktif</span>'),
    baris('Password', acc?.must_change_password === true
      ? '<span class="profile-tag warn">Password sementara — wajib diganti</span>'
      : 'Password sendiri'),
    baris('Password terakhir diubah', fmtWaktu(acc?.password_changed_at)),
    baris('Login terakhir', fmtWaktu(acc?.last_login_at))
  ];

  if (acc?.temp_password_issued_at) {
    rows.push(baris('Password sementara dikirim', fmtWaktu(acc.temp_password_issued_at)));
  }

  body.innerHTML = rows.join('');
}

function tutupPanel() {
  if (!overlay) return;
  overlay.classList.remove('show');
  document.body.style.overflow = overflowSebelum;
  const btn = document.getElementById('userChipBtn');
  if (btn) {
    btn.setAttribute('aria-expanded', 'false');
    try { btn.focus(); } catch (e) { /* diabaikan */ }
  }
}

async function bukaPanel() {
  if (busy) return;
  busy = true;
  try {
    const el = pastikanOverlay();
    overflowSebelum = document.body.style.overflow || '';
    el.classList.add('show');
    document.body.style.overflow = 'hidden';
    const btn = document.getElementById('userChipBtn');
    if (btn) btn.setAttribute('aria-expanded', 'true');

    el.querySelector('#profileHeadSub').textContent = 'Memuat…';
    el.querySelector('#profileBody').innerHTML =
      '<p class="profile-muted">Memuat data akun…</p>';

    const [acc, kontak] = await Promise.all([
      deps?.getAccount ? deps.getAccount(true) : Promise.resolve(null),
      deps?.getMyEmailContact ? deps.getMyEmailContact() : Promise.resolve(null)
    ]);

    if (!acc) {
      el.querySelector('#profileHeadSub').textContent = 'Data akun tidak terbaca';
      el.querySelector('#profileBody').innerHTML =
        '<p class="profile-muted">Data akun tidak bisa dimuat. Periksa koneksi ke server ' +
        'lalu buka lagi panel ini.</p>';
      return;
    }
    isiPanel(acc, kontak);
  } catch (e) {
    console.error('[profile-chip] gagal membuka profil:', e?.message || e);
    if (overlay) {
      overlay.querySelector('#profileHeadSub').textContent = 'Terjadi kesalahan';
      overlay.querySelector('#profileBody').innerHTML =
        `<p class="profile-muted">${esc(e?.message || 'Gagal memuat data akun.')}</p>`;
    }
  } finally {
    busy = false;
  }
}

// ============================================================
// INSTALL (dipanggil dari js/auth.js)
// ============================================================
/**
 * Pasang ikon profil di topbar, di sebelah kiri tombol Keluar.
 * @param {{getAccount?:Function, getMyEmailContact?:Function, logout?:Function}} dependensi
 */
export function installProfileChip(dependensi) {
  if (dependensi) deps = dependensi;
  if (installed || typeof document === 'undefined') return;

  if (!document.body) {
    document.addEventListener('DOMContentLoaded', () => installProfileChip(deps), { once: true });
    return;
  }

  const logoutBtn = document.getElementById('logoutBtn');
  if (!logoutBtn || !logoutBtn.parentNode) return; // halaman tanpa tombol Keluar: lewati

  // Hanya di topbar. Halaman seperti ubah-password.html juga punya #logoutBtn
  // tetapi tombolnya di dalam kartu form (bukan topbar) -> jangan disisipi chip.
  const diTopbar = typeof logoutBtn.closest === 'function'
    ? !!logoutBtn.closest('.topbar')
    : true;
  if (!diTopbar) return;

  installed = true;

  const wrap = document.createElement('div');
  wrap.className = 'user-chip-wrap';
  wrap.innerHTML = `
    <button type="button" class="user-chip" id="userChipBtn" title="Profil saya"
            aria-haspopup="dialog" aria-expanded="false">
      <span class="user-chip-icon">${svgOrang(22)}</span>
      <span class="user-chip-name" id="userChipName">Akun</span>
    </button>`;

  logoutBtn.parentNode.insertBefore(wrap, logoutBtn);

  wrap.querySelector('#userChipBtn').addEventListener('click', () => { bukaPanel(); });
  isiNamaChip();

  console.info(`[profile-chip] build ${BUILD}`);
}
