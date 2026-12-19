// js/table-export.js
// v11.154 — helper generik EXPORT CSV + CETAK A4 untuk tabel daftar.
// Cara pakai (tanpa kode tambahan di page logic): cukup `import './table-export.js';`
// di file page, lalu pasang atribut pada tombol di HTML:
//   data-export-table="#tbody-xxx"     -> tombol Export CSV
//   data-print-table="#tbody-xxx"      -> tombol Cetak (jendela A4)
// Opsional: data-export-title="Judul laporan",
//           data-export-name="nama-file" (tanpa .csv),
//           data-export-orient="portrait" (default landscape).
// Yang diekspor = baris yang SEDANG tampil di tabel (sudah kena filter/paging).
// Kolom "Aksi" dan kolom checkbox (header kosong) otomatis dilewati.
// Sel ber-class "num" dikonversi dari format id-ID (1.234,56) ke angka CSV
// (1234.56) supaya bisa langsung di-SUM di Excel.
// v11.169 — jam cetak memakai format Indonesia (dd-mm-yyyy HH:MM).
// v11.175 — format tampilan diatur admin (Pengaturan > Sistem > date_format).
//   EXPORT CSV: SEMUA bentuk tampilan tanggal (18-12-2026, 18/12/2026,
//   18-Des-2026, 18 Desember 2026, 2026-12-18) dikembalikan ke ISO
//   (YYYY-MM-DD, jam tetap " HH:MM") supaya rumus spreadsheet tetap jalan.
//   CETAK A4: memakai tampilan apa adanya sesuai format pilihan admin.

import { fmtTglWaktu, tglKeIso } from './date-format.js?v=11.175';

const SKIP_HEADERS = new Set(['aksi', '']);

// "18-12-2026" -> "2026-12-18", "18-12-2026 14:05" -> "2026-12-18 14:05",
// "18/12/2026" / "18-Des-2026" / "18 Desember 2026" -> "2026-12-18".
// Teks lain (termasuk yang sudah ISO) dibiarkan apa adanya.
// (diekspor supaya bisa diuji di Node — tidak dipakai halaman lain)
export function tglKeCsv(text) {
  const t = clean(text);
  if (/^\d{4}-\d{2}-\d{2}( \d{2}:\d{2})?$/.test(t)) return t;   // sudah ISO
  const m = /^(.*\d{4})( \d{2}:\d{2})?$/.exec(t);
  if (!m) return text;
  const iso = tglKeIso(m[1]);
  return iso ? iso + (m[2] || '') : text;
}

