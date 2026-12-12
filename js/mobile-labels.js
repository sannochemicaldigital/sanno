// js/mobile-labels.js
// v11.139 — JUDUL KOLOM TABEL DI LAYAR HP (<= 640px)
// ============================================================
// Masalah: css/style.css baris 217-226 mengubah SEMUA tabel jadi kartu di HP
// dan menyembunyikan <thead> (`thead { display: none }`). Judul kolom hanya
// bisa tampil lagi lewat `td::before { content: attr(data-label) }`, jadi
// setiap <td> WAJIB punya data-label. Halaman yang belum mengisi data-label
// (panel "Lihat detail" Approval, Pembelian, Rekonsiliasi Bank, Buku Besar,
// Pengaturan, dll) tampil sebagai deretan nilai TANPA judul kolom di HP.
//
// Solusi: modul ini menyalin judul <thead> ke setiap <td> secara otomatis,
// jadi halaman lama ikut benar tanpa harus mengubah semua render function.
//   * dipanggil sekali saat modul dimuat (js/auth.js),
//   * diulang setiap DOM berubah (tabel dirender ulang / modal dibuka),
//   * diulang saat layar diputar / lebar viewport berubah.
//
// AMAN untuk desktop: data-label hanya dibaca CSS di dalam
// @media (max-width: 640px), jadi tampilan >640px tidak berubah sama sekali.
//
// Opt-out per tabel: tambahkan atribut `data-no-labels` pada <table>.
// Baris ringkasan (td dengan colspan, mis. baris Total) sengaja dilewati
// supaya label kolom tidak salah tempel.
// ============================================================

const MOBILE_QUERY = '(max-width: 640px)';

let installed = false;
let scanTimer = null;

function isMobileViewport() {
  if (typeof window === 'undefined' || !window.matchMedia) return true;
  return window.matchMedia(MOBILE_QUERY).matches;
}

function labelTable(table) {
  const head = table.tHead;
  if (!head || !head.rows.length) return;

  // Judul kolom = baris terakhir <thead> (aman untuk header bertingkat).
  const labels = Array.from(head.rows[head.rows.length - 1].cells)
    .map(c => (c.textContent || '').replace(/\s+/g, ' ').trim());
  if (!labels.length || !labels.some(Boolean)) return;

  // Cepat: tabel yang semua <td>-nya sudah berlabel tidak perlu diproses.
  if (!table.querySelector('td:not([data-label])')) return;

  const bodies = table.tBodies.length ? Array.from(table.tBodies) : [];
  bodies.forEach(tbody => {
    Array.from(tbody.rows).forEach(row => {
      const cells = Array.from(row.cells);
      // Baris dengan colspan (Total / Subtotal) -> biarkan apa adanya.
      if (cells.some(c => c.colSpan > 1)) return;
      // Jumlah sel beda dengan jumlah judul -> pemetaan tidak pasti, lewati.
      if (cells.length !== labels.length) return;
      cells.forEach((cell, i) => {
        if (!labels[i]) return;
        if (cell.hasAttribute('data-label')) return;
        cell.setAttribute('data-label', labels[i]);
      });
    });
  });
}

// Pindai seluruh tabel di halaman (boleh dipanggil manual setelah render).
export function labelMobileTables() {
  if (typeof document === 'undefined' || !document.body) return;
  if (!isMobileViewport()) return;
  // Cepat: tidak ada sel tanpa label -> tidak perlu menyusuri tabel.
  if (!document.querySelector('td:not([data-label])')) return;
  document.querySelectorAll('table:not([data-no-labels])').forEach(labelTable);
}

function scheduleScan() {
  if (scanTimer) return;
  scanTimer = setTimeout(() => {
    scanTimer = null;
    labelMobileTables();
  }, 120);
}

// Pasang sekali per halaman. Dipanggil dari js/auth.js (dimuat semua halaman).
export function installMobileTableLabels() {
  if (installed || typeof document === 'undefined' || typeof window === 'undefined') return;
  installed = true;

  // Jalankan setelah halaman selesai di-parse (modul = deferred, body sudah ada).
  labelMobileTables();

  // Tangkap tabel yang dirender belakangan (daftar/modal/panel detail).
  if (typeof MutationObserver === 'function' && document.body) {
    const observer = new MutationObserver(scheduleScan);
    observer.observe(document.body, { childList: true, subtree: true });
  }

  // HP diputar / jendela diubah ukurannya.
  if (window.matchMedia) {
    const mq = window.matchMedia(MOBILE_QUERY);
    const onChange = () => labelMobileTables();
    if (typeof mq.addEventListener === 'function') mq.addEventListener('change', onChange);
    else if (typeof mq.addListener === 'function') mq.addListener(onChange);
  }
}
