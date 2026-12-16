// js/code-seq.js
// ---------------------------------------------------------------------------
// v11.80 — pembuat USULAN KODE BERURUT untuk partner (`partners.code`) dan
// item (`items.sku`).
//
//   * MURNI: tidak menyentuh DOM dan tidak memanggil Supabase, sehingga boleh
//     dipakai lapisan data (js/partners.js, js/items.js) dan mudah diuji.
//   * Cara kerja: baca SEMUA kode yang sudah ada (termasuk data non-aktif),
//     pakai awalan yang DIMINTA pemanggil (opts.prefix), lalu usulkan nomor
//     terakhir + 1 dengan lebar digit yang sama (C001 -> C002).
//     Aturan awalan partner (WAJIB, jangan diubah tanpa persetujuan pemilik):
//       type 'customer'    -> C  (customer / buyer)
//       type 'vendor'      -> V  (vendor / supplier)
//       type 'both'        -> V  (ikut seri vendor; tidak dibuat awalan baru)
//       type 'third_party' -> T  (pihak ketiga)
//     Item (SKU) tidak punya awalan tetap: kalau opts.prefix tidak diisi,
//     dipakai awalan yang paling banyak muncul (SKU-050 -> SKU-051).
//   * Kode yang sudah terpakai (termasuk beda huruf besar/kecil) dilewati,
//     jadi hasilnya selalu kode yang BELUM dipakai.
//   * Kalau daftar kode masih kosong (database baru), dipakai awalan/lebar
//     bawaan dari pemanggil (opts.prefix / opts.width).
//   * v11.161 — opts.mode:
//       'max'      (bawaan) nomor terakhir + 1  -> C001, C002, C003
//       'smallest' NOMOR TERKECIL YANG KOSONG   -> SKU-001..SKU-003 terpakai,
//                  SKU-002 dihapus => usulan berikutnya SKU-002 (isi celah).
//     Dipakai SKU item (js/items.js) supaya nomor yang terlewat terpakai dulu.
// ---------------------------------------------------------------------------

const TRAILING_NUM = /^([\s\S]*?)(\d+)$/;

function format(prefix, n, width) {
  const s = String(n);
  return prefix + (s.length < width ? '0'.repeat(width - s.length) + s : s);
}

// v11.161 — true bila pemanggil minta nomor terkecil yang kosong.
function isSmallestMode(opts) {
  return String(opts?.mode ?? '').trim().toLowerCase() === 'smallest';
}

// Kelompokkan kode berdasarkan awalan (teks sebelum deretan angka di akhir).
function groupByPrefix(codes) {
  const groups = new Map();
  for (const raw of codes || []) {
    const code = String(raw ?? '').trim();
    if (!code) continue;
    const m = TRAILING_NUM.exec(code);
    if (!m) continue;                 // kode tanpa angka di akhir -> tidak dihitung
    const prefix = m[1];
    const num = m[2];
    const g = groups.get(prefix) || { prefix, max: 0, width: 0, count: 0 };
    g.max = Math.max(g.max, Number(num));
    g.width = Math.max(g.width, num.length);
    g.count += 1;
    groups.set(prefix, g);
  }
  return [...groups.values()];
}

