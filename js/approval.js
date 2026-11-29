// js/approval.js
import { supabase } from './supabase-client.js';
import { approveSO, rejectSO, voidSO } from './sales-order.js';
import {
  listPaymentRequests, getPaymentRequest,
  approvePaymentRequest, rejectPaymentRequest
} from './payment-request.js';

// Daftar SO yang perlu di-approve (pending_approval) + approved (untuk void)
export async function listPendingApprovals() {
  const { data, error } = await supabase
    .from('sales_orders')
    .select(`
      *,
      partners!inner(code, name),
      profiles!sales_id(email, full_name)
    `)
    .in('status', ['pending_approval','approved'])
    .order('id', { ascending: false });
  if (error) throw error;
  return data;
}

export { approveSO, rejectSO, voidSO };
// Ambil lines lengkap untuk 1 SO (termasuk snapshot price list + override)
export async function getSOLines(soId) {
  const { data, error } = await supabase
    .from('sales_order_lines')
    .select(`
      id, item_id, qty, unit_price, subtotal, memo,
      price_list_price, price_list_discount_pct, price_list_effective_price,
      so_discount_pct, so_effective_price,
      price_diff, price_diff_pct,
      price_override_status, price_override_reason,
      price_override_approved_by, price_override_approved_at,
      items!inner(sku, name, unit)
    `)
    .eq('so_id', soId)
    .order('id');
  if (error) throw error;
  return data || [];
}

// ============================================================
// PAYMENT REQUEST — bahan TAB "Payment Request" di halaman Approval
// ------------------------------------------------------------
// Data layer PR dipakai ulang dari js/payment-request.js (RPC v11.54),
// jadi halaman approval tidak menulis query Supabase sendiri.
// ============================================================

// PR yang menunggu approve (status submitted), terbaru di atas.
export async function listPendingPaymentRequests() {
  const rows = await listPaymentRequests({ status: 'submitted', limit: 500, offset: 0 });
  return (rows || []).filter(r => r.status === 'submitted');
}

// Detail 1 PR (header + rincian + ringkasan) untuk panel "Lihat detail".
export async function getPRDetail(id) {
  return getPaymentRequest(id);
}

// Angka notifikasi menu Approval (SO pending + PR submitted).
// Sumber: RPC get_approval_badges() — SQL/SQL-v11.54.2-pr-admin-approval.sql.
// Bila RPC belum dieksekusi di Supabase, kembalikan 0 (badge tidak tampil).
export async function getApprovalBadges() {
  const { data, error } = await supabase.rpc('get_approval_badges');
  if (error) {
    console.warn('[approval] get_approval_badges:', error.message);
    return { sales_orders: 0, payment_requests: 0, total: 0 };
  }
  const d = data || {};
  return {
    sales_orders: Number(d.sales_orders || 0),
    payment_requests: Number(d.payment_requests || 0),
    total: Number(d.total || 0)
  };
}

export { approvePaymentRequest, rejectPaymentRequest };
