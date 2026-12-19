// js/auth.js
// v11.81 — login best practice: password sementara + wajib ganti sendiri
//   * login() memberi pesan error yang jelas (bukan pesan mentah)
//   * getAccount() membaca status akun (username, is_active,
//     must_change_password, last_login_at) lewat RPC my_account()
//   * changePassword() memanggil RPC self_change_password() — verifikasi
//     password lama + kebijakan password dicek di SERVER
//   * checkSessionState() dipakai js/access.js untuk menolak akun nonaktif
//     dan memaksa ganti password sebelum halaman lain dipakai
import { supabase } from './supabase-client.js';
// v11.139 — judul kolom tabel untuk layar HP (<=640px). Dipasang di sini
// karena auth.js dimuat oleh SEMUA halaman aplikasi, jadi tidak perlu
// menambah <script> di 20 file HTML. Lihat js/mobile-labels.js.
import { installMobileTableLabels } from './mobile-labels.js';
// v11.147 — ikon profil di topbar (sebelah tombol Keluar) + panel "Profil Saya".
// Modul ini hanya mengurus DOM; fungsi data di bawah dikirim saat install
// supaya tidak ada import melingkar auth.js <-> profile-chip.js.
// v11.149 — requestPasswordReset(): tombol "Lupa password" di index.html
//   memanggil Edge Function forgot-password (SQL-v11.145).
// v11.150 — reset mandiri WAJIB cocok username + email terdaftar: browser
//   mengirim email yang diketik user, tetapi server hanya memakainya untuk
//   VERIFIKASI terhadap profiles.email_kontak. Alamat tujuan kirim tetap dari
//   database, dan email yang salah tidak mengubah profil korban sama sekali.
import { installProfileChip } from './profile-chip.js';
// v11.161 - semua <select> bisa dicari: klik dropdown lalu ketik (b -> bu -> ...).
// Dipasang di sini karena auth.js dimuat SEMUA halaman aplikasi.
// Lihat js/searchable-select.js.
import { installSearchableSelects } from './searchable-select.js?v=11.161';
// v11.175 — format tanggal tampilan (Pengaturan > Sistem). Dimuat di requireAuth()
// supaya SEMUA halaman (termasuk halaman cetak) merender tanggal dengan format
// pilihan admin. Modul ini tidak pernah melempar error.
import { muatFormatTanggal } from './date-format.js?v=11.175';

installMobileTableLabels();
installProfileChip({ getAccount, getMyEmailContact, logout });
installSearchableSelects();

// Kebijakan password (selaras validasi server di SQL-v11.81)
export const PASSWORD_MIN_LENGTH = 10;
export const PASSWORD_POLICY_HINT =
  'Minimal 10 karakter, harus memuat huruf dan angka, tidak boleh sama dengan ' +
  'username atau password lama.';

// ============================================================
// CACHE ROLE
// ============================================================
let roleCache = null;
let roleLoading = null;

export async function getCurrentRole() {
  if (roleCache) return roleCache;
  if (roleLoading) return roleLoading;

  roleLoading = (async () => {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return null;

      // 1. Coba baca dari JWT (app_metadata.role) — 0ms
      let role = session.user.app_metadata?.role || null;

      // 2. Fallback: query DB sekali kalau JWT belum punya role
      if (!role) {
        const { data, error } = await supabase
          .from('profiles')
          .select('role')
          .eq('id', session.user.id)
          .single();
        if (!error) role = data?.role ?? null;
      }

      roleCache = role;
      return roleCache;
    } finally {
      roleLoading = null;
    }
  })();

  return roleLoading;
}

export function resetRoleCache() {
  roleCache = null;
  roleLoading = null;
}

// ============================================================
// CACHE STATUS AKUN (RPC my_account — SQL-v11.81)
// ============================================================
let accountCache = null;
let accountLoading = null;

function resetAccountCache() {
  accountCache = null;
  accountLoading = null;
}

/**
 * Status akun user yang sedang login.
 * @param {boolean} fresh true = abaikan cache (dipakai setelah ganti password)
 * @returns {Promise<null|object>} { id, username, email, full_name, role,
 *   is_active, must_change_password, last_login_at, password_changed_at,
 *   temp_password_issued_at }
 */
export async function getAccount(fresh = false) {
  if (fresh) resetAccountCache();
  if (accountCache) return accountCache;
  if (accountLoading) return accountLoading;

  accountLoading = (async () => {
    try {
      const { data: { session } } = await supabase.auth.getSession();
      if (!session) return null;

      const { data, error } = await supabase.rpc('my_account');
      if (!error) {
        const row = Array.isArray(data) ? data[0] : data;
        accountCache = row || null;
        return accountCache;
      }

      // Fallback: SQL-v11.81 belum dieksekusi / RPC gagal.
      // Baca profil langsung; kolom baru bisa saja belum ada.
      const { data: prof, error: pErr } = await supabase
        .from('profiles')
        .select('*')
        .eq('id', session.user.id)
        .single();
      if (pErr) {
        console.warn('getAccount:', error.message || error, '|', pErr.message);
        return null;
      }
      accountCache = {
        ...prof,
        username: prof.username || String(prof.email || '').split('@')[0],
        must_change_password: !!prof.must_change_password
      };
      return accountCache;
    } finally {
      accountLoading = null;
    }
  })();

  return accountLoading;
}

