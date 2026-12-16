// js/searchable-select.js
// v11.161 - DROPDOWN BISA DICARI (filter otomatis saat mengetik)
// ============================================================
// Masalah: <select> berisi ratusan akun / pelanggan / item hanya bisa dicari
// lewat scroll atau huruf pertama (type-ahead bawaan browser).
//
// Solusi: setiap <select> biasa (bukan multiple) diberi panel cari melayang:
//   * klik dropdown   -> panel terbuka, kursor langsung di kotak cari
//   * mengetik        -> daftar tersaring makin sempit tiap huruf
//                        ("b" = hanya yang memuat b, "bu" = hanya yang
//                        memuat "bu", dst). Beberapa kata dipisah spasi
//                        harus muncul semuanya (mis. "bca 123").
//   * panah atas/bawah, Enter, Esc, Tab, atau klik item untuk memilih
//   * <select> aslinya TIDAK diganti/diubah: nilai, atribut required,
//     gaya CSS halaman, dan event 'change' tetap persis seperti dropdown
//     biasa, jadi semua kode halaman lain jalan tanpa perubahan.
//
// Dipasang sekali per halaman dari js/auth.js (dimuat semua halaman),
// pola sama dengan js/mobile-labels.js.
//
// Opt-out: tambahkan atribut `data-no-search` pada <select>.
// SEMUA <select> (2 pilihan sekalipun, mis. IDR/USD) memakai panel cari;
// hanya <select> yang isinya < 2 opsi (cuma placeholder) yang dibiarkan.
// ============================================================

const PANEL_ID = 'ssPanel';
const MAX_RENDER = 300;   // batas baris yang dibuat di DOM (select bisa ribuan opsi)
const MIN_OPTIONS = 2;    // < 2 opsi (hanya placeholder): pakai dropdown bawaan browser

let installed = false;
let panel = null;
let searchInput = null;
let listEl = null;
let infoEl = null;
let activeSelect = null;  // <select> yang panelnya sedang terbuka
let activeIndex = -1;     // baris yang disorot di dalam `rendered`
let rendered = [];        // opsi yang sedang tampil di panel (punya .el)
let touchStart = null;    // penanda sentuh (HP/tablet)
let posRaf = null;

// ============================================================
// FUNGSI MURNI (tanpa DOM - diekspor supaya bisa diuji di Node)
// ============================================================

/** Huruf kecil + buang aksen, supaya "SURYA" / "Surya" sama-sama cocok. */
export function normalizeText(s) {
  let t = String(s == null ? '' : s);
  if (typeof t.normalize === 'function') {
    t = t.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
  }
  return t.toLowerCase();
}

/** Pecah kata kunci menjadi kata-kata kecil (dipisah spasi). */
export function queryTokens(query) {
  return normalizeText(query).split(/\s+/).filter(Boolean);
}

/** Satu opsi cocok bila SEMUA kata kunci ada di label atau value-nya. */
export function optionMatches(opt, tokens) {
  if (!tokens || !tokens.length) return true;
  const hay = normalizeText(opt && opt.label) + '\n' + normalizeText(opt && opt.value);
  return tokens.every(t => hay.includes(t));
}

/** Saring daftar opsi tanpa mengubah urutan aslinya. */
export function filterOptions(options, query) {
  const tokens = queryTokens(query);
  const list = Array.isArray(options) ? options : [];
  if (!tokens.length) return list.slice();
  return list.filter(o => optionMatches(o, tokens));
}

/**
 * Potong teks menjadi bagian yang cocok / tidak cocok dengan kata kunci,
 * dipakai untuk menebalkan (mark) huruf yang cocok di panel.
 * @returns {Array<{text:string, hit:boolean}>}
 */
export function highlightParts(text, query) {
  const raw = String(text == null ? '' : text);
  const tokens = queryTokens(query);
  if (!tokens.length || !raw) return [{ text: raw, hit: false }];

  const esc = t => t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp('(' + tokens.map(esc).join('|') + ')', 'gi');
  const parts = [];
  let last = 0;
  let m;
  while ((m = re.exec(raw)) !== null) {
    if (m[0].length === 0) { re.lastIndex++; continue; }
    if (m.index > last) parts.push({ text: raw.slice(last, m.index), hit: false });
    parts.push({ text: m[0], hit: true });
    last = m.index + m[0].length;
  }
  if (last < raw.length) parts.push({ text: raw.slice(last), hit: false });
  return parts.length ? parts : [{ text: raw, hit: false }];
}

// ============================================================
// PANEL
// ============================================================

