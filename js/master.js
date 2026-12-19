// js/master.js
import { requireAuth, logout } from './auth.js';
import { renderNav, requirePageAccess } from './access.js';
import { listAccounts, createAccount, updateAccount } from './accounts.js';
// v11.93 — lokasi pengiriman partner (satu customer, banyak alamat kirim).
import {
  listPartners, createPartner, updatePartner, suggestPartnerCode, isPartnerCodeUsed,
  listShipAddresses, createShipAddress, updateShipAddress,
  setShipAddressActive, deleteShipAddress
} from './partners.js?v=11.93.1';
import { listItems, createItem, updateItemDetail,
         suggestItemSku, suggestItemSkuOptions, isItemSkuUsed,
         listItemPackagings, saveItemPackaging, setItemPackagingActive,
         deleteItemPackaging, getItemUsage } from './items.js?v=11.166.0';
import { listSalesCategories } from './sales-catalog.js?v=11.132';
import { hasPermission } from './permissions.js';

// Penanda build untuk mendeteksi cache browser basi setelah deploy.
// Kalau di console masih muncul versi lama, halaman masih dari cache.
document.body.dataset.build = '11.170';
console.log('[master] build v11.166.1 — v11.166: field "Nama di Dokumen Jual" dihapus; '
  + 'tampilan "Jual:" & "Nama jual lama" dihapus; pencarian pakai SKU/nama/nama beli/kemasan; '
  + 'edit item = nama, nama dokumen beli, min stok, kemasan.');

function toast(msg, isError = false) {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = 'toast show' + (isError ? ' error' : '');
  setTimeout(() => el.className = 'toast', 2500);
}
function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({
    '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
  }[c]));
}
function fmtMoney(n) {
  return 'Rp ' + Number(n).toLocaleString('id-ID');
}

// ============================================================
// v11.130 — PENCARIAN DAFTAR (akun, partner, item, lokasi kirim)
// Semua kata yang diketik harus cocok (AND) dan tidak peka huruf
// besar/kecil. Penyaringan dilakukan di sisi browser dari cache
// yang sudah dimuat, jadi tidak ada request tambahan ke Supabase.
// ============================================================
function normText(v) {
  return String(v ?? '').toLowerCase();
}
function matchesQuery(query, values) {
  const q = normText(query).trim();
  if (!q) return true;
  const hay = values.map(normText).join(' ');
  return q.split(/\s+/).filter(Boolean).every(part => hay.includes(part));
}
function searchQuery(inputId) {
  const el = document.getElementById(inputId);
  return el ? el.value : '';
}
// Penghitung di samping kotak cari: "12 partner" atau "3 dari 12 partner".
function setCount(labelId, shown, total, satuan) {
  const el = document.getElementById(labelId);
  if (!el) return;
  el.textContent = shown === total
    ? `${total} ${satuan}`
    : `${shown} dari ${total} ${satuan}`;
}

// ============================================================
// AUTO-FORMAT KODE AKUN
// "11140" -> "1-1140", "1-1140" tetap "1-1140"
// ============================================================
function normalizeAccountCode(raw) {
  const s = String(raw ?? '').trim();
  if (!s) return '';
  if (s.includes('-')) return s;
  if (/^\d{5}$/.test(s)) return s[0] + '-' + s.slice(1);
  return s;
}

// ============================================================
// STATE
// ============================================================
const state = {
  role: null,
  accounts: [],            // v11.130 — cache daftar akun (untuk pencarian)
  editingPartnerId: null,
  editingAccountId: null,
  editingItemId: null,     // v11.55.0 — item yang sedang diedit (v11.134: data lengkap)  
  canEditItem: false,      // v11.55.0 — hasil hasPermission('inventory.item.edit')
  suggestedPartnerCode: '',  // v11.80.1 - kode usulan terakhir (agar ketikan manual tidak tertimpa)
  items: [],               // v11.55.0 — cache daftar item (untuk form edit)
  // v11.93 — lokasi pengiriman partner
  partners: [],            // cache daftar partner (judul kartu lokasi)
  shipPartnerId: null,     // partner yang kartu lokasi pengirimannya sedang dibuka
  shipAddresses: [],       // cache lokasi pengiriman partner tsb (untuk form edit)
  editingShipAddrId: null, // v11.93 — lokasi yang sedang diubah

  // v11.132 — kartu profil (drawer kanan) + opsi kemasan item
  profileType: null,       // 'item' | 'partner' (kartu yang sedang terbuka)
  profileItemId: null,     // item yang kartunya terbuka
  profilePartnerId: null,  // partner yang kartunya terbuka
  packagings: [],          // cache kemasan item tsb (dari RPC list_item_packagings)
  editingPackId: null,     // kemasan yang sedang diubah di form kartu
  canDeleteItem: false,    // v11.132 — izin inventory.item.delete (rincian pemakaian)
  salesCategories: null    // cache kategori katalog sales (nama kategori per id)
};

const canEdit = () =>
  state.role === 'admin' || state.role === 'superadmin';

(async () => {
  const user = await requireAuth();
  if (!user) return;

  const role = await requirePageAccess('master');
  if (!role) return;
  state.role = role;

  document.getElementById('logoutBtn').addEventListener('click', logout);
  await renderNav(document.getElementById('mainNav'), 'master');

  const tabs = document.querySelectorAll('.tabs button');
  tabs.forEach(btn => {
    btn.addEventListener('click', () => {
      tabs.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      document.querySelectorAll('.tab-panel').forEach(p => p.style.display = 'none');
      document.getElementById('tab-' + btn.dataset.tab).style.display = 'block';
    });
  });

  // v11.55.0 — hak edit nama item (admin+, key inventory.item.edit dari SQL-v11.28)
  state.canEditItem = await hasPermission('inventory.item.edit');
  // v11.132 — rincian "Dipakai di" hanya bisa dibaca pemegang item.delete
  // (RPC item_usage_list menjaga dirinya dengan izin tsb), jadi tombolnya
  // tidak ditampilkan kalau tidak berhak.
  try {
    state.canDeleteItem = await hasPermission('inventory.item.delete');
  } catch (err) {
    state.canDeleteItem = false;
    console.warn('[master] gagal memeriksa izin inventory.item.delete:', err?.message || err);
  }

  await Promise.all([renderAccounts(), renderPartners(), renderItems()]);

  // v11.130 — kotak cari tiap daftar (akun, partner, item, lokasi pengiriman).
  // Dipasang dengan penjaga supaya master.html versi cache lama tidak error.
  const bindSearch = (inputId, painter) => {
    const el = document.getElementById(inputId);
    if (el) el.addEventListener('input', painter);
  };
  bindSearch('search-accounts', paintAccounts);
  bindSearch('search-partners', paintPartners);
  bindSearch('search-items', paintItems);
  bindSearch('search-ship-addr', paintShipAddresses);

  document.getElementById('form-account').addEventListener('submit', onSubmitAccount);
  document.getElementById('form-partner').addEventListener('submit', onSubmitPartner);
  document.getElementById('form-item').addEventListener('submit', onSubmitItem);

  document.getElementById('partnerCancelBtn').addEventListener('click', cancelEditPartner);
  document.getElementById('accountCancelBtn').addEventListener('click', cancelEditAccount);
  document.getElementById('itemCancelBtn').addEventListener('click', cancelEditItem);

  // v11.161 — dropdown "pilih next number" SKU item (nomor terkecil yang kosong).
  const itemSkuPickSel = document.getElementById('itemSkuPick');
  if (itemSkuPickSel) {
    itemSkuPickSel.addEventListener('change', onPickItemSkuNext);
    const skuIn = document.querySelector('#form-item [name=sku]');
    if (skuIn) {
      skuIn.addEventListener('input', () => {
        if ((itemSkuPickSel.value || '') !== (skuIn.value || '').trim()) itemSkuPickSel.value = '';
      });
    }
  }

  // v11.93 — kartu "Lokasi Pengiriman" partner (satu customer, banyak alamat kirim)
  // Elemennya bisa belum ada kalau master.html masih versi lama (cache browser),
  // jadi semua dipasang dengan penjaga supaya halaman tidak ikut rusak.
  const shipForm = document.getElementById('form-ship-addr');
  if (shipForm) shipForm.addEventListener('submit', onSubmitShipAddr);
  const shipCancelBtn = document.getElementById('shipAddrCancelBtn');
  if (shipCancelBtn) {
    shipCancelBtn.addEventListener('click', () => {
      resetShipAddrForm();
      toast('Edit lokasi dibatalkan');
    });
  }
  const shipCloseBtn = document.getElementById('shipAddrCloseBtn');
  if (shipCloseBtn) shipCloseBtn.addEventListener('click', closeShipAddresses);

  // v11.132 — kartu profil (drawer kanan). Elemennya dijaga: kalau browser
  // masih menyajikan master.html lama, halaman tidak ikut rusak.
  const pfCloseBtn = document.getElementById('profileCloseBtn');
  if (pfCloseBtn) pfCloseBtn.addEventListener('click', closeProfile);
  const pfBackdrop = document.getElementById('profileBackdrop');
  if (pfBackdrop) pfBackdrop.addEventListener('click', closeProfile);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeProfile();
  });

  // Auto-format kode akun saat blur (ketik 11140 -> 1-1140)
  document.getElementById('form-account').code.addEventListener('blur', (e) => {
    e.target.value = normalizeAccountCode(e.target.value);
  });

  // v11.80 — kotak Kode partner & SKU item langsung terisi nomor berurut
  // berikutnya yang belum dipakai (sama seperti penomoran SKU di inventory).
  await prefillPartnerCode();
  await prefillItemSku();

  // v11.80.1 - ganti Tipe partner -> kode usulan ikut berubah (C / V / T).
  document.getElementById('form-partner').type.addEventListener('change', () => {
    prefillPartnerCode(true);
  });
})();

