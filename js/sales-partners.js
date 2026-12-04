// js/sales-partners.js
// ============================================================
// DATA LAYER — relasi SALES ↔ PELANGGAN (tabel sales_partners)
// Dipakai sales-order-page.js (membatasi dropdown pelanggan milik role
// sales) dan settings-page.js (tab "Sales ↔ Pelanggan"). Tidak menyentuh DOM.
//
// Catatan aturan akses (v11.78):
//   - Semua role boleh MEMBACA daftar sales & relasi.
//   - Menambah relasi: supervisor / admin / superadmin.
//   - Menghapus relasi: admin / superadmin (supervisor tidak boleh).
// Penegakan role dilakukan di page logic + RLS/grant di
// SQL/SQL-v11.78-supervisor-sales-order.sql.
// ============================================================
import { supabase } from './supabase-client.js';

// Daftar user ber-role sales (untuk dropdown "pilih sales").
export async function listSalesUsers() {
  const { data, error } = await supabase
    .from('profiles')
    .select('id, email, full_name')
    .eq('role', 'sales')
    .order('full_name');
  if (error) throw error;
  return data || [];
}

// Daftar relasi. salesId diisi bila hanya ingin relasi milik 1 sales
// (dipakai untuk membatasi dropdown pelanggan milik role sales).
export async function listSalesPartnerLinks(salesId = null) {
  let q = supabase
    .from('sales_partners')
    .select('id, sales_id, partner_id')
    .order('id');
  if (salesId) q = q.eq('sales_id', salesId);
  const { data, error } = await q;
  if (error) throw error;
  return data || [];
}

export async function addSalesPartnerLink(salesId, partnerId) {
  const { data, error } = await supabase
    .from('sales_partners')
    .insert({ sales_id: salesId, partner_id: partnerId })
    .select('id, sales_id, partner_id')
    .single();
  if (error) throw error;
  return data;
}

export async function deleteSalesPartnerLink(id) {
  const { error } = await supabase
    .from('sales_partners')
    .delete()
    .eq('id', id);
  if (error) throw error;
}
