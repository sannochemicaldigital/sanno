// js/items.js
import { supabase } from './supabase-client.js';

export async function listItems() {
  const { data, error } = await supabase
    .from('items').select('*').eq('is_active', true).order('sku');
  if (error) throw error;
  return data;
}

// v11.55.1 — Edit NAMA item (admin+) lewat RPC `set_item_name`.
// Kenapa TIDAK memakai .update() langsung (itu penyebab error 403):
//   * `.update()` langsung dijaga RLS `items_update_admin` (SQL/SQL-04.sql:38-41)
//     yang memeriksa ROLE, sedangkan tombol Edit ditentukan PERMISSION
//     `inventory.item.edit` -> akun non-admin/superadmin yang tetap punya
//     permission tsb ditolak DB: PATCH /rest/v1/items?id=eq.112 -> 403.
//   * RPC `public.set_item_name` (SQL/SQL-v11.55.1) SECURITY DEFINER: memeriksa
//     has_permission('inventory.item.edit'), hanya menulis kolom `name`, dan
//     mencatat audit_logs 'item.rename'.
//   * `sku`, `unit`, `min_stock`, `stock_qty`, `avg_cost` TIDAK pernah dikirim
//     dari form ini (SKU = referensi dokumen & cetakan, stok/HPP = wewenang RPC).
export async function updateItemName(id, name) {
  const clean = String(name ?? '').trim();
  if (!clean) throw new Error('Nama item wajib diisi');
  if (clean.length > 150) throw new Error('Nama item maksimal 150 karakter');

  const { data, error } = await supabase.rpc('set_item_name', {
    p_item_id: Number(id),
    p_name: clean
  });

  if (error) {
    const msg = String(error.message || '');
    if (error.code === 'PGRST202' || /could not find the function|does not exist/i.test(msg)) {
      throw new Error('RPC set_item_name belum ada di database. Jalankan SQL/SQL-v11.55.1-edit-nama-item-rpc.sql dulu.');
    }
    if (error.code === '42501' || error.code === 'PGRST301' || /permission denied|Ditolak:/i.test(msg)) {
      throw new Error('Ditolak database: akun Anda tidak berhak mengubah nama item (butuh izin "inventory.item.edit" / role admin+).');
    }
    throw error;
  }

  return data;
}

// v11.57 — form Tambah Item di tab Inventory di lengkapi kemasan (drum) dan
// nama beli/jual. Semua kolom opsional; bila kosong dikirim NULL.
//   * packaging_nama      = label kemasan ("Drum", "Jerigen" ...)
//   * packaging_isi_kg    = isi kemasan dalam kg   (dipakai item satuan kg)
//   * packaging_isi_ltr   = isi kemasan dalam ltr  (dipakai item satuan ltr)
//   * nama_beli/nama_jual = nama alternatif pada dokumen pembelian/penjualan
// Kolom stok & HPP tetap dipaksa 0 (syarat RLS `items_insert` untuk gudang).
export async function createItem({
  sku, name, unit = 'pcs', min_stock = 0,
  nama_beli = null, nama_jual = null,
  packaging_nama = null, packaging_isi_kg = null, packaging_isi_ltr = null
}) {
  const { data, error } = await supabase
    .from('items')
    .insert({
      sku,
      name,
      unit,
      min_stock,
      stock_qty: 0,       // WAJIB 0 untuk gudang
      avg_cost: 0,        // WAJIB 0 untuk gudang
      is_active: true,
      nama_beli: nama_beli || null,
      nama_jual: nama_jual || null,
      packaging_nama: packaging_nama || null,
      packaging_isi_kg: packaging_isi_kg ?? null,
      packaging_isi_ltr: packaging_isi_ltr ?? null
    })
    .select()
    .single();
  if (error) throw error;
  return data;
}

// v11.57 — pemetaan error RPC item agar pesan UI dalam Bahasa Indonesia.
function mapItemError(error) {
  const msg = String(error?.message || '');
  if (error?.code === 'PGRST202' || /could not find the function|does not exist/i.test(msg)) {
    return new Error('RPC hapus item belum ada di database. Jalankan SQL/SQL-v11.57-hapus-item.sql dulu.');
  }
  if (error?.code === '42501' || error?.code === 'PGRST301' || /permission denied|Ditolak:/i.test(msg)) {
    return new Error('Ditolak database: akun Anda tidak berhak menghapus item (butuh izin "inventory.item.delete" / role superadmin).');
  }
  if (error?.code === 'P0001' || /masih punya stok|masih menyimpan HPP|tidak bisa dihapus|tidak ditemukan/i.test(msg)) {
    return new Error(msg);
  }
  return error instanceof Error ? error : new Error(msg || 'Gagal menghapus item');
}

// v11.57 — daftar tabel yang masih merujuk item (read-only).
// Dipakai UI untuk memberi pesan jelas sebelum/sesudah percobaan hapus.
export async function getItemUsage(id) {
  const { data, error } = await supabase.rpc('item_usage_list', {
    p_item_id: Number(id)
  });
  if (error) throw mapItemError(error);
  return data || [];
}

// v11.57 — hapus item yang BELUM DIPAKAI lewat RPC `delete_item`.
// Kenapa RPC, bukan .delete() langsung:
//   * `.delete()` hanya dijaga RLS `items_delete_admin` (cek ROLE) dan
//     langsung gagal dengan error FK mentah ("violates foreign key
//     constraint ...") bila item masih dirujuk dokumen.
//   * RPC memeriksa izin `inventory.item.delete`, stok, HPP, dan SELURUH
//     foreign key ke items(id), lalu mencatat audit 'item.delete'.
// `hapusRiwayatMutasi` hanya dipakai bila stock_movements satu-satunya
// penghalang (item salah input) — UI meminta konfirmasi kedua untuk ini.
export async function deleteItem(id, hapusRiwayatMutasi = false) {
  const { data, error } = await supabase.rpc('delete_item', {
    p_item_id: Number(id),
    p_hapus_riwayat_mutasi: !!hapusRiwayatMutasi
  });
  if (error) throw mapItemError(error);
  return data;
}