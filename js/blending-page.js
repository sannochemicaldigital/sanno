// js/blending-page.js
// Page logic tab Blending di inventory.html (SQL-v11.151).
// File ini hanya mengurus DOM/event; semua akses data lewat js/blending.js.
import {
  listBlendRecipes, getBlendRecipe, saveBlendRecipe, deleteBlendRecipe,
  previewBlend, executeBlend, listBlendBatches, getBlendBatch, cancelBlend
} from './blending.js?v=11.151.1';
import { listItems } from './items.js?v=11.80.1';
// v11.169 — format tanggal tampilan: dd-mm-yyyy / dd-mmm-yyyy (js/date-format.js)
import { fmtTgl, fmtTglWaktu } from './date-format.js?v=11.175';

const BUILD = 'v11.175';
console.log('[blending-page] build', BUILD);

let inited = false;
const state = {
  canManage: false,
  canExecute: false,
  canCancel: false,
  toast: () => {},
  onChanged: null,
  items: [],
  recipes: [],
  allRecipes: [],
  batches: [],
  editingRecipeId: null,
  recipeLines: [],
  manualLines: [],
  preview: null,
  previewPayload: null,
  detail: null,
  recipesSeq: 0,
  batchesSeq: 0
};

function $(id) { return document.getElementById(id); }
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[c]));
}
function fmt(n, max = 2) {
  return Number(n || 0).toLocaleString('id-ID', { maximumFractionDigits: max });
}
function fmtRp(n) {
  return 'Rp ' + Number(n || 0).toLocaleString('id-ID', { maximumFractionDigits: 2 });
}
function fmtQty(n, unit) {
  return fmt(n, 4) + (unit ? ' ' + unit : '');
}
// v11.169 — dd-mm-yyyy (contoh 18-12-2026), sebelumnya dd/mm/yyyy.
function fmtDate(v) {
  if (!v) return '—';
  return fmtTgl(v, esc(v));
}
// Tanggal + jam lokal -> 18-12-2026 14:05
function fmtDateTime(v) {
  if (!v) return '—';
  return fmtTglWaktu(v, esc(v));
}
function todayISO() {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}
function addDaysISO(days) {
  const d = new Date();
  d.setDate(d.getDate() + Number(days || 0));
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}
function parseNum(v) {
  if (v === null || v === undefined || String(v).trim() === '') return NaN;
  return Number(String(v).replace(',', '.'));
}
function statusBadge(status) {
  const map = {
    posted:    { bg: '#d1fae5', fg: '#065f46', label: 'Posted' },
    cancelled: { bg: '#fee2e2', fg: '#991b1b', label: 'Cancelled' }
  };
  const s = map[status] || { bg: '#e5e7eb', fg: '#374151', label: status || '—' };
  return `<span style="background:${s.bg};color:${s.fg};padding:2px 8px;border-radius:4px;font-weight:600;font-size:12px;">${esc(s.label)}</span>`;
}
function activeBadge(active) {
  return active
    ? '<span style="background:#d1fae5;color:#065f46;padding:2px 8px;border-radius:4px;font-weight:600;font-size:12px;">Aktif</span>'
    : '<span style="background:#e5e7eb;color:#374151;padding:2px 8px;border-radius:4px;font-weight:600;font-size:12px;">Nonaktif</span>';
}
function itemOptionsHtml(selectedId, fallback = null) {
  const active = state.items.filter(i => i.is_active !== false);
  const selId = Number(selectedId) || 0;
  const hasSelected = active.some(i => Number(i.id) === selId);
  let html = '<option value="">— pilih item —</option>';
  html += active.map(i => {
    const stock = Number(i.stock_qty || 0);
    const unit = i.unit || '';
    return `<option value="${i.id}"${Number(i.id) === selId ? ' selected' : ''}>` +
      `${esc(i.sku)} — ${esc(i.name)} (stok: ${fmt(stock, 2)} ${esc(unit)})</option>`;
  }).join('');
  if (selId && !hasSelected && fallback) {
    html += `<option value="${selId}" selected>${esc(fallback.sku || '')} — ${esc(fallback.name || '')} (nonaktif)</option>`;
  }
  return html;
}
function debounce(fn, ms = 300) {
  let t = null;
  return (...args) => {
    clearTimeout(t);
    t = setTimeout(() => fn(...args), ms);
  };
}

// ============================================================
// INIT
// ============================================================
export async function initBlendingTab(options = {}) {
  if (inited) return;
  inited = true;

  state.canManage = !!options.canManage;
  state.canExecute = !!options.canExecute;
  state.canCancel = !!options.canCancel;
  state.toast = typeof options.toast === 'function' ? options.toast : () => {};
  state.onChanged = typeof options.onChanged === 'function' ? options.onChanged : null;

  const dateEl = $('blendDate');
  if (dateEl) dateEl.value = todayISO();
  const histTo = $('blendHistTo');
  if (histTo) histTo.value = todayISO();
  const histFrom = $('blendHistFrom');
  if (histFrom) histFrom.value = addDaysISO(-90);

  applyPermissions();
  bindEvents();

  try {
    await loadItems();
  } catch (err) {
    console.error('blending loadItems:', err);
    showToast('Gagal memuat item: ' + err.message, true);
  }

  try {
    await loadRecipes();
  } catch (err) {
    const tb = $('tbody-blend-recipes');
    if (tb) tb.innerHTML = `<tr><td colspan="8" style="color:#b91c1c;">Gagal memuat resep: ${esc(err.message)}</td></tr>`;
  }

  try {
    await loadBatches();
  } catch (err) {
    const tb = $('tbody-blend-batches');
    if (tb) tb.innerHTML = `<tr><td colspan="10" style="color:#b91c1c;">Gagal memuat riwayat: ${esc(err.message)}</td></tr>`;
  }

  state.manualLines = [{ item_id: '', qty: '', note: '' }];
  renderManualLines();
  onRecipeSelectChange();
}

function applyPermissions() {
  const newBtn = $('blendNewRecipeBtn');
  if (newBtn) newBtn.style.display = state.canManage ? '' : 'none';
  const formCard = $('blendRecipeFormCard');
  if (formCard && !state.canManage) formCard.style.display = 'none';
  const ex = $('blendExecuteBtn');
  if (ex) {
    ex.style.display = 'none';
    ex.disabled = true;
  }
}

function showToast(msg, isError = false) {
  try { state.toast(msg, isError); } catch { /* abaikan */ }
}

