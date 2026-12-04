// js/partner-quick-add.js
// ============================================================
// v11.90 — FORM MINI "TAMBAH PELANGGAN BARU" (DOM helper)
// ============================================================
// Tujuan: finance & supervisor boleh MENAMBAH customer baru tanpa membuka
// halaman Master (page_access 'master' tetap admin/superadmin saja).
// Dipasang di halaman yang sudah mereka pakai:
//   - piutang.html     -> finance (juga admin/superadmin)
//   - sales-order.html -> supervisor (juga admin/superadmin)
//
// ATURAN (jangan diubah tanpa konfirmasi pemilik):
//   * Yang boleh menambah customer: admin, superadmin, finance, supervisor.
//     Daftar ini CERMIN policy RLS "partners_insert" di
//     SQL/SQL-v11.90-tambah-partner-finance-supervisor.sql (BAGIAN 2).
//     Kalau daftar di SQL diubah, ubah QUICK_ADD_ROLES di sini juga.
//   * Role sales / kasir / gudang / viewer TIDAK melihat tombolnya.
//   * EDIT & HAPUS partner tetap admin/superadmin lewat halaman Master.
//
// Lapisan: file ini page-helper (menyentuh DOM). Data tetap lewat data layer
// js/partners.js — createPartner() sudah mengisi kode Cxxx otomatis.

import { createPartner } from './partners.js?v=11.80.1';

export const QUICK_ADD_ROLES = ['admin', 'superadmin', 'finance', 'supervisor'];

export function canQuickAddPartner(role) {
  return QUICK_ADD_ROLES.includes(String(role ?? '').trim().toLowerCase());
}

// ============================================================
// ELEMEN MODAL (dibuat sekali per halaman)
// ============================================================
const els = {};
let handler = { onCreated: null, onToast: null };

function ensureModal() {
  if (els.overlay) return els;

  const wrap = document.createElement('div');
  wrap.className = 'qa-overlay';
  wrap.id = 'qaPartnerOverlay';
  wrap.innerHTML = `
    <div class="qa-dialog" role="dialog" aria-modal="true" aria-labelledby="qaPartnerTitle">
      <h3 id="qaPartnerTitle">Tambah Pelanggan Baru</h3>
      <p class="qa-hint">Tipe otomatis <b>Customer</b>; kode pelanggan dibuat otomatis (Cxxx).</p>
      <form id="qaPartnerForm" autocomplete="off">
        <div class="form-row">
          <label for="qaName">Nama pelanggan <span style="color:#dc2626;">*</span></label>
          <input type="text" id="qaName" maxlength="150" required placeholder="Contoh: PT Sumber Makmur">
        </div>
        <div class="form-row">
          <label for="qaPhone">Telepon</label>
          <input type="text" id="qaPhone" maxlength="30" placeholder="Opsional">
        </div>
        <div class="form-row">
          <label for="qaEmail">Email</label>
          <input type="email" id="qaEmail" maxlength="150" placeholder="Opsional">
        </div>
        <div class="form-row">
          <label for="qaAddress">Alamat</label>
          <textarea id="qaAddress" rows="2" placeholder="Opsional"
                    style="width:100%;padding:10px 12px;font-size:14px;border:1px solid #d0d5dd;border-radius:8px;outline:none;font-family:inherit;resize:vertical;"></textarea>
        </div>
        <div class="qa-error" id="qaError"></div>
        <div class="qa-actions">
          <button type="button" class="btn btn-secondary" id="qaCancel">Batal</button>
          <button type="submit" class="btn btn-primary" id="qaSave">Simpan Pelanggan</button>
        </div>
      </form>
    </div>`;

  document.body.appendChild(wrap);

  els.overlay = wrap;
  els.form    = wrap.querySelector('#qaPartnerForm');
  els.name    = wrap.querySelector('#qaName');
  els.phone   = wrap.querySelector('#qaPhone');
  els.email   = wrap.querySelector('#qaEmail');
  els.address = wrap.querySelector('#qaAddress');
  els.error   = wrap.querySelector('#qaError');
  els.save    = wrap.querySelector('#qaSave');
  els.cancel  = wrap.querySelector('#qaCancel');

  els.cancel.addEventListener('click', closeModal);
  wrap.addEventListener('click', (e) => { if (e.target === wrap) closeModal(); });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && els.overlay.classList.contains('show')) closeModal();
  });
  els.form.addEventListener('submit', onSubmit);

  return els;
}

