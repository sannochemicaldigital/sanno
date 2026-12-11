// js/sales-order.js
import { supabase } from './supabase-client.js';

// ============================================================
// LIST SO
// ============================================================
export async function listSOs({ status = null, limit = 100 } = {}) {
  let q = supabase.from('sales_orders')
    .select(`
      *,
      partners!inner(code, name)
    `)
    .order('id', { ascending: false })
    .limit(limit);
  if (status) q = q.eq('status', status);
  const { data: orders, error } = await q;
  if (error) throw error;

  const salesIds = [...new Set(orders.map(o => o.sales_id).filter(Boolean))];
  let profilesMap = {};
  if (salesIds.length) {
    const { data: profiles, error: pErr } = await supabase
      .from('profiles')
      .select('id, email, full_name')
      .in('id', salesIds);
    if (!pErr) {
      profilesMap = Object.fromEntries((profiles || []).map(p => [p.id, p]));
    }
  }

  return orders.map(o => ({
    ...o,
    profiles: profilesMap[o.sales_id] || null
  }));
}

// ============================================================
// GET SO + LINES
// ============================================================
export async function getSO(soId) {
  const { data: header, error: hErr } = await supabase
    .from('sales_orders')
    .select(`
      *,
      partners!inner(*)
    `)
    .eq('id', soId).single();
  if (hErr) throw hErr;

  if (header.sales_id) {
    const { data: prof } = await supabase
      .from('profiles')
      .select('id, email, full_name')
      .eq('id', header.sales_id)
      .single();
    header.profiles = prof || null;
  }

  // v7.F1 — tambah display_name, display_name_source
  const { data: lines, error: lErr } = await supabase
    .from('sales_order_lines')
    .select('*, display_name, display_name_source, items!inner(sku, name, unit)')
    .eq('so_id', soId).order('id');
  if (lErr) throw lErr;

  return { ...header, lines };
}

// ============================================================
// CREATE SO
// ============================================================
// v11.124 — SO bisa dalam IDR atau USD (SQL-v11.120). Default tetap IDR/kurs 1
// supaya pemanggil lama tidak berubah perilaku. Untuk USD, kurs WAJIB > 1
// (rupiah per 1 USD) dan sebaiknya = kurs KMK (aturan proyek: kurs SO default
// dari kurs pajak, lihat js/tax-rates.js getTaxRate('USD', tanggal)).
// v11.125 — is_export tidak lagi berarti ekspor: RPC hanya memakainya untuk
// menetapkan tarif PPN (true = PPN 0). Sejak v11.131 parameter ini dipakai
// kembali oleh form SO sebagai opsi "Tanpa PPN (non-PPN)"; pemanggil lama yang
// tidak mengirim argumen tetap mendapat PPN normal (default false).
export async function createSO({
  so_date, partner_id, description, lines,
  payment_terms_days = 30,
  currency = 'IDR', exchange_rate = 1, is_export = false
}) {
  const cur = String(currency || 'IDR').trim().toUpperCase() === 'USD' ? 'USD' : 'IDR';
  const { data, error } = await supabase.rpc('create_sales_order', {
    p_so_date: so_date,
    p_partner_id: partner_id,
    p_description: description,
    p_lines: lines,
    p_payment_terms_days: payment_terms_days,
    p_currency: cur,
    p_exchange_rate: cur === 'IDR' ? 1 : Number(exchange_rate) || 0,
    p_is_export: !!is_export
  });
  if (error) throw error;

  const soId = data;
  const { data: so } = await supabase
    .from('sales_orders')
    .select('so_no')
    .eq('id', soId)
    .single();

  return {
    id: soId,
    so_no: so?.so_no || `#${soId}`
  };
}

// ============================================================
// EDIT SO (hanya draft)
// ============================================================
// v11.124 — mata uang / kurs / is_export ikut dikirim. Ketiganya ber-DEFAULT
// di RPC edit_sales_order (null = jangan ubah), jadi pemanggil lama (tanpa
// argumen ini) tetap aman: SO IDR lama tidak berubah mata uangnya.
// v11.125 — is_export tidak lagi berarti ekspor (RPC memakainya sebagai
// penentu tarif PPN). v11.131 — form SO mengirim is_export = true untuk opsi
// "Tanpa PPN"; null hanya bila pemanggil lama tidak mengirim mata uang sama
// sekali (artinya: jangan ubah perlakuan PPN yang tersimpan).
export async function editSO(soId, {
  so_date, partner_id, description, lines,
  payment_terms_days = 30,
  currency = null, exchange_rate = null, is_export = null
}) {
  // v11.89 — jatuh tempo diubah lewat RPC, BUKAN update langsung ke tabel.
  // UPDATE langsung ke sales_orders diblokir RLS "so_modify_admin" (hanya
  // admin/superadmin), sehingga role sales gagal menyimpan draft-nya
  // sendiri. RPC ini menegakkan aturan: draft saja + SO milik sendiri.
  const { error: tErr } = await supabase.rpc('set_so_payment_terms', {
    p_so_id: soId,
    p_payment_terms_days: payment_terms_days
  });
  if (tErr) throw tErr;

  const cur = currency === null || currency === undefined
    ? null
    : (String(currency).trim().toUpperCase() === 'USD' ? 'USD' : 'IDR');

  const { error } = await supabase.rpc('edit_sales_order', {
    p_so_id: soId,
    p_so_date: so_date,
    p_partner_id: partner_id,
    p_description: description,
    p_lines: lines,
    p_currency: cur,
    p_exchange_rate: cur === null
      ? null
      : (cur === 'IDR' ? 1 : Number(exchange_rate) || 0),
    p_is_export: (cur === null || is_export === null || is_export === undefined)
      ? null
      : !!is_export
  });
  if (error) throw error;
}

