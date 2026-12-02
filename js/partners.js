// js/partners.js
import { supabase } from './supabase-client.js';
import { suggestNextCode } from './code-seq.js?v=11.80.1';

// v11.77 — type 'both' = customer SEKALIGUS vendor (ada di production).
// Halaman yang meminta 'customer' (Sales Order) atau 'vendor' (Hutang) WAJIB ikut
// menampilkan partner 'both'; kalau tidak, pelanggan bertipe both hilang dari
// dropdown. Pola sama dengan hutang-page.js: .in('type', ['vendor','both']).
// 'third_party' tetap murni (tidak ikut both).
const TYPE_WITH_BOTH = new Set(['customer', 'vendor']);

export async function listPartners(type = null) {
  let q = supabase.from('partners').select('*').eq('is_active', true).order('name');
  if (type) q = TYPE_WITH_BOTH.has(type) ? q.in('type', [type, 'both']) : q.eq('type', type);
  const { data, error } = await q;
  if (error) throw error;
  return data;
}

// ============================================================
// v11.80 — KODE PARTNER OTOMATIS, AWALAN MENGIKUTI TIPE
// ============================================================
// ATURAN PEMILIK PROYEK (jangan diubah tanpa persetujuan):
//   customer    / buyer    -> awalan 'C'  (C001, C002, ...)
//   vendor      / supplier -> awalan 'V'  (V001, V002, ...)
//   both        (customer sekaligus vendor) -> ikut seri 'V' (tanpa awalan baru)
//   third_party (pihak ketiga)              -> awalan 'T'  (T001, T002, ...)
// Seri C, V, dan T berjalan TERPISAH (nomornya sendiri-sendiri).
const PARTNER_CODE_PREFIX = {
  customer:    'C',
  vendor:      'V',
  both:        'V',
  third_party: 'T'
};

// Awalan kode untuk satu tipe partner. Tipe kosong/tak dikenal -> 'C'.
export function partnerCodePrefix(type) {
  return PARTNER_CODE_PREFIX[String(type ?? '').trim()] || 'C';
}

// Semua kode yang sudah dipakai, TERMASUK partner non-aktif. Penting: kalau
// partner lama dinonaktifkan, kodenya tetap tidak boleh dipakai ulang.
export async function listPartnerCodes() {
  const { data, error } = await supabase.from('partners').select('code');
  if (error) throw error;
  return (data || []).map(r => r.code);
}

// Usulan kode berikutnya untuk tipe tertentu, mis.:
//   suggestPartnerCode('customer')    -> 'C018' (dari C017)
//   suggestPartnerCode('vendor')      -> 'V003' (dari V002)
//   suggestPartnerCode('both')        -> 'V004' (ikut seri vendor)
//   suggestPartnerCode('third_party') -> 'T002'
export async function suggestPartnerCode(type = 'customer') {
  const codes = await listPartnerCodes();
  return suggestNextCode(codes, { prefix: partnerCodePrefix(type), width: 3 });
}

// Cek kode sudah dipakai partner LAIN (tidak peka huruf besar/kecil).
// excludeId dipakai saat mode edit: kode milik partner itu sendiri tidak dihitung.
export async function isPartnerCodeUsed(code, excludeId = null) {
  const kode = String(code ?? '').trim();
  if (!kode) return false;
  const { data, error } = await supabase.from('partners').select('id, code');
  if (error) throw error;
  const want = kode.toUpperCase();
  return (data || []).some(r =>
    Number(r.id) !== Number(excludeId ?? 0) &&
    String(r.code ?? '').trim().toUpperCase() === want
  );
}

// v11.80 — kalau `code` kosong, diisi OTOMATIS dengan nomor berurut yang belum
// dipakai SESUAI TIPE partner (C/V/T). Kalau dua user menyimpan hampir
// bersamaan sehingga terjadi bentrok UNIQUE (23505), kode dibuat ulang sekali
// lalu disimpan lagi — sehingga partner tidak pernah tersimpan tanpa kode.
export async function createPartner(p) {
  const payload = { ...p };
  let autoCode = false;

  if (!payload.code || !String(payload.code).trim()) {
    payload.code = await suggestPartnerCode(payload.type);
    autoCode = true;
  } else {
    payload.code = String(payload.code).trim();
  }

  let { data, error } = await supabase.from('partners').insert(payload).select().single();

  if (error && autoCode && error.code === '23505') {
    payload.code = await suggestPartnerCode(payload.type);   // daftar sudah memuat kode yang bentrok
    ({ data, error } = await supabase.from('partners').insert(payload).select().single());
  }

  if (error) throw error;
  return data;
}

export async function updatePartner(id, patch) {
  const { data, error } = await supabase
    .from('partners')
    .update(patch)
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data;
}