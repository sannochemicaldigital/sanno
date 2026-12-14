// js/users.js
import { supabase } from './supabase-client.js';

// Kolom profil yang dipakai layar Settings (SQL-v11.81 menambah kolom password)
const USER_COLS_BASE = 'id, email, full_name, role, is_active, created_at';
const USER_COLS_V1181 =
  'id, email, username, full_name, role, is_active, created_at, ' +
  'must_change_password, last_login_at, password_changed_at, temp_password_issued_at';

export async function listUsers() {
  let { data, error } = await supabase
    .from('profiles')
    .select(USER_COLS_V1181)
    .order('created_at', { ascending: false });

  // Kolom v11.81 belum ada (SQL belum dieksekusi) -> pakai daftar lama
  if (error && (error.code === '42703' || /column .* does not exist/i.test(error.message || ''))) {
    const fallback = await supabase
      .from('profiles')
      .select(USER_COLS_BASE)
      .order('created_at', { ascending: false });
    if (fallback.error) throw fallback.error;
    data = fallback.data.map(u => ({
      ...u,
      username: String(u.email || '').split('@')[0],
      must_change_password: false
    }));
    error = null;
  }
  if (error) throw error;
  return data || [];
}

// Direktori ringan id -> label, dipakai untuk menampilkan "siapa yang input"
// (journals.created_by / audit_logs.user_id).
export async function getProfileDirectory() {
  const { data, error } = await supabase
    .from('profiles')
    .select('id, email, full_name');
  if (error) throw error;
  const map = new Map();
  (data || []).forEach(p => {
    map.set(p.id, p.full_name ? `${p.full_name} (${p.email})` : (p.email || p.id));
  });
  return map;
}

/**
 * Buat user baru (RPC admin_create_user, SQL-v11.81).
 * p_password boleh kosong -> server membuat password sementara.
 * @returns {Promise<{user_id:string,username:string,email:string,
 *   temp_password:string|null,was_generated:boolean}>}
 */
export async function createUser({ username, password, full_name, role, must_change_password = true }) {
  const cleanUser = String(username || '').trim().toLowerCase();
  let res = await supabase.rpc('admin_create_user', {
    p_username: cleanUser,
    p_password: password || '',
    p_full_name: full_name,
    p_role: role,
    p_must_change: must_change_password !== false
  });

  // DB belum menjalankan SQL-v11.81 (fungsi masih 4 argumen) -> pakai versi lama
  if (res.error && (res.error.code === 'PGRST202'
      || /could not find the function/i.test(res.error.message || ''))) {
    res = await supabase.rpc('admin_create_user', {
      p_username: cleanUser,
      p_password: password,
      p_full_name: full_name,
      p_role: role
    });
  }
  if (res.error) throw res.error;

  const row = Array.isArray(res.data) ? res.data[0] : res.data;
  if (row && typeof row === 'object') {
    return {
      user_id: row.user_id,
      username: row.username || cleanUser,
      email: row.email || `${cleanUser}@sanno.local`,
      temp_password: row.temp_password || null,
      was_generated: !!row.was_generated
    };
  }
  // Versi lama mengembalikan uuid saja
  return {
    user_id: row,
    username: cleanUser,
    email: `${cleanUser}@sanno.local`,
    temp_password: password || null,
    was_generated: false
  };
}

/**
 * Reset password user oleh admin (RPC admin_reset_password, SQL-v11.81).
 * @returns {Promise<string>} password sementara baru
 */
export async function resetUserPassword(userId) {
  const { data, error } = await supabase.rpc('admin_reset_password', { p_user_id: userId });
  if (error) {
    if (error.code === 'PGRST202' || /could not find the function/i.test(error.message || '')) {
      throw new Error('Reset password belum aktif di server (SQL v11.81 belum dijalankan).');
    }
    throw error;
  }
  return data;
}

export async function updateUser(userId, { full_name, role, is_active }) {
  const { error } = await supabase.rpc('admin_update_user', {
    p_user_id: userId,
    p_full_name: full_name,
    p_role: role,
    p_is_active: is_active
  });
  if (error) throw error;
}

/**
 * Admin mengisi / menghapus email terdaftar (profiles.email_kontak) user lain
 * maupun akun sendiri. RPC admin_set_user_email (SQL-v11.142): butuh role
 * admin/superadmin + permission admin.users.edit + Gerbang B (role target
 * harus ada di email_settings.enabled_roles). Email kosong = hapus.
 * @param {string} userId  uuid profil target
 * @param {string} email   email baru ('' = hapus)
 * @returns {Promise<string>} email tersimpan ('' bila dihapus)
 */
export async function setUserEmail(userId, email) {
  const { data, error } = await supabase.rpc('admin_set_user_email', {
    p_user_id: userId,
    p_email: email || ''
  });
  if (error) {
    if (error.code === 'PGRST202' || /could not find the function/i.test(error.message || '')) {
      throw new Error('Ubah email terdaftar belum aktif di server (SQL-v11.142 belum dijalankan).');
    }
    throw error;
  }
  return data || '';
}

export async function deleteUser(userId) {
  const { error } = await supabase.rpc('admin_delete_user', { p_user_id: userId });
  if (error) throw error;
}

// Daftar role yang bisa dipilih saat buat/edit user
export const AVAILABLE_ROLES = [
  { value: 'viewer',     label: 'Viewer (read-only)' },
  { value: 'sales',      label: 'Sales' },
  { value: 'kasir',      label: 'Kasir' },
  { value: 'gudang',     label: 'Gudang' },
  { value: 'finance',    label: 'Finance' },
  { value: 'supervisor', label: 'Supervisor' },
  { value: 'admin',      label: 'Admin' },
  { value: 'superadmin', label: 'Superadmin' }
];