// ============================================================
// SUBMIT
// ============================================================
export async function submitSO(soId) {
  const { error } = await supabase.rpc('submit_so_for_approval', { p_so_id: soId });
  if (error) throw error;
}

// ============================================================
// CANCEL
// ============================================================
export async function cancelSO(soId, reason) {
  const { error } = await supabase.rpc('cancel_sales_order', {
    p_so_id: soId, p_reason: reason
  });
  if (error) throw error;
}

// ============================================================
// APPROVE / REJECT / VOID
// ============================================================
export async function approveSO(soId) {
  const { data, error } = await supabase.rpc('approve_so', { p_so_id: soId });
  if (error) throw error;
  return data;
}

export async function rejectSO(soId, reason) {
  const { error } = await supabase.rpc('reject_so', { p_so_id: soId, p_reason: reason });
  if (error) throw error;
}

export async function voidSO(soId, reason) {
  const { error } = await supabase.rpc('void_so', { p_so_id: soId, p_reason: reason });
  if (error) throw error;
}

// ============================================================
// LOKASI PENGIRIMAN SO (v11.93)
// ============================================================
// sales_orders.ship_addr_id HANYA diubah lewat RPC supaya aturan bisnis
// ditegakkan di server: SO harus draft, role sales hanya SO milik sendiri,
// periode SO tidak terkunci, dan lokasi wajib milik pelanggan SO + masih
// aktif (lihat SQL/SQL-v11.93-partner-lokasi-pengiriman.sql BAGIAN 3).
// shipAddrId = null berarti SO kembali memakai alamat utama partner.
export async function setSOShipAddress(soId, shipAddrId) {
  const kosong = shipAddrId === null || shipAddrId === undefined || shipAddrId === '';
  const { error } = await supabase.rpc('set_so_ship_address', {
    p_so_id: Number(soId),
    p_ship_addr_id: kosong ? null : Number(shipAddrId)
  });
  if (error) throw error;
}

// ============================================================
// PERLAKUAN PPN SO — HARGA INCLUDE PPN (v11.137)
// ============================================================
// sales_orders.ppn_included hanya boleh diubah saat SO masih draft, lewat RPC
// supaya aturan bisnis ditegakkan di server (role sales hanya SO milik sendiri,
// periode tidak terkunci, tidak boleh digabung dengan non-PPN). Lihat
// SQL/SQL-v11.137-so-include-ppn.sql BAGIAN 3.
// Dipanggil SESUDAH createSO()/editSO() berhasil (draft sudah ada).
export async function setSOPpnIncluded(soId, ppnIncluded) {
  const { error } = await supabase.rpc('set_so_ppn_included', {
    p_so_id: Number(soId),
    p_ppn_included: !!ppnIncluded
  });
  if (error) throw error;
}

// ============================================================
// PRICE LIST HELPER
// ============================================================
// v11.124 — sadar mata uang. currency 'IDR' (default) -> get_price_for_item_cur
// yang meneruskan ke get_price_for_item() versi lama (termasuk gerbang izin
// inventory.price_list.view), jadi hasilnya identik dengan sebelumnya.
// currency 'USD' -> price_list.price_usd (boleh NULL = harga manual, v11.106).
export async function getPriceForItem(itemId, currency = 'IDR') {
  const cur = String(currency || 'IDR').trim().toUpperCase() === 'USD' ? 'USD' : 'IDR';
  const { data, error } = await supabase.rpc('get_price_for_item_cur', {
    p_item_id: itemId,
    p_currency: cur
  });
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : data;
  return row || null;
}

// ============================================================
// v7.F1 — LIST ITEM + NAMA UNTUK DROPDOWN SO
// Return: [{ item_id, sku, item_name, unit, display_label, display_name, display_source }, ...]
// ============================================================
export async function listItemsForSODropdown(p_search = null) {
  const { data, error } = await supabase.rpc('list_items_for_so_dropdown', {
    p_search: p_search
  });
  if (error) throw error;
  return data || [];
}