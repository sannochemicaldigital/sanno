// js/items.js
import { supabase } from './supabase-client.js';
import { suggestNextCode, suggestCodeCandidates } from './code-seq.js?v=11.161.0';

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

// ============================================================
// v11.134 — EDIT DATA ITEM LENGKAP (bukan hanya nama)
// ============================================================
// Kenapa RPC, bukan .update() langsung: sama seperti set_item_name, policy
// RLS `items_update_admin` memeriksa ROLE, sedangkan tombol Edit memakai
// PERMISSION `inventory.item.edit` -> akun non-admin pemegang izin akan kena
// 403 kalau menulis tabel langsung.
//
// RPC `update_item_master` (SQL/SQL-v11.134 + SQL/SQL-v11.166) HANYA menulis:
//   name, nama_beli, min_stock,
//   packaging_nama, packaging_isi_kg, packaging_isi_ltr
// v11.166 — nama_jual TIDAK dikirim & TIDAK diubah lagi (fitur "nama di
// dokumen jual" dihentikan; nilai lama disimpan sebagai arsip oleh DB).
// Kolom berikut TIDAK pernah dikirim dari sini:
//   sku              -> referensi dokumen & cetakan,
//   unit             -> satuan dasar; arti angka stok/HPP lama bergantung ini,
//   stock_qty, avg_cost -> wewenang RPC inventory (jurnal & kartu stok),
//   is_active, sales_category_id, is_sales_visible -> alur lain (stok/katalog).
//
// Aturan isi kemasan di server: unit ltr/liter/lt memakai packaging_isi_ltr,
// unit kg/kilogram memakai packaging_isi_kg, satuan lain disimpan apa adanya.
// Nilai kosong / 0 dikirim sebagai null (= tidak dikemas).
export async function updateItemDetail({
  id, name,
  nama_beli = null,
  min_stock = 0,
  packaging_nama = null,
  packaging_isi_kg = null, packaging_isi_ltr = null
}) {
  const clean = String(name ?? '').trim();
  if (!clean) throw new Error('Nama item wajib diisi');
  if (clean.length > 150) throw new Error('Nama item maksimal 150 karakter');

  const num = (v) => {
    if (v === null || v === undefined || String(v).trim() === '') return null;
    const n = Number(String(v).replace(',', '.'));
    return Number.isFinite(n) ? n : null;
  };

  const { data, error } = await supabase.rpc('update_item_master', {
    p_item_id: Number(id),
    p_name: clean,
    p_nama_beli: String(nama_beli ?? '').trim() || null,
    p_min_stock: num(min_stock) ?? 0,
    p_packaging_nama: String(packaging_nama ?? '').trim() || null,
    p_packaging_isi_kg: num(packaging_isi_kg),
    p_packaging_isi_ltr: num(packaging_isi_ltr)
  });

  if (error) {
    const msg = String(error.message || '');
    if (error.code === 'PGRST202' || /could not find the function|does not exist/i.test(msg)) {
      throw new Error('RPC update_item_master belum ada di database. Jalankan SQL/SQL-v11.134-edit-item-lengkap.sql lalu SQL/SQL-v11.166-edit-item-tanpa-nama-jual.sql.');
    }
    if (error.code === '42501' || error.code === 'PGRST301' || /permission denied|Ditolak:/i.test(msg)) {
      throw new Error('Ditolak database: akun Anda tidak berhak mengubah data item (butuh izin "inventory.item.edit" / role admin+).');
    }
    throw error;
  }

  return data;
}

// ============================================================
// v11.80 — SKU OTOMATIS (SKU-001, SKU-002, ...)
// ============================================================
// Semua SKU yang sudah dipakai, TERMASUK item non-aktif (item non-aktif masih
// dirujuk dokumen lama, jadi SKU-nya tidak boleh dipakai ulang).
export async function listItemSkus() {
  const { data, error } = await supabase.from('items').select('sku');
  if (error) throw error;
  return (data || []).map(r => r.sku);
}