function ensurePanel() {
  if (panel) return;
  panel = document.createElement('div');
  panel.className = 'ss-panel';
  panel.id = PANEL_ID;
  panel.hidden = true;

  const searchWrap = document.createElement('div');
  searchWrap.className = 'ss-search';

  searchInput = document.createElement('input');
  searchInput.type = 'text';
  searchInput.className = 'ss-input';
  searchInput.setAttribute('autocomplete', 'off');
  searchInput.setAttribute('spellcheck', 'false');
  searchInput.setAttribute('aria-label', 'Cari pilihan');
  searchInput.placeholder = 'Ketik untuk mencari...';
  searchWrap.appendChild(searchInput);

  listEl = document.createElement('div');
  listEl.className = 'ss-list';
  listEl.setAttribute('role', 'listbox');

  infoEl = document.createElement('div');
  infoEl.className = 'ss-info';

  panel.appendChild(searchWrap);
  panel.appendChild(listEl);
  panel.appendChild(infoEl);
  document.body.appendChild(panel);

  searchInput.addEventListener('input', () => renderList(false));
  searchInput.addEventListener('keydown', onPanelKeydown);
  listEl.addEventListener('mousedown', onListMouseDown);
  listEl.addEventListener('mousemove', onListMouseMove);
}

/** Ambil daftar opsi langsung dari <select> (selalu segar, termasuk optgroup). */
function collectOptions(select) {
  const out = [];
  const opts = select.options || [];
  for (let i = 0; i < opts.length; i++) {
    const o = opts[i];
    const parent = o.parentNode || o.parentElement;
    const group = parent && parent.tagName === 'OPTGROUP' ? String(parent.label || '') : '';
    out.push({
      index: i,
      value: String(o.value == null ? '' : o.value),
      label: String(o.textContent == null ? '' : o.textContent).replace(/\s+/g, ' ').trim(),
      disabled: !!o.disabled,
      group: group.replace(/\s+/g, ' ').trim()
    });
  }
  return out;
}

function firstEnabledIndex(list) {
  for (let i = 0; i < list.length; i++) {
    if (!list[i].disabled) return i;
  }
  return -1;
}

function setActive(idx, scroll) {
  const prev = rendered[activeIndex];
  if (prev && prev.el) prev.el.classList.remove('active');
  activeIndex = -1;
  const cur = rendered[idx];
  if (!cur || !cur.el) return;
  activeIndex = idx;
  cur.el.classList.add('active');
  if (scroll && typeof cur.el.scrollIntoView === 'function') {
    try { cur.el.scrollIntoView({ block: 'nearest' }); }
    catch (err) { try { cur.el.scrollIntoView(false); } catch (e2) { /* abaikan */ } }
  }
}

function moveActive(delta) {
  if (!rendered.length) return;
  let i = activeIndex;
  for (let step = 0; step < rendered.length; step++) {
    i += delta;
    if (i < 0) i = rendered.length - 1;
    if (i >= rendered.length) i = 0;
    if (!rendered[i].disabled) { setActive(i, true); return; }
  }
}

/** Bangun ulang daftar sesuai isi kotak cari. `initial` = saat panel baru dibuka. */
function renderList(initial) {
  const select = activeSelect;
  if (!select || !listEl) return;

  const all = collectOptions(select);
  const query = searchInput.value || '';
  const hits = filterOptions(all, query);
  const shown = hits.slice(0, MAX_RENDER);

  listEl.textContent = '';
  rendered = [];
  activeIndex = -1;

  if (!shown.length) {
    const empty = document.createElement('div');
    empty.className = 'ss-empty';
    empty.textContent = all.length ? 'Tidak ada pilihan yang cocok.' : 'Belum ada pilihan.';
    listEl.appendChild(empty);
  } else {
    let lastGroup = null;
    for (const opt of shown) {
      if (opt.group && opt.group !== lastGroup) {
        const g = document.createElement('div');
        g.className = 'ss-group';
        g.textContent = opt.group;
        listEl.appendChild(g);
      }
      lastGroup = opt.group;

      const row = document.createElement('div');
      row.className = 'ss-item' + (opt.disabled ? ' is-disabled' : '');
      row.dataset.idx = String(rendered.length);
      row.setAttribute('role', 'option');

      for (const part of highlightParts(opt.label, query)) {
        const span = document.createElement(part.hit ? 'mark' : 'span');
        span.textContent = part.text;
        row.appendChild(span);
      }
      listEl.appendChild(row);
      rendered.push({ ...opt, el: row });
    }

    let start = -1;
    if (initial) {
      const cur = select.selectedIndex;
      start = rendered.findIndex(o => o.index === cur);
    }
    if (start < 0) start = firstEnabledIndex(rendered);
    if (start >= 0) setActive(start, true);
  }

  if (infoEl) {
    const total = all.length;
    if (hits.length > shown.length) {
      infoEl.textContent = `Menampilkan ${shown.length} dari ${hits.length} pilihan - ketik untuk mempersempit.`;
    } else if (queryTokens(query).length) {
      infoEl.textContent = `${hits.length} dari ${total} pilihan cocok.`;
    } else {
      infoEl.textContent = `${total} pilihan - ketik untuk mencari.`;
    }
  }
}

