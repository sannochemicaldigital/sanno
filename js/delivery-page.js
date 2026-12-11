// js/delivery-page.js
// PATCH v7.F4b: tambah tombol "✏️ Edit Nama" (admin+, DO issued)
import './input-clear.js';
import { requireAuth, logout } from './auth.js';
import { renderNav, requirePageAccess } from './access.js';
import { hasPermission } from './permissions.js';
import { markDelivered, cancelDO, updateDODate } from './delivery.js';
import { supabase } from './supabase-client.js';

// v11.136 — CATATAN DO (delivery_orders.note_do).
// Tombol "📝 Catatan" untuk gudang/finance/supervisor/admin+ (izin
// delivery.note). Catatan disimpan lewat RPC set_do_note dan tercetak di
// Delivery Order. Kolom lama delivery_orders.notes tetap log internal
// (cancel / void SO / alasan ubah tanggal) dan TIDAK ditimpa dari UI ini.
const BUILD = 'v11.136';
document.body.dataset.build = BUILD;
console.log('[delivery-page] build', BUILD);

function toast(msg, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = 'toast show' + (isError ? ' error' : '');
  setTimeout(() => el.className = 'toast', 2800);
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
  }[c]));
}
function fmt(n) { return 'Rp ' + Number(n || 0).toLocaleString('id-ID'); }

// --- helper: format countdown detik -> "HH:MM:SS" ---
function fmtCountdown(sec) {
  if (sec == null || sec < 0) return null;
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.floor(sec % 60);
  const pad = n => String(n).padStart(2, '0');
  return `${pad(h)}:${pad(m)}:${pad(s)}`;
}

