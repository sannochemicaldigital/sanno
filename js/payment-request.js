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
// BUAT / SIMPAN DRAFT  (SQL-v11.74: akun penampung / transit)
// ------------------------------------------------------------
// payload = {
//   pr_date, needed_date,
//   source_account_code, source_currency, source_rate,
//   holding_account_code, holding_currency, holding_rate, transfer_amount,
//   payee, category, notes,
//   lines: [{ account_code, partner_id, description,
//             currency_code, exchange_rate, amount }]
// }
// * amount dalam mata uang baris; amount_idr dihitung server.
// * holding_account_code kosong/null = alur lama (tanpa penampung):
//   jurnal hanya Dr rincian + Cr bank sumber.
// * holding_currency default 'IDR'; holding_rate wajib > 0 (IDR dipaksa 1).
// * transfer_amount dalam MATA UANG PENAMPUNG; transfer_amount_idr =
//   round(transfer_amount x holding_rate, 2) dihitung server. Bila tidak
//   dikirim / kosong, server memakai total distribusi (sisa penampung = 0).
// * Akun penampung tidak boleh sama dengan akun sumber dana dan tidak boleh
//   dipakai sebagai akun pada baris rincian (ditolak RPC _pr_write).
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

// ============================================================
// AKUN PENAMPUNG / TRANSIT (SQL-v11.74)
// ------------------------------------------------------------
// Dana hanya boleh ditampung di kas/bank, jadi himpunan akunnya SAMA dengan
// akun sumber dana: aset aktif 1-10xx / 1-11xx + EXTRA_BANK_COA_CODES.
// Saldo buku (RUPIAH) ikut dikirim agar UI bisa menampilkan konteks saldo
// penampung saat memilih akun.
// ============================================================
export async function listHoldingAccounts() {
  return listSourceAccounts();
}

// ============================================================
// PEMBAYARAN HUTANG VENDOR (SQL-v11.76) — 1 PR = 1 INVOICE
// ------------------------------------------------------------
// PR tipe 'vendor_payment' menyimpan invoice hutang + jumlah bayar di header.
// Rincian (1 baris debit 2-1100 / 2-1101) DIBENTUK SERVER, frontend tidak
// mengirim 'lines'. Eksekusi memanggil add_purchase_payment_detail di server
// sehingga sisa hutang invoice otomatis berkurang.
// ============================================================

// Kolom tambahan header yang belum dikembalikan list_payment_requests /
// get_payment_request. Dibaca langsung (RLS payment_requests: SELECT saja).
export async function getVendorRequestInfo(ids = []) {
  const list = (Array.isArray(ids) ? ids : [ids])
    .map(Number).filter(n => Number.isFinite(n) && n > 0);
  if (!list.length) return [];

  const { data, error } = await supabase
    .from('payment_requests')
    .select(`id, pr_type, invoice_id, invoice_no, invoice_amount,
             invoice_amount_idr, invoice_rate_book, invoice_rate_buy,
             vendor_payment_id, vendor_payment_no`)
    .in('id', list);
  if (error) throw error;
  return data || [];
}

// Invoice hutang yang masih bisa dibayar (posted / partial) + sisa dalam mata
// uang invoice. Pola sama dengan js/hutang-page.js (agregat alokasi dihitung
// di frontend karena view sisa belum ada).
export async function listPayableInvoices() {
  const { data: invs, error } = await supabase
    .from('purchase_invoices')
    .select(`id, invoice_no, partner_id, currency, exchange_rate,
             total_idr, total_usd, status, due_date,
             partner:partners(name)`)
    .in('status', ['posted', 'partial'])
    .order('invoice_no', { ascending: true });
  if (error) throw error;

  // Alokasi diambil HANYA untuk invoice yang masih terbuka, dan dipecah per 100
  // id: Supabase membatasi 1000 baris per permintaan, jadi tanpa filter ini sisa
  // hutang bisa tampak lebih besar dari sebenarnya saat tabel alokasi sudah besar.
  const ids = (invs || []).map(i => Number(i.id)).filter(n => Number.isFinite(n));
  const allocs = [];
  const CHUNK = 100;
  for (let i = 0; i < ids.length; i += CHUNK) {
    const { data: part, error: e2 } = await supabase
      .from('purchase_payment_allocations')
      .select('invoice_id, amount, purchase_payments!inner(deleted_at)')
      .in('invoice_id', ids.slice(i, i + CHUNK))
      .is('purchase_payments.deleted_at', null);
    if (e2) throw e2;
    (part || []).forEach(r => allocs.push(r));
  }

  const paidMap = new Map();
  (allocs || []).forEach(r => {
    const id = Number(r.invoice_id);
    paidMap.set(id, (paidMap.get(id) || 0) + Number(r.amount || 0));
  });

  return (invs || []).map(i => {
    const paid = paidMap.get(Number(i.id)) || 0;
    const total = String(i.currency).toUpperCase() === 'USD'
      ? Number(i.total_usd || 0)
      : Number(i.total_idr || 0);
    return {
      ...i,
      currency: String(i.currency).toUpperCase(),
      partner_name: i.partner?.name || '',
      paid_amount: paid,
      sisa: Math.max(0, Math.round((total - paid) * 100) / 100)
    };
  }).filter(i => i.sisa > 0.004);
}

// payload = { pr_date, needed_date, source_account_code, invoice_no,
//             amount (mata uang invoice), exchange_rate_buy (wajib utk USD),
//             notes }
export async function createVendorPaymentRequest(payload) {
  const { data, error } = await supabase.rpc('create_vendor_payment_request', {
    p_payload: payload
  });
  if (error) throw error;
  return data;
}

// payload sama seperti create (semua opsional; nilai lama dipakai bila kosong).
export async function saveVendorPaymentRequest(id, payload) {
  const { data, error } = await supabase.rpc('save_vendor_payment_request', {
    p_request_id: id,
    p_payload: payload
  });
  if (error) throw error;
  return data;
}

// approved -> executed: membuat PAY-YYYYMM-NNNN + jurnal dan memotong hutang.
export async function executeVendorPaymentRequest(id) {
  const { data, error } = await supabase.rpc('execute_vendor_payment_request', {
    p_request_id: id
  });
  if (error) throw error;
  return data;
}

// executed -> cancelled: reversal REV-* lewat delete_purchase_payment.
export async function unpostVendorPaymentRequest(id, reason = null) {
  const { data, error } = await supabase.rpc('unpost_vendor_payment_request', {
    p_request_id: id,
    p_reason: reason || null
  });
  if (error) throw error;
  return data;
}