// ============================================================
// v11.80 — KODE OTOMATIS PARTNER & SKU ITEM
// ============================================================
// Mengisi kotak input dengan usulan kode berikutnya. Nilainya tetap BISA
// diubah manual; pengecekan bentrok dilakukan lagi saat Simpan.
async function prefillPartnerCode(force = false) {
  if (state.editingPartnerId) return;
  const f = document.getElementById('form-partner');
  if (!f) return;
  const current = (f.code.value || '').trim();
  // Kode yang DIKETIK MANUAL tidak pernah ditimpa; hanya usulan lama yang boleh
  // diganti (force=true dipakai saat Tipe partner diubah).
  if (!force && current && current !== state.suggestedPartnerCode) return;
  try {
    const code = await suggestPartnerCode(f.type.value);
    f.code.value = code;
    state.suggestedPartnerCode = code;
    f.code.placeholder = 'otomatis';
  } catch (err) {
    console.warn('[master] gagal membuat kode partner otomatis:', err?.message || err);
  }
}

// v11.161 — SKU item baru = NOMOR TERKECIL YANG KOSONG (isi celah), dan
// dropdown "pilih next number" diisi beberapa nomor kosong berikutnya.
async function prefillItemSku() {
  if (state.editingItemId) return;
  const f = document.getElementById('form-item');
  if (!f) return;
  try {
    f.sku.value = await suggestItemSku();
    f.sku.placeholder = 'otomatis';
  } catch (err) {
    console.warn('[master] gagal membuat SKU otomatis:', err?.message || err);
  }
  await fillItemSkuNextPick();
}

// v11.161 — isi dropdown "pilih next number" SKU di form Tambah Item.
async function fillItemSkuNextPick() {
  const sel = document.getElementById('itemSkuPick');
  if (!sel) return;
  try {
    const opts = await suggestItemSkuOptions(8);
    sel.innerHTML = '<option value="">— pilih next number —</option>'
      + opts.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('');
    sel.value = '';
  } catch (err) {
    console.warn('[master] gagal menyiapkan pilihan nomor SKU:', err?.message || err);
  }
}

// v11.161 — memilih nomor dari dropdown langsung menimpa kotak SKU.
function onPickItemSkuNext(e) {
  const f = document.getElementById('form-item');
  if (!f) return;
  const val = (e.target.value || '').trim();
  if (!val) return;
  f.sku.value = val;
  f.sku.placeholder = 'otomatis';
  toast(`Nomor SKU ${val} dipilih`);
}

// ============================================================
// ACCOUNTS
// ============================================================
async function renderAccounts() {
  try {
    state.accounts = await listAccounts();
  } catch (err) {
    toast('Gagal memuat akun: ' + err.message, true);
    return;
  }
  paintAccounts();
}

// v11.130 — gambar ulang Daftar Akun sesuai isi kotak cari.
function paintAccounts() {
  const tb = document.getElementById('tbody-accounts');
  const q = searchQuery('search-accounts');
  const rows = state.accounts.filter(a =>
    matchesQuery(q, [a.code, a.name, a.type, a.normal_balance]));
  setCount('count-accounts', rows.length, state.accounts.length, 'akun');

  tb.innerHTML = rows.map(a => `
      <tr data-account-id="${a.id}">
        <td data-label="Kode">${esc(a.code)}</td>
        <td data-label="Nama">${esc(a.name)}</td>
        <td data-label="Tipe">${esc(a.type)}</td>
        <td data-label="Normal">${esc(a.normal_balance)}</td>
        <td data-label="Aksi">
          ${canEdit()
            ? `<button class="btn btn-sm btn-edit-account" data-id="${a.id}">Edit</button>`
            : `<span style="color:#9ca3af;">—</span>`}
        </td>
      </tr>
    `).join('') || `<tr><td colspan="5" style="text-align:center;color:#9ca3af;">${
      q ? 'Tidak ada akun yang cocok dengan pencarian' : 'Belum ada akun'}</td></tr>`;

  tb.querySelectorAll('.btn-edit-account').forEach(btn => {
    btn.addEventListener('click', () => startEditAccount(Number(btn.dataset.id)));
  });
}

async function startEditAccount(id) {
  try {
    const rows = await listAccounts();
    const a = rows.find(x => x.id === id);
    if (!a) { toast('Akun tidak ditemukan', true); return; }

    const f = document.getElementById('form-account');
    f.code.value = a.code || '';
    f.name.value = a.name || '';
    f.type.value = a.type || '';
    f.normal_balance.value = a.normal_balance || 'D';
    f.code.disabled = true;

    state.editingAccountId = id;
    document.getElementById('accountSubmitBtn').textContent = 'Simpan Perubahan';
    document.getElementById('accountCancelBtn').style.display = 'inline-block';

    f.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } catch (err) {
    toast('Gagal memuat akun: ' + (err.message || err), true);
  }
}

function cancelEditAccount() {
  state.editingAccountId = null;
  const f = document.getElementById('form-account');
  f.reset();
  f.code.disabled = false;
  document.getElementById('accountSubmitBtn').textContent = 'Simpan Akun';
  document.getElementById('accountCancelBtn').style.display = 'none';
  toast('Edit dibatalkan');
}

async function onSubmitAccount(e) {
  e.preventDefault();
  const f = e.target;
  const btn = f.querySelector('button[type=submit]');
  btn.disabled = true;
  try {
    if (state.editingAccountId) {
      await updateAccount(state.editingAccountId, {
        name: f.name.value.trim(),
        type: f.type.value,
        normal_balance: f.normal_balance.value
      });
      toast('Akun berhasil diperbarui');
    } else {
      await createAccount({
        code: normalizeAccountCode(f.code.value),
        name: f.name.value.trim(),
        type: f.type.value,
        normal_balance: f.normal_balance.value
      });
      toast('Akun berhasil disimpan');
    }
    state.editingAccountId = null;
    f.reset();
    f.code.disabled = false;
    document.getElementById('accountSubmitBtn').textContent = 'Simpan Akun';
    document.getElementById('accountCancelBtn').style.display = 'none';
    await renderAccounts();
  } catch (err) {
    toast('Gagal simpan akun: ' + (err.message || err), true);
  } finally {
    btn.disabled = false;
  }
}

// ============================================================
// PARTNERS
// ============================================================
// v11.77 — label tipe partner (production punya 'both' = customer + vendor)
const PARTNER_TYPE_LABEL = {
  customer: 'Customer',
  vendor: 'Vendor',
  both: 'Customer & Vendor',
  third_party: 'Pihak Ketiga'
};

// v11.92 — alamat 3 baris + contact person, semuanya opsional.
// Baris yang kosong dilewati; kalau ketiganya kosong tampil "—".
function partnerAddressHtml(p) {
  const lines = [p.address, p.address2, p.address3]
    .map(v => String(v ?? '').trim())
    .filter(Boolean);
  const alamat = lines.length ? lines.map(esc).join('<br>') : '—';
  const kontak = String(p.contact_person ?? '').trim();
  return alamat + (kontak
    ? `<div style="font-size:12px;color:#6b7280;margin-top:2px;">CP: ${esc(kontak)}</div>`
    : '');
}

// v11.92.3 — nama cetak: `legal_name` (nama lengkap untuk Invoice & DO).
// Kalau kosong, dokumen memakai `name`, jadi partner lama tetap aman.
function partnerPrintName(p) {
  return String(p.legal_name ?? '').trim() || String(p.name ?? '');
}

// Nama di Daftar Partner: tampilkan nama pendek + baris kecil nama cetak
// HANYA kalau berbeda (supaya kelihatan mana yang akan muncul di dokumen).
function partnerNameHtml(p) {
  const cetak = partnerPrintName(p);
  if (cetak === String(p.name ?? '').trim()) return esc(p.name);
  return `${esc(p.name)}<div style="font-size:12px;color:#6b7280;margin-top:2px;">Cetak: ${esc(cetak)}</div>`;
}

async function renderPartners() {
  try {
    const rows = await listPartners();
    state.partners = rows;     // v11.93 — dipakai judul kartu Lokasi Pengiriman
  } catch (err) {
    toast('Gagal memuat partner: ' + err.message, true);
    return;
  }
  paintPartners();
}

