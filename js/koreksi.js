// js/koreksi.js
// ============================================================================
// DATA LAYER — Peta Dampak Koreksi Darurat (SQL-v11.173)
// ----------------------------------------------------------------------------
// BACA-SAJA. Modul ini HANYA memanggil 2 RPC publik:
//   * koreksi_cari(p_teks)          -> daftar dokumen yang cocok (maks 40)
//   * koreksi_dampak(p_jenis, p_id) -> peta ketergantungan 1 dokumen
// Kedua RPC punya guard sendiri di database (hanya role superadmin; role lain
// ditolak dengan SQLSTATE 42501). JANGAN menambah query tulis di sini dan
// JANGAN menambah fungsi koreksi baru sebelum Fase 1 disetujui pemilik.
// Modul ini TIDAK menyentuh DOM.
// ============================================================================
import { supabase } from './supabase-client.js';

export const VERSI_KOREKSI = 'v11.173';

// Label tabel -> teks UI (hanya untuk tampilan; nama tabel mentah tetap dipakai
// ke RPC karena _koreksi_tabel_dok() menerima nama tabel apa adanya).
const LABEL_TABEL = {
  sales_orders: 'Sales Order',
  sales_order_lines: 'Baris Sales Order',
  delivery_orders: 'Delivery Order',
  sales_invoices: 'Invoice Penjualan',
  historical_invoices: 'Piutang (Invoice Lama)',
  historical_invoice_lines: 'Baris Piutang',
  historical_invoice_payments: 'Pembayaran Piutang',
  journals: 'Jurnal',
  journal_lines: 'Baris Jurnal',
  stock_movements: 'Mutasi Stok',
  stock_adjustments: 'Koreksi Stok',
  stock_opnames: 'Opname Stok',
  stock_opname_lines: 'Baris Opname Stok',
  purchase_orders: 'Purchase Order',
  purchase_order_lines: 'Baris Purchase Order',
  purchase_receipts: 'Penerimaan Barang',
  purchase_receipt_lines: 'Baris Penerimaan Barang',
  purchase_payments: 'Pembayaran Hutang',
  purchase_payment_allocations: 'Alokasi Bayar Hutang',
  purchase_invoices: 'Invoice Hutang',
  purchase_invoice_lines: 'Baris Invoice Hutang',
  purchase_payment_plans: 'Rencana Bayar Hutang',
  payment_requests: 'Payment Request',
  payment_request_lines: 'Baris Payment Request',
  cash_bank_opnames: 'Opname Kas & Bank',
  cash_bank_opname_lines: 'Baris Opname Kas & Bank',
  blend_batches: 'Blending',
  blend_batch_lines: 'Baris Blending',
  items: 'Item (Master)',
  partners: 'Partner (Master)'
};

/** Nama tabel DB -> label UI. Tabel tak dikenal dikembalikan apa adanya. */
export function labelTabel(tabel) {
  if (!tabel) return '—';
  return LABEL_TABEL[tabel] || String(tabel);
}

/**
 * Cari dokumen berdasarkan potongan nomor / SKU / nama partner.
 * @param {string} teks minimal 3 karakter
 * @returns {Promise<{versi:string,dicari:string,jumlah:number,hasil:Array}>}
 */
export async function cariDokumen(teks) {
  const q = String(teks ?? '').trim();
  if (q.length < 3) {
    throw new Error('Kata kunci minimal 3 karakter.');
  }
  const { data, error } = await supabase.rpc('koreksi_cari', { p_teks: q });
  if (error) throw error;
  const out = data || {};
  return {
    versi: out.versi || VERSI_KOREKSI,
    dicari: out.dicari || q,
    jumlah: Number(out.jumlah || 0),
    hasil: Array.isArray(out.hasil) ? out.hasil : []
  };
}

/**
 * Peta dampak satu dokumen (baca-saja).
 * @param {string} jenis alias (so/do/invoice/...) ATAU nama tabel mentah
 * @param {number} id id baris dokumen
 */
export async function petaDampak(jenis, id) {
  const j = String(jenis ?? '').trim();
  const n = Number(id);
  if (!j) throw new Error('Jenis dokumen wajib diisi.');
  if (!Number.isFinite(n) || n <= 0) throw new Error('ID dokumen tidak valid.');
  const { data, error } = await supabase.rpc('koreksi_dampak', { p_jenis: j, p_id: n });
  if (error) throw error;
  if (!data) throw new Error('Peta dampak tidak mengembalikan data.');
  return data;
}
