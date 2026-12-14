// js/profile-chip.js
// ============================================================================
// v11.148 — IKON PROFIL DI TOPBAR (tepat di sebelah kiri tombol "Keluar")
// ----------------------------------------------------------------------------
// Isi:
//   * ikon orang + username di bawahnya (tombol kecil di topbar);
//   * diklik -> panel "Profil Saya": nama pengguna, nama lengkap, email
//     terdaftar (profiles.email_kontak), role, status akun,
//     status password, password terakhir diubah, login terakhir,
//     plus tombol "Ganti Password", "Edit Profil" (admin), dan "Keluar";
//     v11.148.1 — email login (alamat @sanno.local) TIDAK ditampilkan karena
//     membingungkan pemilik akun; yang tampil hanya email terdaftar.
//   * v11.148 — mode EDIT khusus admin/superadmin: nama lengkap, email
//     terdaftar, dan role bisa diubah dari panel. Nama pengguna (username)
//     TIDAK bisa diubah. Status akun tetap lewat Pengaturan -> Users
//     (mencegah admin menonaktifkan akunnya sendiri dan terkunci).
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

import { updateUser, setUserEmail, AVAILABLE_ROLES } from './users.js';

const BUILD = 'v11.148.1';

// v11.148 — EDIT PROFIL hanya untuk role ini (keputusan pemilik: "sementara
// hanya admin yang bisa edit"). Server juga memeriksa hal yang sama di RPC
// admin_update_user / admin_set_user_email, jadi ini hanya lapisan tampilan.
const EDIT_ROLE = ['admin', 'superadmin'];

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
let mode = 'tampil';      // 'tampil' | 'edit' (edit hanya untuk admin)
let accCache = null;      // hasil my_account() terakhir
let kontakCache = null;   // hasil my_email_contact() terakhir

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
// v11.148.1 — label chip = USERNAME (bukan kata "Akun").
// Sesi Supabase bisa belum siap saat modul dimuat, sehingga percobaan pertama
// bisa kosong; karena itu dicoba ulang beberapa kali sebelum menyerah.
const NAMA_COBA = 8;      // 8 x 400ms ≈ 3,2 detik
const JEDA_NAMA = 400;
let namaTimer = null;