// v11.130 — gambar ulang Daftar Partner sesuai isi kotak cari.
// Yang dicari: kode, nama, nama cetak, tipe, telepon, email, alamat,
// contact person — jadi ketik "bitung andi" pun tetap ketemu.
function paintPartners() {
  const tb = document.getElementById('tbody-partners');
  const q = searchQuery('search-partners');
  const rows = state.partners.filter(p => matchesQuery(q, [
    p.code, p.name, p.legal_name, PARTNER_TYPE_LABEL[p.type] || p.type,
    p.phone, p.email, p.address, p.address2, p.address3, p.contact_person
  ]));
  setCount('count-partners', rows.length, state.partners.length, 'partner');

  tb.innerHTML = rows.map(p => `
      <tr class="pf-row" data-partner-id="${p.id}" title="Klik untuk membuka kartu profil partner">
        <td data-label="Kode">${esc(p.code || '—')}</td>
        <td data-label="Nama">${partnerNameHtml(p)}</td>
        <td data-label="Tipe">${esc(PARTNER_TYPE_LABEL[p.type] || p.type)}</td>
        <td data-label="Telepon">${esc(p.phone || '—')}</td>
        <td data-label="Email">${esc(p.email || '—')}</td>
        <td data-label="Alamat / Kontak">${partnerAddressHtml(p)}</td>
        <td data-label="Aksi">
          ${canEdit()
            ? `<button class="btn btn-sm btn-edit-partner" data-id="${p.id}">Edit</button>
               <button class="btn btn-sm btn-ship-partner" data-id="${p.id}" title="Atur lokasi pengiriman (alamat kirim) partner ini">Lokasi</button>`
            : `<span style="color:#9ca3af;">—</span>`}
        </td>
      </tr>
    `).join('') || `<tr><td colspan="7" style="text-align:center;color:#9ca3af;">${
      q ? 'Tidak ada partner yang cocok dengan pencarian' : 'Belum ada partner'}</td></tr>`;

  tb.querySelectorAll('.btn-edit-partner').forEach(btn => {
    btn.addEventListener('click', () => startEditPartner(Number(btn.dataset.id)));
  });
  // v11.93 — buka kartu "Lokasi Pengiriman" untuk partner ini.
  tb.querySelectorAll('.btn-ship-partner').forEach(btn => {
    btn.addEventListener('click', () => openShipAddresses(Number(btn.dataset.id)));
  });
  // v11.132 — klik baris (selain tombol Aksi) membuka kartu profil partner.
  tb.querySelectorAll('tr[data-partner-id]').forEach(tr => {
    tr.addEventListener('click', (ev) => {
      if (ev.target.closest('button')) return;
      openPartnerCard(Number(tr.dataset.partnerId));
    });
  });
}

async function startEditPartner(id) {
  try {
    const rows = await listPartners();
    const p = rows.find(x => x.id === id);
    if (!p) { toast('Partner tidak ditemukan', true); return; }

    const f = document.getElementById('form-partner');
    f.code.value = p.code || '';
    f.name.value = p.name || '';
    f.type.value = p.type || '';
    f.phone.value = p.phone || '';
    f.email.value = p.email || '';
    // v11.92 — alamat 3 baris + contact person (opsional).
    // v11.92.3 — nama cetak (legal_name) untuk Invoice & DO.
    // Dijaga dengan if() supaya tetap aman kalau HTML lama masih ter-cache.
    if (f.legal_name)     f.legal_name.value     = p.legal_name || '';
    if (f.address)        f.address.value        = p.address || '';
    if (f.address2)       f.address2.value       = p.address2 || '';
    if (f.address3)       f.address3.value       = p.address3 || '';
    if (f.contact_person) f.contact_person.value = p.contact_person || '';

    state.editingPartnerId = id;
    document.getElementById('partnerSubmitBtn').textContent = 'Simpan Perubahan';
    document.getElementById('partnerCancelBtn').style.display = 'inline-block';

    // v11.80 — partner lama yang kodenya masih kosong: isi dengan nomor baru
    // yang belum dipakai supaya saat disimpan langsung punya kode.
    if (!f.code.value) {
      try {
        f.code.value = await suggestPartnerCode(f.type.value);
        state.suggestedPartnerCode = f.code.value;
      } catch (e) {
        console.warn('[master] gagal membuat kode partner otomatis:', e?.message || e);
      }
    }

    f.scrollIntoView({ behavior: 'smooth', block: 'center' });
  } catch (err) {
    toast('Gagal memuat partner: ' + (err.message || err), true);
  }
}

function cancelEditPartner() {
  state.editingPartnerId = null;
  const f = document.getElementById('form-partner');
  f.reset();
  document.getElementById('partnerSubmitBtn').textContent = 'Simpan Partner';
  document.getElementById('partnerCancelBtn').style.display = 'none';
  prefillPartnerCode(true);     // v11.80.1 - kode otomatis berikutnya
  toast('Edit dibatalkan');
}

async function onSubmitPartner(e) {
  e.preventDefault();
  const f = e.target;
  const btn = f.querySelector('button[type=submit]');
  btn.disabled = true;
  try {
    const payload = {
      code: f.code.value.trim() || null,
      name: f.name.value.trim(),
      type: f.type.value,
      phone: f.phone.value.trim() || null,
      email: f.email.value.trim() || null
    };

    // v11.92 — alamat 3 baris + contact person (opsional, boleh kosong).
    // v11.92.3 — nama cetak (legal_name); kosong = dokumen pakai `name`.
    // Dikirim hanya kalau field-nya ada, supaya tidak error saat HTML lama
    // masih ter-cache.
    if (f.legal_name)     payload.legal_name     = f.legal_name.value.trim()     || null;
    if (f.address)        payload.address        = f.address.value.trim()        || null;
    if (f.address2)       payload.address2       = f.address2.value.trim()       || null;
    if (f.address3)       payload.address3       = f.address3.value.trim()       || null;
    if (f.contact_person) payload.contact_person = f.contact_person.value.trim() || null;

    // v11.80 — kode WAJIB ada dan tidak boleh sama dengan partner lain.
    // Kalau kotak kode dikosongkan manual, diisi ulang otomatis (bukan NULL).
    if (!payload.code) {
      payload.code = await suggestPartnerCode(payload.type);
      f.code.value = payload.code;
    }
    if (await isPartnerCodeUsed(payload.code, state.editingPartnerId)) {
      toast(`Kode ${payload.code} sudah dipakai partner lain`, true);
      return;
    }

    if (state.editingPartnerId) {
      await updatePartner(state.editingPartnerId, payload);
      toast('Partner berhasil diperbarui');
    } else {
      await createPartner(payload);
      toast('Partner berhasil disimpan');
    }

    state.editingPartnerId = null;
    state.suggestedPartnerCode = '';
    f.reset();
    document.getElementById('partnerSubmitBtn').textContent = 'Simpan Partner';
    document.getElementById('partnerCancelBtn').style.display = 'none';
    await renderPartners();
    await prefillPartnerCode(true);   // v11.80.1 — siapkan kode untuk partner berikutnya
  } catch (err) {
    const dup = err.code === '23505' || /duplicate|sudah ada|sudah dipakai/i.test(err.message || '');
    const kolomLegal = /legal_name/i.test(err.message || '');
    const kolomBaru = /address2|address3|contact_person/i.test(err.message || '');
    toast(kolomLegal
      ? 'Kolom Nama di dokumen (legal_name) belum ada. Jalankan SQL/SQL-v11.92.3-partner-legal-name.sql lebih dulu.'
      : kolomBaru
      ? 'Kolom Alamat 2/3 & Contact person belum ada. Jalankan SQL/SQL-v11.92-partner-alamat-contact.sql lebih dulu.'
      : dup
        ? `Gagal simpan partner: kode "${f.code.value.trim()}" sudah dipakai`
        : 'Gagal simpan partner: ' + (err.message || err), true);
  } finally {
    btn.disabled = false;
  }
}

// ============================================================
// v11.93 — LOKASI PENGIRIMAN PARTNER (satu partner, banyak alamat kirim)
// ============================================================
// Kartu ini terpisah dari form Partner: alamat utama/penagihan tetap di
// partners.address / address2 / address3, sedangkan daftar di sini adalah
// alamat KIRIM yang dipilih di Sales Order (sales_orders.ship_addr_id) dan
// dipakai cetakan Delivery Order / Invoice.
// RLS SQL-v11.93: lihat = semua login, tambah/ubah = admin & superadmin,
// hapus = superadmin. Karena itu pengelolaan hanya dibuka untuk admin+.
function shipAddrBadge(a) {
  const utama = a.is_default
    ? '<span style="background:#dbeafe;color:#1e40af;padding:2px 6px;border-radius:4px;font-weight:600;font-size:12px;">Utama</span>'
    : '';
  const aktif = a.is_active
    ? '<span style="background:#d1fae5;color:#065f46;padding:2px 6px;border-radius:4px;font-weight:600;font-size:12px;">Aktif</span>'
    : '<span style="background:#e5e7eb;color:#374151;padding:2px 6px;border-radius:4px;font-weight:600;font-size:12px;">Nonaktif</span>';
  return [utama, aktif].filter(Boolean).join(' ');
}

function shipAddrAlamatHtml(a) {
  const lines = [a.addr1, a.addr2, a.addr3]
    .map(v => String(v ?? '').trim())
    .filter(Boolean);
  return lines.length ? lines.map(esc).join('<br>') : '<span style="color:#9ca3af;">—</span>';
}

