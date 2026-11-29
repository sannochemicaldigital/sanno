// js/payment-request.js
import { supabase } from './supabase-client.js';
import { EXTRA_BANK_COA_CODES } from './bank-accounts.js';

// ============================================================
// PAYMENT REQUEST (PR) — DATA LAYER
// ------------------------------------------------------------
// Semua tulisan lewat RPC SECURITY DEFINER di
// SQL/SQL-v11.54-payment-request.sql (tabel hanya GRANT SELECT).
// File ini TIDAK boleh menyentuh DOM; halaman UI ada di
// js/payment-request-page.js.
//
// Alur status: draft -> submitted -> approved -> executed
//              draft/submitted/approved -> cancelled
//              executed -> unpost (jurnal reversal) -> cancelled
// ============================================================

// ============================================================
// DAFTAR (header saja, dengan filter)
// ============================================================
export async function listPaymentRequests({
  from = null, to = null, status = null, q = null,
  limit = 200, offset = 0
} = {}) {
  const { data, error } = await supabase.rpc('list_payment_requests', {
    p_from: from || null,
    p_to: to || null,
    p_status: status || null,
    p_q: q || null,
    p_limit: limit,
    p_offset: offset
  });
  if (error) throw error;
  return data || [];
}

// ============================================================
// DETAIL (header + rincian + ringkasan)
// ============================================================
export async function getPaymentRequest(id) {
  const { data, error } = await supabase.rpc('get_payment_request', {
    p_request_id: id
  });
  if (error) throw error;
  return data;
}

// ============================================================
// BUAT / SIMPAN DRAFT
// ------------------------------------------------------------
// payload = {
//   pr_date, needed_date, source_account_code, source_currency, source_rate,
//   payee, category, notes,
//   lines: [{ account_code, partner_id, description,
//             currency_code, exchange_rate, amount }]
// }
// amount dalam mata uang baris; amount_idr dihitung server.
// ============================================================
export async function createPaymentRequest(payload) {
  const { data, error } = await supabase.rpc('create_payment_request', {
    p_payload: payload
  });
  if (error) throw error;
  return data;
}

export async function savePaymentRequest(id, payload) {
  const { data, error } = await supabase.rpc('save_payment_request', {
    p_request_id: id,
    p_payload: payload
  });
  if (error) throw error;
  return data;
}

// ============================================================
// ALUR STATUS
// ============================================================
export async function submitPaymentRequest(id) {
  const { data, error } = await supabase.rpc('submit_payment_request', {
    p_request_id: id
  });
  if (error) throw error;
  return data;
}

export async function approvePaymentRequest(id, note = null) {
  const { data, error } = await supabase.rpc('approve_payment_request', {
    p_request_id: id,
    p_note: note || null
  });
  if (error) throw error;
  return data;
}

export async function rejectPaymentRequest(id, reason) {
  const { data, error } = await supabase.rpc('reject_payment_request', {
    p_request_id: id,
    p_reason: reason
  });
  if (error) throw error;
  return data;
}

export async function cancelPaymentRequest(id, reason = null) {
  const { data, error } = await supabase.rpc('cancel_payment_request', {
    p_request_id: id,
    p_reason: reason || null
  });
  if (error) throw error;
  return data;
}

export async function deletePaymentRequest(id) {
  const { data, error } = await supabase.rpc('delete_payment_request', {
    p_request_id: id
  });
  if (error) throw error;
  return data;
}

// ============================================================
// PREVIEW (DRY RUN) & EKSEKUSI
// ============================================================
export async function previewPaymentRequest(id) {
  const { data, error } = await supabase.rpc('preview_payment_request', {
    p_request_id: id
  });
  if (error) throw error;
  return data;
}

export async function executePaymentRequest(id) {
  const { data, error } = await supabase.rpc('execute_payment_request', {
    p_request_id: id
  });
  if (error) throw error;
  return data;
}

export async function unpostPaymentRequest(id, reason = null) {
  const { data, error } = await supabase.rpc('unpost_payment_request', {
    p_request_id: id,
    p_reason: reason || null
  });
  if (error) throw error;
  return data;
}

// ============================================================
// MASTER DATA UNTUK FORM
// ============================================================

// Akun sumber dana (kas / bank): aset aktif berkode 1-10xx / 1-11xx
// plus EXTRA_BANK_COA_CODES (mis. 1-1010 BCA-N).
// Saldo buku (RUPIAH) diambil dari view v_account_balance.
export async function listSourceAccounts() {
  const ambil = pattern => supabase
    .from('accounts')
    .select('id, code, name, type')
    .eq('is_active', true)
    .eq('type', 'asset')
    .like('code', pattern)
    .order('code');

  const [kas, bank, extra, bal] = await Promise.all([
    ambil('1-10%'),
    ambil('1-11%'),
    EXTRA_BANK_COA_CODES.length
      ? supabase.from('accounts')
          .select('id, code, name, type')
          .eq('is_active', true)
          .in('code', EXTRA_BANK_COA_CODES)
      : Promise.resolve({ data: [], error: null }),
    supabase.from('v_account_balance').select('id, balance')
  ]);

  if (kas.error) throw kas.error;
  if (bank.error) throw bank.error;
  if (extra.error) throw extra.error;
  if (bal.error) throw bal.error;

  const balById = new Map((bal.data || []).map(b => [String(b.id), Number(b.balance || 0)]));
  const seen = new Set();
  return [...(kas.data || []), ...(bank.data || []), ...(extra.data || [])]
    .filter(a => (seen.has(a.code) ? false : seen.add(a.code)))
    .sort((a, b) => String(a.code).localeCompare(String(b.code)))
    .map(a => ({ ...a, balance: balById.get(String(a.id)) || 0 }));
}

// Akun untuk baris rincian (debit): semua akun aktif, urut kode.
export async function listLineAccounts() {
  const { data, error } = await supabase
    .from('accounts')
    .select('id, code, name, type, normal_balance')
    .eq('is_active', true)
    .order('code');
  if (error) throw error;
  return data || [];
}

// Mata uang aktif (IDR, USD, ...)
export async function listCurrencies() {
  const { data, error } = await supabase
    .from('currencies')
    .select('code, name, is_base, is_active')
    .order('is_base', { ascending: false })
    .order('code');
  if (error) throw error;
  return (data || []).filter(c => c.is_active !== false);
}

// Kurs terakhir (rate_to_base) untuk mata uang tertentu, s.d. tanggal.
// IDR selalu 1. Hasil null bila belum ada data kurs.
export async function getExchangeRate(currency = 'USD', date = null) {
  const cur = String(currency || 'IDR').trim().toUpperCase();
  if (cur === 'IDR') return 1;

  let q = supabase
    .from('exchange_rates')
    .select('rate_to_base, rate_date')
    .eq('currency_code', cur)
    .order('rate_date', { ascending: false })
    .limit(1);
  if (date) q = q.lte('rate_date', date);

  const { data, error } = await q;
  if (error) throw error;
  if (!data || !data.length) return null;
  return Number(data[0].rate_to_base);
}