function bindEvents() {
  $('blendRecipeRefreshBtn')?.addEventListener('click', async () => {
    try { await loadRecipes(); } catch (err) { showToast(err.message, true); }
  });
  $('blendRecipeSearch')?.addEventListener('input', debounce(async () => {
    try { await loadRecipes(); } catch (err) { showToast(err.message, true); }
  }, 300));
  $('blendShowInactive')?.addEventListener('change', async () => {
    try { await loadRecipes(); } catch (err) { showToast(err.message, true); }
  });

  $('blendNewRecipeBtn')?.addEventListener('click', () => openRecipeForm(null));
  $('blendCancelRecipeBtn')?.addEventListener('click', closeRecipeForm);
  $('blendResetRecipeBtn')?.addEventListener('click', () => {
    if (!confirm('Reset isi form resep? Perubahan yang belum disimpan akan hilang.')) return;
    openRecipeForm(state.editingRecipeId);
  });
  $('form-blend-recipe')?.addEventListener('submit', saveRecipe);
  $('blendAddRecipeLineBtn')?.addEventListener('click', () => {
    state.recipeLines.push({ item_id: '', qty: '', note: '' });
    renderRecipeLines();
  });

  const recipeTbody = $('tbody-blend-recipe-lines');
  if (recipeTbody) {
    recipeTbody.addEventListener('input', onRecipeLineEdit);
    recipeTbody.addEventListener('change', onRecipeLineEdit);
    recipeTbody.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-remove-recipe]');
      if (!btn) return;
      const idx = Number(btn.dataset.removeRecipe);
      if (!Number.isInteger(idx)) return;
      state.recipeLines.splice(idx, 1);
      if (!state.recipeLines.length) state.recipeLines.push({ item_id: '', qty: '', note: '' });
      renderRecipeLines();
    });
  }


  const recipeTbodyEl = $('tbody-blend-recipes');
  if (recipeTbodyEl) {
    recipeTbodyEl.addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const id = Number(btn.dataset.id);
      const act = btn.dataset.act;
      if (!Number.isFinite(id) || id <= 0) return;
      if (act === 'use') selectRecipeForProcess(id);
      else if (act === 'edit') openRecipeForm(id);
      else if (act === 'disable') await disableRecipe(id);
      else if (act === 'delete') await removeRecipe(id);
    });
  }

  $('blendRecipeSelect')?.addEventListener('change', onRecipeSelectChange);
  $('blendPreviewBtn')?.addEventListener('click', previewCurrent);
  $('blendExecuteBtn')?.addEventListener('click', executeCurrent);

  const processForm = $('form-blend-process');
  if (processForm) {
    processForm.addEventListener('input', clearPreview);
    processForm.addEventListener('change', clearPreview);
  }

  $('blendAddManualLineBtn')?.addEventListener('click', () => {
    state.manualLines.push({ item_id: '', qty: '', note: '' });
    renderManualLines();
  });
  const manualTbody = $('tbody-blend-manual-lines');
  if (manualTbody) {
    manualTbody.addEventListener('input', onManualLineEdit);
    manualTbody.addEventListener('change', onManualLineEdit);
    manualTbody.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-remove-manual]');
      if (!btn) return;
      const idx = Number(btn.dataset.removeManual);
      if (!Number.isInteger(idx)) return;
      state.manualLines.splice(idx, 1);
      if (!state.manualLines.length) state.manualLines.push({ item_id: '', qty: '', note: '' });
      renderManualLines();
      clearPreview();
    });
  }

  $('blendHistRefreshBtn')?.addEventListener('click', async () => {
    try { await loadBatches(); } catch (err) { showToast(err.message, true); }
  });
  $('blendHistStatus')?.addEventListener('change', async () => {
    try { await loadBatches(); } catch (err) { showToast(err.message, true); }
  });
  $('blendHistFrom')?.addEventListener('change', async () => {
    try { await loadBatches(); } catch (err) { showToast(err.message, true); }
  });
  $('blendHistTo')?.addEventListener('change', async () => {
    try { await loadBatches(); } catch (err) { showToast(err.message, true); }
  });
  $('blendHistSearch')?.addEventListener('input', debounce(async () => {
    try { await loadBatches(); } catch (err) { showToast(err.message, true); }
  }, 300));

  const batchTbody = $('tbody-blend-batches');
  if (batchTbody) {
    batchTbody.addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-batch-act]');
      if (!btn) return;
      const id = Number(btn.dataset.id);
      if (!Number.isFinite(id) || id <= 0) return;
      if (btn.dataset.batchAct === 'detail') await openBatchDetail(id);
    });
  }

  const modal = $('blendDetailModal');
  $('blendDetailCloseBtn')?.addEventListener('click', closeBatchDetail);
  if (modal) {
    modal.addEventListener('click', (e) => { if (e.target === modal) closeBatchDetail(); });
  }
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && modal && modal.style.display === 'flex') closeBatchDetail();
  });
}


// ============================================================
// DATA: ITEM & RESEP
// ============================================================
async function loadItems() {
  state.items = (await listItems()) || [];
  const recipeOut = $('blendRecipeOutputItem');
  if (recipeOut) recipeOut.innerHTML = itemOptionsHtml(recipeOut.value);
  const manualOut = $('blendOutputItem');
  if (manualOut) manualOut.innerHTML = itemOptionsHtml(manualOut.value);
}

async function loadRecipes() {
  // Ambil semua resep sekali, lalu filter lokal untuk tabel. Dropdown proses
  // tetap memuat SEMUA resep aktif walau kotak pencarian sedang difilter.
  const seq = ++state.recipesSeq;
  const all = await listBlendRecipes({ search: null, onlyActive: false });
  if (seq !== state.recipesSeq) return;   // respons lama (debounce), abaikan
  state.allRecipes = all;
  const q = String($('blendRecipeSearch')?.value || '').trim().toLowerCase();
  const onlyActive = !$('blendShowInactive')?.checked;
  state.recipes = all.filter(r => {
    if (onlyActive && !r.is_active) return false;
    if (!q) return true;
    return [r.code, r.name, r.output_sku, r.output_name]
      .some(v => String(v || '').toLowerCase().includes(q));
  });
  renderRecipes();
  fillRecipeSelect();
}

function fillRecipeSelect() {
  const sel = $('blendRecipeSelect');
  if (!sel) return;
  const prev = sel.value;
  const active = (state.allRecipes || []).filter(r => r.is_active);
  sel.innerHTML = '<option value="">— tanpa resep (bahan manual) —</option>' +
    active.map(r => `<option value="${r.id}">${esc(r.code)} — ${esc(r.name)}</option>`).join('');
  sel.value = active.some(r => String(r.id) === String(prev)) ? prev : '';
  onRecipeSelectChange();
}