// Buka kartu lokasi untuk satu partner (tombol "Lokasi" di Daftar Partner).
async function openShipAddresses(partnerId) {
  const p = state.partners.find(x => Number(x.id) === Number(partnerId));
  if (!p) { toast('Partner tidak ditemukan', true); return; }

  state.shipPartnerId = Number(partnerId);
  // v11.130 — kotak cari lokasi dikosongkan saat pindah partner.
  const shipSearch = document.getElementById('search-ship-addr');
  if (shipSearch) shipSearch.value = '';
  document.getElementById('shipAddrTitle').textContent =
    `Lokasi Pengiriman — ${p.code || '—'} ${p.name || ''}`;
  document.getElementById('shipAddrMainAddress').innerHTML =
    'Alamat utama/penagihan (dipakai kalau Sales Order tidak memilih lokasi):<br>'
    + partnerAddressHtml(p);

  const card = document.getElementById('card-ship-addr');
  card.style.display = 'block';
  resetShipAddrForm();
  await renderShipAddresses();
  card.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function closeShipAddresses() {
  state.shipPartnerId = null;
  state.shipAddresses = [];
  document.getElementById('tbody-ship-addr').innerHTML = '';
  document.getElementById('card-ship-addr').style.display = 'none';
  // v11.130 — kotak cari lokasi dikosongkan saat kartu ditutup.
  const shipSearch = document.getElementById('search-ship-addr');
  if (shipSearch) shipSearch.value = '';
  resetShipAddrForm();
}

async function renderShipAddresses() {
  const tb = document.getElementById('tbody-ship-addr');
  if (!state.shipPartnerId) { tb.innerHTML = ''; return; }
  try {
    state.shipAddresses = await listShipAddresses(state.shipPartnerId);
  } catch (err) {
    const belumAda = /does not exist|schema cache|Could not find the table/i.test(err.message || '');
    tb.innerHTML = `<tr><td colspan="6" style="text-align:center;color:#b91c1c;">${
      belumAda
        ? 'Tabel lokasi pengiriman belum ada. Jalankan <b>SQL/SQL-v11.93-partner-lokasi-pengiriman.sql</b> lebih dulu.'
        : 'Gagal memuat lokasi pengiriman: ' + esc(err.message || err)}</td></tr>`;
    return;
  }
  paintShipAddresses();
}

// v11.130 — gambar ulang daftar Lokasi Pengiriman sesuai isi kotak cari.
function paintShipAddresses() {
  const tb = document.getElementById('tbody-ship-addr');
  if (!state.shipPartnerId) { tb.innerHTML = ''; return; }
  const q = searchQuery('search-ship-addr');
  const rows = state.shipAddresses.filter(a => matchesQuery(q, [
    a.label, a.addr1, a.addr2, a.addr3, a.contact_person, a.phone, a.note
  ]));
  setCount('count-ship-addr', rows.length, state.shipAddresses.length, 'lokasi');

  tb.innerHTML = rows.map(a => `
      <tr data-ship-id="${a.id}">
        <td data-label="Label">${esc(a.label)}</td>
        <td data-label="Alamat">${shipAddrAlamatHtml(a)}</td>
        <td data-label="Kontak">${esc(a.contact_person || '—')}</td>
        <td data-label="Telepon">${esc(a.phone || '—')}</td>
        <td data-label="Status">${shipAddrBadge(a)}</td>
        <td data-label="Aksi">
          <button class="btn btn-sm btn-ship-edit" data-id="${a.id}">Ubah</button>
          <button class="btn btn-sm btn-ship-toggle" data-id="${a.id}" data-aktif="${a.is_active ? '0' : '1'}">${a.is_active ? 'Nonaktifkan' : 'Aktifkan'}</button>
          ${state.role === 'superadmin'
            ? `<button class="btn btn-sm btn-danger btn-ship-del" data-id="${a.id}" title="Hapus permanen (superadmin)">Hapus</button>`
            : ''}
        </td>
      </tr>
    `).join('') || `<tr><td colspan="6" style="text-align:center;color:#9ca3af;">${
      q ? 'Tidak ada lokasi yang cocok dengan pencarian'
        : 'Belum ada lokasi pengiriman. Tambahkan di bawah (mis. gudang / pabrik tujuan).'}</td></tr>`;

  tb.querySelectorAll('.btn-ship-edit').forEach(btn => {
    btn.addEventListener('click', () => startEditShipAddress(Number(btn.dataset.id)));
  });
  tb.querySelectorAll('.btn-ship-toggle').forEach(btn => {
    btn.addEventListener('click', () => toggleShipAddress(Number(btn.dataset.id), btn.dataset.aktif === '1'));
  });
  tb.querySelectorAll('.btn-ship-del').forEach(btn => {
    btn.addEventListener('click', () => removeShipAddress(Number(btn.dataset.id)));
  });
}

function startEditShipAddress(id) {
  const a = state.shipAddresses.find(x => Number(x.id) === id);
  if (!a) { toast('Lokasi tidak ditemukan', true); return; }

  const f = document.getElementById('form-ship-addr');
  f.ship_id.value        = a.id;
  f.label.value          = a.label || '';
  f.contact_person.value = a.contact_person || '';
  f.phone.value          = a.phone || '';
  f.addr1.value          = a.addr1 || '';
  f.addr2.value          = a.addr2 || '';
  f.addr3.value          = a.addr3 || '';
  f.note.value           = a.note || '';
  f.is_default.checked   = !!a.is_default;
  f.is_active.checked    = !!a.is_active;

  state.editingShipAddrId = id;
  document.getElementById('shipAddrSubmitBtn').textContent = 'Simpan Perubahan';
  document.getElementById('shipAddrCancelBtn').style.display = 'inline-block';
  f.scrollIntoView({ behavior: 'smooth', block: 'center' });
  f.label.focus();
}

function resetShipAddrForm() {
  state.editingShipAddrId = null;
  const f = document.getElementById('form-ship-addr');
  if (!f) return;
  f.reset();
  f.ship_id.value      = '';
  f.is_default.checked = false;
  f.is_active.checked  = true;
  document.getElementById('shipAddrSubmitBtn').textContent = 'Tambah Lokasi';
  document.getElementById('shipAddrCancelBtn').style.display = 'none';
}

async function onSubmitShipAddr(e) {
  e.preventDefault();
  const f = e.target;
  if (!state.shipPartnerId) {
    toast('Pilih partner dulu (tombol Lokasi di Daftar Partner)', true);
    return;
  }

  const payload = {
    label:          f.label.value,
    contact_person: f.contact_person.value,
    phone:          f.phone.value,
    addr1:          f.addr1.value,
    addr2:          f.addr2.value,
    addr3:          f.addr3.value,
    note:           f.note.value,
    is_default:     f.is_default.checked,
    is_active:      f.is_active.checked
  };
  if (!payload.label.trim()) {
    toast('Label lokasi wajib diisi', true);
    f.label.focus();
    return;
  }

  const btn = f.querySelector('button[type=submit]');
  btn.disabled = true;
  try {
    if (state.editingShipAddrId) {
      await updateShipAddress(state.editingShipAddrId, payload);
      toast('Lokasi pengiriman diperbarui');
    } else {
      await createShipAddress(Object.assign({ partner_id: state.shipPartnerId }, payload));
      toast('Lokasi pengiriman ditambahkan');
    }
    resetShipAddrForm();
    await renderShipAddresses();
  } catch (err) {
    const msg = String(err.message || err);
    const dup = err.code === '23505' || /duplicate key|23505/i.test(msg);
    const belumAda = /does not exist|schema cache|Could not find the table/i.test(msg);
    toast(dup
      ? 'Label lokasi itu sudah dipakai partner ini. Pakai label lain, mis. "Lokasi 3 - ...".'
      : belumAda
        ? 'Tabel lokasi pengiriman belum ada. Jalankan SQL/SQL-v11.93-partner-lokasi-pengiriman.sql lebih dulu.'
        : 'Gagal simpan lokasi pengiriman: ' + msg, true);
  } finally {
    btn.disabled = false;
  }
}

async function toggleShipAddress(id, activate) {
  const a = state.shipAddresses.find(x => Number(x.id) === id);
  if (!a) return;
  if (!activate && !confirm(`Nonaktifkan lokasi "${a.label}"?\n\n`
    + 'Lokasi tidak muncul lagi di pilihan Sales Order baru, tetapi SO lama yang '
    + 'memakainya tetap sah. Data lokasi tidak dihapus.')) return;
  try {
    await setShipAddressActive(id, activate);
    toast(activate ? '✓ Lokasi pengiriman diaktifkan' : '✓ Lokasi pengiriman dinonaktifkan');
    if (!activate && state.editingShipAddrId === id) resetShipAddrForm();
    await renderShipAddresses();
  } catch (err) {
    toast('Gagal mengubah status lokasi: ' + (err.message || err), true);
  }
}

async function removeShipAddress(id) {
  const a = state.shipAddresses.find(x => Number(x.id) === id);
  if (!a) return;
  if (!confirm(`Hapus PERMANEN lokasi "${a.label}"?\n\n`
    + 'Sebaiknya pakai "Nonaktifkan". Kalau dihapus, Sales Order yang memakai '
    + 'lokasi ini kembali memakai alamat utama partner.')) return;
  try {
    await deleteShipAddress(id);
    toast('Lokasi pengiriman dihapus');
    if (state.editingShipAddrId === id) resetShipAddrForm();
    await renderShipAddresses();
  } catch (err) {
    const msg = String(err.message || err);
    toast(/row-level security|permission denied|violates row-level/i.test(msg)
      ? 'Hanya superadmin yang boleh menghapus lokasi. Gunakan Nonaktifkan.'
      : 'Gagal menghapus lokasi: ' + msg, true);
  }
}

// ============================================================
// ITEMS
// ============================================================
async function renderItems() {
  try {
    const rows = await listItems();
    state.items = rows;   // v11.55.0 — cache untuk form edit
  } catch (err) {
    toast('Gagal memuat item: ' + err.message, true);
    return;
  }
  paintItems();
}

// v11.130 — gambar ulang Daftar Item sesuai isi kotak cari (SKU/nama/satuan).
function paintItems() {
  const tb = document.getElementById('tbody-items');
  const q = searchQuery('search-items');
  // v11.132 — pencarian juga mencakup nama beli & label kemasan lama.
  // v11.166 — nama_jual tidak lagi dicari (fitur nama jual dihentikan).
  const rows = state.items.filter(i => matchesQuery(q, [
    i.sku, i.name, i.unit, i.nama_beli, i.packaging_nama
  ]));
  setCount('count-items', rows.length, state.items.length, 'item');

  tb.innerHTML = rows.map(i => `
      <tr class="pf-row" data-item-id="${i.id}" title="Klik untuk membuka kartu profil item">
        <td data-label="SKU">${esc(i.sku)}</td>
        <td data-label="Nama">${itemNameHtml(i)}</td>
        <td data-label="Satuan">${esc(i.unit)}</td>
        <td data-label="Stok">${Number(i.stock_qty).toLocaleString('id-ID')}</td>
        <td data-label="Avg Cost">${fmtMoney(i.avg_cost)}</td>
        <td data-label="Aksi">
          ${state.canEditItem
            ? `<button class="btn btn-sm btn-edit-item" data-id="${i.id}" title="Ubah data item (nama, kemasan, min stok)">Edit</button>`
            : `<span style="color:#9ca3af;">—</span>`}
        </td>
      </tr>
    `).join('') || `<tr><td colspan="6" style="text-align:center;color:#9ca3af;">${
      q ? 'Tidak ada item yang cocok dengan pencarian' : 'Belum ada item'}</td></tr>`;

  tb.querySelectorAll('.btn-edit-item').forEach(btn => {
    btn.addEventListener('click', () => startEditItem(Number(btn.dataset.id)));
  });
  // v11.132 — klik baris (selain tombol Aksi) membuka kartu profil item.
  tb.querySelectorAll('tr[data-item-id]').forEach(tr => {
    tr.addEventListener('click', (ev) => {
      if (ev.target.closest('button')) return;
      openItemCard(Number(tr.dataset.itemId));
    });
  });
}

// v11.55.0 — EDIT ITEM (admin+). v11.134: bukan hanya nama.
// SKU tetap TERKUNCI: dipakai sebagai referensi dokumen & cetakan.
// Satuan dasar juga TERKUNCI: angka stok, HPP, dan isi kemasan lama dihitung
// dalam satuan ini; mengubahnya membuat laporan & kartu stok lama salah baca.
// Yang boleh diubah: nama, nama dokumen beli, min stok, dan kemasan
// (label + isi kg/ltr). Stok & HPP tidak pernah dikirim dari form ini.
function packNum(v) {
  const s = String(v ?? '').trim().replace(',', '.');
  if (!s) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

// Isi form item -> payload createItem()/updateItemDetail().
function itemPayloadFromForm(f) {
  return {
    name: f.name.value.trim(),
    nama_beli: f.nama_beli.value.trim() || null,
    min_stock: packNum(f.min_stock.value) ?? 0,
    packaging_nama: f.packaging_nama.value.trim() || null,
    packaging_isi_kg: packNum(f.packaging_isi_kg.value),
    packaging_isi_ltr: packNum(f.packaging_isi_ltr.value)
  };
}

// Kembalikan form item ke mode "Tambah Item".
function resetItemForm() {
  state.editingItemId = null;
  const f = document.getElementById('form-item');
  f.reset();
  f.sku.disabled = false;
  f.unit.disabled = false;
  f.unit.value = 'pcs';
  f.min_stock.value = 0;
  const pick = document.getElementById('itemSkuPick');
  if (pick) { pick.disabled = false; pick.value = ''; }   // v11.161
  document.getElementById('itemSubmitBtn').textContent = 'Simpan Item';
  document.getElementById('itemCancelBtn').style.display = 'none';
  document.getElementById('itemEditInfo').style.display = 'none';
  document.getElementById('itemFormTitle').textContent = 'Tambah Item';
}

async function startEditItem(id) {
  try {
    const it = state.items.find(x => Number(x.id) === id);
    if (!it) { toast('Item tidak ditemukan', true); return; }

    const f = document.getElementById('form-item');
    f.sku.value = it.sku || '';
    f.name.value = it.name || '';
    f.unit.value = it.unit || 'pcs';
    f.min_stock.value = Number(it.min_stock) || 0;
    f.nama_beli.value = it.nama_beli || '';
    f.packaging_nama.value = it.packaging_nama || '';
    f.packaging_isi_kg.value = it.packaging_isi_kg ?? '';
    f.packaging_isi_ltr.value = it.packaging_isi_ltr ?? '';

    // Hanya SKU & satuan dasar yang dikunci saat edit.
    f.sku.disabled = true;
    f.unit.disabled = true;
    const skuPick = document.getElementById('itemSkuPick');   // v11.161
    if (skuPick) { skuPick.disabled = true; skuPick.value = ''; }

    state.editingItemId = id;
    document.getElementById('itemFormTitle').textContent = 'Edit Data Item';
    document.getElementById('itemSubmitBtn').textContent = 'Simpan Perubahan';
    document.getElementById('itemCancelBtn').style.display = 'inline-block';
    document.getElementById('itemEditInfo').style.display = 'block';
    document.getElementById('itemEditInfo').textContent =
      `Mode edit: ${it.sku} — nama, nama dokumen beli, min stok, dan kemasan bisa diubah. `
      + `SKU & satuan dasar terkunci (${it.unit || 'pcs'}).`;

    f.scrollIntoView({ behavior: 'smooth', block: 'center' });
    f.name.focus();
    f.name.select?.();
  } catch (err) {
    toast('Gagal memuat item: ' + (err.message || err), true);
  }
}

function cancelEditItem() {
  resetItemForm();
  prefillItemSku();        // v11.80 — SKU otomatis berikutnya
  toast('Edit dibatalkan');
}

async function onSubmitItem(e) {
  e.preventDefault();
  const f = e.target;
  const btn = f.querySelector('button[type=submit]');
  btn.disabled = true;
  let reopenId = null;          // v11.134 — kartu profil dibuka lagi setelah edit
  try {
    // v11.170 — kemasan lama (Isi Kemasan kg/ltr) hanya berlaku untuk satuan
    // kg/ltr. Satuan lain (mis. pcs) ditampilkan apa adanya tanpa drum/kg.
    const unitNow = String(f.unit.value || '').trim().toLowerCase();
    const isPackUnit = unitNow === 'ltr' || unitNow === 'liter' || unitNow === 'lt'
      || unitNow === 'kg' || unitNow === 'kilogram' || unitNow === 'kgs' || unitNow === 'kilo';
    if (!isPackUnit && (f.packaging_isi_kg.value.trim() || f.packaging_isi_ltr.value.trim())) {
      throw new Error(
        `Satuan ${f.unit.value || 'pcs'} tidak memakai Isi Kemasan (kg)/(ltr) — kosongkan kolom isi kemasan. `
        + 'Kemasan bernama untuk satuan ini diatur lewat "Opsi kemasan" di kartu item.'
      );
    }
    if (state.editingItemId) {
      // v11.134 — mode edit: RPC update_item_master (nama, nama dokumen, min
      // stok, kemasan). SKU & satuan tidak ikut dikirim sama sekali.
      reopenId = state.editingItemId;
      await updateItemDetail({ id: reopenId, ...itemPayloadFromForm(f) });
      toast('Data item berhasil diperbarui');
    } else {
      // v11.80 — SKU wajib ada dan tidak boleh sama dengan item lain.
      // Kalau kotak SKU dikosongkan manual, diisi ulang otomatis berurut.
      let sku = f.sku.value.trim();
      if (!sku) {
        sku = await suggestItemSku();
        f.sku.value = sku;
      }
      if (await isItemSkuUsed(sku)) {
        toast(`SKU ${sku} sudah dipakai item lain`, true);
        return;
      }
      await createItem({
        sku,
        unit: f.unit.value.trim() || 'pcs',
        ...itemPayloadFromForm(f)
      });
      toast('Item berhasil disimpan');
    }
    resetItemForm();
    await renderItems();
    await prefillItemSku();       // v11.80 — SKU berikutnya untuk item baru
    // v11.134 — kalau Edit dipicu dari kartu profil, buka lagi kartunya
    // supaya pengguna langsung melihat hasil perubahan.
    if (reopenId) openItemCard(reopenId);
  } catch (err) {
    const dup = err.code === '23505' || /duplicate|sudah ada|sudah dipakai/i.test(err.message || '');
    toast(dup
      ? `Gagal simpan item: SKU "${f.sku.value.trim()}" sudah dipakai`
      : 'Gagal simpan item: ' + (err.message || err), true);
  } finally {
    btn.disabled = false;
  }
}


// ============================================================================
// v11.132 — KARTU PROFIL (drawer kanan) UNTUK ITEM & PARTNER
// ============================================================================
// Kenapa kartu (bukan langsung form): daftar master hanya memuat beberapa
// kolom, sehingga banyak data penting (nama beli/jual, isi kemasan, katalog
// sales, lokasi kirim, dll) tidak pernah terlihat. Dengan klik baris, semua
// isi master tampil di satu tempat, dan tombol Edit mengisi form yang sudah
// ada (tidak ada form kedua yang bisa berbeda isi).
//
// Opsi kemasan (v11.132) khusus item: satu item = satu sumber stok & HPP,
// tetapi boleh dijual dengan beberapa kemasan bernama sendiri
// (public.item_packagings lewat RPC SQL-v11.132).
// ============================================================================

const PF_EMPTY = '<span style="color:#9ca3af;">—</span>';

// Satu baris <dt>/<dd> kartu profil.
function pfRow(label, value) {
  const isi = (value === null || value === undefined || value === '')
    ? PF_EMPTY
    : value;
  return `<dt>${esc(label)}</dt><dd>${isi}</dd>`;
}

function fmtNum(v, maxFrac = 4) {
  return Number(v || 0).toLocaleString('id-ID', { maximumFractionDigits: maxFrac });
}

function pfBadge(text, jenis = '') {
  return `<span class="pf-badge ${jenis}">${esc(text)}</span>`;
}

// Nama item di daftar: kalau nama beli berbeda, tampilkan sebagai baris kecil
// supaya kelihatan produk itu dibeli dengan nama lain.
// v11.166 — baris "Jual: ..." DIHAPUS (nama_jual hanya arsip, tidak dipakai UI).
function itemNameHtml(i) {
  const beli = String(i.nama_beli ?? '').trim();
  let extra = '';
  if (beli && beli !== String(i.name ?? '').trim()) {
    extra += `<div style="font-size:12px;color:#9ca3af;margin-top:2px;">Beli: ${esc(beli)}</div>`;
  }
  return esc(i.name) + extra;
}

// Kemasan LAMA (kolom items.packaging_*) — tetap ditampilkan sebagai rujukan
// karena SO versi sekarang (so_pack_info) masih membacanya.
function legacyPackInfo(it) {
  const unit = String(it?.unit ?? '').trim();
  const isLtr = ['ltr', 'liter', 'lt'].includes(unit.toLowerCase());
  const isi = Number(isLtr ? it?.packaging_isi_ltr : it?.packaging_isi_kg) || 0;
  return {
    label: String(it?.packaging_nama ?? '').trim() || '',
    isi: isi > 0 ? isi : 0,
    unit: unit || 'pcs'
  };
}

function openProfile() {
  const drawer  = document.getElementById('profileDrawer');
  const back    = document.getElementById('profileBackdrop');
  if (!drawer || !back) return false;
  drawer.classList.add('open');
  back.classList.add('show');
  drawer.setAttribute('aria-hidden', 'false');
  document.body.style.overflow = 'hidden';
  return true;
}

function closeProfile() {
  const drawer = document.getElementById('profileDrawer');
  const back   = document.getElementById('profileBackdrop');
  if (drawer) {
    drawer.classList.remove('open');
    drawer.setAttribute('aria-hidden', 'true');
  }
  if (back) back.classList.remove('show');
  document.body.style.overflow = '';

  state.profileType = null;
  state.profileItemId = null;
  state.profilePartnerId = null;
  state.packagings = [];
  state.editingPackId = null;
  const body = document.getElementById('profileBody');
  if (body) body.innerHTML = '';
}



// ------------------------------------------------------------
// KARTU ITEM
// ------------------------------------------------------------
async function openItemCard(itemId) {
  const it = state.items.find(x => Number(x.id) === Number(itemId));
  if (!it) { toast('Item tidak ditemukan', true); return; }

  const drawer = document.getElementById('profileDrawer');
  const body   = document.getElementById('profileBody');
  if (!drawer || !body) {
    toast('master.html masih versi lama (cache browser). Muat ulang dengan Ctrl+F5.', true);
    return;
  }

  state.profileType = 'item';
  state.profileItemId = Number(itemId);
  state.profilePartnerId = null;
  state.editingPackId = null;
  state.packagings = [];

  document.getElementById('profileKicker').textContent = 'Profil Item';
  document.getElementById('profileTitle').textContent = `${it.sku} — ${it.name}`;
  document.getElementById('profileSubtitle').textContent =
    `Sumber stok & HPP untuk semua kemasan/nama jual di bawah. Satuan dasar: ${it.unit || 'pcs'}.`;

  body.innerHTML = itemCardHtml(it);
  if (!openProfile()) return;

  const editBtn = document.getElementById('pfEditItemBtn');
  if (editBtn) {
    editBtn.addEventListener('click', () => {
      closeProfile();
      startEditItem(Number(it.id));
    });
  }

  fillCardSalesInfo(it);          // kategori katalog (tidak menunggu)
  fillCardUsageInfo(it);          // rincian pemakaian (izin item.delete)
  await renderCardPackagings();   // butuh RPC kemasan
}

function itemCardHtml(it) {
  const stok   = Number(it.stock_qty) || 0;
  const min    = Number(it.min_stock) || 0;
  const hpp    = Number(it.avg_cost) || 0;
  const nilai  = stok * hpp;
  const unit   = String(it.unit || 'pcs');
  const leg    = legacyPackInfo(it);

  const stokBadge = (min > 0 && stok <= min)
    ? pfBadge(stok <= 0 ? 'Stok habis' : 'Di bawah minimum', 'warn')
    : pfBadge('Aman', 'aktif');
  const aktifBadge = it.is_active === false
    ? pfBadge('Nonaktif', 'nonaktif')
    : pfBadge('Aktif', 'aktif');

  const legacyHtml = leg.isi > 0
    ? `<dl class="pf-grid" style="margin-top:6px;">
         ${pfRow('Label lama', esc(leg.label || 'Drum'))}
         ${pfRow('Isi lama', `${fmtNum(leg.isi)} ${esc(leg.unit)}`)}
       </dl>
       <p class="pf-note">Kolom kemasan lama di <code>items</code> masih dipakai
       Sales Order versi sekarang. Kemasan tambahan di bawah ini dipakai mulai
       versi SO berikutnya; stok tetap dihitung per item.</p>`
    : '';

  return `
    <section class="pf-section">
      <h4>Identitas</h4>
      <dl class="pf-grid">
        ${pfRow('SKU', esc(it.sku))}
        ${pfRow('Nama', esc(it.name))}
        ${pfRow('Nama beli', it.nama_beli ? esc(it.nama_beli) : '')}
        ${pfRow('Satuan dasar', esc(unit))}
        ${pfRow('Status', aktifBadge)}
      </dl>
      <div class="pf-actions" style="margin-top:10px;">
        ${state.canEditItem
          ? `<button type="button" class="btn btn-sm btn-primary" id="pfEditItemBtn">Edit data item</button>`
          : `<span class="pf-note">Akun Anda hanya bisa melihat data item.</span>`}
      </div>
    </section>

    <section class="pf-section">
      <h4>Stok &amp; HPP</h4>
      <dl class="pf-grid">
        ${pfRow(`Stok (${esc(unit)})`, fmtNum(stok))}
        ${pfRow(`Min stok (${esc(unit)})`, fmtNum(min))}
        ${pfRow('Status stok', stokBadge)}
        ${pfRow('HPP rata-rata / ' + esc(unit), fmtMoney(hpp))}
        ${pfRow('Nilai stok', fmtMoney(nilai))}
      </dl>
    </section>

    <section class="pf-section">
      <h4>Katalog sales</h4>
      <div id="pfSalesInfo" class="pf-empty">Memuat katalog…</div>
    </section>

    <section class="pf-section">
      <h4>Opsi kemasan &amp; nama jual</h4>
      <p class="pf-note">Satu item boleh dijual dalam beberapa kemasan. Isi kemasan
        dihitung dalam satuan dasar <b>${esc(unit)}</b>, jadi stok, HPP, dan jurnal
        tetap satu sumber.</p>
      <div id="pfPackWrap" class="pf-empty">Memuat kemasan…</div>
      <div id="pfPackFormWrap"></div>
      ${legacyHtml}
    </section>

    <section class="pf-section">
      <h4>Dipakai di</h4>
      <div id="pfUsageInfo" class="pf-empty">Memuat…</div>
    </section>
  `;
}



// ------------------------------------------------------------
// OPSI KEMASAN DI KARTU ITEM
// ------------------------------------------------------------
async function renderCardPackagings() {
  const wrap     = document.getElementById('pfPackWrap');
  const formWrap = document.getElementById('pfPackFormWrap');
  const itemId   = state.profileItemId;
  if (!wrap || !itemId) return;

  wrap.className = 'pf-empty';
  wrap.textContent = 'Memuat kemasan…';
  try {
    state.packagings = await listItemPackagings(itemId);
  } catch (err) {
    wrap.className = '';
    wrap.innerHTML = `<div style="font-size:12px;color:#b91c1c;">${esc(err.message || err)}</div>`;
    if (formWrap) formWrap.innerHTML = '';
    return;
  }
  paintCardPackagings();
}

function packStatusHtml(p) {
  const badges = [];
  if (p.is_default) badges.push(pfBadge('Utama', 'utama'));
  badges.push(p.is_active ? pfBadge('Aktif', 'aktif') : pfBadge('Nonaktif', 'nonaktif'));
  return badges.join(' ');
}

function packPriceHtml(p) {
  const idr = p.price_idr == null ? null : Number(p.price_idr);
  const usd = p.price_usd == null ? null : Number(p.price_usd);
  const baris = [];
  if (idr != null && Number.isFinite(idr)) baris.push(fmtMoney(idr));
  if (usd != null && Number.isFinite(usd)) baris.push('USD ' + fmtNum(usd, 2));
  if (baris.length === 0) {
    return '<span style="color:#9ca3af;">ikut price list × isi</span>';
  }
  return baris.join('<br>');
}

function paintCardPackagings() {
  const wrap     = document.getElementById('pfPackWrap');
  const formWrap = document.getElementById('pfPackFormWrap');
  if (!wrap) return;

  const it   = state.items.find(x => Number(x.id) === Number(state.profileItemId));
  const unit = String(it?.unit || 'pcs');
  const rows = state.packagings || [];

  wrap.className = '';
  if (rows.length === 0) {
    wrap.innerHTML = `<p class="pf-empty">Belum ada opsi kemasan.
      ${state.canEditItem ? 'Tambahkan di bawah (mis. Drum 200 L, Jerigen 20 L).'
        : 'Hanya admin yang bisa menambah kemasan.'}</p>`;
  } else {
    wrap.innerHTML = `
      <!-- v11.140 scroll-head: judul kolom tetap terlihat saat daftar panjang -->
      <div class="table-wrap scroll-head">
        <table class="pf-table">
          <thead><tr>
            <th>Label</th><th>Nama jual</th><th>Isi</th><th>Harga</th><th>Status</th><th>Aksi</th>
          </tr></thead>
          <tbody>
            ${rows.map(p => `
              <tr>
                <td>${esc(p.label)}${p.note ? `<div style="font-size:11px;color:#9ca3af;">${esc(p.note)}</div>` : ''}</td>
                <td>${p.sell_name ? esc(p.sell_name) : '<span style="color:#9ca3af;">= nama item</span>'}</td>
                <td>${fmtNum(p.qty_in_base)} ${esc(p.base_unit || unit)}</td>
                <td>${packPriceHtml(p)}</td>
                <td>${packStatusHtml(p)}</td>
                <td>
                  ${state.canEditItem ? `
                    <button class="btn btn-sm btn-pack-edit" data-id="${p.id}">Ubah</button>
                    <button class="btn btn-sm btn-pack-toggle" data-id="${p.id}" data-aktif="${p.is_active ? '0' : '1'}">${p.is_active ? 'Nonaktifkan' : 'Aktifkan'}</button>
                    <button class="btn btn-sm btn-danger btn-pack-del" data-id="${p.id}">Hapus</button>
                  ` : '<span style="color:#9ca3af;">—</span>'}
                </td>
              </tr>
            `).join('')}
          </tbody>
        </table>
      </div>`;
  }

  if (formWrap) {
    formWrap.innerHTML = state.canEditItem ? packFormHtml(unit) : '';
  }

  wrap.querySelectorAll('.btn-pack-edit').forEach(btn => {
    btn.addEventListener('click', () => startEditPack(Number(btn.dataset.id)));
  });
  wrap.querySelectorAll('.btn-pack-toggle').forEach(btn => {
    btn.addEventListener('click', () => togglePack(Number(btn.dataset.id), btn.dataset.aktif === '1'));
  });
  wrap.querySelectorAll('.btn-pack-del').forEach(btn => {
    btn.addEventListener('click', () => removePack(Number(btn.dataset.id)));
  });

  if (formWrap) {
    const form = document.getElementById('pfPackForm');
    if (form) form.addEventListener('submit', onSubmitPack);
    const resetBtn = document.getElementById('pfPackResetBtn');
    if (resetBtn) {
      resetBtn.addEventListener('click', () => {
        resetPackForm();
        toast('Edit kemasan dibatalkan');
      });
    }
  }

  // Setelah render ulang, kembalikan mode edit kalau masih mengubah kemasan.
  if (state.editingPackId) startEditPack(state.editingPackId);
}



function packFormHtml(unit) {
  return `
    <form id="pfPackForm" class="pf-form" autocomplete="off">
      <h4 style="margin:0 0 8px;">${state.editingPackId ? 'Ubah kemasan' : 'Tambah kemasan'}</h4>
      <div class="grid">
        <div class="form-row"><label>Label kemasan *</label>
          <input name="label" maxlength="60" required placeholder="mis. Drum 200 L"></div>
        <div class="form-row"><label>Nama jual (opsional)</label>
          <input name="sell_name" maxlength="150" placeholder="mis. Sanmol Drum 200 L"></div>
        <div class="form-row"><label>Isi (${esc(unit)}) *</label>
          <input name="qty_in_base" type="number" step="0.0001" min="0.0001" required placeholder="mis. 200"></div>
        <div class="form-row"><label>Harga IDR / kemasan</label>
          <input name="price_idr" type="number" step="1" min="0" placeholder="opsional"></div>
        <div class="form-row"><label>Harga USD / kemasan</label>
          <input name="price_usd" type="number" step="0.01" min="0" placeholder="opsional"></div>
        <div class="form-row"><label>Urutan tampil</label>
          <input name="sort_order" type="number" step="1" value="10"></div>
        <div class="form-row"><label>Catatan</label>
          <input name="note" maxlength="200" placeholder="opsional"></div>
        <div class="form-row"><label>Status</label>
          <label class="pf-check"><input type="checkbox" name="is_default"> Kemasan utama (otomatis dipilih)</label>
          <label class="pf-check" style="margin-top:6px;"><input type="checkbox" name="is_active" checked> Aktif</label>
        </div>
      </div>
      <p class="pf-note">Isi kemasan dalam satuan dasar item (${esc(unit)}). Harga boleh
        dikosongkan; harga jual mengikuti price list × isi kemasan.</p>
      <div class="form-actions">
        <button type="submit" class="btn btn-primary btn-sm" id="pfPackSaveBtn">Simpan kemasan</button>
        <button type="button" class="btn btn-sm" id="pfPackResetBtn" style="display:none;">Batal edit</button>
      </div>
    </form>`;
}

function resetPackForm() {
  state.editingPackId = null;
  const form = document.getElementById('pfPackForm');
  if (form) {
    form.reset();
    if (form.is_active) form.is_active.checked = true;
    if (form.sort_order) form.sort_order.value = 10;
  }
  const saveBtn = document.getElementById('pfPackSaveBtn');
  if (saveBtn) saveBtn.textContent = 'Simpan kemasan';
  const resetBtn = document.getElementById('pfPackResetBtn');
  if (resetBtn) resetBtn.style.display = 'none';
  const judul = document.querySelector('#pfPackForm h4');
  if (judul) judul.textContent = 'Tambah kemasan';
}

function startEditPack(packId) {
  const p = (state.packagings || []).find(x => Number(x.id) === Number(packId));
  const form = document.getElementById('pfPackForm');
  if (!p || !form) return;

  state.editingPackId = Number(packId);
  form.label.value = p.label || '';
  form.sell_name.value = p.sell_name || '';
  form.qty_in_base.value = Number(p.qty_in_base) || '';
  form.price_idr.value = p.price_idr == null ? '' : Number(p.price_idr);
  form.price_usd.value = p.price_usd == null ? '' : Number(p.price_usd);
  form.sort_order.value = Number(p.sort_order) || 10;
  form.note.value = p.note || '';
  form.is_default.checked = !!p.is_default;
  form.is_active.checked = p.is_active !== false;

  const saveBtn = document.getElementById('pfPackSaveBtn');
  if (saveBtn) saveBtn.textContent = 'Simpan perubahan kemasan';
  const resetBtn = document.getElementById('pfPackResetBtn');
  if (resetBtn) resetBtn.style.display = 'inline-block';
  const judul = document.querySelector('#pfPackForm h4');
  if (judul) judul.textContent = `Ubah kemasan: ${p.label}`;

  form.label.focus();
  form.label.select?.();
}

async function onSubmitPack(e) {
  e.preventDefault();
  const form = e.target;
  const btn  = document.getElementById('pfPackSaveBtn');
  if (btn) btn.disabled = true;
  try {
    await saveItemPackaging({
      id: state.editingPackId,
      itemId: state.profileItemId,
      label: form.label.value,
      sellName: form.sell_name.value,
      qtyInBase: form.qty_in_base.value,
      priceIdr: form.price_idr.value === '' ? null : Number(form.price_idr.value),
      priceUsd: form.price_usd.value === '' ? null : Number(form.price_usd.value),
      isDefault: form.is_default.checked,
      isActive: form.is_active.checked,
      sortOrder: Number(form.sort_order.value) || 10,
      note: form.note.value
    });
    state.editingPackId = null;
    toast('Kemasan item disimpan');
    await renderCardPackagings();
  } catch (err) {
    toast(err.message || 'Gagal menyimpan kemasan', true);
  } finally {
    if (btn) btn.disabled = false;
  }
}

async function togglePack(packId, aktif) {
  try {
    await setItemPackagingActive(packId, aktif);
    toast(aktif ? 'Kemasan diaktifkan' : 'Kemasan dinonaktifkan');
    await renderCardPackagings();
  } catch (err) {
    toast(err.message || 'Gagal mengubah status kemasan', true);
  }
}

async function removePack(packId) {
  const p = (state.packagings || []).find(x => Number(x.id) === Number(packId));
  const label = p ? `${p.label} (${fmtNum(p.qty_in_base)} ${p.base_unit || ''})`.trim() : 'ini';
  if (!confirm(`Hapus kemasan "${label}"?\n\nStok, HPP, jurnal, dan dokumen lama TIDAK berubah `
             + '(dokumen menyimpan snapshot kemasan).')) return;
  try {
    await deleteItemPackaging(packId);
    if (Number(state.editingPackId) === Number(packId)) state.editingPackId = null;
    toast('Kemasan dihapus');
    await renderCardPackagings();
  } catch (err) {
    toast(err.message || 'Gagal menghapus kemasan', true);
  }
}



// ------------------------------------------------------------
// KATALOG SALES & PEMAKAIAN ITEM (pelengkap kartu item)
// ------------------------------------------------------------
async function fillCardSalesInfo(it) {
  const box = document.getElementById('pfSalesInfo');
  if (!box) return;

  const tampil = it.is_sales_visible === false
    ? pfBadge('Disembunyikan dari katalog', 'nonaktif')
    : pfBadge('Tampil di katalog', 'aktif');

  let kategori = '<span style="color:#9ca3af;">tanpa kategori</span>';
  if (it.sales_category_id) {
    try {
      if (!state.salesCategories) state.salesCategories = await listSalesCategories();
      const c = (state.salesCategories || []).find(
        x => Number(x.id) === Number(it.sales_category_id));
      kategori = c ? esc(c.name) : '#' + esc(it.sales_category_id);
    } catch (err) {
      kategori = '#' + esc(it.sales_category_id);
      console.warn('[master] gagal memuat kategori sales:', err?.message || err);
    }
  }

  if (!document.getElementById('pfSalesInfo')) return;   // kartu bisa sudah ditutup
  box.className = '';
  box.innerHTML = `<dl class="pf-grid">
      ${pfRow('Status katalog', tampil)}
      ${pfRow('Kategori', kategori)}
    </dl>
    <p class="pf-note">Kategori & status tampil diatur di halaman <b>Inventory →
    Katalog Sales</b>.</p>`;
}

async function fillCardUsageInfo(it) {
  const box = document.getElementById('pfUsageInfo');
  if (!box) return;

  if (!state.canDeleteItem) {
    box.className = 'pf-empty';
    box.textContent = 'Rincian pemakaian item hanya bisa dilihat pemegang izin "inventory.item.delete" (superadmin).';
    return;
  }

  try {
    const rows = await getItemUsage(it.id);
    if (!document.getElementById('pfUsageInfo')) return;
    box.className = '';
    if (!rows || rows.length === 0) {
      box.innerHTML = '<p class="pf-empty">Belum dipakai di dokumen mana pun '
        + '(item ini masih bisa dihapus kalau stok & HPP nol).</p>';
      return;
    }
    box.innerHTML = `
      <table class="pf-table">
        <thead><tr><th>Tabel</th><th>Kolom</th><th>Jumlah baris</th></tr></thead>
        <tbody>
          ${rows.map(r => `<tr>
            <td>${esc(r.tabel)}</td>
            <td>${esc(r.kolom)}</td>
            <td>${Number(r.jumlah || 0).toLocaleString('id-ID')}</td>
          </tr>`).join('')}
        </tbody>
      </table>
      <p class="pf-note">Item yang sudah dipakai tidak bisa dihapus; nonaktifkan saja
      supaya hilang dari pilihan transaksi baru.</p>`;
  } catch (err) {
    if (!document.getElementById('pfUsageInfo')) return;
    box.className = 'pf-empty';
    box.textContent = 'Rincian pemakaian tidak bisa dimuat: ' + (err.message || err);
  }
}



// ------------------------------------------------------------
// KARTU PARTNER
// ------------------------------------------------------------
async function openPartnerCard(partnerId) {
  const p = state.partners.find(x => Number(x.id) === Number(partnerId));
  if (!p) { toast('Partner tidak ditemukan', true); return; }

  const drawer = document.getElementById('profileDrawer');
  const body   = document.getElementById('profileBody');
  if (!drawer || !body) {
    toast('master.html masih versi lama (cache browser). Muat ulang dengan Ctrl+F5.', true);
    return;
  }

  state.profileType = 'partner';
  state.profilePartnerId = Number(partnerId);
  state.profileItemId = null;
  state.packagings = [];
  state.editingPackId = null;

  document.getElementById('profileKicker').textContent = 'Profil Partner';
  document.getElementById('profileTitle').textContent = `${p.code || '—'} — ${p.name}`;
  document.getElementById('profileSubtitle').textContent =
    `${PARTNER_TYPE_LABEL[p.type] || p.type}`;

  body.innerHTML = partnerCardHtml(p);
  if (!openProfile()) return;

  const editBtn = document.getElementById('pfEditPartnerBtn');
  if (editBtn) {
    editBtn.addEventListener('click', () => {
      closeProfile();
      startEditPartner(Number(p.id));
    });
  }
  const lokasiBtn = document.getElementById('pfOpenLokasiBtn');
  if (lokasiBtn) {
    lokasiBtn.addEventListener('click', () => {
      closeProfile();
      openShipAddresses(Number(p.id));
    });
  }

  await fillCardShipAddresses(p);
}

function partnerCardHtml(p) {
  const aktif = p.is_active === false
    ? pfBadge('Nonaktif', 'nonaktif')
    : pfBadge('Aktif', 'aktif');
  const alamat = [p.address, p.address2, p.address3]
    .map(v => String(v ?? '').trim())
    .filter(Boolean);

  const alamatHtml = alamat.length
    ? alamat.map(l => esc(l)).join('<br>')
    : PF_EMPTY;

  return `
    <section class="pf-section">
      <h4>Identitas</h4>
      <dl class="pf-grid">
        ${pfRow('Kode', esc(p.code || ''))}
        ${pfRow('Nama', esc(p.name))}
        ${pfRow('Nama di dokumen', partnerPrintName(p) !== String(p.name || '').trim()
            ? esc(partnerPrintName(p)) : '')}
        ${pfRow('Tipe', esc(PARTNER_TYPE_LABEL[p.type] || p.type))}
        ${pfRow('Status', aktif)}
      </dl>
      <div class="pf-actions" style="margin-top:10px;">
        ${canEdit()
          ? `<button type="button" class="btn btn-sm btn-primary" id="pfEditPartnerBtn">Edit partner</button>
             <button type="button" class="btn btn-sm" id="pfOpenLokasiBtn">Atur lokasi pengiriman</button>`
          : `<span class="pf-note">Akun Anda hanya bisa melihat data partner.</span>`}
      </div>
    </section>

    <section class="pf-section">
      <h4>Kontak</h4>
      <dl class="pf-grid">
        ${pfRow('Telepon', p.phone ? esc(p.phone) : '')}
        ${pfRow('Email', p.email ? esc(p.email) : '')}
        ${pfRow('Contact person', p.contact_person ? esc(p.contact_person) : '')}
      </dl>
    </section>

    <section class="pf-section">
      <h4>Alamat penagihan (tercetak di Invoice)</h4>
      <dl class="pf-grid">
        ${pfRow('Alamat', alamatHtml)}
      </dl>
      <p class="pf-note">Alamat kirim yang berbeda diatur di bagian
        <b>Lokasi pengiriman</b> di bawah (dipakai Delivery Order).</p>
    </section>

    <section class="pf-section">
      <h4>Lokasi pengiriman</h4>
      <div id="pfShipInfo" class="pf-empty">Memuat lokasi…</div>
    </section>
  `;
}

async function fillCardShipAddresses(p) {
  const box = document.getElementById('pfShipInfo');
  if (!box) return;
  try {
    const rows = await listShipAddresses(p.id);
    if (!document.getElementById('pfShipInfo')) return;
    box.className = '';
    if (!rows || rows.length === 0) {
      box.innerHTML = '<p class="pf-empty">Belum ada lokasi pengiriman. '
        + (canEdit() ? 'Klik "Atur lokasi pengiriman" untuk menambah.'
                     : 'Hanya admin yang bisa menambah lokasi.') + '</p>';
      return;
    }
    box.innerHTML = `
      <table class="pf-table">
        <thead><tr><th>Label</th><th>Alamat</th><th>Kontak</th><th>Status</th></tr></thead>
        <tbody>
          ${rows.map(a => `<tr>
            <td>${esc(a.label)}</td>
            <td>${shipAddrAlamatHtml(a)}</td>
            <td>${esc(a.contact_person || '—')}${a.phone ? `<div style="font-size:11px;color:#9ca3af;">${esc(a.phone)}</div>` : ''}</td>
            <td>${shipAddrBadge(a)}</td>
          </tr>`).join('')}
        </tbody>
      </table>`;
  } catch (err) {
    if (!document.getElementById('pfShipInfo')) return;
    box.className = 'pf-empty';
    box.textContent = 'Gagal memuat lokasi pengiriman: ' + (err.message || err);
  }
}