async function isiNamaChip(percobaan = 0) {
  const el = document.getElementById('userChipName');
  if (!el) return;

  let nama = '';
  try {
    const acc = deps?.getAccount ? await deps.getAccount() : null;
    nama = String(acc?.username || acc?.email || '').trim();
  } catch (e) { /* diabaikan */ }

  if (nama) {
    el.textContent = nama;
    el.title = `Profil saya — ${nama}`;
    el.style.display = '';
    return;
  }

  if (percobaan < NAMA_COBA) {
    clearTimeout(namaTimer);
    namaTimer = setTimeout(() => isiNamaChip(percobaan + 1), JEDA_NAMA);
    return;
  }

  // Username tetap tidak terbaca: jangan tulis "Akun", cukup ikonnya.
  el.textContent = '';
  el.style.display = 'none';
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
      <div class="profile-actions" id="profileActions"></div>
      <p class="profile-note" id="profileNote"></p>
    </div>`;

  document.body.appendChild(overlay);

  // Satu listener untuk semua tombol panel: isi baris aksi diganti-ganti
  // antara mode tampil (Ganti Password / Edit Profil / Keluar) dan mode edit
  // (Simpan / Batal), jadi listener per tombol tidak cocok.
  overlay.addEventListener('click', (e) => {
    if (e.target === overlay) { tutupPanel(); return; }
    const tombol = e.target && typeof e.target.closest === 'function'
      ? e.target.closest('button')
      : null;
    if (!tombol) return;
    switch (tombol.id) {
      case 'profileCloseBtn': tutupPanel(); break;
      case 'profileLogoutBtn': keluar(); break;
      case 'profileEditBtn': mulaiEdit(); break;
      case 'profileCancelBtn': batalEdit(); break;
      case 'profileSaveBtn': simpanEdit(); break;
      default: break;
    }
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

function bolehEdit(acc) {
  return EDIT_ROLE.includes(String(acc?.role || '').trim().toLowerCase());
}

// Elemen panel diambil sekali (id-nya stabil, dibuat oleh pastikanOverlay).
function panelBagian() {
  const el = pastikanOverlay();
  return {
    el,
    headSub: el.querySelector('#profileHeadSub'),
    body: el.querySelector('#profileBody'),
    actions: el.querySelector('#profileActions'),
    note: el.querySelector('#profileNote')
  };
}

// MODE TAMPIL --------------------------------------------------------------
function renderTampil() {
  const { headSub, body, actions, note } = panelBagian();
  const acc = accCache || {};
  const kontak = kontakCache || {};

  const uname = String(acc.username || '').trim();
  const nama = String(acc.full_name || '').trim();
  const role = String(acc.role || '').trim();
  const emailKontak = String(kontak.email_kontak || '').trim();

  headSub.innerHTML = `<b>${esc(uname || 'Profil')}</b>` +
    (nama ? ` &middot; ${esc(nama)}` : '');

  const rows = [
    baris('Nama pengguna', `<b>${esc(uname || '—')}</b>`),
    baris('Nama lengkap', nama ? esc(nama) : '<span class="profile-muted">belum diisi</span>'),
    baris('Email terdaftar', emailKontak
      ? `${esc(emailKontak)}` +
        (kontak.email_enabled
          ? ' <span class="profile-tag ok">ikut email otomatis</span>'
          : '')
      : '<span class="profile-muted">belum diisi</span>' +
        ' <span class="profile-tag warn">lupa password mandiri belum aktif</span>'),
    baris('Role', role ? esc(ROLE_LABEL[role] || role) : '—'),
    baris('Status akun', acc.is_active === false
      ? '<span class="profile-tag bad">Nonaktif</span>'
      : '<span class="profile-tag ok">Aktif</span>'),
    baris('Password', acc.must_change_password === true
      ? '<span class="profile-tag warn">Password sementara — wajib diganti</span>'
      : 'Password sendiri'),
    baris('Password terakhir diubah', fmtWaktu(acc.password_changed_at)),
    baris('Login terakhir', fmtWaktu(acc.last_login_at))
  ];

  if (acc.temp_password_issued_at) {
    rows.push(baris('Password sementara dikirim', fmtWaktu(acc.temp_password_issued_at)));
  }

  body.innerHTML = rows.join('');

  actions.innerHTML =
    `<a class="btn btn-primary" href="./ubah-password.html">Ganti Password</a>` +
    (bolehEdit(acc)
      ? `<button type="button" class="btn btn-secondary" id="profileEditBtn">Edit Profil</button>`
      : '') +
    `<button type="button" class="btn btn-danger" id="profileLogoutBtn">Keluar</button>`;

  note.innerHTML = bolehEdit(acc)
    ? 'Nama lengkap, role, dan email terdaftar bisa Anda ubah sendiri lewat ' +
      '<b>Edit Profil</b>. Nama pengguna tidak bisa diubah. Status akun diubah ' +
      'lewat <b>Pengaturan &rarr; Users</b>.'
    : 'Nama lengkap, role, email terdaftar, dan status akun diubah oleh admin. ' +
      'Password hanya bisa diganti oleh pemilik akun lewat <b>Ganti Password</b>.';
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

// ============================================================
// MODE EDIT (hanya admin/superadmin)
// ============================================================
function keluar() {
  if (deps?.logout) deps.logout();
  else window.location.href = './index.html';
}

function konfirmasi(pesan) {
  try {
    if (typeof window !== 'undefined' && typeof window.confirm === 'function') {
      return window.confirm(pesan);
    }
  } catch (e) { /* diabaikan */ }
  return true;
}

function beriPesan(pesan) {
  try {
    if (typeof window !== 'undefined' && typeof window.alert === 'function') {
      window.alert(pesan);
      return;
    }
  } catch (e) { /* diabaikan */ }
  console.warn('[profile-chip]', pesan);
}

function mulaiEdit() {
  if (!bolehEdit(accCache)) return;
  mode = 'edit';
  renderEdit();
}

function batalEdit() {
  mode = 'tampil';
  renderTampil();
}

// Opsi role: superadmin hanya muncul untuk pemanggil superadmin (pola sama
// dengan form edit user di js/settings-page.js).
function opsiRole(acc) {
  const sekarang = String(acc?.role || '').trim();
  const roleSaya = sekarang.toLowerCase();
  const daftar = AVAILABLE_ROLES.filter(
    (r) => r.value !== 'superadmin' || roleSaya === 'superadmin'
  );
  if (sekarang && !daftar.some((r) => r.value === sekarang)) {
    daftar.push({ value: sekarang, label: sekarang });
  }
  return daftar.map((r) =>
    `<option value="${esc(r.value)}"${r.value === sekarang ? ' selected' : ''}>${esc(r.label)}</option>`
  ).join('');
}

function renderEdit() {
  const { body, actions, note } = panelBagian();
  const acc = accCache || {};
  const email = String(kontakCache?.email_kontak || '');

  body.innerHTML = `
    <div class="profile-form">
      <div class="form-row">
        <label for="pfUsername">Nama pengguna</label>
        <input id="pfUsername" type="text" value="${esc(acc.username || '')}" disabled>
        <div class="profile-hint">Nama pengguna tidak bisa diubah.</div>
      </div>
      <div class="form-row">
        <label for="pfFullName">Nama lengkap</label>
        <input id="pfFullName" type="text" maxlength="80" autocomplete="off"
               value="${esc(acc.full_name || '')}" placeholder="Nama lengkap">
      </div>
      <div class="form-row">
        <label for="pfEmail">Email terdaftar</label>
        <input id="pfEmail" type="email" autocomplete="off"
               value="${esc(email)}" placeholder="nama@perusahaan.com">
        <div class="profile-hint">Dipakai untuk kirim password sementara.
          Kosongkan bila belum ada.</div>
      </div>
      <div class="form-row">
        <label for="pfRole">Role</label>
        <select id="pfRole">${opsiRole(acc)}</select>
      </div>
      <div class="form-row">
        <label>Status akun</label>
        <input type="text" value="${acc.is_active === false ? 'Nonaktif' : 'Aktif'}" disabled>
        <div class="profile-hint">Status diubah lewat
          Pengaturan &rarr; Users.</div>
      </div>
    </div>`;

  actions.innerHTML =
    `<button type="button" class="btn btn-primary" id="profileSaveBtn">Simpan</button>` +
    `<button type="button" class="btn btn-secondary" id="profileCancelBtn">Batal</button>`;

  note.textContent = 'Nama pengguna tidak bisa diubah. Perubahan role berlaku ' +
    'setelah login ulang.';
}

async function simpanEdit() {
  const acc = accCache || {};
  if (!acc.id) return;

  const btn = document.getElementById('profileSaveBtn');
  const nama = String(document.getElementById('pfFullName')?.value || '').trim();
  const email = String(document.getElementById('pfEmail')?.value || '').trim().toLowerCase();
  const roleBaru = String(document.getElementById('pfRole')?.value || '').trim();
  const roleLama = String(acc.role || '').trim();
  const emailLama = String(kontakCache?.email_kontak || '').trim().toLowerCase();

  if (!nama) { beriPesan('Nama lengkap wajib diisi.'); return; }
  if (!roleBaru) { beriPesan('Role wajib dipilih.'); return; }
  if (roleBaru !== roleLama && !konfirmasi(
    `Role diubah dari ${ROLE_LABEL[roleLama] || roleLama} menjadi ` +
    `${ROLE_LABEL[roleBaru] || roleBaru}.\n` +
    'Hak akses mengikuti role baru setelah login ulang. Lanjutkan?')) return;

  if (btn) { btn.disabled = true; btn.textContent = 'Menyimpan…'; }

  let peringatan = '';
  try {
    await updateUser(acc.id, {
      full_name: nama,
      role: roleBaru,
      is_active: acc.is_active !== false
    });

    if (email !== emailLama) {
      try {
        await setUserEmail(acc.id, email);
      } catch (err) {
        peringatan = 'Profil tersimpan, tetapi email terdaftar gagal diubah: ' +
          (err?.message || String(err));
      }
    }

    mode = 'tampil';
    await muatUlang();
  } catch (err) {
    beriPesan('Gagal menyimpan profil: ' + (err?.message || String(err)));
    if (btn) { btn.disabled = false; btn.textContent = 'Simpan'; }
    return;
  }

  if (peringatan) beriPesan(peringatan);
}

async function muatUlang() {
  const { headSub, body } = panelBagian();
  const [acc, kontak] = await Promise.all([
    deps?.getAccount ? deps.getAccount(true) : Promise.resolve(null),
    deps?.getMyEmailContact ? deps.getMyEmailContact() : Promise.resolve(null)
  ]);
  accCache = acc || null;
  kontakCache = kontak || null;

  if (!acc) {
    headSub.textContent = 'Data akun tidak terbaca';
    body.innerHTML =
      '<p class="profile-muted">Data akun tidak bisa dimuat. Periksa koneksi ke server ' +
      'lalu buka lagi panel ini.</p>';
    return;
  }

  if (mode === 'edit' && bolehEdit(accCache)) renderEdit();
  else { mode = 'tampil'; renderTampil(); }
  isiNamaChip();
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
    el.querySelector('#profileActions').innerHTML = '';
    el.querySelector('#profileNote').textContent = '';
    mode = 'tampil';

    await muatUlang();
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
      <span class="user-chip-name" id="userChipName">&hellip;</span>
    </button>`;

  logoutBtn.parentNode.insertBefore(wrap, logoutBtn);

  wrap.querySelector('#userChipBtn').addEventListener('click', () => { bukaPanel(); });
  isiNamaChip();

  console.info(`[profile-chip] build ${BUILD}`);
}