// v11.161 — seri SKU memakai NOMOR TERKECIL YANG KOSONG (isi celah nomor).
// Contoh: terpakai SKU-001, SKU-002, SKU-004 -> usulan berikutnya SKU-003.
// Kalau tidak ada celah -> SKU-005 (nomor terakhir + 1).
const SKU_SEQ_OPTS = { prefix: 'SKU-', width: 3, mode: 'smallest' };

export async function suggestItemSku() {
  const skus = await listItemSkus();
  return suggestNextCode(skus, SKU_SEQ_OPTS);
}

// v11.161 — beberapa pilihan nomor SKU berikutnya (untuk dropdown
// "pilih next number" di form item baru). Urut dari nomor terkecil yang kosong.
export async function suggestItemSkuOptions(count = 8) {
  const skus = await listItemSkus();
  return suggestCodeCandidates(skus, SKU_SEQ_OPTS, count);
}

// Cek SKU sudah dipakai item lain (tidak peka huruf besar/kecil).
export async function isItemSkuUsed(sku, excludeId = null) {
  const kode = String(sku ?? '').trim();
  if (!kode) return false;
  const { data, error } = await supabase.from('items').select('id, sku');
  if (error) throw error;
  const want = kode.toUpperCase();
  return (data || []).some(r =>
    Number(r.id) !== Number(excludeId ?? 0) &&
    String(r.sku ?? '').trim().toUpperCase() === want
  );
}