// v11.161 — tentukan seri penomoran: awalan, lebar digit, nomor tertinggi, dan
// semua nomor yang sudah terpakai untuk awalan itu (termasuk beda penulisan
// nol di depan: 'SKU-3' dianggap sama dengan 'SKU-003').
function resolveSeries(codes, opts = {}) {
  const list = (codes || []).map(c => String(c ?? '').trim()).filter(Boolean);
  const taken = new Set(list.map(c => c.toUpperCase()));

  const wantPrefix = (opts.prefix == null || String(opts.prefix) === '')
    ? null
    : String(opts.prefix);

  let prefix = wantPrefix ?? 'C';
  let width = Number(opts.width ?? 3) || 3;
  let max = 0;

  const groups = groupByPrefix(list);
  const sortGroups = (a, b) =>
    (b.count - a.count) ||
    (a.prefix < b.prefix ? -1 : a.prefix > b.prefix ? 1 : 0);

  if (wantPrefix) {
    // Hanya kode dengan awalan yang sama (tidak peka huruf besar/kecil) yang
    // dijadikan dasar penomoran.
    const same = groups.filter(g => g.prefix.toUpperCase() === wantPrefix.toUpperCase());
    if (same.length) {
      same.sort(sortGroups);
      prefix = same[0].prefix;            // ikuti ejaan yang sudah dipakai
      width = same[0].width || width;
      max = same[0].max;
    }
  } else if (groups.length) {
    groups.sort(sortGroups);
    prefix = groups[0].prefix;
    width = groups[0].width || width;
    max = groups[0].max;
  }

  // Nomor yang sudah terpakai pada awalan ini (dipakai mode 'smallest').
  const takenNumbers = new Set();
  const prefixUpper = prefix.toUpperCase();
  for (const raw of list) {
    const m = TRAILING_NUM.exec(raw);
    if (!m) continue;
    if (m[1].toUpperCase() !== prefixUpper) continue;
    const n = Number(m[2]);
    if (Number.isFinite(n)) takenNumbers.add(n);
  }

  return { prefix, width, max, taken, takenNumbers };
}

// Usulan kode berikutnya yang belum dipakai.
//   opts.prefix : awalan yang WAJIB dipakai (mis. 'C', 'V', 'T', 'SKU-').
//                 Kalau diisi, kode berawalan LAIN diabaikan saat menghitung
//                 nomor, jadi seri C/V/T berjalan terpisah.
//                 Kalau tidak diisi -> dipakai awalan yang paling banyak muncul.
//   opts.width  : lebar digit bawaan bila belum ada kode berawalan itu.
//   opts.mode   : 'max' (bawaan) = nomor terakhir + 1,
//                 'smallest'     = nomor terkecil yang belum dipakai (isi celah).
export function suggestNextCode(codes, opts = {}) {
  const { prefix, width, max, taken, takenNumbers } = resolveSeries(codes, opts);
  const smallest = isSmallestMode(opts);

  let next = smallest ? 1 : max + 1;
  let out = format(prefix, next, width);
  let guard = 0;
  while (taken.has(out.toUpperCase()) || takenNumbers.has(next)) {
    next += 1;
    out = format(prefix, next, width);
    guard += 1;
    if (guard > 100000) throw new Error('Tidak bisa menemukan kode yang belum dipakai');
  }
  return out;
}

// v11.161 — daftar beberapa usulan kode berikutnya (untuk dropdown "pilih next
// number"). Urutannya mengikuti opts.mode: 'smallest' = mulai dari nomor
// terkecil yang kosong, 'max' = mulai dari nomor terakhir + 1.
export function suggestCodeCandidates(codes, opts = {}, count = 8) {
  const want = Math.max(1, Number(count) || 1);
  const { prefix, width, max, taken, takenNumbers } = resolveSeries(codes, opts);
  const smallest = isSmallestMode(opts);

  const out = [];
  let n = smallest ? 1 : max + 1;
  let guard = 0;
  while (out.length < want && guard <= 100000) {
    if (!takenNumbers.has(n)) {
      const code = format(prefix, n, width);
      if (!taken.has(code.toUpperCase())) out.push(code);
    }
    n += 1;
    guard += 1;
  }
  if (!out.length) throw new Error('Tidak bisa menemukan kode yang belum dipakai');
  return out;
}

// True bila `candidate` sudah dipakai (tidak peka huruf besar/kecil).
export function isCodeTaken(codes, candidate) {
  const want = String(candidate ?? '').trim().toUpperCase();
  if (!want) return false;
  return (codes || []).some(c => String(c ?? '').trim().toUpperCase() === want);
}
