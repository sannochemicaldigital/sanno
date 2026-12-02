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
// ---------------------------------------------------------------------------

const TRAILING_NUM = /^([\s\S]*?)(\d+)$/;

function format(prefix, n, width) {
  const s = String(n);
  return prefix + (s.length < width ? '0'.repeat(width - s.length) + s : s);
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

// Usulan kode berikutnya yang belum dipakai.
//   opts.prefix : awalan yang WAJIB dipakai (mis. 'C', 'V', 'T', 'SKU-').
//                 Kalau diisi, kode berawalan LAIN diabaikan saat menghitung
//                 nomor, jadi seri C/V/T berjalan terpisah.
//                 Kalau tidak diisi -> dipakai awalan yang paling banyak muncul.
//   opts.width  : lebar digit bawaan bila belum ada kode berawalan itu.
export function suggestNextCode(codes, opts = {}) {
  const list = (codes || []).map(c => String(c ?? '').trim()).filter(Boolean);
  const taken = new Set(list.map(c => c.toUpperCase()));

  const wantPrefix = (opts.prefix == null || String(opts.prefix) === '')
    ? null
    : String(opts.prefix);

  let prefix = wantPrefix ?? 'C';
  let width = Number(opts.width ?? 3) || 3;
  let next = 1;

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
      next = same[0].max + 1;
    }
  } else if (groups.length) {
    groups.sort(sortGroups);
    prefix = groups[0].prefix;
    width = groups[0].width || width;
    next = groups[0].max + 1;
  }

  let out = format(prefix, next, width);
  let guard = 0;
  while (taken.has(out.toUpperCase())) {
    next += 1;
    out = format(prefix, next, width);
    guard += 1;
    if (guard > 100000) throw new Error('Tidak bisa menemukan kode yang belum dipakai');
  }
  return out;
}

// True bila `candidate` sudah dipakai (tidak peka huruf besar/kecil).
export function isCodeTaken(codes, candidate) {
  const want = String(candidate ?? '').trim().toUpperCase();
  if (!want) return false;
  return (codes || []).some(c => String(c ?? '').trim().toUpperCase() === want);
}