/** true bila user masih memakai password sementara. */
export async function isPasswordChangeRequired() {
  const acc = await getAccount();
  return acc?.must_change_password === true;
}

/**
 * Status email kontak akun sendiri (RPC my_email_contact, SQL-v11.142).
 * Dipakai panel "Profil Saya" (js/profile-chip.js).
 * Tidak pernah melempar error: bila RPC belum ada / gagal, hasilnya null
 * dan panel hanya menampilkan "belum diisi".
 * @returns {Promise<null|{user_id?:string, role?:string, email_kontak:string|null,
 *   email_enabled?:boolean, wajib_isi?:boolean}>}
 */
export async function getMyEmailContact() {
  try {
    const { data, error } = await supabase.rpc('my_email_contact');
    if (error) throw error;
    const row = Array.isArray(data) ? data[0] : data;
    return row || null;
  } catch (e) {
    console.warn('getMyEmailContact:', e?.message || e);
    return null;
  }
}

/**
 * Cek sesi + status akun untuk guard halaman.
 * @returns {Promise<{status:'ok'|'no-session'|'no-profile'|'inactive',account?:object}>}
 */
export async function checkSessionState() {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return { status: 'no-session' };

  const acc = await getAccount(true);
  if (!acc) return { status: 'no-profile' };

  if (acc.is_active === false) {
    // Dinonaktifkan admin -> paksa keluar
    resetRoleCache();
    resetAccountCache();
    try { await supabase.auth.signOut(); } catch (e) { /* abaikan */ }
    return { status: 'inactive' };
  }
  return { status: 'ok', account: acc };
}

// ============================================================
// AUTH
// ============================================================

/** Ubah error Supabase Auth menjadi pesan Bahasa Indonesia. */
export function loginErrorMessage(err) {
  const raw = String(err?.message || err || '');
  const m = raw.toLowerCase();
  if (m.includes('invalid login credentials') || m.includes('invalid_credentials')) {
    return 'Username atau password salah.';
  }
  if (m.includes('email not confirmed')) {
    return 'Akun belum dikonfirmasi. Hubungi admin.';
  }
  if (m.includes('too many') || m.includes('rate limit')) {
    return 'Terlalu banyak percobaan login. Tunggu beberapa menit lalu coba lagi.';
  }
  if (m.includes('failed to fetch') || m.includes('network')) {
    return 'Tidak bisa menghubungi server. Periksa koneksi internet lalu coba lagi.';
  }
  return raw || 'Gagal login. Coba lagi.';
}

export async function login(email, password) {
  let em = String(email || '').trim().toLowerCase();
  if (em && !em.includes('@')) em = em + '@sanno.local';

  const pw = String(password ?? '');
  const attempt = (pass) => supabase.auth.signInWithPassword({ email: em, password: pass });

  let res = await attempt(pw);

  // Kompatibilitas: akun lama yang password-nya pernah diketik dengan spasi
  // di ujung (versi lama login melakukan trim). Coba sekali lagi tanpa spasi.
  if (res.error && pw !== pw.trim() && pw.trim() !== '') {
    const retry = await attempt(pw.trim());
    if (!retry.error) res = retry;
  }

  if (res.error) throw new Error(loginErrorMessage(res.error));

  resetRoleCache();
  resetAccountCache();

  // Catat last_login_at (best effort, tidak menggagalkan login)
  markLogin();

  return res.data.user;
}

/** Catat last_login_at lewat RPC touch_login. Tidak pernah melempar error. */
export function markLogin() {
  Promise.resolve()
    .then(() => supabase.rpc('touch_login'))
    .catch(() => { /* diabaikan */ });
}

export async function logout() {
  resetRoleCache();
  resetAccountCache();
  await supabase.auth.signOut();
  window.location.href = './index.html';
}

/**
 * Ganti password sendiri (RPC self_change_password, SQL-v11.81).
 * Server memverifikasi password lama + kebijakan password.
 */
export async function changePassword(oldPassword, newPassword) {
  if (!oldPassword) throw new Error('Password lama wajib diisi');
  if (String(newPassword || '').length < PASSWORD_MIN_LENGTH) {
    throw new Error(`Password baru minimal ${PASSWORD_MIN_LENGTH} karakter`);
  }

  const { error } = await supabase.rpc('self_change_password', {
    p_old_password: String(oldPassword),
    p_new_password: String(newPassword)
  });

  if (error) {
    if (error.code === 'PGRST202' || /could not find the function/i.test(error.message || '')) {
      throw new Error('Fitur ganti password belum aktif di server (SQL v11.81 belum dijalankan).');
    }
    throw new Error(error.message || 'Gagal mengganti password');
  }

  // Paksa baca ulang status akun (must_change_password sudah false di server)
  await getAccount(true);
}

