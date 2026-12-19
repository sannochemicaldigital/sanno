// js/date-format.js
// ============================================================================
// FORMAT TANGGAL TAMPILAN (Bahasa Indonesia) — v11.175
// ----------------------------------------------------------------------------
// ATURAN (jangan dilanggar):
//   * Nilai di DATABASE & <input type="date"> TETAP ISO "YYYY-MM-DD".
//     Modul ini HANYA untuk teks yang DILIHAT pengguna (tabel, kartu, toast,
//     dialog konfirmasi, judul/dokumen cetak). Jangan pernah dipakai untuk
//     nilai yang dikirim ke Supabase/RPC, dan jangan ubah Export CSV
//     (CSV tetap ISO supaya bisa dibaca rumus spreadsheet).
//   * SATU format tampilan untuk SEMUA halaman, dipilih admin di
//     Pengaturan > Sistem > "Format Tanggal Tampilan" (app_settings.date_format):
//       dd-mm-yyyy   -> 18-12-2026        (bawaan)
//       dd/mm/yyyy   -> 18/12/2026
//       dd-mmm-yyyy  -> 18-Des-2026
//       dd mmmm yyyy -> 18 Desember 2026
//       yyyy-mm-dd   -> 2026-12-18
//     SEMUA fungsi di bawah (fmtTgl, fmtTglMmm, fmtTglPanjang, fmtTglHari,
//     fmtTglWaktu) mengikuti format yang dipilih. fmtTglMmm / fmtTglPanjang
//     dipertahankan sebagai alias lama (dulu dd-mmm-yyyy & 18 Desember 2026).
//   * Nilai pilihan di-cache di localStorage ('sanno.dateFormat') supaya
//     render pertama langsung benar; nilai resmi dibaca dari Supabase lewat
//     muatFormatTanggal(). Fungsi itu dipanggil otomatis oleh requireAuth()
//     di js/auth.js, jadi halaman (termasuk halaman cetak) sudah memuat format
//     terbaru sebelum merender.
//   * Waktu (timestamp) -> fmtTglWaktu() contoh "18-12-2026 14:05"
//     (tanggal mengikuti format pilihan + jam lokal).
//   * fmtTglHari() -> "Jumat, 18-12-2026" (nama hari + format pilihan).
//
// Semua fungsi menerima: 'YYYY-MM-DD', timestamp ISO ('...T...Z' / '+07:00'),
// atau objek Date. Nilai kosong / tidak valid -> fallback (bawaan '—').
// Tidak menyentuh DOM, jadi aman dipakai di data layer juga (mis. pesan error).
// ============================================================================

import { supabase } from './supabase-client.js';

const BULAN_SINGKAT = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun',
  'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
const BULAN_PANJANG = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni',
  'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];
const NAMA_HARI = ['Minggu', 'Senin', 'Selasa', 'Rabu', 'Kamis', 'Jumat', 'Sabtu'];

const pad2 = n => String(n).padStart(2, '0');

// ---------------------------------------------------------------------------
// PENGATURAN FORMAT TANGGAL (app_settings.key = 'date_format')
// ---------------------------------------------------------------------------
export const FORMAT_TANGGAL_DEFAULT = 'dd-mm-yyyy';

/** Pilihan dropdown Pengaturan > Sistem (urutan = urutan tampil di form). */
export const FORMAT_TANGGAL_OPTIONS = [
  { value: 'dd-mm-yyyy',   label: '18-12-2026 (dd-mm-yyyy)' },
  { value: 'dd/mm/yyyy',   label: '18/12/2026 (dd/mm/yyyy)' },
  { value: 'dd-mmm-yyyy',  label: '18-Des-2026 (dd-mmm-yyyy, bulan singkat)' },
  { value: 'dd mmmm yyyy', label: '18 Desember 2026 (nama bulan panjang)' },
  { value: 'yyyy-mm-dd',   label: '2026-12-18 (yyyy-mm-dd)' }
];

const FORMAT_VALID = new Set(FORMAT_TANGGAL_OPTIONS.map(o => o.value));
const KUNCI_CACHE = 'sanno.dateFormat';

