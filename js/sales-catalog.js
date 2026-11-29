// js/sales-catalog.js — data layer KATALOG SALES (v11.56.0)
// Akses Supabase/RPC saja, TANPA DOM (dipakai js/inventory-page.js).
//
// RPC berasal dari SQL/SQL-v11.56-katalog-sales.sql:
//   list_sales_categories()                   -> kategori + jumlah item
//   save_sales_category(...)                  -> buat/ubah kategori (ber-audit)
//   list_sales_catalog(search,kategori,tampil) -> daftar item + status tampil
//   set_sales_catalog(item_ids,...)           -> set kategori / sembunyikan item
//
// Catatan: menulis kolom items.is_sales_visible / sales_category_id TIDAK boleh
// lewat .update() langsung (RLS items_update_admin memeriksa ROLE, sedangkan
// tombol UI memeriksa PERMISSION) — pola sama dengan bug 403 v11.55.1.
import { supabase } from './supabase-client.js';

// Pemetaan error DB -> pesan Bahasa Indonesia yang bisa ditampilkan apa adanya.
function mapError(error, fallback) {
  const msg = String(error?.message || '');
  if (error?.code === 'PGRST202' || /could not find the function|does not exist/i.test(msg)) {
    return new Error('RPC katalog sales belum ada di database. Jalankan SQL/SQL-v11.56-katalog-sales.sql dulu.');
  }
  if (error?.code === '42501' || error?.code === 'PGRST301' || /permission denied|Ditolak:/i.test(msg)) {
    return new Error('Ditolak database: akun Anda tidak berhak mengubah katalog sales (butuh izin "inventory.sales_catalog.manage" / role admin+).');
  }
  return new Error(msg || fallback);
}

// 1. Daftar kategori jual (urut sort_order, nama)
export async function listSalesCategories() {
  const { data, error } = await supabase.rpc('list_sales_categories');
  if (error) throw mapError(error, 'Gagal memuat kategori sales.');
  return data || [];
}

// 2. Buat (id = null) atau ubah kategori
export async function saveSalesCategory({ id = null, name, description = null, sortOrder = 10, isActive = true }) {
  const clean = String(name ?? '').trim();
  if (!clean) throw new Error('Nama kategori wajib diisi');
  if (clean.length > 100) throw new Error('Nama kategori maksimal 100 karakter');

  const { data, error } = await supabase.rpc('save_sales_category', {
    p_id: id == null ? null : Number(id),
    p_name: clean,
    p_description: description == null ? null : String(description).trim(),
    p_sort_order: Number(sortOrder) || 0,
    p_is_active: isActive !== false
  });
  if (error) throw mapError(error, 'Gagal menyimpan kategori sales.');
  return data;
}

// 3. Daftar item katalog
//    visible: true = hanya yang tampil, false = hanya yang disembunyikan,
//             null/undefined = semua
export async function listSalesCatalog({ search = null, categoryId = null, visible = null } = {}) {
  const q = String(search ?? '').trim();
  const { data, error } = await supabase.rpc('list_sales_catalog', {
    p_search: q === '' ? null : q,
    p_category_id: categoryId == null || categoryId === '' ? null : Number(categoryId),
    p_visible: visible === true || visible === false ? visible : null
  });
  if (error) throw mapError(error, 'Gagal memuat katalog sales.');
  return data || [];
}

// 4. Set kategori &/atau status tampil (massal)
//    setCategory = true -> kategori DIISI categoryId (null = tanpa kategori)
//    isVisible = null   -> status tampil tidak diubah
export async function setSalesCatalog({ itemIds, categoryId = null, setCategory = false, isVisible = null }) {
  const ids = (itemIds || []).map(Number).filter(n => Number.isFinite(n) && n > 0);
  if (ids.length === 0) throw new Error('Pilih minimal satu item');
  if (!setCategory && isVisible !== true && isVisible !== false) {
    throw new Error('Tidak ada perubahan: pilih kategori atau status tampil');
  }

  const { data, error } = await supabase.rpc('set_sales_catalog', {
    p_item_ids: ids,
    p_category_id: setCategory ? (categoryId == null || categoryId === '' ? null : Number(categoryId)) : null,
    p_set_category: setCategory === true,
    p_is_visible: isVisible === true || isVisible === false ? isVisible : null
  });
  if (error) throw mapError(error, 'Gagal menyimpan katalog sales.');
  return data;
}