// ============================================================
// BUKA / TUTUP / STATUS
// ============================================================
function showError(msg) {
  els.error.textContent = msg;
  els.error.classList.add('show');
}
function hideError() {
  els.error.textContent = '';
  els.error.classList.remove('show');
}
function setBusy(on) {
  els.save.disabled = on;
  els.cancel.disabled = on;
  els.save.textContent = on ? 'Menyimpan…' : 'Simpan Pelanggan';
}
function openModal() {
  els.form.reset();
  hideError();
  setBusy(false);
  els.overlay.classList.add('show');
  setTimeout(() => els.name.focus(), 30);
}
function closeModal() {
  if (els.overlay) els.overlay.classList.remove('show');
}

// Pesan error dalam Bahasa Indonesia.
function explain(err) {
  const code = String(err?.code || '');
  const msg  = String(err?.message || err || '');
  if (/row-level security/i.test(msg)) {
    return 'Role Anda tidak berhak menambah pelanggan. Hubungi admin.';
  }
  if (code === '42501' || /permission denied/i.test(msg)) {
    return 'Hak akses database belum lengkap. Minta admin menjalankan '
         + 'SQL/SQL-v11.90-tambah-partner-finance-supervisor.sql, lalu coba lagi.';
  }
  if (code === '23505') {
    return 'Kode pelanggan bentrok karena ada penyimpanan bersamaan. Coba simpan sekali lagi.';
  }
  if (code === '23514') return 'Data pelanggan tidak valid (periksa nama/tipe).';
  return 'Gagal menyimpan pelanggan: ' + msg;
}

// ============================================================
// SIMPAN
// ============================================================
async function onSubmit(e) {
  e.preventDefault();
  const name = els.name.value.trim();
  if (!name) { showError('Nama pelanggan wajib diisi.'); els.name.focus(); return; }

  hideError();
  setBusy(true);

  const payload = { name, type: 'customer', is_active: true };
  const phone   = els.phone.value.trim();
  const email   = els.email.value.trim();
  const address = els.address.value.trim();
  if (phone)   payload.phone   = phone;
  if (email)   payload.email   = email;
  if (address) payload.address = address;

  try {
    const created = await createPartner(payload);
    closeModal();
    if (handler.onToast) {
      handler.onToast(`Pelanggan "${created.name}" tersimpan (kode ${created.code || '—'})`);
    }
    // Muat ulang daftar di halaman. Kalau gagal, jangan tampilkan pesan
    // "gagal simpan" — datanya SUDAH tersimpan.
    if (handler.onCreated) {
      try {
        await handler.onCreated(created);
      } catch (e) {
        console.warn('[partner-quick-add] pelanggan tersimpan, tetapi muat ulang daftar gagal:', e?.message || e);
      }
    }
  } catch (err) {
    console.error('[partner-quick-add] gagal simpan:', err?.message || err);
    showError(explain(err));
  } finally {
    setBusy(false);
  }
}

// ============================================================
// PASANG TOMBOL KE HALAMAN
// ============================================================
// button    : elemen tombol (WAJIB type="button")
// role      : role hasil requirePageAccess()
// onCreated : async (partner) => {} — muat ulang daftar pelanggan di halaman
// onToast   : (pesan) => {} — toast milik halaman (opsional)
export function mountQuickAddPartner({ button, role, onCreated = null, onToast = null }) {
  if (!button) return false;
  if (!canQuickAddPartner(role)) { button.style.display = 'none'; return false; }

  handler = { onCreated, onToast };
  button.style.display = 'inline-block';
  button.addEventListener('click', () => {
    ensureModal();
    openModal();
  });
  return true;
}