function positionPanel() {
  if (!panel || panel.hidden || !activeSelect) return;
  const r = typeof activeSelect.getBoundingClientRect === 'function'
    ? activeSelect.getBoundingClientRect()
    : { left: 0, top: 0, bottom: 0, width: 0, height: 0 };
  const vw = window.innerWidth || 1024;
  const vh = window.innerHeight || 768;

  // Select tersembunyi / sudah keluar layar -> tutup panel.
  if ((r.width === 0 && r.height === 0) || r.bottom < 0 || r.top > vh) {
    closePanel();
    return;
  }

  const width = Math.min(Math.max(r.width, 240), vw - 16);
  panel.style.width = width + 'px';
  panel.style.left = Math.max(8, Math.min(r.left, vw - width - 8)) + 'px';

  const spaceBelow = vh - r.bottom - 12;
  const spaceAbove = r.top - 12;
  if (listEl) {
    const chrome = 96; // kotak cari + baris info + border
    const room = Math.max(spaceBelow, spaceAbove) - chrome;
    listEl.style.maxHeight = Math.max(120, Math.min(300, room)) + 'px';
  }
  const h = panel.offsetHeight || 0;
  const placeAbove = spaceBelow < h + 4 && spaceAbove > spaceBelow;
  panel.style.top = (placeAbove ? Math.max(8, r.top - h - 2) : (r.bottom + 2)) + 'px';
}

function schedulePosition() {
  if (!panel || panel.hidden) return;
  if (typeof requestAnimationFrame !== 'function') { positionPanel(); return; }
  if (posRaf) return;
  posRaf = requestAnimationFrame(() => { posRaf = null; positionPanel(); });
}

function openPanel(select, initialQuery) {
  if (!select || select.disabled) return;
  ensurePanel();
  activeSelect = select;
  searchInput.value = initialQuery || '';
  panel.hidden = false;
  panel.style.visibility = 'hidden';
  renderList(true);
  positionPanel();
  panel.style.visibility = '';
  if (typeof searchInput.focus === 'function') searchInput.focus();
  try {
    const n = searchInput.value.length;
    searchInput.setSelectionRange(n, n);
  } catch (err) { /* input teks selalu mendukung; abaikan */ }
}

function closePanel() {
  if (panel) {
    if (listEl) listEl.textContent = '';
    panel.hidden = true;
  }
  activeSelect = null;
  activeIndex = -1;
  rendered = [];
}

/** Batal (Esc/Tab): tutup panel lalu kembalikan fokus ke <select>. */
function cancelPanel() {
  const sel = activeSelect;
  closePanel();
  if (sel && typeof sel.focus === 'function') sel.focus();
}

/** Pilih satu opsi: pindahkan selectedIndex, lalu beri tahu halaman. */
function choose(item) {
  const select = activeSelect;
  if (!select || !item || item.disabled) return;
  const opts = select.options || [];
  const target = opts[item.index];
  const changed = !!target && select.selectedIndex !== item.index;
  if (changed) select.selectedIndex = item.index;
  closePanel();
  if (typeof select.focus === 'function') select.focus();
  if (changed) {
    select.dispatchEvent(new Event('input', { bubbles: true }));
    select.dispatchEvent(new Event('change', { bubbles: true }));
  }
}

// ============================================================
// EVENT DI DALAM PANEL
// ============================================================

function onPanelKeydown(e) {
  const k = e.key;
  if (k === 'ArrowDown') { e.preventDefault(); moveActive(1); }
  else if (k === 'ArrowUp') { e.preventDefault(); moveActive(-1); }
  else if (k === 'Enter') {
    e.preventDefault();
    const it = rendered[activeIndex];
    if (it) choose(it);
  } else if (k === 'Escape' || k === 'Tab') {
    e.preventDefault();
    cancelPanel();
  }
}

function rowFromEvent(e) {
  const t = e && e.target;
  if (!t || typeof t.closest !== 'function') return null;
  return t.closest('.ss-item');
}

function onListMouseDown(e) {
  const row = rowFromEvent(e);
  if (!row) return;
  e.preventDefault(); // fokus tetap di kotak cari
  const it = rendered[Number(row.dataset.idx)];
  if (it) choose(it);
}

function onListMouseMove(e) {
  const row = rowFromEvent(e);
  if (!row) return;
  const idx = Number(row.dataset.idx);
  const it = rendered[idx];
  if (it && !it.disabled && idx !== activeIndex) setActive(idx, false);
}

// ============================================================
// EVENT DI HALAMAN
// ============================================================