/**
 * Minta password sementara lewat email kontak (Edge Function forgot-password,
 * SQL-v11.150 — wajib cocok username + email terdaftar).
 *
 * Aturan keamanan (jangan diubah tanpa keputusan pemilik):
 *   * Browser mengirim username + email yang DIKETIK user. Email itu hanya
 *     untuk VERIFIKASI: server membandingkannya dengan profiles.email_kontak
 *     dan alamat tujuan kirim tetap diambil dari database. Jadi password
 *     sementara tidak bisa diarahkan ke email orang lain (cegah account
 *     takeover), dan orang yang hanya tahu username orang lain tidak bisa
 *     memicu reset (password lama korban tetap berlaku).
 *   * Username kosong = pakai sesi login aktif (dipakai halaman yang sudah
 *     login); email verifikasi diambil server dari profil pemilik sesi.
 *   * Edge Function sengaja memberi SATU kalimat yang sama untuk semua hasil
 *     (username tidak ada / email tidak cocok / email kosong / role tidak
 *     diikutkan / throttle), supaya tidak bisa dipakai menebak username atau
 *     email. Jangan menambah detail di sisi browser.
 *   * Fungsi ini tidak melempar error: kalau Edge Function belum di-deploy
 *     atau jaringan bermasalah, halaman login tetap stabil dan user diberi
 *     arahan minta admin.
 *
 * @param {string} [username] username tanpa domain (@sanno.local ditambah server)
 * @param {string} [email] email kontak yang terdaftar (wajib di halaman login)
 * @returns {Promise<{ ok: boolean, pesan: string }>} pesan siap tampil (Bahasa Indonesia)
 */
export async function requestPasswordReset(username = '', email = '') {
  const isi = String(username || '').trim();
  const emailIsi = String(email || '').trim();

  const body = {};
  if (isi) body.username = isi;
  if (emailIsi) body.email = emailIsi;

  try {
    const { data, error } = await supabase.functions.invoke('forgot-password', { body });

    if (error) {
      // Server menolak dengan pesan yang memang boleh tampil (mis. username
      // kosong / sesi kedaluwarsa) -> pakai pesan itu. Selain itu dilempar ke
      // blok catch di bawah.
      let pesanServer = '';
      try {
        const ctx = error?.context;
        if (ctx && typeof ctx.json === 'function') {
          const isiError = await ctx.json();
          pesanServer = String(isiError?.pesan || '').trim();
        }
      } catch {
        /* respons bukan JSON -> abaikan */
      }
      if (pesanServer) return { ok: false, pesan: pesanServer };
      throw error;
    }

    const pesan = String(data?.pesan || '').trim();
    return {
      ok: data?.ok !== false,
      pesan:
        pesan ||
        'Permintaan reset password dikirim. Periksa email kontak akun Anda (termasuk folder spam).',
    };
  } catch (e) {
    console.warn('[auth] requestPasswordReset gagal:', e?.message || e);
    return {
      ok: false,
      pesan:
        'Layanan lupa password belum bisa dipakai. Minta admin memberi password sementara ' +
        '(menu Users > Reset via Email).',
    };
  }
}

export async function currentUser() {
  const { data: { session } } = await supabase.auth.getSession();
  return session?.user ?? null;
}

export async function currentProfile() {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) return null;
  const { data, error } = await supabase
    .from('profiles')
    .select('*')
    .eq('id', session.user.id)
    .single();
  if (error) throw error;
  return data;
}

export async function requireAuth() {
  const { data: { session } } = await supabase.auth.getSession();
  if (!session) {
    window.location.href = './index.html';
    return null;
  }
  // v11.175 — ambil format tanggal dari Pengaturan SEBELUM halaman merender
  // (sekali per halaman; gagal jaringan tidak memblokir halaman).
  await muatFormatTanggal();
  return session.user;
}

// ============================================================
// ROLE HELPERS
// ============================================================
const ROLE_LEVEL = {
  viewer: 1,
  sales: 2, kasir: 2, gudang: 2,
  finance: 3,
  supervisor: 4,
  admin: 5,
  superadmin: 6
};

export async function hasRole(minRole) {
  const role = await getCurrentRole();
  if (!role) return false;
  return (ROLE_LEVEL[role] || 0) >= (ROLE_LEVEL[minRole] || 0);
}

export async function isAdmin()      { return await hasRole('admin'); }
export async function isSuperAdmin() { return (await getCurrentRole()) === 'superadmin'; }
export async function isSales()      { return (await getCurrentRole()) === 'sales'; }
export async function isKasir()      { return (await getCurrentRole()) === 'kasir'; }
export async function isGudang()     { return (await getCurrentRole()) === 'gudang'; }
export async function isFinance()    { return (await getCurrentRole()) === 'finance'; }
export async function isSupervisor() { return (await getCurrentRole()) === 'supervisor'; }

// ============================================================
// SETTINGS
// ============================================================
export async function getSetting(key) {
  const { data, error } = await supabase
    .from('app_settings')
    .select('value')
    .eq('key', key)
    .single();
  if (error) return null;
  return data?.value ?? null;
}