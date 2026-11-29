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