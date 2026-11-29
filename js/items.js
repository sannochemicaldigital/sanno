// js/items.js
import { supabase } from './supabase-client.js';

export async function listItems() {
  const { data, error } = await supabase
    .from('items').select('*').eq('is_active', true).order('sku');
  if (error) throw error;
  return data;
}

// v11.55.0 — Edit NAMA item (admin+).
// Kenapa hanya `name` yang dikirim:
//   * `sku` = kunci referensi dokumen (SO/DO/cetakan) -> TIDAK boleh diubah
//     dari UI, kalau berubah semua referensi manual & cetakan jadi salah.
//   * `unit`, `stock_qty`, `avg_cost` bukan wewenang form master
//     (stok & HPP hanya lewat RPC stok/opname).
// RLS `items_update_admin` (SQL/SQL-04.sql:38-41) tetap menjaga: role selain
// admin/superadmin akan ditolak DB walaupun tombolnya dipaksa tampil.
export async function updateItemName(id, name) {
  const clean = String(name ?? '').trim();
  if (!clean) throw new Error('Nama item wajib diisi');
  if (clean.length > 150) throw new Error('Nama item maksimal 150 karakter');

  const { data, error } = await supabase
    .from('items')
    .update({ name: clean })
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data;
}

export async function createItem({ sku, name, unit = 'pcs', min_stock = 0 }) {
  const { data, error } = await supabase
    .from('items')
    .insert({
      sku,
      name,
      unit,
      min_stock,
      stock_qty: 0,       // WAJIB 0 untuk gudang
      avg_cost: 0,        // WAJIB 0 untuk gudang
      is_active: true
    })
    .select()
    .single();
  if (error) throw error;
  return data;
}