function bacaCache() {
  try {
    if (typeof localStorage === 'undefined') return FORMAT_TANGGAL_DEFAULT;
    const v = localStorage.getItem(KUNCI_CACHE);
    if (v && FORMAT_VALID.has(v)) return v;
  } catch { /* localStorage diblokir -> pakai bawaan */ }
  return FORMAT_TANGGAL_DEFAULT;
}

function simpanCache(v) {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(KUNCI_CACHE, v);
  } catch { /* abaikan */ }
}

let formatAktif = bacaCache();

/** Format tampilan yang sedang aktif (mis. 'dd-mm-yyyy'). */
export function formatTanggalAktif() {
  return formatAktif;
}

/**
 * Terapkan format secara lokal (dipakai halaman Pengaturan setelah simpan).
 * Nilai tidak dikenal diabaikan (mengembalikan false).
 */
export function aturFormatTanggal(value) {
  const v = String(value ?? '').trim();
  if (!FORMAT_VALID.has(v)) return false;
  formatAktif = v;
  simpanCache(v);
  return true;
}

let muatPromise = null;

/**
 * Baca app_settings.date_format dari Supabase lalu terapkan.
 * TIDAK pernah melempar error: bila gagal (jaringan / baris belum ada),
 * format cache/bawaan tetap dipakai supaya halaman tidak rusak.
 * @param {boolean} paksa true = abaikan hasil muat sebelumnya
 * @returns {Promise<string>} format yang aktif setelah pemuatan
 */
export async function muatFormatTanggal(paksa = false) {
  if (!paksa && muatPromise) return muatPromise;
  muatPromise = (async () => {
    try {
      const { data, error } = await supabase
        .from('app_settings')
        .select('value')
        .eq('key', 'date_format')
        .maybeSingle();
      if (error) throw error;
      aturFormatTanggal(data?.value);   // baris belum ada -> tetap pakai bawaan
      return formatAktif;
    } catch (e) {
      console.warn('[date-format] gagal memuat format tanggal:', e?.message || e);
      return formatAktif;
    }
  })();
  return muatPromise;
}

/**
 * Pecah nilai tanggal menjadi komponen tanggal LOKAL.
 * - 'YYYY-MM-DD' (kolom date) dibaca apa adanya supaya hari tidak bergeser
 *   karena konversi zona waktu.
 * - timestamp ('YYYY-MM-DDTHH:MM:SS+07:00') / Date -> waktu lokal perangkat.
 * @returns {{y:number,m:number,d:number,hh:number,mm:number}|null}
 */
export function dateParts(v) {
  if (v === null || v === undefined || v === '') return null;

  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return null;
    return {
      y: v.getFullYear(), m: v.getMonth() + 1, d: v.getDate(),
      hh: v.getHours(), mm: v.getMinutes()
    };
  }

  const s = String(v).trim();
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:$|[T\s])/.exec(s);
  if (m) {
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    if (s.length === 10) return { y, m: mo, d, hh: 0, mm: 0 };   // date-only
    const dt = new Date(s);
    if (Number.isNaN(dt.getTime())) return { y, m: mo, d, hh: 0, mm: 0 };
    return {
      y: dt.getFullYear(), m: dt.getMonth() + 1, d: dt.getDate(),
      hh: dt.getHours(), mm: dt.getMinutes()
    };
  }

  const dt = new Date(s);
  if (Number.isNaN(dt.getTime())) return null;
  return {
    y: dt.getFullYear(), m: dt.getMonth() + 1, d: dt.getDate(),
    hh: dt.getHours(), mm: dt.getMinutes()
  };
}

/**
 * Susun tanggal sesuai format yang dipilih di Pengaturan.
 * @param {{y:number,m:number,d:number}} p komponen tanggal lokal
 */