function onDocMouseDown(e) {
  if (!panel || panel.hidden) return;
  const t = e.target;
  if (panel.contains(t)) return;
  if (t === activeSelect) return; // klik <select> sendiri -> diurus handler select
  closePanel();
}

function onDocFocusIn(e) {
  if (!panel || panel.hidden) return;
  const t = e.target;
  if (panel.contains(t)) return;
  if (t === activeSelect) return;
  closePanel();
}

function onWindowScroll(e) {
  if (!panel || panel.hidden) return;
  // Scroll di dalam daftar panel sendiri bukan alasan menutup/memindah panel.
  if (e && e.target && panel.contains(e.target)) return;
  schedulePosition();
}

function onMutations(mutations) {
  for (const m of mutations) {
    if (panel && panel.contains && panel.contains(m.target)) continue;
    for (const node of m.addedNodes || []) {
      if (!node || node.nodeType !== 1) continue;
      if (node.tagName === 'SELECT') attachSearchableSelect(node);
      else if (typeof node.querySelectorAll === 'function') {
        node.querySelectorAll('select').forEach(attachSearchableSelect);
      }
    }
  }
}

function optionCount(select) {
  return select && select.options ? select.options.length : 0;
}

/** Pasang perilaku "bisa dicari" pada satu <select>. Aman dipanggil berulang. */
export function attachSearchableSelect(select) {
  if (!select || select.dataset.ssBound === '1') return;
  if (select.multiple) return;
  if (select.hasAttribute && select.hasAttribute('data-no-search')) return;
  if (Number(select.getAttribute('size') || 0) > 1) return;

  select.dataset.ssBound = '1';

  // Klik mouse: cegah dropdown bawaan browser, lalu buka panel cari.
  select.addEventListener('mousedown', (e) => {
    if (e.button !== undefined && e.button !== 0) return;
    if (select.disabled) return;
    if (optionCount(select) < MIN_OPTIONS) return; // biarkan dropdown bawaan
    e.preventDefault();
    if (activeSelect === select && panel && !panel.hidden) closePanel();
    else openPanel(select, '');
  });

  // Mengetik saat <select> sedang fokus = langsung membuka panel + kata kunci.
  select.addEventListener('keydown', (e) => {
    if (select.disabled) return;
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (optionCount(select) < MIN_OPTIONS) return;
    const k = e.key;
    if (k === 'Tab' || k === 'Shift' || k === 'Escape' || k === 'CapsLock') return;
    if (k === 'ArrowDown' || k === 'ArrowUp' || k === 'Enter' || k === ' ' || k === 'Spacebar') {
      e.preventDefault();
      openPanel(select, '');
      return;
    }
    if (typeof k === 'string' && k.length === 1) {
      e.preventDefault();
      openPanel(select, k);
    }
  });

  // Sentuh (HP/tablet): jangan halangi scroll halaman; buka hanya bila tidak menggeser.
  select.addEventListener('touchstart', (e) => {
    const t = e.touches && e.touches[0];
    touchStart = t ? { x: t.clientX, y: t.clientY, moved: false } : null;
  }, { passive: true });

  select.addEventListener('touchmove', (e) => {
    const t = e.touches && e.touches[0];
    if (!touchStart || !t) return;
    if (Math.abs(t.clientX - touchStart.x) > 8 || Math.abs(t.clientY - touchStart.y) > 8) {
      touchStart.moved = true;
    }
  }, { passive: true });

  select.addEventListener('touchend', (e) => {
    const ts = touchStart;
    touchStart = null;
    if (!ts || ts.moved || select.disabled) return;
    if (optionCount(select) < MIN_OPTIONS) return;
    e.preventDefault(); // cegah picker bawaan HP
    openPanel(select, '');
  }, { passive: false });
}

/** Pasang sekali per halaman. Dipanggil dari js/auth.js (dimuat semua halaman). */
export function installSearchableSelects() {
  if (installed || typeof document === 'undefined' || typeof window === 'undefined') return;
  if (!document.body) {
    // Skrip modul biasanya jalan setelah HTML selesai; ini hanya jaring pengaman.
    if (typeof document.addEventListener === 'function') {
      document.addEventListener('DOMContentLoaded', () => installSearchableSelects(), { once: true });
    }
    return;
  }
  installed = true;

  ensurePanel();
  document.querySelectorAll('select').forEach(attachSearchableSelect);

  if (typeof MutationObserver === 'function') {
    const obs = new MutationObserver(onMutations);
    obs.observe(document.body, { childList: true, subtree: true });
  }

  document.addEventListener('mousedown', onDocMouseDown, true);
  document.addEventListener('focusin', onDocFocusIn, true);
  window.addEventListener('resize', schedulePosition);
  window.addEventListener('scroll', onWindowScroll, true);
}