// v11.80 — form Tambah Item di lengkapi kemasan (drum) dan
// nama beli/jual. Semua kolom opsional; bila kosong dikirim NULL.
//   * packaging_nama      = label kemasan ("Drum", "Jerigen" ...)
//   * packaging_isi_kg    = isi kemasan dalam kg   (dipakai item satuan kg)
//   * packaging_isi_ltr   = isi kemasan dalam ltr  (dipakai item satuan ltr)
//   * nama_beli = nama alternatif pada dokumen pembelian
//     (v11.166: nama_jual dihentikan — jual nama lain lewat item baru + Blending)
// Kolom stok & HPP tetap dipaksa 0 (syarat RLS `items_insert` untuk gudang).
// v11.80 — SKU kosong diisi OTOMATIS (nomor berurut yang belum dipakai). Bila
// dua user menyimpan bersamaan dan bentrok UNIQUE (23505), SKU dibuat ulang
// sekali.
// v11.161 — nomor yang dipilih = NOMOR TERKECIL YANG KOSONG (isi celah, lihat
// SKU_SEQ_OPTS di suggestItemSku).
export async function createItem({
  sku, name, unit = 'pcs', min_stock = 0,
  nama_beli = null,
  packaging_nama = null, packaging_isi_kg = null, packaging_isi_ltr = null
}) {
  const payload = {
    sku: sku ? String(sku).trim() : '',
    name,
    unit,
    min_stock,
    stock_qty: 0,       // WAJIB 0 untuk gudang
    avg_cost: 0,        // WAJIB 0 untuk gudang
    is_active: true,
    nama_beli: nama_beli || null,
    packaging_nama: packaging_nama || null,
    packaging_isi_kg: packaging_isi_kg ?? null,
    packaging_isi_ltr: packaging_isi_ltr ?? null
  };

  let autoSku = false;
  if (!payload.sku) {
    payload.sku = await suggestItemSku();
    autoSku = true;
  }

  let { data, error } = await supabase.from('items').insert(payload).select().single();

  if (error && autoSku && error.code === '23505') {
    payload.sku = await suggestItemSku();        // daftar sudah memuat SKU yang bentrok
    ({ data, error } = await supabase.from('items').insert(payload).select().single());
  }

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

// ============================================================
// v11.132 — KEMASAN / SATUAN JUAL BERLIPAT (public.item_packagings)
// ============================================================
// Satu item = satu sumber stok & HPP, tetapi boleh dijual dengan beberapa
// kemasan (mis. Drum 200 L, Jerigen 20 L). Tiap kemasan punya LABEL, NAMA
// JUAL sendiri, ISI dalam satuan dasar item, dan harga opsional.
//
// Semua tulis lewat RPC (SQL/SQL-v11.132-item-kemasan-multi.sql) karena
// tabelnya hanya diberi GRANT SELECT: RLS items memeriksa ROLE, sedangkan
// tombol UI memeriksa PERMISSION, jadi tulis langsung bisa ditolak 403.
// Pola sama dengan set_item_name (v11.55.1) & katalog sales (v11.56).
function mapPackError(error, fallback = 'Gagal menyimpan kemasan item') {
  const msg = String(error?.message || '');
  if (error?.code === 'PGRST202' || /could not find the function|does not exist/i.test(msg)) {
    return new Error('RPC kemasan item belum ada di database. Jalankan SQL/SQL-v11.132-item-kemasan-multi.sql dulu.');
  }
  if (error?.code === '42501' || error?.code === 'PGRST301' || /permission denied|Ditolak:/i.test(msg)) {
    return new Error('Ditolak database: akun Anda tidak berhak mengubah kemasan item (butuh izin "inventory.item.edit" / role admin+).');
  }
  if (error?.code === '23505' || /sudah dipakai|duplicate/i.test(msg)) {
    return new Error(msg || 'Label kemasan sudah dipakai item ini');
  }
  if (/masih besar dari 0|tidak ditemukan|wajib diisi|maksimal/i.test(msg)) {
    return new Error(msg);
  }
  return error instanceof Error ? error : new Error(msg || fallback);
}

// Daftar kemasan satu item (urut default, sort_order, id).
export async function listItemPackagings(itemId) {
  const id = Number(itemId);
  if (!id) return [];
  const { data, error } = await supabase.rpc('list_item_packagings', {
    p_item_id: id
  });
  if (error) throw mapPackError(error, 'Gagal memuat kemasan item');
  return data || [];
}

// Tambah (id = null) atau ubah satu kemasan.
// qtyInBase = ISI kemasan dalam satuan dasar item (mis. 20 untuk Jerigen 20 L).
export async function saveItemPackaging({
  id = null, itemId, label, sellName = null, qtyInBase,
  priceIdr = null, priceUsd = null, isDefault = false,
  isActive = true, sortOrder = 10, note = null
}) {
  const cleanLabel = String(label ?? '').trim();
  if (!cleanLabel) throw new Error('Label kemasan wajib diisi');
  if (cleanLabel.length > 60) throw new Error('Label kemasan maksimal 60 karakter');
  const qty = Number(qtyInBase);
  if (!Number.isFinite(qty) || qty <= 0) {
    throw new Error('Isi kemasan harus lebih besar dari 0');
  }
  const item = Number(itemId);
  if (id == null && !item) throw new Error('Item kemasan tidak dikenal');

  const { data, error } = await supabase.rpc('save_item_packaging', {
    p_id: id == null ? null : Number(id),
    p_item_id: item || null,
    p_label: cleanLabel,
    p_sell_name: sellName == null || String(sellName).trim() === '' ? null : String(sellName).trim(),
    p_qty_in_base: qty,
    p_price_idr: priceIdr == null || priceIdr === '' ? null : Number(priceIdr),
    p_price_usd: priceUsd == null || priceUsd === '' ? null : Number(priceUsd),
    p_is_default: !!isDefault,
    p_is_active: isActive !== false,
    p_sort_order: Number(sortOrder) || 10,
    p_note: note == null || String(note).trim() === '' ? null : String(note).trim()
  });
  if (error) throw mapPackError(error);
  return data;
}

// Aktif / nonaktifkan kemasan (nonaktif = hilang dari pilihan SO baru).
export async function setItemPackagingActive(id, active) {
  const { data, error } = await supabase.rpc('set_item_packaging_active', {
    p_id: Number(id),
    p_is_active: !!active
  });
  if (error) throw mapPackError(error, 'Gagal mengubah status kemasan');
  return data;
}

// Hapus permanen satu kemasan (admin+). Dokumen lama aman: SO menyimpan
// snapshot pack_label/pack_size, stok tetap di level item.
export async function deleteItemPackaging(id) {
  const { data, error } = await supabase.rpc('delete_item_packaging', {
    p_id: Number(id)
  });
  if (error) throw mapPackError(error, 'Gagal menghapus kemasan');
  return data;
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