// --- helper: format timestamp ke "YYYY-MM-DD HH:MM" lokal ---
function fmtTs(ts) {
  if (!ts) return '—';
  const d = new Date(ts);
  if (isNaN(d.getTime())) return '—';
  const pad = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth()+1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// --- RPC: get_do_with_expiry ---
async function rpcListDOs({ status = null, onlyActive = false, search = null, limit = 100, offset = 0 } = {}) {
  const { data, error } = await supabase.rpc('get_do_with_expiry', {
    p_status: status,
    p_only_active: onlyActive,
    p_search: search,
    p_limit: limit,
    p_offset: offset
  });
  if (error) throw error;
  return data || [];
}

// --- RPC: reissue_do ---
async function rpcReissue(doId) {
  const { data, error } = await supabase.rpc('reissue_do', { p_do_id: doId });
  if (error) throw error;
  return data;
}

const state = {
  canDeliver: false,
  canCancel: false,
  canPrint: false,
  canReissue: false,
  canEditName: false,        // v7.F4b
  canEditDate: false,        // v11.85 — ubah tanggal kirim
  canNote: false,            // v11.136 — tulis catatan DO (delivery.note)
  filterStatus: '',
  onlyActive: false,
  search: '',
  list: [],
  tickTimer: null
};

(async () => {
  const user = await requireAuth();
  if (!user) return;

  const role = await requirePageAccess('delivery');
  if (!role) return;

  document.getElementById('logoutBtn').addEventListener('click', logout);
  await renderNav(document.getElementById('mainNav'), 'delivery');

  state.canDeliver  = await hasPermission('delivery.mark_delivered');
  state.canCancel   = await hasPermission('delivery.cancel');
  state.canPrint    = await hasPermission('delivery.view');
  state.canReissue  = state.canDeliver;
  state.canEditName = await hasPermission('delivery.edit_display_name');   // v7.F4b
  state.canEditDate = await hasPermission('delivery.edit_date');           // v11.85
  state.canNote     = await hasPermission('delivery.note');                // v11.136

  await bindFilters();
  await renderList();
})();

async function bindFilters() {
  const selStatus = document.getElementById('filterStatus');
  const chkActive = document.getElementById('filterOnlyActive');
  const inpSearch = document.getElementById('filterSearch');

  if (selStatus) {
    selStatus.addEventListener('change', async () => {
      state.filterStatus = selStatus.value;
      await renderList();
    });
  }
  if (chkActive) {
    chkActive.addEventListener('change', async () => {
      state.onlyActive = chkActive.checked;
      await renderList();
    });
  }
  if (inpSearch) {
    let t = null;
    inpSearch.addEventListener('input', () => {
      clearTimeout(t);
      t = setTimeout(async () => {
        state.search = inpSearch.value.trim();
        await renderList();
      }, 350);
    });
  }
}

function statusBadge(s) {
  const colors = {
    issued:    '#fef3c7|#92400e',
    delivered: '#d1fae5|#065f46',
    cancelled: '#f3f4f6|#6b7280',
    expired:   '#fee2e2|#991b1b'
  };
  const [bg, fg] = (colors[s] || '#e5e7eb|#374151').split('|');
  return `<span style="background:${bg};color:${fg};padding:2px 8px;border-radius:4px;font-size:11px;font-weight:600;text-transform:uppercase;">${esc(s)}</span>`;
}

async function renderList() {
  const wrap = document.getElementById('doList');
  wrap.innerHTML = '<div style="color:#9ca3af;font-size:13px;">Memuat...</div>';
  try {
    const list = await rpcListDOs({
      status: state.filterStatus || null,
      onlyActive: state.onlyActive,
      search: state.search || null,
      limit: 100,
      offset: 0
    });
    state.list = list;

    if (!list.length) {
      wrap.innerHTML = '<div style="color:#9ca3af;font-size:13px;">Belum ada Delivery Order.</div>';
      stopTick();
      return;
    }

    wrap.innerHTML = list.map(d => renderCard(d)).join('');
    bindCardActions(wrap);
    startTick();
  } catch (err) {
    wrap.innerHTML = `<div style="color:#b91c1c;font-size:13px;">${esc(err.message)}</div>`;
    stopTick();
  }
}

function renderCard(d) {
  const buttons = [];

  // Cetak DO
  if (state.canPrint && d.status !== 'cancelled') {
    buttons.push(`<button class="btn btn-secondary" style="padding:6px 12px;font-size:12px;"
                          data-print="${d.id}">🖨 Cetak DO</button>`);
  }

  // Invoice — v11.107: BOLEH dicetak sebelum Mark Delivered.
  // invoice-print.html sudah mengizinkan SO berstatus approved / delivered /
  // posted (fix v11.85), jadi selama DO belum cancelled invoice tetap bisa
  // dicetak (mis. dikirim ke pelanggan bersama barangnya).
  // Stok & jurnal penjualan tetap baru terbentuk saat Mark Delivered.
  if (state.canPrint && d.so_id && d.status !== 'cancelled') {
    const invTitle = d.status === 'delivered'
      ? 'Cetak invoice — barang sudah dikirim, jurnal penjualan sudah terbentuk'
      : 'Cetak invoice lebih awal — stok & jurnal penjualan baru terbentuk saat Mark Delivered';
    buttons.push(`<button class="btn btn-primary" style="padding:6px 12px;font-size:12px;"
                          title="${invTitle}"
                          data-invoice="${d.so_id}">🧾 Invoice</button>`);
  }

  // v11.136 — Catatan DO (gudang/finance/supervisor/admin+), boleh diisi
  // selama DO belum cancelled (issued / delivered / expired).
  if (state.canNote && d.status !== 'cancelled') {
    buttons.push(`<button class="btn btn-secondary" style="padding:6px 12px;font-size:12px;background:#ede9fe;color:#5b21b6;"
                          title="Tulis catatan yang tercetak di DO"
                          data-note="${d.id}">📝 Catatan</button>`);
  }

  // Issued aktif
  if (d.status === 'issued') {
    if (state.canDeliver) {
      buttons.push(`<button class="btn btn-primary" style="padding:6px 12px;font-size:12px;"
                            data-deliver="${d.id}">Mark Delivered</button>`);
    }
    if (state.canCancel) {
      buttons.push(`<button class="btn btn-secondary" style="padding:6px 12px;font-size:12px;background:#fef3c7;color:#92400e;"
                            data-cancel="${d.id}">Cancel DO</button>`);
    }
  }

  // v7.F4b — Edit Nama (admin+, DO issued)
  if (state.canEditName && d.status === 'issued') {
    buttons.push(`<button class="btn btn-primary" style="padding:6px 12px;font-size:12px;background:#7c3aed;color:#fff;"
                          data-edit-name="${d.id}">✏️ Edit Nama</button>`);
  }

  // v11.85 — Ubah tanggal kirim (DO issued)
  if (state.canEditDate && d.status === 'issued') {
    buttons.push(`<button class="btn btn-secondary" style="padding:6px 12px;font-size:12px;background:#e0f2fe;color:#075985;"
                          data-edit-date="${d.id}">📅 Tanggal Kirim</button>`);
  }

  // Re-issue — hanya kalau can_reissue=true
  if (state.canReissue && d.can_reissue) {
    buttons.push(`<button class="btn btn-primary" style="padding:6px 12px;font-size:12px;background:#7c3aed;color:#fff;"
                          data-reissue="${d.id}">♻ Re-issue</button>`);
  }

  const actHtml = buttons.length
    ? `<div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap;">${buttons.join('')}</div>`
    : '';

  // Info expiry — hanya untuk issued / expired
  let expiryHtml = '';
  if (d.status === 'issued' || d.status === 'expired') {
    if (d.status === 'expired' || d.is_expired) {
      expiryHtml = `<div style="margin-top:4px;font-size:12px;color:#991b1b;">
        ⛔ Expired pada ${fmtTs(d.expired_at || d.expires_at)}</div>`;
    } else if (d.expires_at) {
      expiryHtml = `<div style="margin-top:4px;font-size:12px;color:#92400e;">
        ⏳ Sisa waktu: <b data-countdown="${d.id}">${fmtCountdown(d.seconds_until_expiry) || '—'}</b>
        · expires ${fmtTs(d.expires_at)}</div>`;
    }
  }

  return `
    <div class="journal-list-item" data-do-card="${d.id}">
      <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;">
        <div>
          <b>${esc(d.do_no)}</b> ${statusBadge(d.status)}<br>
          <span style="font-size:13px;">SO ${esc(d.so_no || '')} · ${esc(d.partner_name || '')}</span>
        </div>
        <div style="text-align:right;font-size:13px;">
          <div style="color:#6b7280;font-size:12px;">Tanggal kirim: <b>${esc(d.do_date)}</b></div>
        </div>
      </div>
      ${expiryHtml}
      ${actHtml}
    </div>`;
}

function bindCardActions(wrap) {
  wrap.querySelectorAll('[data-print]').forEach(btn => {
    btn.addEventListener('click', () => onPrint(Number(btn.dataset.print)));
  });
  wrap.querySelectorAll('[data-invoice]').forEach(btn => {
    btn.addEventListener('click', () => onInvoice(Number(btn.dataset.invoice)));
  });
  wrap.querySelectorAll('[data-deliver]').forEach(btn => {
    btn.addEventListener('click', () => onDeliver(Number(btn.dataset.deliver)));
  });
  wrap.querySelectorAll('[data-cancel]').forEach(btn => {
    btn.addEventListener('click', () => onCancel(Number(btn.dataset.cancel)));
  });
  wrap.querySelectorAll('[data-reissue]').forEach(btn => {
    btn.addEventListener('click', () => onReissue(Number(btn.dataset.reissue)));
  });
  // v7.F4b — Edit Nama
  wrap.querySelectorAll('[data-edit-name]').forEach(btn => {
    btn.addEventListener('click', () => onEditName(Number(btn.dataset.editName)));
  });
  // v11.85 — Ubah tanggal kirim
  wrap.querySelectorAll('[data-edit-date]').forEach(btn => {
    btn.addEventListener('click', () => onEditDate(Number(btn.dataset.editDate)));
  });
  // v11.136 — Catatan DO
  wrap.querySelectorAll('[data-note]').forEach(btn => {
    btn.addEventListener('click', () => onNote(Number(btn.dataset.note)));
  });
}

// ---- live countdown tick ----
function startTick() {
  stopTick();
  state.tickTimer = setInterval(() => {
    if (!state.list.length) return;
    let needsRefresh = false;
    state.list = state.list.map(d => {
      if (d.status === 'issued' && d.seconds_until_expiry != null) {
        const next = d.seconds_until_expiry - 1;
        if (next <= 0) needsRefresh = true;
        return { ...d, seconds_until_expiry: next };
      }
      return d;
    });

    state.list.forEach(d => {
      if (d.status !== 'issued') return;
      const el = document.querySelector(`[data-countdown="${d.id}"]`);
      if (el) {
        const txt = fmtCountdown(d.seconds_until_expiry);
        el.textContent = txt || '00:00:00';
      }
    });

    if (needsRefresh) {
      renderList();
    }
  }, 1000);
}
function stopTick() {
  if (state.tickTimer) {
    clearInterval(state.tickTimer);
    state.tickTimer = null;
  }
}

function onPrint(doId) {
  if (!state.canPrint) { toast('Tidak ada akses cetak DO', true); return; }
  window.open(`./delivery-print.html?id=${doId}`, '_blank');
}

function onInvoice(soId) {
  if (!state.canPrint) { toast('Tidak ada akses invoice', true); return; }
  window.open(`./invoice-print.html?id=${soId}`, '_blank');
}

async function onDeliver(doId) {
  if (!state.canDeliver) { toast('Tidak ada akses mark delivered', true); return; }
  if (!confirm('Mark DO ini sebagai delivered?\n\nStok barang akan dikurangi dan jurnal penjualan akan otomatis terbuat.')) return;
  try {
    const journalId = await markDelivered(doId);
    toast(`✓ DO delivered, jurnal ID ${journalId} dibuat`);
    await renderList();
  } catch (err) {
    toast('Gagal: ' + (err.message || err), true);
  }
}

async function onCancel(doId) {
  if (!state.canCancel) { toast('Tidak ada akses cancel DO', true); return; }
  const reason = prompt('Alasan cancel DO:');
  if (!reason) return;
  try {
    await cancelDO(doId, reason);
    // v11.127: cancel_do sekarang menerbitkan DO baru untuk SO yang masih
    // approved (stok dilepas lalu direservasi ulang oleh DO baru).
    toast('✓ DO dibatalkan — DO baru sudah diterbitkan untuk SO ini');
    await renderList();
  } catch (err) {
    toast('Gagal: ' + (err.message || err), true);
  }
}

async function onReissue(doId) {
  if (!state.canReissue) { toast('Tidak ada akses re-issue', true); return; }
  if (!confirm('Re-issue DO ini?\n\nStok akan di-reserve ulang dan masa berlaku diperpanjang +24 jam.')) return;
  try {
    const newId = await rpcReissue(doId);
    toast(`✓ DO di-reissue (id ${newId})`);
    await renderList();
  } catch (err) {
    toast('Gagal: ' + (err.message || err), true);
  }
}

// v7.F4b — Edit Nama
function onEditName(doId) {
  if (!state.canEditName) { toast('Tidak ada akses edit nama', true); return; }
  window.open(`./delivery-edit.html?id=${doId}`, '_blank');
}

// ============================================================
// v11.85 — UBAH TANGGAL KIRIM (delivery_orders.do_date)
// Hanya DO berstatus 'issued'. Alasan wajib (audit log).
// Tanggal < tanggal SO / periode terkunci / DO delivered -> ditolak RPC
// update_do_date (SQL-v11.85-ubah-tanggal-do.sql).
// ============================================================
function isValidIsoDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00');
  if (isNaN(d.getTime())) return false;
  const back = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  return back === s;   // menolak tanggal mustahil, mis. 2026-02-31
}

