// js/partners.js
import { supabase } from './supabase-client.js';
import { suggestNextCode } from './code-seq.js?v=11.161.0';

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

// ============================================================
// v11.93 — LOKASI PENGIRIMAN PARTNER (public.partner_ship_addresses)
// ============================================================
// Satu partner boleh punya BANYAK lokasi pengiriman tetapi tetap SATU nomor
// customer (satu piutang, satu riwayat). Contoh nyata: PT. SURYA SUPERPLAST
// SAKTI -> "Lokasi 1 - Central Bitung" + "Lokasi 2 - Mekar Jaya".
//
// Alamat utama/penagihan TETAP di kolom partners.address / address2 / address3.
// Tabel ini hanya menambah pilihan alamat KIRIM yang dipakai Sales Order
// (sales_orders.ship_addr_id) dan cetakan Delivery Order / Invoice.
//
// Aturan RLS SQL-v11.93:
//   * melihat   : semua pengguna login (kebutuhan dropdown SO)
//   * menambah  : admin / superadmin / finance / supervisor
//   * mengubah  : admin / superadmin
//   * menghapus : superadmin
// Karena itu pengelolaan di halaman Master hanya dibuka untuk admin+.
const SHIP_ADDR_COLUMNS =
  'id, partner_id, label, addr1, addr2, addr3, contact_person, phone, note, '
  + 'is_default, is_active, updated_at';

// Daftar lokasi kirim milik satu partner.
// activeOnly = true dipakai dropdown SO: lokasi non-aktif tidak boleh dipilih,
// tetapi baris lama yang masih memakainya tetap sah.
export async function listShipAddresses(partnerId, { activeOnly = false } = {}) {
  const id = Number(partnerId);
  if (!id) return [];
  let q = supabase
    .from('partner_ship_addresses')
    .select(SHIP_ADDR_COLUMNS)
    .eq('partner_id', id);
  if (activeOnly) q = q.eq('is_active', true);
  const { data, error } = await q
    .order('is_default', { ascending: false })
    .order('label', { ascending: true });
  if (error) throw error;
  return data || [];
}

// Unique index parsial `ux_partner_ship_addr_default` hanya mengizinkan SATU
// lokasi default per partner. Jadi default lama dilepas dulu sebelum menyimpan
// default baru; kalau tidak, insert/update ditolak dengan kode 23505.
async function releaseOtherShipDefaults(partnerId, exceptId = null) {
  let q = supabase
    .from('partner_ship_addresses')
    .update({ is_default: false })
    .eq('partner_id', Number(partnerId))
    .eq('is_default', true);
  if (exceptId) q = q.neq('id', Number(exceptId));
  const { error } = await q;
  if (error) throw error;
}

// Menyeragamkan payload: teks di-trim, kosong jadi NULL (kolom nullable),
// is_default / is_active jadi boolean.
function shipAddressPayload(p) {
  const payload = {
    label:          String(p.label ?? '').trim(),
    addr1:          String(p.addr1 ?? '').trim() || null,
    addr2:          String(p.addr2 ?? '').trim() || null,
    addr3:          String(p.addr3 ?? '').trim() || null,
    contact_person: String(p.contact_person ?? '').trim() || null,
    phone:          String(p.phone ?? '').trim() || null,
    note:           String(p.note ?? '').trim() || null,
    is_default:     !!p.is_default,
    is_active:      p.is_active === undefined ? true : !!p.is_active
  };
  // Lokasi non-aktif tidak boleh berstatus default: SO baru tidak mungkin
  // memilihnya, jadi status default-nya ikut dilepas (pola sama dengan
  // setShipAddressActive).
  if (!payload.is_active) payload.is_default = false;
  if (!payload.label) throw new Error('Label lokasi wajib diisi');
  return payload;
}

// Tambah lokasi kirim baru untuk satu partner.
export async function createShipAddress(p) {
  const payload = shipAddressPayload(p);
  const partnerId = Number(p.partner_id);
  if (!partnerId) throw new Error('Partner lokasi pengiriman tidak dikenal');
  if (payload.is_default) await releaseOtherShipDefaults(partnerId);
  const { data, error } = await supabase
    .from('partner_ship_addresses')
    .insert({ ...payload, partner_id: partnerId })
    .select()
    .single();
  if (error) throw error;
  return data;
}

// Ubah satu lokasi kirim. Kalau `is_default` dijadikan true, default lama
// dilepas lebih dulu supaya tidak bentrok dengan unique index parsial.
export async function updateShipAddress(id, patch) {
  const payload = shipAddressPayload(patch);
  if (payload.is_default) {
    const { data: row, error: e0 } = await supabase
      .from('partner_ship_addresses')
      .select('partner_id')
      .eq('id', Number(id))
      .single();
    if (e0) throw e0;
    await releaseOtherShipDefaults(row.partner_id, id);
  }
  const { data, error } = await supabase
    .from('partner_ship_addresses')
    .update(payload)
    .eq('id', Number(id))
    .select()
    .single();
  if (error) throw error;
  return data;
}

// Aktifkan / nonaktifkan lokasi. Lokasi non-aktif tetap tersimpan (SO lama
// yang memakainya tidak berubah) tetapi hilang dari pilihan SO baru.
// Menonaktifkan lokasi default sekaligus melepas status default-nya.
export async function setShipAddressActive(id, active) {
  const patch = active
    ? { is_active: true }
    : { is_active: false, is_default: false };
  const { data, error } = await supabase
    .from('partner_ship_addresses')
    .update(patch)
    .eq('id', Number(id))
    .select()
    .single();
  if (error) throw error;
  return data;
}

// Hapus permanen — RLS hanya mengizinkan superadmin. SO yang memakai lokasi ini
// otomatis kembali ke alamat utama partner (FK on delete set null).
export async function deleteShipAddress(id) {
  const { error } = await supabase
    .from('partner_ship_addresses')
    .delete()
    .eq('id', Number(id));
  if (error) throw error;
}
