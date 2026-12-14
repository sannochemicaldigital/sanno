// js/blending.js
// Data layer produksi / blending (SQL-v11.151).
// Aturan proyek: file ini HANYA berbicara ke Supabase/RPC, tidak menyentuh DOM.
import { supabase } from './supabase-client.js';

function mapBlendError(error, fallback = 'Gagal memproses blending') {
  const msg = String(error?.message || '');
  if (error?.code === 'PGRST202' || /could not find the function|does not exist/i.test(msg)) {
    return new Error('RPC blending belum ada di database. Jalankan SQL/SQL-v11.151-produksi-blending.sql dulu.');
  }
  if (error?.code === '42501' || error?.code === 'PGRST301' || /permission denied/i.test(msg)) {
    return new Error(msg || 'Akun Anda tidak berhak melakukan aksi blending ini.');
  }
  if (error?.code === 'P0001') {
    return new Error(msg || fallback);
  }
  return error instanceof Error ? error : new Error(msg || fallback);
}

// Daftar resep + estimasi HPP memakai avg_cost saat ini.
// onlyActive=false dipakai untuk menampilkan resep nonaktif di layar.
export async function listBlendRecipes({ search = null, onlyActive = true } = {}) {
  const { data, error } = await supabase.rpc('list_blend_recipes', {
    p_search: search && String(search).trim() ? String(search).trim() : null,
    p_only_active: onlyActive !== false
  });
  if (error) throw mapBlendError(error, 'Gagal memuat daftar resep blending');
  return data || [];
}

// Detail satu resep (header + bahan + stok/HPP terkini).
export async function getBlendRecipe(recipeId) {
  const id = Number(recipeId);
  if (!Number.isFinite(id) || id <= 0) throw new Error('Resep blending tidak valid');
  const { data, error } = await supabase.rpc('get_blend_recipe', { p_recipe_id: id });
  if (error) throw mapBlendError(error, 'Gagal memuat resep blending');
  return data;
}

// Simpan resep: id kosong = tambah, id terisi = ubah + ganti seluruh baris bahan.
export async function saveBlendRecipe(payload) {
  const { data, error } = await supabase.rpc('save_blend_recipe', {
    p_payload: payload || {}
  });
  if (error) throw mapBlendError(error, 'Gagal menyimpan resep blending');
  return data;
}

// Nonaktifkan (default) atau hapus permanen resep yang belum dipakai batch.
export async function deleteBlendRecipe(recipeId, mode = 'nonaktif') {
  const id = Number(recipeId);
  if (!Number.isFinite(id) || id <= 0) throw new Error('Resep blending tidak valid');
  const { data, error } = await supabase.rpc('delete_blend_recipe', {
    p_recipe_id: id,
    p_mode: mode === 'hapus' ? 'hapus' : 'nonaktif'
  });
  if (error) throw mapBlendError(error, 'Gagal menonaktifkan resep blending');
  return data;
}

// Pratinjau (dry-run). Error bisnis dikembalikan sebagai { ok:false, errors:[...] }
// oleh RPC, jadi tidak dilempar sebagai exception.
export async function previewBlend(payload) {
  const { data, error } = await supabase.rpc('preview_blend', {
    p_payload: payload || {}
  });
  if (error) throw mapBlendError(error, 'Gagal menghitung pratinjau blending');
  return data || { ok: false, errors: ['Pratinjau tidak mengembalikan data.'] };
}

// Eksekusi batch: stok bahan keluar, stok hasil masuk, jurnal otomatis.
export async function executeBlend(payload) {
  const { data, error } = await supabase.rpc('execute_blend', {
    p_payload: payload || {}
  });
  if (error) throw mapBlendError(error, 'Gagal mengeksekusi blending');
  return data;
}

// Riwayat batch. from/to kosong = default RPC (90 hari terakhir).
export async function listBlendBatches({ from = null, to = null, search = null, status = null } = {}) {
  const { data, error } = await supabase.rpc('list_blend_batches', {
    p_from: from || null,
    p_to: to || null,
    p_search: search && String(search).trim() ? String(search).trim() : null,
    p_status: status || null
  });
  if (error) throw mapBlendError(error, 'Gagal memuat riwayat blending');
  return data || [];
}

// Detail batch + rincian bahan/hasil + nomor jurnal.
export async function getBlendBatch(batchId) {
  const id = Number(batchId);
  if (!Number.isFinite(id) || id <= 0) throw new Error('Batch produksi tidak valid');
  const { data, error } = await supabase.rpc('get_blend_batch', { p_batch_id: id });
  if (error) throw mapBlendError(error, 'Gagal memuat detail batch produksi');
  return data;
}

// Batalkan batch: jurnal reversal bulan berjalan + stok/HPP dipulihkan.
export async function cancelBlend(batchId, reason = null) {
  const id = Number(batchId);
  if (!Number.isFinite(id) || id <= 0) throw new Error('Batch produksi tidak valid');
  const { data, error } = await supabase.rpc('cancel_blend', {
    p_batch_id: id,
    p_reason: reason && String(reason).trim() ? String(reason).trim() : null
  });
  if (error) throw mapBlendError(error, 'Gagal membatalkan batch produksi');
  return data;
}