function renderRecipes() {
  const tbody = $('tbody-blend-recipes');
  if (!tbody) return;
  const rows = state.recipes || [];
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="8" style="text-align:center;color:#9ca3af;">Belum ada resep blending.</td></tr>';
    const info = $('blendRecipeInfo');
    if (info) info.textContent = '0 resep';
    return;
  }

  tbody.innerHTML = rows.map(r => {
    const actions = [];
    if (r.is_active) {
      actions.push(`<button type="button" class="btn btn-secondary btn-xs" data-act="use" data-id="${r.id}" title="Pakai resep ini di form Proses Blending">Pakai</button>`);
    }
    if (state.canManage) {
      actions.push(`<button type="button" class="btn btn-secondary btn-xs" data-act="edit" data-id="${r.id}">Edit</button>`);
      if (r.is_active) {
        actions.push(`<button type="button" class="btn btn-danger btn-xs" data-act="disable" data-id="${r.id}">Nonaktifkan</button>`);
      } else {
        actions.push(`<button type="button" class="btn btn-danger btn-xs" data-act="delete" data-id="${r.id}" title="Hapus permanen bila belum pernah dipakai batch">Hapus</button>`);
      }
    }
    return `<tr>
      <td data-label="Kode"><b>${esc(r.code)}</b></td>
      <td data-label="Nama Resep">${esc(r.name)}${r.note ? `<div style="font-size:11px;color:#6b7280;">${esc(r.note)}</div>` : ''}</td>
      <td data-label="Item Hasil">${esc(r.output_sku)} — ${esc(r.output_name)}
        <div style="font-size:11px;color:#6b7280;">stok ${fmt(r.output_stock_qty, 2)} ${esc(r.output_unit || '')}</div></td>
      <td data-label="Qty Hasil" class="num">${fmtQty(r.output_qty, r.output_unit)}</td>
      <td data-label="Bahan" class="num">${fmt(r.lines_count, 0)}</td>
      <td data-label="Estimasi HPP" class="num">${fmtRp(r.estimated_cost)}</td>
      <td data-label="Status">${activeBadge(r.is_active)}</td>
      <td data-label="Aksi" style="white-space:nowrap;">${actions.join(' ') || '—'}</td>
    </tr>`;
  }).join('');

  const info = $('blendRecipeInfo');
  if (info) {
    const activeCount = rows.filter(r => r.is_active).length;
    info.textContent = `${rows.length} resep ditampilkan · ${activeCount} aktif`;
  }
}


