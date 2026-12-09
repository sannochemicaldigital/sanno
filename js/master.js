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
import { listItems, createItem, updateItemName, suggestItemSku, isItemSkuUsed } from './items.js?v=11.80.1';
import { hasPermission } from './permissions.js';

// Penanda build untuk mendeteksi cache browser basi setelah deploy.
// Kalau di console masih muncul versi lama, halaman masih dari cache.
document.body.dataset.build = '11.130.1';
console.log('[master] build v11.130.1 — pencarian pada Daftar Akun, Partner, Item, '
  + 'dan Lokasi Pengiriman (multi-kata, tidak peka huruf besar; penghitung hasil '
  + 'di samping kotak cari)');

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
  editingItemId: null,     // v11.55.0 — item yang sedang diedit nama
  canEditItem: false,      // v11.55.0 — hasil hasPermission('inventory.item.edit')
  suggestedPartnerCode: '',  // v11.80.1 - kode usulan terakhir (agar ketikan manual tidak tertimpa)
  items: [],               // v11.55.0 — cache daftar item (untuk form edit)
  // v11.93 — lokasi pengiriman partner
  partners: [],            // cache daftar partner (judul kartu lokasi)
  shipPartnerId: null,     // partner yang kartu lokasi pengirimannya sedang dibuka
  shipAddresses: [],       // cache lokasi pengiriman partner tsb (untuk form edit)
  editingShipAddrId: null  // v11.93 — lokasi yang sedang diubah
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
      <tr data-partner-id="${p.id}">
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
  const rows = state.items.filter(i => matchesQuery(q, [i.sku, i.name, i.unit]));
  setCount('count-items', rows.length, state.items.length, 'item');

  tb.innerHTML = rows.map(i => `
      <tr data-item-id="${i.id}">
        <td data-label="SKU">${esc(i.sku)}</td>
        <td data-label="Nama">${esc(i.name)}</td>
        <td data-label="Satuan">${esc(i.unit)}</td>
        <td data-label="Stok">${Number(i.stock_qty).toLocaleString('id-ID')}</td>
        <td data-label="Avg Cost">${fmtMoney(i.avg_cost)}</td>
        <td data-label="Aksi">
          ${state.canEditItem
            ? `<button class="btn btn-sm btn-edit-item" data-id="${i.id}" title="Ubah nama item">Edit</button>`
            : `<span style="color:#9ca3af;">—</span>`}
        </td>
      </tr>
    `).join('') || `<tr><td colspan="6" style="text-align:center;color:#9ca3af;">${
      q ? 'Tidak ada item yang cocok dengan pencarian' : 'Belum ada item'}</td></tr>`;

  tb.querySelectorAll('.btn-edit-item').forEach(btn => {
    btn.addEventListener('click', () => startEditItem(Number(btn.dataset.id)));
  });
}

// v11.55.0 — EDIT NAMA ITEM (admin+)
// SKU dikunci (read-only) karena item dirujuk oleh dokumen lewat id + sku.
// Satuan & min stok dinonaktifkan di sini: perubahan stok/HPP hanya via RPC
// inventory, bukan dari form master.
async function startEditItem(id) {
  try {
    const it = state.items.find(x => Number(x.id) === id);
    if (!it) { toast('Item tidak ditemukan', true); return; }

    const f = document.getElementById('form-item');
    f.sku.value = it.sku || '';
    f.name.value = it.name || '';
    f.unit.value = it.unit || 'pcs';
    f.min_stock.value = Number(it.min_stock) || 0;

    f.sku.disabled = true;
    f.unit.disabled = true;
    f.min_stock.disabled = true;

    state.editingItemId = id;
    document.getElementById('itemFormTitle').textContent = 'Edit Nama Item';
    document.getElementById('itemSubmitBtn').textContent = 'Simpan Perubahan';
    document.getElementById('itemCancelBtn').style.display = 'inline-block';
    document.getElementById('itemEditInfo').style.display = 'block';
    document.getElementById('itemEditInfo').textContent =
      `Mode edit: ${it.sku} — hanya NAMA yang bisa diubah (SKU & satuan terkunci).`;

    f.scrollIntoView({ behavior: 'smooth', block: 'center' });
    f.name.focus();
    f.name.select?.();
  } catch (err) {
    toast('Gagal memuat item: ' + (err.message || err), true);
  }
}

function cancelEditItem() {
  state.editingItemId = null;
  const f = document.getElementById('form-item');
  f.reset();
  f.sku.disabled = false;
  f.unit.disabled = false;
  f.min_stock.disabled = false;
  f.unit.value = 'pcs';
  f.min_stock.value = 0;
  document.getElementById('itemSubmitBtn').textContent = 'Simpan Item';
  document.getElementById('itemCancelBtn').style.display = 'none';
  document.getElementById('itemEditInfo').style.display = 'none';
  document.getElementById('itemFormTitle').textContent = 'Tambah Item';
  prefillItemSku();        // v11.80 — SKU otomatis berikutnya
  toast('Edit dibatalkan');
}

async function onSubmitItem(e) {
  e.preventDefault();
  const f = e.target;
  const btn = f.querySelector('button[type=submit]');
  btn.disabled = true;
  try {
    if (state.editingItemId) {
      // v11.55.1 — mode edit: hanya nama yang dikirim, lewat RPC set_item_name
      await updateItemName(state.editingItemId, f.name.value.trim());
      toast('Nama item berhasil diperbarui');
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
        name: f.name.value.trim(),
        unit: f.unit.value.trim() || 'pcs',
        min_stock: Number(f.min_stock.value) || 0
      });
      toast('Item berhasil disimpan');
    }
    state.editingItemId = null;
    f.reset();
    f.sku.disabled = false;
    f.unit.disabled = false;
    f.min_stock.disabled = false;
    f.unit.value = 'pcs';
    f.min_stock.value = 0;
    document.getElementById('itemSubmitBtn').textContent = 'Simpan Item';
    document.getElementById('itemCancelBtn').style.display = 'none';
    document.getElementById('itemEditInfo').style.display = 'none';
    document.getElementById('itemFormTitle').textContent = 'Tambah Item';
    await renderItems();
    await prefillItemSku();       // v11.80 — SKU berikutnya untuk item baru
  } catch (err) {
    const dup = err.code === '23505' || /duplicate|sudah ada|sudah dipakai/i.test(err.message || '');
    toast(dup
      ? `Gagal simpan item: SKU "${f.sku.value.trim()}" sudah dipakai`
      : 'Gagal simpan item: ' + (err.message || err), true);
  } finally {
    btn.disabled = false;
  }
}