function fmtDateId(s) {
  if (!s) return '—';
  const d = new Date(String(s) + 'T00:00:00');
  if (isNaN(d.getTime())) return String(s);
  return d.toLocaleDateString('id-ID', {
    weekday: 'long', day: '2-digit', month: 'long', year: 'numeric'
  });
}

async function onEditDate(doId) {
  if (!state.canEditDate) { toast('Tidak ada akses ubah tanggal kirim', true); return; }

  const d = state.list.find(x => Number(x.id) === Number(doId));
  if (!d) { toast('DO tidak ditemukan di daftar, muat ulang halaman', true); return; }
  if (d.status !== 'issued') {
    toast('Tanggal kirim hanya bisa diubah saat DO issued', true);
    return;
  }

  const input = prompt(
    `Tanggal kirim baru untuk ${d.do_no}\n` +
    `Format: YYYY-MM-DD (sekarang: ${d.do_date})`,
    d.do_date
  );
  if (input === null) return;

  const doDate = input.trim();
  if (!isValidIsoDate(doDate)) {
    toast('Format tanggal harus YYYY-MM-DD dan tanggalnya valid', true);
    return;
  }

  const reason = prompt('Alasan perubahan tanggal (wajib, untuk audit):');
  if (reason === null) return;
  if (!reason.trim()) { toast('Alasan perubahan wajib diisi', true); return; }

  const note = prompt(
    'Catatan DO (opsional, ikut tercetak di DO).\n' +
    'Kosongkan bila tidak ingin mengubah catatan.',
    ''
  );
  if (note === null) return;

  try {
    const res = await updateDODate({
      doId,
      doDate,
      reason: reason.trim(),
      note: note.trim() ? note.trim() : null
    });

    if (res && res.changed === false) {
      toast('Tanggal & catatan tidak berubah');
    } else {
      toast(`✓ Tanggal kirim ${d.do_no} menjadi ${fmtDateId(doDate)}`);
    }
    await renderList();
  } catch (err) {
    toast('Gagal: ' + (err.message || err), true);
  }
}