export function csvEscape(v) {
  if (v === null || v === undefined) return '';
  const s = String(v);
  if (/[",\n\r]/.test(s)) return '"' + s.replace(/"/g, '""') + '"';
  return s;
}

export function downloadCSV(filename, headers, rows) {
  const lines = [headers.map(csvEscape).join(',')];
  rows.forEach(r => lines.push(r.map(csvEscape).join(',')));
  const blob = new Blob(['\uFEFF' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a); a.click();
  document.body.removeChild(a); URL.revokeObjectURL(url);
}

function clean(s) {
  return String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
}

function slug(s) {
  return String(s || 'export').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'export';
}

// id-ID ("1.234.567,89", "12,50", "-2.350") -> angka polos untuk CSV
// (dipakai titik desimal: "1234567.89"). Teks lain dibiarkan apa adanya.
function numToCsv(text) {
  let t = clean(text).replace(/\u2212/g, '-').replace(/^rp\.?\s*/i, '');
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(t)) return t.replace(/\./g, '').replace(',', '.');
  if (/^-?\d+,\d+$/.test(t)) return t.replace(',', '.');
  return t;
}

export function resolveTable(sel) {
  const el = typeof sel === 'string' ? document.querySelector(sel) : sel;
  if (!el) return null;
  if (el.tagName === 'TABLE') return el;
  return el.closest('table') || el.querySelector('table') || null;
}

function findTitle(table) {
  const card = table.closest('.card');
  const h = card ? card.querySelector('h3') : null;
  return clean(h ? h.textContent : '') || clean(document.title) || 'Daftar';
}

// Ambil isi tabel yang tampil -> { title, headers, rows, numFlags }
export function tableMatrix(sel) {
  const table = resolveTable(sel);
  if (!table) return null;

  const theadRows = table.querySelectorAll('thead tr');
  let headCells = [];
  if (theadRows.length) {
    headCells = [...theadRows[theadRows.length - 1].children];
  } else {
    const first = table.querySelector('tr');
    headCells = first ? [...first.children] : [];
  }
  const allHeaders = headCells.map(th => clean(th.textContent));
  const numFlags = headCells.map(th => th.classList.contains('num'));
  const keepIdx = allHeaders
    .map((h, i) => (SKIP_HEADERS.has(h.toLowerCase()) ? -1 : i))
    .filter(i => i >= 0);

  const tbody = table.querySelector('tbody') || table;
  const rows = [];
  [...tbody.querySelectorAll('tr')].forEach(tr => {
    const cells = [...tr.children].filter(c => c.tagName === 'TD' || c.tagName === 'TH');
    if (!cells.length) return;
    // Baris pesan kosong / memuat ("Memuat...", "Belum ada data") -> colspan.
    if (cells.some(c => c.colSpan > 1)) return;
    const vals = cells.map(td => {
      let t = clean(td.innerText != null ? td.innerText : td.textContent);
      if (td.classList.contains('num')) t = numToCsv(t);
      return t;
    });
    rows.push(keepIdx.map(i => (vals[i] !== undefined ? vals[i] : '')));
  });

  return {
    title: findTitle(table),
    headers: keepIdx.map(i => allHeaders[i]),
    numFlags: keepIdx.map(i => numFlags[i]),
    rows
  };
}

function flash(msg, isError = false) {
  let el = document.getElementById('__txToast');
  if (!el) {
    el = document.createElement('div');
    el.id = '__txToast';
    el.style.cssText = 'position:fixed;bottom:20px;right:20px;z-index:99999;padding:10px 16px;' +
      'border-radius:8px;font-size:13px;font-family:inherit;box-shadow:0 4px 16px rgba(0,0,0,.2);' +
      'max-width:340px;color:#fff;opacity:0;transition:opacity .2s;';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.style.background = isError ? '#b91c1c' : '#065f46';
  el.style.opacity = '1';
  clearTimeout(el.__t);
  el.__t = setTimeout(() => { el.style.opacity = '0'; }, 2600);
}

function escHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function exportTableCsv(sel, opts = {}) {
  const m = tableMatrix(sel);
  if (!m) { flash('Tabel tidak ditemukan', true); return false; }
  if (!m.rows.length) { flash('Tidak ada baris untuk diekspor', true); return false; }
  const base = opts.name || slug(opts.title || m.title);
  const ts = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const rowsCsv = m.rows.map(r => r.map(tglKeCsv));
  downloadCSV(`${base}-${ts}.csv`, m.headers, rowsCsv);
  flash(`✓ Export ${m.rows.length} baris ke CSV`);
  return true;
}

export function printTableA4(sel, opts = {}) {
  const m = tableMatrix(sel);
  if (!m) { flash('Tabel tidak ditemukan', true); return false; }
  if (!m.rows.length) { flash('Tidak ada baris untuk dicetak', true); return false; }

  const title = escHtml(opts.title || m.title);
  const subtitle = opts.subtitle ? `<div class="sub">${escHtml(opts.subtitle)}</div>` : '';
  const portrait = (opts.orient || '') === 'portrait';
  const head = m.headers.map((h, i) =>
    `<th${m.numFlags[i] ? ' class="num"' : ''}>${escHtml(h)}</th>`).join('');
  const body = m.rows.map(r => '<tr>' + r.map((v, i) =>
    `<td${m.numFlags[i] ? ' class="r"' : ''}>${escHtml(v)}</td>`).join('') + '</tr>').join('');

  const html = `<!DOCTYPE html>
<html lang="id"><head><meta charset="UTF-8">
<title>${title}</title>
<style>
  @page { size: A4 ${portrait ? 'portrait' : 'landscape'}; margin: 10mm 8mm; }
  html, body { margin: 0; padding: 0; background: #f3f4f6; }
  * { box-sizing: border-box; }
  .sheet { width: ${portrait ? '210mm' : '297mm'}; min-height: ${portrait ? '297mm' : '210mm'}; margin: 12px auto; padding: 10mm 8mm;
    background: #fff; box-shadow: 0 1px 4px rgba(0,0,0,.15); font-family: Arial, Helvetica, sans-serif; font-size: 9px; color: #000; }
  h1 { font-size: 13px; margin: 0 0 3px; letter-spacing: .3px; }
  .sub { font-size: 9px; margin-bottom: 6px; }
  table { width: 100%; border-collapse: collapse; }
  th, td { border: 1px solid #000; padding: 2px 3px; vertical-align: top; font-size: 8.5px; word-break: break-word; }
  th { background: #eee; font-weight: 700; text-align: left; }
  td.r, th.num { text-align: right; white-space: nowrap; }
  thead { display: table-header-group; } tr { page-break-inside: avoid; }
  .foot { margin-top: 6px; font-size: 8px; display: flex; justify-content: space-between; }
  .actions { position: fixed; top: 8px; right: 8px; z-index: 10; }
  .actions button { padding: 6px 12px; font-size: 13px; cursor: pointer; }
  @media print { html, body { background: #fff; } .sheet { width: auto; min-height: 0; margin: 0; padding: 0; box-shadow: none; } .actions { display: none; } }
</style></head>
<body>
  <div class="actions"><button onclick="window.print()">🖨️ Cetak</button></div>
  <div class="sheet">
    <h1>${title}</h1>${subtitle}
    <table>
      <thead><tr>${head}</tr></thead>
      <tbody>${body}</tbody>
    </table>
    <div class="foot"><span>Total baris: ${m.rows.length}</span><span>Dicetak: ${escHtml(fmtTglWaktu(new Date()))}</span></div>
  </div>
</body></html>`;

  const w = window.open('', '_blank');
  if (!w) { flash('Popup diblokir browser. Izinkan popup untuk mencetak.', true); return false; }
  w.document.open();
  w.document.write(html);
  w.document.close();
  return true;
}

function findAttrBtn(e, attr) {
  const t = e.target;
  if (!t || typeof t.closest !== 'function') return null;
  return t.closest(`[${attr}]`);
}

// Delegasi klik: dipasang sekali per halaman.
function onClick(e) {
  const csvBtn = findAttrBtn(e, 'data-export-table');
  if (csvBtn) {
    e.preventDefault();
    exportTableCsv(csvBtn.getAttribute('data-export-table'), {
      title: csvBtn.getAttribute('data-export-title') || '',
      name: csvBtn.getAttribute('data-export-name') || ''
    });
    return;
  }
  const prnBtn = findAttrBtn(e, 'data-print-table');
  if (prnBtn) {
    e.preventDefault();
    printTableA4(prnBtn.getAttribute('data-print-table'), {
      title: prnBtn.getAttribute('data-export-title') || '',
      orient: prnBtn.getAttribute('data-export-orient') || ''
    });
  }
}

export function initTableExport() {
  if (document.__tableExportWired) return;
  document.__tableExportWired = true;
  document.addEventListener('click', onClick);
}

if (typeof document !== 'undefined') initTableExport();