function formatTanggal(p) {
  const d = pad2(p.d), m = pad2(p.m), y = p.y;
  switch (formatAktif) {
    case 'dd/mm/yyyy':   return `${d}/${m}/${y}`;
    case 'dd-mmm-yyyy':  return `${d}-${BULAN_SINGKAT[p.m - 1]}-${y}`;
    case 'dd mmmm yyyy': return `${d} ${BULAN_PANJANG[p.m - 1]} ${y}`;
    case 'yyyy-mm-dd':   return `${y}-${m}-${d}`;
    case 'dd-mm-yyyy':
    default:             return `${d}-${m}-${y}`;
  }
}

/** Tanggal sesuai format aktif — contoh 18-12-2026 / 18/12/2026 / 18 Desember 2026 */
export function fmtTgl(v, fallback = '—') {
  const p = dateParts(v);
  return p ? formatTanggal(p) : fallback;
}

/**
 * Alias lama (dulu selalu dd-mmm-yyyy = 18-Des-2026).
 * Sekarang IKUT format aktif di Pengaturan; dipertahankan supaya pemanggil
 * lama (piutang, hutang, pembelian, sales order, bank recon, historical)
 * tidak perlu diubah.
 */
export function fmtTglMmm(v, fallback = '—') {
  return fmtTgl(v, fallback);
}

/**
 * Alias lama (dulu selalu "18 Desember 2026" untuk dokumen cetak).
 * Sekarang IKUT format aktif di Pengaturan.
 */
export function fmtTglPanjang(v, fallback = '—') {
  return fmtTgl(v, fallback);
}

/** Nama hari + tanggal sesuai format aktif — contoh "Jumat, 18-12-2026" */
export function fmtTglHari(v, fallback = '—') {
  const p = dateParts(v);
  if (!p) return fallback;
  const hari = NAMA_HARI[new Date(p.y, p.m - 1, p.d).getDay()];
  return `${hari}, ${formatTanggal(p)}`;
}

/** Tanggal + jam (waktu lokal) — contoh "18-12-2026 14:05" */
export function fmtTglWaktu(v, fallback = '—') {
  const p = dateParts(v);
  return p ? `${formatTanggal(p)} ${pad2(p.hh)}:${pad2(p.mm)}` : fallback;
}

/** Tanggal hari ini (perangkat) sesuai format aktif */
export function fmtTglHariIni() {
  return fmtTgl(new Date());
}

/**
 * Ubah teks tanggal (ketikan pengguna / teks tampilan) menjadi ISO 'YYYY-MM-DD'
 * (nilai untuk DB/RPC, juga dipakai Export CSV supaya kembali ISO).
 * Menerima: '2026-11-30', '30-11-2026', '30/11/2026', '30.11.2026',
 * serta bentuk tampilan lain: '30-Des-2026' dan '30 Desember 2026'.
 * Mengembalikan '' bila tidak dikenali ATAU tanggalnya mustahil (mis. 31-02-2026).
 */
export function tglKeIso(teks) {
  const s = String(teks ?? '').trim();
  if (!s) return '';

  let y, m, d;
  let c = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);          // 2026-11-30
  if (c) { y = +c[1]; m = +c[2]; d = +c[3]; }
  else {
    // 30-11-2026 / 30/11/2026 / 30.11.2026 / 30-Des-2026 / 30 Desember 2026
    c = /^(\d{1,2})[-/.\s]([0-9A-Za-z]{2,9})[-/.\s](\d{4})$/.exec(s);
    if (!c) return '';
    d = +c[1]; y = +c[3];
    const token = c[2].toLowerCase();
    if (/^\d{1,2}$/.test(token)) {
      m = +token;                                           // bulan angka
    } else {
      m = 0;                                                // bulan nama (singkat / panjang)
      for (let i = 0; i < BULAN_PANJANG.length; i++) {
        if (token === BULAN_PANJANG[i].toLowerCase() || token === BULAN_SINGKAT[i].toLowerCase()) {
          m = i + 1; break;
        }
      }
      if (!m) return '';
    }
  }
  if (m < 1 || m > 12 || d < 1 || d > 31) return '';
  const cek = new Date(Date.UTC(y, m - 1, d));
  if (cek.getUTCFullYear() !== y || cek.getUTCMonth() !== m - 1 || cek.getUTCDate() !== d) return '';
  return `${y}-${pad2(m)}-${pad2(d)}`;
}
