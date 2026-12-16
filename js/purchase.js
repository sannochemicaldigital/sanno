// js/purchase.js
// ============================================================
// DATA LAYER MODUL PEMBELIAN (Purchase Order + Penerimaan Barang)
// Sumber RPC:
//   SQL/SQL-v11.71-pembelian-rpc-po.sql      -> PO-YYYYMM-NNNN
//   SQL/SQL-v11.72-pembelian-rpc-terima.sql  -> GRN-YYYYMM-NNNN + PIN-*
// Aturan:
//   * file ini TIDAK menyentuh DOM (tidak ada querySelector / innerHTML)
//   * tabel purchase_* hanya bisa dibaca; semua penulisan lewat RPC
//   * semua error RPC dilempar apa adanya (pesan sudah Bahasa Indonesia)
// ============================================================
import { supabase } from './supabase-client.js';

// ============================================================
// PO — DAFTAR & DETAIL
// ============================================================
// return: [{ po_id, po_no, po_date, expected_date, status,
//            partner_id, partner_code, partner_name,
//            currency, exchange_rate, payment_type,
//            subtotal, subtotal_idr, ppn_amount_idr, ppn_included, total, total_idr,
//            line_count, qty_ordered, qty_received, received_pct,
//            invoice_id, invoice_no, last_journal_no,
//            created_by_name, submitted_by_name, approved_by_name,
//            created_at, submitted_at, approved_at, review_note }]
export async function listPurchaseOrders({
  from = null, to = null, status = null, q = null, limit = 100, offset = 0
} = {}) {
  const { data, error } = await supabase.rpc('list_purchase_orders', {
    p_from: from,
    p_to: to,
    p_status: status,
    p_q: q,
    p_limit: limit,
    p_offset: offset
  });
  if (error) throw error;
  return data || [];
}

// return: { header, lines, receipts, summary }
//   header.partner_name / invoice_no / period_locked dst
//   header.ppn_included    -> v11.162 harga satuan sudah termasuk PPN
//   header.dpp_idr         -> v11.162 total_idr - ppn_amount_idr
//   lines[].qty_remaining  -> batas maksimal qty saat terima barang
//   receipts[]             -> riwayat GRN + journal_no (PIN-*) + payment_id
//   summary.ppn_included / summary.dpp_idr -> sama seperti header (v11.162)
//   summary.can_edit / can_submit / can_approve / can_cancel / can_receive
export async function getPurchaseOrder(poId) {
  const { data, error } = await supabase.rpc('get_purchase_order', { p_po_id: poId });
  if (error) throw error;
  return data;
}


// ============================================================
// PO — BUAT / SIMPAN (hanya draft / rejected)
// ============================================================
// payload (bentuk yang diterima server):
// {
//   po_date: 'YYYY-MM-DD', expected_date: 'YYYY-MM-DD' | null,
//   partner_id: 12,                         // atau partner_code: 'V-001'
//   currency: 'IDR' | 'USD',
//   exchange_rate: 16500,                   // wajib bila USD
//   payment_type: 'credit' | 'cash',
//   ppn_rate: 0.11,                         // hanya IDR; USD selalu 0
//   ppn_included: false,                    // v11.162 — harga satuan sudah
//                                           // termasuk PPN (hanya IDR; USD
//                                           // dipaksa false; wajib ppn_rate > 0).
//                                           // true -> subtotal & total_idr =
//                                           // nilai dibayar (bruto),
//                                           // ppn_amount_idr = PPN di dalamnya.
//   note: '...',
//   lines: [{ item_id, display_name, qty, qty_unit, unit_price, remark }]
// }
// return: { ok, po_no, total, total_idr, line_count, currency, ... }
export async function createPurchaseOrder(payload) {
  const { data, error } = await supabase.rpc('create_purchase_order', { p_payload: payload });
  if (error) throw error;
  return data;
}

export async function savePurchaseOrder(poId, payload) {
  const { data, error } = await supabase.rpc('save_purchase_order', {
    p_po_id: poId,
    p_payload: payload
  });
  if (error) throw error;
  return data;
}

// ============================================================
// PO — ALUR STATUS
//   draft/rejected -> (submit) -> pending_approval
//   pending_approval -> (approve) -> approved  |  (reject) -> rejected
//   draft/pending/approved/rejected -> (cancel) -> cancelled
//   draft/cancelled -> (delete)
// ============================================================
export async function submitPurchaseOrder(poId) {
  const { data, error } = await supabase.rpc('submit_purchase_order', { p_po_id: poId });
  if (error) throw error;
  return data;
}

export async function approvePurchaseOrder(poId, note = null) {
  const { data, error } = await supabase.rpc('approve_purchase_order', {
    p_po_id: poId,
    p_note: note
  });
  if (error) throw error;
  return data;
}

export async function rejectPurchaseOrder(poId, reason) {
  const { data, error } = await supabase.rpc('reject_purchase_order', {
    p_po_id: poId,
    p_reason: reason
  });
  if (error) throw error;
  return data;
}

export async function cancelPurchaseOrder(poId, reason = null) {
  const { data, error } = await supabase.rpc('cancel_purchase_order', {
    p_po_id: poId,
    p_reason: reason
  });
  if (error) throw error;
  return data;
}