// ============================================================
// v11.136 — CATATAN DO (delivery_orders.note_do)
// Disimpan lewat RPC set_do_note (guard izin delivery.note + audit).
// Editor tampil inline di dalam kartu DO, tidak memakai modal.
// ============================================================
const NOTE_MAX = 1000;

async function onNote(doId) {
  if (!state.canNote) { toast('Tidak ada akses menulis catatan DO', true); return; }
  if (!doId) return;

  const card = document.querySelector(`[data-do-card="${doId}"]`);
  if (!card) return;

  // Sudah terbuka -> fokuskan saja.
  const opened = card.querySelector('[data-note-editor]');
  if (opened) {
    const ta = opened.querySelector('textarea');
    if (ta) ta.focus();
    return;
  }

  const d = state.list.find(x => Number(x.id) === Number(doId));

  let current = '';
  try {
    const { data, error } = await supabase
      .from('delivery_orders')
      .select('note_do')
      .eq('id', doId)
      .single();
    if (error) throw error;
    current = (data && data.note_do) ? data.note_do : '';
  } catch (err) {
    toast('Gagal memuat catatan: ' + (err.message || err), true);
    return;
  }

  const box = document.createElement('div');
  box.setAttribute('data-note-editor', '1');
  box.style.cssText = 'margin-top:8px;padding:8px;background:#f5f3ff;border:1px solid #ddd6fe;border-radius:6px;';
  box.innerHTML = `
    <label style="display:block;font-size:12px;font-weight:600;color:#374151;margin-bottom:4px;">
      Catatan DO${d ? ' — ' + esc(d.do_no) : ''}
      <span style="font-weight:400;color:#6b7280;">(tercetak di DO, maks ${NOTE_MAX} karakter)</span>
    </label>
    <textarea class="input" rows="3" maxlength="${NOTE_MAX}"
              style="width:100%;box-sizing:border-box;font-size:13px;resize:vertical;"
              placeholder="mis. Kirim Selasa pagi. Drum dimuat terakhir."></textarea>
    <div style="display:flex;gap:6px;margin-top:6px;flex-wrap:wrap;align-items:center;">
      <button type="button" class="btn btn-primary" style="padding:6px 12px;font-size:12px;" data-note-save>Simpan Catatan</button>
      <button type="button" class="btn btn-secondary" style="padding:6px 12px;font-size:12px;" data-note-cancel>Batal</button>
      <span style="font-size:11px;color:#6b7280;" data-note-hint></span>
    </div>`;
  card.appendChild(box);

  const ta   = box.querySelector('textarea');
  const hint = box.querySelector('[data-note-hint]');
  const btnSave = box.querySelector('[data-note-save]');

  ta.value = current;
  const updHint = () => { hint.textContent = `${ta.value.length}/${NOTE_MAX}`; };
  ta.addEventListener('input', updHint);
  updHint();
  ta.focus();

  box.querySelector('[data-note-cancel]').addEventListener('click', () => box.remove());

  btnSave.addEventListener('click', async () => {
    const teks = ta.value.trim();
    btnSave.disabled = true;
    const labelAsli = btnSave.textContent;
    btnSave.textContent = 'Menyimpan...';
    try {
      const { data, error } = await supabase.rpc('set_do_note', {
        p_do_id: doId,
        p_note: teks ? teks : null
      });
      if (error) throw error;
      if (data && data.changed === false) toast('Catatan tidak berubah');
      else toast('✓ Catatan DO disimpan');
      await renderList();
    } catch (err) {
      btnSave.disabled = false;
      btnSave.textContent = labelAsli;
      const msg = String((err && err.message) || err);
      const saran = /could not find the function|schema cache|does not exist/i.test(msg)
        ? ' — jalankan SQL/SQL-v11.136-note-do-invoice.sql'
        : '';
      toast('Gagal: ' + msg + saran, true);
    }
  });
}