// ============================================================
// FORM RESEP
// ============================================================
async function openRecipeForm(id) {
  if (!state.canManage) { showToast('Anda tidak punya izin mengelola resep blending.', true); return; }
  const card = $('blendRecipeFormCard');
  const form = $('form-blend-recipe');
  const info = $('blendRecipeFormInfo');
  if (!card || !form) return;
  if (info) { info.textContent = ''; info.style.color = ''; }

  if (!id) {
    state.editingRecipeId = null;
    form.reset();
    $('blendRecipeFormTitle').textContent = 'Resep Baru';
    $('blendRecipeActive').checked = true;
    $('blendRecipeOutputItem').innerHTML = itemOptionsHtml('');
    state.recipeLines = [{ item_id: '', qty: '', note: '' }];
    renderRecipeLines();
    card.style.display = '';
    card.scrollIntoView({ behavior: 'smooth', block: 'start' });
    $('blendRecipeName')?.focus();
    return;
  }

  try {
    const r = await getBlendRecipe(id);
    state.editingRecipeId = Number(r.id);
    form.reset();
    $('blendRecipeFormTitle').textContent = `Edit Resep ${r.code || ''}`;
    $('blendRecipeName').value = r.name || '';
    $('blendRecipeActive').checked = r.is_active !== false;
    $('blendRecipeNote').value = r.note || '';
    $('blendRecipeOutputQty').value = r.output_qty ?? '';
    const rOut = r.output || {};
    $('blendRecipeOutputItem').innerHTML = itemOptionsHtml(r.output_item_id, {
      sku: rOut.sku, name: rOut.name
    });
    state.recipeLines = (r.lines || []).map(l => ({
      item_id: l.item_id || '',
      qty: l.qty ?? '',
      note: l.note || '',
      sku: l.sku || '',
      name: l.name || ''
    }));
    if (!state.recipeLines.length) state.recipeLines.push({ item_id: '', qty: '', note: '' });
    renderRecipeLines();
    card.style.display = '';
    card.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (err) {
    showToast(err.message, true);
  }
}

function closeRecipeForm() {
  const card = $('blendRecipeFormCard');
  if (card) card.style.display = 'none';
  state.editingRecipeId = null;
  state.recipeLines = [];
  const form = $('form-blend-recipe');
  if (form) form.reset();
  const info = $('blendRecipeFormInfo');
  if (info) { info.textContent = ''; info.style.color = ''; }
}

function renderRecipeLines() {
  const tbody = $('tbody-blend-recipe-lines');
  if (!tbody) return;
  tbody.innerHTML = state.recipeLines.map((l, idx) => {
    return `<tr>
      <td data-label="Bahan">
        <select data-recipe-line="${idx}" data-field="item_id" class="input" style="width:100%;min-width:220px;">
          ${itemOptionsHtml(l.item_id, { sku: l.sku, name: l.name })}
        </select>
      </td>
      <td data-label="Qty" style="width:120px;">
        <input type="number" step="0.0001" min="0" data-recipe-line="${idx}" data-field="qty"
          class="input" value="${esc(l.qty)}" placeholder="0" style="width:100%;">
      </td>
      <td data-label="Catatan">
        <input type="text" data-recipe-line="${idx}" data-field="note" class="input"
          value="${esc(l.note || '')}" placeholder="opsional" style="width:100%;">
      </td>
      <td style="width:48px;text-align:center;">
        <button type="button" class="btn btn-danger btn-xs" data-remove-recipe="${idx}" title="Hapus baris">×</button>
      </td>
    </tr>`;
  }).join('');
}

function onRecipeLineEdit(e) {
  const el = e.target.closest('[data-recipe-line]');
  if (!el) return;
  const idx = Number(el.dataset.recipeLine);
  const field = el.dataset.field;
  if (!Number.isInteger(idx) || !state.recipeLines[idx] || !field) return;
  state.recipeLines[idx][field] = el.value;
  clearRecipeFormInfo();
}


function clearRecipeFormInfo() {
  const info = $('blendRecipeFormInfo');
  if (info) { info.textContent = ''; info.style.color = ''; }
}

function readRecipePayload() {
  const name = String($('blendRecipeName')?.value || '').trim();
  if (!name) throw new Error('Nama resep wajib diisi.');
  const outputItemId = Number($('blendRecipeOutputItem')?.value);
  if (!Number.isFinite(outputItemId) || outputItemId <= 0) throw new Error('Item hasil wajib dipilih.');
  const outputQty = parseNum($('blendRecipeOutputQty')?.value);
  if (!Number.isFinite(outputQty) || outputQty <= 0) throw new Error('Qty hasil resep harus lebih besar dari 0.');

  const lines = [];
  const seen = new Set();
  (state.recipeLines || []).forEach((l, i) => {
    const itemId = Number(l.item_id);
    const qty = parseNum(l.qty);
    const note = String(l.note || '').trim();
    const blank = !l.item_id && !String(l.qty || '').trim() && !note;
    if (blank) return;
    if (!Number.isFinite(itemId) || itemId <= 0) {
      throw new Error(`Baris bahan ${i + 1}: item belum dipilih.`);
    }
    if (!Number.isFinite(qty) || qty <= 0) {
      throw new Error(`Baris bahan ${i + 1}: qty harus lebih besar dari 0.`);
    }
    if (itemId === outputItemId) {
      throw new Error(`Baris bahan ${i + 1}: item hasil tidak boleh menjadi bahan.`);
    }
    if (seen.has(itemId)) {
      throw new Error(`Baris bahan ${i + 1}: item yang sama muncul lebih dari sekali.`);
    }
    seen.add(itemId);
    lines.push({ item_id: itemId, qty, note });
  });
  if (!lines.length) throw new Error('Resep harus punya minimal satu bahan.');

  return {
    id: state.editingRecipeId || null,
    name,
    output_item_id: outputItemId,
    output_qty: outputQty,
    note: String($('blendRecipeNote')?.value || '').trim() || null,
    is_active: !!$('blendRecipeActive')?.checked,
    lines
  };
}

async function saveRecipe(e) {
  if (e) e.preventDefault();
  if (!state.canManage) { showToast('Anda tidak punya izin mengelola resep blending.', true); return; }
  clearRecipeFormInfo();
  let payload;
  try {
    payload = readRecipePayload();
  } catch (err) {
    const info = $('blendRecipeFormInfo');
    if (info) { info.textContent = err.message; info.style.color = '#b91c1c'; }
    return;
  }

  const btn = $('blendSaveRecipeBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Menyimpan...'; }
  try {
    const res = await saveBlendRecipe(payload);
    showToast(`Resep ${res?.code || ''} berhasil disimpan.`);
    closeRecipeForm();
    await loadRecipes();
  } catch (err) {
    const info = $('blendRecipeFormInfo');
    if (info) { info.textContent = err.message; info.style.color = '#b91c1c'; }
    showToast(err.message, true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Simpan Resep'; }
  }
}

async function disableRecipe(id) {
  if (!state.canManage) return;
  const r = (state.allRecipes || []).find(x => Number(x.id) === Number(id));
  if (!confirm(`Nonaktifkan resep ${r ? r.code + ' — ' + r.name : id}? Resep nonaktif tidak bisa dipakai untuk produksi baru.`)) return;
  try {
    await deleteBlendRecipe(id, 'nonaktif');
    showToast('Resep dinonaktifkan.');
    await loadRecipes();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function removeRecipe(id) {
  if (!state.canManage) return;
  const r = (state.allRecipes || []).find(x => Number(x.id) === Number(id));
  if (!confirm(`Hapus permanen resep ${r ? r.code + ' — ' + r.name : id}? Tindakan ini tidak bisa dibatalkan.`)) return;
  try {
    await deleteBlendRecipe(id, 'hapus');
    showToast('Resep dihapus.');
    if (state.editingRecipeId === Number(id)) closeRecipeForm();
    await loadRecipes();
  } catch (err) {
    showToast(err.message, true);
  }
}


// ============================================================
// FORM PROSES BLENDING
// ============================================================
function onRecipeSelectChange() {
  const sel = $('blendRecipeSelect');
  const id = Number(sel?.value);
  const r = (state.allRecipes || []).find(x => Number(x.id) === id);
  const info = $('blendRecipeOutputInfo');
  const manualOut = $('blendManualOutputWrap');
  const manualLines = $('blendManualLinesWrap');

  if (r) {
    if (info) {
      info.innerHTML = `Item hasil: <b>${esc(r.output_sku)} — ${esc(r.output_name)}</b>` +
        ` · qty basis ${fmtQty(r.output_qty, r.output_unit)} · ${fmt(r.lines_count, 0)} bahan` +
        (r.is_active ? '' : ' <span style="color:#b91c1c;">(nonaktif)</span>');
    }
    const qty = $('blendOutputQty');
    if (qty) qty.value = r.output_qty ?? '';
    if (manualOut) manualOut.style.display = 'none';
    if (manualLines) manualLines.style.display = 'none';
  } else {
    if (info) info.textContent = 'Tanpa resep: pilih item hasil dan isi bahan secara manual.';
    if (manualOut) manualOut.style.display = '';
    if (manualLines) manualLines.style.display = '';
  }
  clearPreview();
}

function selectRecipeForProcess(id) {
  const r = (state.allRecipes || []).find(x => Number(x.id) === Number(id));
  if (!r) { showToast('Resep tidak ditemukan.', true); return; }
  if (!r.is_active) { showToast('Resep nonaktif. Aktifkan dulu lewat Edit.', true); return; }
  const sel = $('blendRecipeSelect');
  if (!sel) return;
  sel.value = String(r.id);
  onRecipeSelectChange();
  $('blendProcessCard')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderManualLines() {
  const tbody = $('tbody-blend-manual-lines');
  if (!tbody) return;
  tbody.innerHTML = (state.manualLines || []).map((l, idx) => {
    return `<tr>
      <td data-label="Bahan">
        <select data-manual-line="${idx}" data-field="item_id" class="input" style="width:100%;min-width:220px;">
          ${itemOptionsHtml(l.item_id, { sku: l.sku, name: l.name })}
        </select>
      </td>
      <td data-label="Qty" style="width:120px;">
        <input type="number" step="0.0001" min="0" data-manual-line="${idx}" data-field="qty"
          class="input" value="${esc(l.qty)}" placeholder="0" style="width:100%;">
      </td>
      <td data-label="Catatan">
        <input type="text" data-manual-line="${idx}" data-field="note" class="input"
          value="${esc(l.note || '')}" placeholder="opsional" style="width:100%;">
      </td>
      <td style="width:48px;text-align:center;">
        <button type="button" class="btn btn-danger btn-xs" data-remove-manual="${idx}" title="Hapus baris">×</button>
      </td>
    </tr>`;
  }).join('');
}

function onManualLineEdit(e) {
  const el = e.target.closest('[data-manual-line]');
  if (!el) return;
  const idx = Number(el.dataset.manualLine);
  const field = el.dataset.field;
  if (!Number.isInteger(idx) || !state.manualLines[idx] || !field) return;
  state.manualLines[idx][field] = el.value;
  clearPreview();
}

function currentProcessPayload() {
  const blendDate = String($('blendDate')?.value || '');
  if (!blendDate) throw new Error('Tanggal produksi wajib diisi.');
  const outputQty = parseNum($('blendOutputQty')?.value);
  if (!Number.isFinite(outputQty) || outputQty <= 0) throw new Error('Qty hasil harus lebih besar dari 0.');

  const recipeId = Number($('blendRecipeSelect')?.value) || null;
  if (recipeId) {
    return {
      blend_date: blendDate,
      recipe_id: recipeId,
      output_qty: outputQty,
      note: String($('blendNote')?.value || '').trim() || null
    };
  }

  const outputItemId = Number($('blendOutputItem')?.value);
  if (!Number.isFinite(outputItemId) || outputItemId <= 0) throw new Error('Item hasil wajib dipilih untuk produksi tanpa resep.');

  const lines = [];
  const seen = new Set();
  (state.manualLines || []).forEach((l, i) => {
    const itemId = Number(l.item_id);
    const qty = parseNum(l.qty);
    const note = String(l.note || '').trim();
    const blank = !l.item_id && !String(l.qty || '').trim() && !note;
    if (blank) return;
    if (!Number.isFinite(itemId) || itemId <= 0) throw new Error(`Bahan manual ${i + 1}: item belum dipilih.`);
    if (!Number.isFinite(qty) || qty <= 0) throw new Error(`Bahan manual ${i + 1}: qty harus lebih besar dari 0.`);
    if (itemId === outputItemId) throw new Error(`Bahan manual ${i + 1}: item hasil tidak boleh menjadi bahan.`);
    if (seen.has(itemId)) throw new Error(`Bahan manual ${i + 1}: item yang sama muncul lebih dari sekali.`);
    seen.add(itemId);
    lines.push({ item_id: itemId, qty, note });
  });
  if (!lines.length) throw new Error('Bahan manual belum diisi.');

  return {
    blend_date: blendDate,
    output_item_id: outputItemId,
    output_qty: outputQty,
    note: String($('blendNote')?.value || '').trim() || null,
    lines
  };
}

function clearPreview() {
  state.preview = null;
  state.previewPayload = null;
  const area = $('blendPreviewArea');
  if (area) area.innerHTML = '';
  const ex = $('blendExecuteBtn');
  if (ex) {
    ex.disabled = true;
    ex.style.display = 'none';
  }
}


function errorBox(lines) {
  const items = (Array.isArray(lines) ? lines : [lines]).filter(Boolean);
  return `<div style="border:1px solid #fecaca;background:#fef2f2;color:#991b1b;padding:12px 14px;border-radius:6px;">` +
    `<b>Pratinjau gagal.</b><ul style="margin:6px 0 0 18px;">` +
    items.map(x => `<li>${esc(x)}</li>`).join('') +
    `</ul></div>`;
}

function successBox(res, warnings) {
  const warns = (Array.isArray(warnings) ? warnings : []).filter(Boolean);
  return `<div style="border:1px solid #a7f3d0;background:#ecfdf5;color:#065f46;padding:12px 14px;border-radius:6px;">` +
    `<b>Blending ${esc(res.blend_no)} berhasil dieksekusi.</b><div style="margin-top:4px;font-size:13px;">` +
    `Jurnal: <b>${esc(res.journal_no)}</b> · Total HPP bahan: <b>${fmtRp(res.total_component_cost)}</b>` +
    ` · HPP/unit hasil: <b>${fmtRp(res.output_unit_cost)}</b></div>` +
    (warns.length ? `<div style="margin-top:8px;color:#92400e;font-size:12px;"><b>Catatan:</b><ul style="margin:4px 0 0 18px;">` +
      warns.map(w => `<li>${esc(w)}</li>`).join('') + `</ul></div>` : '') +
    `</div>`;
}

async function previewCurrent() {
  const area = $('blendPreviewArea');
  const btn = $('blendPreviewBtn');
  let payload;
  try {
    payload = currentProcessPayload();
  } catch (err) {
    if (area) area.innerHTML = errorBox([err.message]);
    clearPreviewButtonOnly();
    return;
  }

  if (area) area.innerHTML = '<div style="color:#374151;padding:10px 0;">Menghitung pratinjau...</div>';
  if (btn) { btn.disabled = true; btn.textContent = 'Menghitung...'; }
  try {
    const res = await previewBlend(payload);
    if (!res || res.ok === false) {
      if (area) area.innerHTML = errorBox(res?.errors || ['Pratinjau gagal.']);
      clearPreviewButtonOnly();
      return;
    }
    state.preview = res;
    state.previewPayload = payload;
    renderPreview(res);
  } catch (err) {
    if (area) area.innerHTML = errorBox([err.message]);
    clearPreviewButtonOnly();
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Hitung Pratinjau'; }
  }
}

function clearPreviewButtonOnly() {
  state.preview = null;
  state.previewPayload = null;
  const ex = $('blendExecuteBtn');
  if (ex) { ex.disabled = true; ex.style.display = 'none'; }
}


function renderPreview(res) {
  const area = $('blendPreviewArea');
  if (!area) return;
  const comps = Array.isArray(res.components) ? res.components : [];
  const out = res.output || {};
  const total = Number(res.total_component_cost || 0);
  const warnings = Array.isArray(res.warnings) ? res.warnings : [];
  const shortage = comps.some(c => c.enough === false);
  const recipeInactive = !!(res.recipe && res.recipe.is_active === false);
  const canRun = state.canExecute && !res.period_locked && total > 0 && comps.length > 0 && !shortage && !recipeInactive;

  const rows = comps.map(c => {
    const qty = Number(c.qty || 0);
    const stock = Number(c.stock_qty || 0);
    const avail = Number(c.available || 0);
    const enough = c.enough !== false;
    const lowAvail = avail < qty;
    return `<tr>
      <td data-label="SKU"><b>${esc(c.sku)}</b></td>
      <td data-label="Nama">${esc(c.name)}${c.note ? `<div style="font-size:11px;color:#6b7280;">${esc(c.note)}</div>` : ''}</td>
      <td data-label="Butuh" class="num">${fmtQty(qty, c.unit)}</td>
      <td data-label="Stok" class="num" style="${enough ? '' : 'color:#b91c1c;font-weight:600;'}">${fmtQty(stock, c.unit)}</td>
      <td data-label="Tersedia" class="num" style="${lowAvail ? 'color:#b45309;' : ''}">${fmtQty(avail, c.unit)}</td>
      <td data-label="HPP/Unit" class="num" style="${Number(c.unit_cost || 0) <= 0 ? 'color:#b45309;' : ''}">${fmtRp(c.unit_cost)}</td>
      <td data-label="Total" class="num">${fmtRp(c.total_cost)}</td>
      <td data-label="Status">${enough
        ? '<span style="color:#065f46;font-weight:600;">Cukup</span>'
        : '<span style="color:#b91c1c;font-weight:600;">Kurang</span>'}</td>
    </tr>`;
  }).join('');

  const reasons = [];
  if (!state.canExecute) reasons.push('Butuh izin inventory.blend.execute untuk eksekusi.');
  if (res.period_locked) reasons.push('Periode tanggal produksi terkunci.');
  if (total <= 0) reasons.push('Total HPP bahan masih 0.');
  if (shortage) reasons.push('Ada bahan yang stoknya kurang.');
  if (recipeInactive) reasons.push('Resep sudah nonaktif.');
  if (!comps.length) reasons.push('Tidak ada bahan.');

  const recipeLine = res.recipe
    ? `<div>Resep: <b>${esc(res.recipe.code)} — ${esc(res.recipe.name)}</b>` +
      ` · basis ${fmtQty(res.recipe.output_qty)} → produksi ${fmtQty(out.qty, out.unit)}` +
      (Number(res.recipe.output_qty) > 0
        ? ` (faktor ${fmt(Number(out.qty || 0) / Number(res.recipe.output_qty), 4)}×)`
        : '') + `</div>`
    : `<div><b>Tanpa resep</b> — bahan diisi manual.</div>`;

  area.innerHTML = `
    <div style="border:1px solid #d1d5db;border-radius:6px;padding:12px 14px;background:#f9fafb;">
      <div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap;align-items:flex-start;">
        <div style="font-size:13px;color:#111827;">
          <div><b>Pratinjau produksi</b> · ${fmtDate(res.blend_date)}</div>
          ${recipeLine}
          <div>Item hasil: <b>${esc(out.sku)} — ${esc(out.name)}</b> · qty ${fmtQty(out.qty, out.unit)}</div>
        </div>
        <div style="text-align:right;font-size:13px;">
          <div>Total HPP bahan: <b>${fmtRp(total)}</b></div>
          <div>HPP per unit hasil: <b>${fmtRp(out.hpp_unit)}</b></div>
        </div>
      </div>

      <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(160px,1fr));gap:8px;margin-top:12px;font-size:12px;color:#374151;">
        <div>Stok hasil sebelum: <b>${fmtQty(out.stock_before, out.unit)}</b></div>
        <div>HPP rata-rata sebelum: <b>${fmtRp(out.avg_cost_before)}</b></div>
        <div>Stok hasil sesudah: <b>${fmtQty(out.stock_after, out.unit)}</b></div>
        <div>HPP rata-rata sesudah: <b>${fmtRp(out.avg_cost_after)}</b></div>
      </div>

      ${warnings.length ? `<div style="margin-top:12px;border:1px solid #fcd34d;background:#fffbeb;color:#92400e;padding:8px 10px;border-radius:4px;font-size:12px;">` +
        `<b>Peringatan:</b><ul style="margin:4px 0 0 18px;">` +
        warnings.map(w => `<li>${esc(w)}</li>`).join('') + `</ul></div>` : ''}

      <div class="table-wrap" style="margin-top:12px;">
        <table>
          <thead><tr>
            <th>SKU</th><th>Nama Bahan</th><th class="num">Butuh</th><th class="num">Stok</th>
            <th class="num">Tersedia</th><th class="num">HPP/Unit</th><th class="num">Total</th><th>Status</th>
          </tr></thead>
          <tbody>${rows || '<tr><td colspan="8" style="text-align:center;color:#9ca3af;">Tidak ada bahan.</td></tr>'}</tbody>
          <tfoot><tr>
            <th colspan="6" style="text-align:right;">Total HPP bahan</th>
            <th class="num">${fmtRp(total)}</th><th></th>
          </tr></tfoot>
        </table>
      </div>

      ${!canRun && state.canExecute ? `<div style="margin-top:8px;font-size:12px;color:#b91c1c;">Eksekusi dinonaktifkan: ${esc(reasons.join(' '))}</div>` : ''}
      ${!state.canExecute ? `<div style="margin-top:8px;font-size:12px;color:#6b7280;">Anda hanya dapat melihat pratinjau (tanpa izin eksekusi).</div>` : ''}
    </div>`;

  const ex = $('blendExecuteBtn');
  if (ex) {
    ex.style.display = state.canExecute ? 'inline-block' : 'none';
    ex.disabled = !canRun;
    ex.textContent = 'Eksekusi Blending';
  }
}


async function executeCurrent() {
  const payload = state.previewPayload;
  const prev = state.preview;
  if (!payload || !prev) { showToast('Hitung pratinjau dulu sebelum eksekusi.', true); return; }
  if (!state.canExecute) { showToast('Anda tidak punya izin eksekusi blending.', true); return; }

  const comps = Array.isArray(prev.components) ? prev.components : [];
  const total = Number(prev.total_component_cost || 0);
  if (prev.period_locked) { showToast('Periode tanggal produksi terkunci.', true); return; }
  if (prev.recipe && prev.recipe.is_active === false) { showToast('Resep sudah nonaktif. Pilih resep aktif atau isi bahan manual.', true); return; }
  if (total <= 0) { showToast('Total HPP bahan masih 0. Isi HPP item bahan dulu.', true); return; }
  if (!comps.length) { showToast('Tidak ada bahan untuk diproses.', true); return; }
  const short = comps.find(c => c.enough === false);
  if (short) { showToast(`Stok ${short.sku} tidak cukup.`, true); return; }

  const out = prev.output || {};
  const ok = confirm(
    'Eksekusi blending sekarang?\n\n' +
    `Item hasil: ${out.sku} — ${out.name}\n` +
    `Qty hasil : ${fmtQty(out.qty, out.unit)}\n` +
    `Total HPP : ${fmtRp(total)}\n` +
    `HPP/unit  : ${fmtRp(out.hpp_unit)}\n\n` +
    'Stok bahan akan dikurangi, stok hasil ditambah, dan jurnal otomatis dibuat.'
  );
  if (!ok) return;

  const btn = $('blendExecuteBtn');
  if (btn) { btn.disabled = true; btn.textContent = 'Memproses...'; }
  try {
    const res = await executeBlend(payload);

    // Refresh semua tampilan dulu (loadRecipes -> fillRecipeSelect -> clearPreview),
    // baru pasang kotak sukses supaya tidak tertimpa.
    try { await loadItems(); } catch (err) { console.error('blending loadItems:', err); }
    try { await loadRecipes(); } catch (err) { console.error('blending loadRecipes:', err); }
    try { await loadBatches(); } catch (err) { console.error('blending loadBatches:', err); }
    if (state.onChanged) {
      try { await state.onChanged(); } catch (err) { console.error('blending onChanged:', err); }
    }

    state.preview = null;
    state.previewPayload = null;
    const ex = $('blendExecuteBtn');
    if (ex) { ex.disabled = true; ex.style.display = 'none'; }
    const area = $('blendPreviewArea');
    if (area) area.innerHTML = successBox(res || {}, res?.warnings || []);
    showToast(`Blending ${res?.blend_no || ''} berhasil. Jurnal ${res?.journal_no || ''}.`);
  } catch (err) {
    clearPreviewButtonOnly();
    const area = $('blendPreviewArea');
    if (area) area.innerHTML = errorBox([err.message]);
    showToast(err.message, true);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Eksekusi Blending'; }
  }
}


// ============================================================
// RIWAYAT BATCH
// ============================================================
async function loadBatches() {
  const seq = ++state.batchesSeq;
  const from = $('blendHistFrom')?.value || null;
  const to = $('blendHistTo')?.value || null;
  const search = String($('blendHistSearch')?.value || '').trim() || null;
  const status = $('blendHistStatus')?.value || null;
  const rows = await listBlendBatches({ from, to, search, status });
  if (seq !== state.batchesSeq) return;   // respons lama, abaikan
  state.batches = rows;
  renderBatches();
}

function renderBatches() {
  const tbody = $('tbody-blend-batches');
  if (!tbody) return;
  const rows = state.batches || [];
  if (!rows.length) {
    tbody.innerHTML = '<tr><td colspan="10" style="text-align:center;color:#9ca3af;">Tidak ada batch pada rentang/filter ini.</td></tr>';
    const info = $('blendHistInfo');
    if (info) info.textContent = '0 batch';
    return;
  }

  tbody.innerHTML = rows.map(b => {
    const detailBtn = `<button type="button" class="btn btn-secondary btn-xs" data-batch-act="detail" data-id="${b.id}">Detail</button>`;
    const journalCell = b.status === 'cancelled' && b.reversal_journal_no
      ? `${esc(b.journal_no || '—')}<div style="font-size:11px;color:#b91c1c;">reversal: ${esc(b.reversal_journal_no)}</div>`
      : esc(b.journal_no || '—');
    return `<tr>
      <td data-label="No Batch"><b>${esc(b.blend_no)}</b>${b.note ? `<div style="font-size:11px;color:#6b7280;">${esc(b.note)}</div>` : ''}</td>
      <td data-label="Tanggal">${fmtDate(b.blend_date)}</td>
      <td data-label="Item Hasil">${esc(b.output_sku)} — ${esc(b.output_name)}</td>
      <td data-label="Qty Hasil" class="num">${fmtQty(b.output_qty, b.output_unit)}</td>
      <td data-label="Total HPP" class="num">${fmtRp(b.total_component_cost)}</td>
      <td data-label="HPP/Unit" class="num">${fmtRp(b.output_unit_cost)}</td>
      <td data-label="Resep">${b.recipe_code ? `${esc(b.recipe_code)} — ${esc(b.recipe_name || '')}` : '<span style="color:#6b7280;">manual</span>'}</td>
      <td data-label="Status">${statusBadge(b.status)}</td>
      <td data-label="Jurnal">${journalCell}</td>
      <td data-label="Aksi">${detailBtn}</td>
    </tr>`;
  }).join('');

  const info = $('blendHistInfo');
  if (info) {
    const total = rows.reduce((s, b) => s + Number(b.total_component_cost || 0), 0);
    info.textContent = `${rows.length} batch · total HPP ${fmtRp(total)}`;
  }
}


async function openBatchDetail(id) {
  const modal = $('blendDetailModal');
  const body = $('blendDetailBody');
  if (!modal || !body) return;
  body.innerHTML = '<div style="padding:16px;color:#374151;">Memuat detail batch...</div>';
  modal.style.display = 'flex';
  try {
    const b = await getBlendBatch(id);
    state.detail = b;
    $('blendDetailTitle').textContent = `Batch ${b.blend_no}`;
    $('blendDetailSub').innerHTML = `${fmtDate(b.blend_date)} · ${statusBadge(b.status)}`;
    body.innerHTML = detailHtml(b);
    const cancelBtn = $('blendCancelBtn');
    if (cancelBtn) cancelBtn.addEventListener('click', cancelSelected);
  } catch (err) {
    state.detail = null;
    body.innerHTML = errorBox([err.message]);
    showToast(err.message, true);
  }
}

function closeBatchDetail() {
  const modal = $('blendDetailModal');
  if (modal) modal.style.display = 'none';
  const body = $('blendDetailBody');
  if (body) body.innerHTML = '';
  state.detail = null;
}

function detailHtml(b) {
  const out = b.output || {};
  const lines = Array.isArray(b.lines) ? b.lines : [];
  const comps = lines.filter(l => l.role === 'component');
  const total = Number(b.total_component_cost || 0);
  const canCancelHere = b.status === 'posted' && state.canCancel;

  const lineRows = lines.map(l => {
    const isOutput = l.role === 'output';
    return `<tr style="${isOutput ? 'background:#f0fdf4;' : ''}">
      <td data-label="Peran">${isOutput
        ? '<span style="color:#065f46;font-weight:600;">Hasil</span>'
        : '<span style="color:#374151;">Bahan</span>'}</td>
      <td data-label="SKU"><b>${esc(l.sku)}</b></td>
      <td data-label="Nama">${esc(l.name)}${l.note ? `<div style="font-size:11px;color:#6b7280;">${esc(l.note)}</div>` : ''}</td>
      <td data-label="Qty" class="num">${fmtQty(l.qty, l.unit)}</td>
      <td data-label="HPP/Unit" class="num">${fmtRp(l.unit_cost)}</td>
      <td data-label="Total" class="num">${fmtRp(l.total_cost)}</td>
      <td data-label="Stok Sebelum" class="num">${fmtQty(l.stock_before, l.unit)}</td>
    </tr>`;
  }).join('');

  return `
    <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(180px,1fr));gap:10px;font-size:13px;color:#111827;">
      <div>No batch: <b>${esc(b.blend_no)}</b></div>
      <div>Tanggal: <b>${fmtDate(b.blend_date)}</b></div>
      <div>Item hasil: <b>${esc(out.sku)} — ${esc(out.name)}</b></div>
      <div>Qty hasil: <b>${fmtQty(b.output_qty, out.unit)}</b></div>
      <div>Total HPP bahan: <b>${fmtRp(total)}</b></div>
      <div>HPP/unit hasil: <b>${fmtRp(b.output_unit_cost)}</b></div>
      <div>Stok hasil sebelum: <b>${fmtQty(b.output_stock_before, out.unit)}</b></div>
      <div>HPP rata-rata sebelum: <b>${fmtRp(b.output_avg_before)}</b></div>
      <div>HPP rata-rata sesudah: <b>${fmtRp(b.output_avg_after)}</b></div>
      <div>Resep: <b>${b.recipe ? esc(b.recipe.code) + ' — ' + esc(b.recipe.name) : 'manual'}</b></div>
      <div>Jurnal: <b>${esc(b.journal_no || '—')}</b></div>
      <div>Dibuat: ${fmtDateTime(b.created_at)}</div>
    </div>

    ${b.note ? `<div style="margin-top:10px;font-size:13px;"><b>Catatan:</b> ${esc(b.note)}</div>` : ''}

    ${b.status === 'cancelled' ? `<div style="margin-top:12px;border:1px solid #fecaca;background:#fef2f2;color:#991b1b;padding:10px 12px;border-radius:6px;font-size:13px;">
      <b>Batch dibatalkan</b> pada ${fmtDateTime(b.cancelled_at)}.<br>
      Jurnal reversal: <b>${esc(b.reversal_journal_no || '—')}</b><br>
      Alasan: ${esc(b.cancel_reason || '—')}
    </div>` : ''}

    <div class="table-wrap" style="margin-top:12px;">
      <table>
        <thead><tr>
          <th>Peran</th><th>SKU</th><th>Nama</th><th class="num">Qty</th>
          <th class="num">HPP/Unit</th><th class="num">Total</th><th class="num">Stok Sebelum</th>
        </tr></thead>
        <tbody>${lineRows || '<tr><td colspan="7" style="text-align:center;color:#9ca3af;">Tidak ada rincian.</td></tr>'}</tbody>
        <tfoot><tr>
          <th colspan="5" style="text-align:right;">Total HPP bahan (${fmt(comps.length, 0)} bahan)</th>
          <th class="num">${fmtRp(total)}</th><th></th>
        </tr></tfoot>
      </table>
    </div>

    ${canCancelHere ? `<div style="margin-top:16px;border:1px solid #fca5a5;background:#fff7f7;border-radius:6px;padding:12px;">
      <div style="font-size:13px;color:#991b1b;margin-bottom:8px;">
        <b>Batalkan batch ini?</b> Jurnal reversal dibuat pada bulan berjalan dan stok bahan/hasil dipulihkan otomatis.
      </div>
      <textarea id="blendCancelReason" class="input" rows="2" placeholder="Alasan pembatalan (opsional, disimpan di audit)"
        style="width:100%;margin-bottom:8px;"></textarea>
      <button type="button" id="blendCancelBtn" class="btn btn-danger">Batalkan Batch</button>
    </div>` : ''}

    <div id="blendDetailInfo" style="margin-top:10px;font-size:13px;"></div>
  `;
}


async function cancelSelected() {
  const b = state.detail;
  if (!b) return;
  if (!state.canCancel) { showToast('Anda tidak punya izin membatalkan blending.', true); return; }
  if (b.status !== 'posted') { showToast('Batch ini bukan status posted.', true); return; }

  const reason = String($('blendCancelReason')?.value || '').trim() || null;
  const ok = confirm(
    `Batalkan batch ${b.blend_no}?\n\n` +
    'Jurnal reversal akan dibuat pada bulan berjalan dan stok akan dipulihkan. ' +
    'Tindakan ini tidak bisa diurungkan.'
  );
  if (!ok) return;

  const btn = $('blendCancelBtn');
  const info = $('blendDetailInfo');
  if (btn) { btn.disabled = true; btn.textContent = 'Membatalkan...'; }
  if (info) { info.textContent = ''; info.style.color = ''; }

  try {
    const res = await cancelBlend(b.id, reason);
    try { await loadItems(); } catch (err) { console.error('blending loadItems:', err); }
    try { await loadRecipes(); } catch (err) { console.error('blending loadRecipes:', err); }
    try { await loadBatches(); } catch (err) { console.error('blending loadBatches:', err); }
    if (state.onChanged) {
      try { await state.onChanged(); } catch (err) { console.error('blending onChanged:', err); }
    }

    await openBatchDetail(b.id);

    const info2 = $('blendDetailInfo');
    const warns = Array.isArray(res?.warnings) ? res.warnings : [];
    if (info2) {
      info2.style.color = warns.length ? '#92400e' : '#065f46';
      info2.innerHTML = `<b>Batch ${esc(res?.blend_no || b.blend_no)} dibatalkan.</b> ` +
        `Jurnal reversal: <b>${esc(res?.reversal_journal_no || '—')}</b> · ${fmt(res?.restored_lines, 0)} baris stok dipulihkan.` +
        (warns.length
          ? `<ul style="margin:6px 0 0 18px;">${warns.map(w => `<li>${esc(w)}</li>`).join('')}</ul>`
          : '');
    }
    showToast(`Batch ${res?.blend_no || b.blend_no} dibatalkan. Jurnal reversal ${res?.reversal_journal_no || ''}.`);
  } catch (err) {
    const info2 = $('blendDetailInfo');
    if (info2) { info2.style.color = '#b91c1c'; info2.textContent = err.message; }
    showToast(err.message, true);
  } finally {
    const btn2 = $('blendCancelBtn');
    if (btn2) { btn2.disabled = false; btn2.textContent = 'Batalkan Batch'; }
  }
}