export async function deletePurchaseOrder(poId) {
  const { data, error } = await supabase.rpc('delete_purchase_order', { p_po_id: poId });
  if (error) throw error;
  return data;
}

// ============================================================
// PENERIMAAN BARANG (GRN) — SQL-v11.72
// ============================================================
// payload receive_purchase_order:
// {
//   receipt_date: 'YYYY-MM-DD',             // wajib, periode tidak boleh terkunci
//   invoice_no: 'INV-SUPPLIER' | null,      // nomor invoice supplier (opsional)
//   due_date: 'YYYY-MM-DD' | null,          // jatuh tempo hutang (opsional)
//   note: '...',
//   bank_coa_code: '1-1101',                // WAJIB bila PO payment_type = cash
//   lines: [{ po_line_id, qty }]            // qty <= qty_remaining (dicek server)
// }
// v11.162 — payload TIDAK berubah untuk PO harga sudah termasuk PPN. Server
//   (receive_purchase_order v11.162) memecah nilai terima sendiri:
//   Dr 1-1300 = DPP, Dr 1-1400 = bagian PPN (selisih kumulatif), Cr 2-1100 =
//   nilai bruto; invoice hutang mencatat subtotal/total_idr = bruto dengan
//   ppn_included = true.
// return: { ok, receipt_id, receipt_no, receipt_date, po_id, po_no,
//           status_po ('partial_received' | 'received'), currency, exchange_rate,
//           total, total_idr,          // nilai GRN ini
//           ppn_idr,                   // PPN yang dibukukan pada GRN ini (selisih)
//           hutang, hutang_idr,        // total hutang kumulatif PO (2-1100/2-1101)
//           invoice_id, invoice_no,    // invoice hutang (1 per PO, akumulatif)
//           journal_id, journal_no,    // PIN-YYYYMM-NNNN
//           payment_id, payment_no,    // PAY-YYYYMM-NNNN bila PO cash
//           line_count, po_full, payment_type }
export async function receivePurchaseOrder(poId, payload) {
  const { data, error } = await supabase.rpc('receive_purchase_order', {
    p_po_id: poId,
    p_payload: payload
  });
  if (error) throw error;
  return data;
}

// Daftar GRN (dipakai tab "Penerimaan")
export async function listPurchaseReceipts({
  from = null, to = null, q = null, limit = 100, offset = 0
} = {}) {
  const { data, error } = await supabase.rpc('list_purchase_receipts', {
    p_from: from,
    p_to: to,
    p_q: q,
    p_limit: limit,
    p_offset: offset
  });
  if (error) throw error;
  return data || [];
}

// Detail 1 GRN: header + baris + info PO
// return: { receipt_id, receipt_no, receipt_date, po_id, po_no, status_po,
//           payment_type, partner_code, partner_name, currency, exchange_rate,
//           total, total_idr, invoice_id (hutang), invoice_no (hutang),
//           status_invoice, supplier_invoice_no (nomor invoice supplier),
//           journal_id, journal_no, payment_id, payment_no, note,
//           created_by_name, created_at, period_locked, lines[] }
export async function getPurchaseReceipt(receiptId) {
  const { data, error } = await supabase.rpc('get_purchase_receipt', {
    p_receipt_id: receiptId
  });
  if (error) throw error;
  return data;
}

// ============================================================
// HELPER (tanpa DOM) — siapkan baris form terima barang
// ============================================================
// Masukan: hasil getPurchaseOrder()
// Keluaran: [{ po_line_id, line_no, item_sku, item_name, qty_unit,
//              unit_price, unit_price_idr, qty_remaining, qty }]
// Hanya baris yang masih punya sisa qty; qty default = sisa, pengguna
// mengubahnya bila barang datang sebagian.
export function defaultReceiveLines(detail) {
  const lines = detail?.lines || [];
  return lines
    .filter(l => Number(l.qty_remaining || 0) > 0)
    .map(l => ({
      po_line_id: l.line_id,
      line_no: l.line_no,
      item_sku: l.item_sku,
      item_name: l.display_name || l.item_name,
      qty_unit: l.qty_unit,
      unit_price: Number(l.unit_price || 0),
      unit_price_idr: Number(l.unit_price_idr || 0),
      qty_remaining: Number(l.qty_remaining || 0),
      qty: Number(l.qty_remaining || 0)
    }));
}

// Baris siap kirim ke RPC: buang qty 0 / kosong.
// Masukan: hasil defaultReceiveLines() yang sudah diedit pengguna.
export function toReceivePayload(receipt, lines) {
  const rows = (lines || [])
    .map(l => ({ po_line_id: Number(l.po_line_id), qty: Number(l.qty || 0) }))
    .filter(l => Number.isFinite(l.po_line_id) && l.po_line_id > 0 && l.qty > 0);

  if (rows.length === 0) {
    throw new Error('Isi qty minimal 1 baris penerimaan');
  }

  return {
    receipt_date: receipt.receipt_date,
    invoice_no: receipt.invoice_no || null,
    due_date: receipt.due_date || null,
    note: receipt.note || null,
    bank_coa_code: receipt.bank_coa_code || null,
    lines: rows
  };
}

