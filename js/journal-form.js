// js/journal-form.js
import { requireAuth, logout } from './auth.js';
import { renderNav, requirePageAccess, canAccess } from './access.js';
import { hasPermission } from './permissions.js';
import { listAccounts } from './accounts.js';
import { listPartners } from './partners.js';
import { listItems } from './items.js';
import {
  createJournal, listJournals, getRate, isPeriodLocked,
  getJournal, updateJournal, reverseJournal, deleteJournal,
  pickHeaderCurrency, findPaymentJournalLinks
} from './journals.js?v=11.113.1';
import { getProfileDirectory } from './users.js';
import { supabase } from './supabase-client.js';
// v11.169 — format tanggal tampilan: dd-mm-yyyy (lihat js/date-format.js)
import { fmtTgl, tglKeIso } from './date-format.js?v=11.175';

const BASE_CURRENCY = 'IDR';

// v11.68 — tombol "← Kembali" dari Buku Besar: URL + masa berlakunya.
const BACK_URL_KEY = 'sanno.journal.backUrl';
const BACK_URL_TTL = 30 * 60 * 1000;   // 30 menit

// Deteksi valuta dari NAMA akun ("Bank CIMB USD", "Piutang Dagang USD", ...).
// CATATAN PENTING: accounts.is_fx_monetary TIDAK dipakai sebagai penanda akun
// valas, karena SQL-v10.1 menandai SEMUA akun moneter = true — termasuk bank
// IDR 1-1100 Bank BCA dan 1-1110 Bank CIMB. Flag itu hanya berarti "direvaluasi
// di Trial Balance kurs pajak", bukan "akun ini menampung USD".
const CURRENCY_HINTS = ['USD', 'SGD', 'EUR', 'JPY', 'CNY', 'GBP', 'AUD'];
function accountCurrencyHint(acc) {
  if (!acc) return null;
  const nm = String(acc.name || '').toUpperCase();
  return CURRENCY_HINTS.find(c => nm.includes(c)) || null;
}

const state = {
  accounts: [],
  partners: [],
  items: [],
  currencies: [],
  accountsById: {},
  rateCache: {},
  userMap: new Map(),
  lineCount: 0,
  editingId: null,
  editingNo: null,        // v11.58 — nomor jurnal yang sedang diedit (deteksi REC-*)
  editingReversal: false, // v11.114 — true bila yang diedit adalah jurnal reversal
  // v11.34 — tautan dari halaman lain (Buku Besar)
  focusId: null,          // journals.id yang kartunya disorot
  cameFromLedger: false,  // ada ?back= -> form tidak auto-terbuka
  // v11.33 — filter daftar jurnal
  journalQ: '',
  journalFrom: '',
  journalTo: '',
  // v11.114 — superadmin boleh edit/hapus jurnal reversal (merapikan data dobel)
  role: null,
  isSuperadmin: false,
  perms: {
    create: false, edit: false, reversal: false, delete: false
  }
};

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
function fmt(n) {
  return 'Rp ' + Number(n || 0).toLocaleString('id-ID', { maximumFractionDigits: 2 });
}
function num(n) {
  return Number(n || 0).toLocaleString('id-ID',
    { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function currencyOptions(selected = BASE_CURRENCY) {
  const list = state.currencies.length
    ? state.currencies
    : [{ code: BASE_CURRENCY, name: 'Rupiah' }];
  return list.map(c =>
    `<option value="${esc(c.code)}"${c.code === selected ? ' selected' : ''}>${esc(c.code)}</option>`
  ).join('');
}

(async () => {
  const user = await requireAuth();
  if (!user) return;

  const role = await requirePageAccess('journal');
  if (!role) return;

  document.getElementById('logoutBtn').addEventListener('click', logout);
  await renderNav(document.getElementById('mainNav'), 'journal');

  // Muat permission
  state.role = role;
  state.isSuperadmin = String(role || '').toLowerCase() === 'superadmin';
  state.perms.create   = await hasPermission('finance.journal.create');
  state.perms.edit     = await hasPermission('finance.journal.edit');
  state.perms.reversal = await hasPermission('finance.journal.reversal');
  state.perms.delete   = await hasPermission('finance.journal.delete');

  // v11.114 — superadmin selalu punya tombol (RPC juga memberi akses penuh)
  if (state.isSuperadmin) {
    state.perms.create = state.perms.edit = state.perms.reversal = state.perms.delete = true;
  }

  // Kalau tidak punya permission create, sembunyikan form
  if (!state.perms.create) {
    document.getElementById('form-journal').style.display = 'none';
    document.getElementById('formTitle').textContent = 'Tidak ada akses membuat jurnal';
  } else {
    document.querySelector('[name=journal_date]').value = new Date().toISOString().slice(0, 10);
    await loadMaster();
    await loadCurrencies();
    try { state.userMap = await getProfileDirectory(); }
    catch (e) { console.warn('Gagal memuat direktori user:', e?.message || e); }

    document.getElementById('addLineBtn').addEventListener('click', () => addLine());
    document.getElementById('resetBtn').addEventListener('click', resetForm);
    document.getElementById('cancelEditBtn').addEventListener('click', resetForm);
    document.getElementById('currencySelect').addEventListener('change', onCurrencyChange);
    document.querySelector('[name=journal_date]').addEventListener('change', () => {
      // tanggal berubah -> kurs master bisa berbeda
      state.rateCache = {};
      document.querySelectorAll('#journalLines .line-row').forEach(div => {
        const cur = String(div.querySelector('.line-currency').value || BASE_CURRENCY).trim();
        if (cur !== BASE_CURRENCY) fillRateFromDb(div, cur);
      });
    });
    document.getElementById('form-journal').addEventListener('submit', onSubmit);
    // Kurs default header -> ikut mengisi baris yang belum diubah manual
    document.querySelector('[name=exchange_rate]').addEventListener('input', () => {
      const docCur = String(document.getElementById('currencySelect').value || BASE_CURRENCY).trim();
      const docRate = Number(document.querySelector('[name=exchange_rate]').value) || 0;
      if (docCur === BASE_CURRENCY || !(docRate > 0)) return;
      document.querySelectorAll('#journalLines .line-row').forEach(div => {
        if (div.dataset.curTouched === '1') return;
        if (div.querySelector('.line-currency').value !== docCur) return;
        div.querySelector('.line-rate').value = docRate;
      });
      recalcTotals();
    });

    addLine();
    addLine();
  }

  // v11.33 — pencarian jurnal (No. jurnal / keterangan / rentang tanggal).
  // Daftar default hanya N jurnal terbaru, jadi jurnal lama (KAS-*, KASADJ-*)
  // hanya bisa ditemukan lewat pencarian ini atau tautan journal.html?q=KASADJ.
  // v11.34 — parameter dari halaman lain:
  //   ?q=<no jurnal>  langsung DIJALANKAN sebagai pencarian (dulu hanya mengisi
  //                   kotak, daftar tetap 20 jurnal terbaru sehingga jurnal
  //                   yang dituju tidak muncul)
  //   ?id=<id>        jurnal yang dibuka -> kartunya disorot
  //   ?back=<url>     tombol "← Kembali" ke halaman asal (Buku Besar)
  const urlParams = new URLSearchParams(location.search);
  const qParam   = urlParams.get('q') || '';
  const deepId   = Number(urlParams.get('id') || 0);
  const backUrl  = urlParams.get('back') || '';
  const searchEl = document.getElementById('journalSearch');
  if (qParam) {
    searchEl.value = qParam;
    state.journalQ = qParam;
  }
  state.focusId = deepId > 0 ? deepId : null;
  state.cameFromLedger = !!backUrl;
  // v11.68 — tombol "← Kembali" selalu tersedia bila halaman ini dibuka dari
  // Buku Besar. URL kembali disimpan (30 menit) supaya tombolnya tidak hilang
  // saat parameter ?back= terlewat (reload, dibuka dari riwayat, dsb).
  if (backUrl) {
    saveBackUrl(backUrl);
    showBackButton(backUrl);
  } else {
    const savedBack = readSavedBackUrl();
    if (savedBack) showBackButton(savedBack);
  }
  document.getElementById('journalSearchBtn').addEventListener('click', onJournalSearch);
  document.getElementById('journalResetBtn').addEventListener('click', onJournalSearchReset);
  searchEl.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); onJournalSearch(); }
  });
  ['journalFrom', 'journalTo'].forEach(id => {
    document.getElementById(id).addEventListener('change', onJournalSearch);
  });

  await renderJournals();

  // v11.12 — tautan langsung dari halaman lain: journal.html?id=<id>
  // (dipakai tombol "Edit Jurnal" di Rekonsiliasi Bank). Hanya bila punya hak edit.
  // v11.34 — kalau datang dari Buku Besar (?back=), form TIDAK dibuka otomatis:
  // user diarahkan ke kartu jurnal yang disorot supaya bisa memilih sendiri
  // Edit / Reversal / Hapus. Tanpa ?back= perilaku lama dipertahankan.
  if (deepId > 0 && state.perms.edit && !state.cameFromLedger) await loadEdit(deepId);
  if (state.cameFromLedger) scrollToFocusedJournal();
})();

// v11.69 — BFCache: tombol Back browser bisa menampilkan kembali halaman ini
// apa adanya tanpa menjalankan ulang JavaScript, sehingga daftar jurnal masih
// memuat jurnal yang sebenarnya sudah dihapus (atau belum memuat jurnal baru).
// Setiap kali halaman dipulihkan dari BFCache, daftar dimuat ulang.
window.addEventListener('pageshow', e => {
  if (e.persisted) renderJournals();
});

async function loadMaster() {
  const [accs, parts, its] = await Promise.all([
    listAccounts(), listPartners(), listItems()
  ]);
  state.accounts = accs;
  state.partners = parts;
  state.items = its;
  state.accountsById = Object.fromEntries(accs.map(a => [a.id, a]));
}

async function loadCurrencies() {
  try {
    const { data, error } = await supabase
      .from('currencies')
      .select('code, name, is_base')
      .eq('is_active', true)
      .order('is_base', { ascending: false });
    if (error) throw error;

    state.currencies = (data || []).map(c => ({
      code: String(c.code || '').trim(),
      name: c.name,
      is_base: c.is_base
    }));

    const sel = document.getElementById('currencySelect');
    sel.innerHTML = state.currencies.map(c =>
      `<option value="${esc(c.code)}"${c.is_base ? ' selected' : ''}>${esc(c.code)} — ${esc(c.name)}</option>`
    ).join('');
  } catch (err) {
    console.warn('Gagal muat currency:', err.message);
  }
}

// Ganti mata uang DOKUMEN (header). Baris yang belum pernah diubah manual ikut
// mengikuti; baris yang sudah dipilih sendiri valutanya dibiarkan.
function onCurrencyChange(e) {
  const cur = String(e.target.value || BASE_CURRENCY).trim().toUpperCase();
  const isBase = cur === BASE_CURRENCY;
  const rateInp = document.querySelector('[name=exchange_rate]');

  document.getElementById('rateRow').style.display = isBase ? 'none' : 'block';
  if (isBase) rateInp.value = '';
  state.rateCache = {};

  document.querySelectorAll('#journalLines .line-row').forEach(div => {
    const curSel = div.querySelector('.line-currency');
    if (!curSel) return;
    if (div.dataset.curTouched === '1') {
      if (curSel.value === cur) {
        const rateField = div.querySelector('.line-rate');
        if (isBase) rateField.value = 1;
        else if (!Number(rateField.value) || Number(rateField.value) === 1) {
          const hr = Number(rateInp.value);
          if (hr > 0) rateField.value = hr;
          else fillRateFromDb(div, cur);
        }
      }
      return;
    }
    curSel.value = cur;
    applyLineCurrency(div);
  });

  recalcTotals();
}

function addLine(preset = null) {
  state.lineCount++;
  const id = state.lineCount;
  const wrap = document.getElementById('journalLines');
  const headerCur = String(document.getElementById('currencySelect').value || BASE_CURRENCY).trim();

  const div = document.createElement('div');
  div.className = 'line-row';
  div.dataset.lineId = id;
  div.innerHTML = `
    <div class="lf lf-account"><label>Akun</label>
      <div class="acc-box">
        <select class="line-account" data-field="account_id" required>
          <option value="">— pilih akun —</option>
          ${state.accounts.map(a =>
            `<option value="${a.id}">${esc(a.code)} — ${esc(a.name)}</option>`
          ).join('')}
        </select>
        <button type="button" class="acc-chip" style="display:none;"></button>
        <div class="acc-actions" style="display:none;">
          <button type="button" class="acc-lock" title="Kunci lagi akun baris ini">🔒 Kunci</button>
          <button type="button" class="acc-revert" title="Kembalikan ke akun asli jurnal">↺ Akun asli</button>
        </div>
      </div>
    </div>
    <div class="lf lf-partner"><label>Partner</label>
      <select class="line-partner" data-field="partner_id">
        <option value="">— (opsional) —</option>
        ${state.partners.map(p =>
          `<option value="${p.id}">${esc(p.name)} (${p.type})</option>`
        ).join('')}
      </select>
    </div>
    <div class="lf lf-cur"><label>Valuta</label>
      <select class="line-currency" data-field="currency_code">
        ${currencyOptions(preset?.currency_code || headerCur)}
      </select>
    </div>
    <div class="lf lf-rate"><label>Kurs</label>
      <input type="number" class="line-rate" data-field="exchange_rate"
             min="0" step="0.000001" placeholder="1">
    </div>
    <div class="lf lf-debit"><label>Debit</label>
      <input type="number" class="line-debit" data-field="debit" placeholder="0" min="0" step="0.01">
    </div>
    <div class="lf lf-credit"><label>Kredit</label>
      <input type="number" class="line-credit" data-field="credit" placeholder="0" min="0" step="0.01">
    </div>
    <div class="lf lf-base"><label>Rupiah</label>
      <span class="line-base">Rp 0</span>
    </div>
    <button type="button" class="line-remove" title="Hapus baris">×</button>
    <div class="lf lf-memo"><label>Keterangan</label>
      <input type="text" class="line-memo" data-field="memo" maxlength="255"
             placeholder="opsional — mis. Dana masuk dari Sugimura untuk inv505012">
    </div>
  `;
  wrap.appendChild(div);

  div.querySelector('.line-remove').addEventListener('click', () => {
    div.remove();
    recalcTotals();
  });

  // v11.67 — kunci akun. Chip akun menggantikan dropdown selama terkunci, jadi
  // tidak mungkin lagi salah pilih akun karena dropdown ikut terbuka / scroll
  // mouse. Ganti akun hanya lewat klik sadar pada chip lalu tombol Kunci /
  // Akun asli.
  div.querySelector('.acc-chip').addEventListener('click', () => setAccLocked(div, false));
  div.querySelector('.acc-lock').addEventListener('click', () => setAccLocked(div, true));
  div.querySelector('.acc-revert').addEventListener('click', () => restoreRowAccount(div));

  div.querySelectorAll('input').forEach(inp => {
    inp.addEventListener('input', () => {
      const field = inp.dataset.field;
      if (field === 'debit' && Number(inp.value) > 0) {
        div.querySelector('.line-credit').value = '';
      }
      if (field === 'credit' && Number(inp.value) > 0) {
        div.querySelector('.line-debit').value = '';
      }
      recalcTotals();
    });
  });

  div.querySelector('.line-currency').addEventListener('change', () => {
    div.dataset.curTouched = '1';
    applyLineCurrency(div);
    auditFxAccount(div);
    recalcTotals();
  });

  div.querySelector('.line-account').addEventListener('change', () => {
    const accId = Number(div.querySelector('.line-account').value);
    const acc = state.accountsById[accId];
    const partnerSel = div.querySelector('.line-partner');
    // Kolom akun sengaja sempit -> tampilkan nama lengkap lewat tooltip
    div.querySelector('.line-account').title = acc ? `${acc.code} — ${acc.name}` : '';
    if (acc && (acc.code.startsWith('1-12') || acc.code.startsWith('2-11'))) {
      partnerSel.style.borderColor = '#f59e0b';
      partnerSel.title = 'Partner wajib untuk akun piutang/hutang';
    } else {
      partnerSel.style.borderColor = '';
      partnerSel.title = '';
    }

    // Akun valas (nama memuat kode valuta: "Bank CIMB USD", "Piutang Dagang USD"):
    // sarankan valuta dokumen untuk baris ini. Akun bank IDR (1-1100 / 1-1110)
    // TIDAK diusulkan, karena is_fx_monetary juga true untuk akun moneter IDR.
    const curSel = div.querySelector('.line-currency');
    const hint = accountCurrencyHint(acc);
    if (hint && div.dataset.curTouched !== '1' && curSel.value === BASE_CURRENCY) {
      const docCur = String(document.getElementById('currencySelect').value || BASE_CURRENCY).trim();
      if (docCur !== BASE_CURRENCY) {
        curSel.value = docCur;
        applyLineCurrency(div);
        recalcTotals();
      }
    }
    auditFxAccount(div);
    renderAccState(div);
  });

  applyLineCurrency(div);
  if (preset) setLineValues(div, preset);
  // v11.67 — baris yang dimuat dari jurnal yang sedang diedit: akun dikunci ke
  // akun asli (nilai dari database), supaya tidak berubah tanpa disadari.
  if (preset && preset.account_id && state.editingId !== null) {
    div.dataset.accOrigId = String(preset.account_id);
    div.dataset.accLocked = '1';
  }
  renderAccState(div);
  recalcTotals();
  return div;
}

// Sesuaikan input kurs dengan valuta baris:
// IDR -> kurs 1 (tidak bisa diubah), valas -> kurs boleh diisi.
function applyLineCurrency(div) {
  const cur = String(div.querySelector('.line-currency').value || BASE_CURRENCY).trim();
  const rateField = div.querySelector('.line-rate');

  if (cur === BASE_CURRENCY) {
    rateField.value = 1;
    rateField.disabled = true;
    rateField.title = 'IDR selalu kurs 1';
    return;
  }

  rateField.disabled = false;
  rateField.title = `Kurs ${cur} ke IDR (boleh diubah)`;
  if (!Number(rateField.value) || Number(rateField.value) === 1) {
    rateField.value = '';
    const docCur = String(document.getElementById('currencySelect').value || BASE_CURRENCY).trim();
    const docRate = Number(document.querySelector('[name=exchange_rate]').value) || 0;
    if (docCur === cur && docRate > 0) {
      rateField.value = docRate;
    } else {
      fillRateFromDb(div, cur);
    }
  }
}

// Ambil kurs otomatis dari master exchange_rates (tanggal <= tanggal jurnal)
async function fillRateFromDb(div, cur) {
  const date = document.querySelector('[name=journal_date]').value
    || new Date().toISOString().slice(0, 10);
  const key = cur + '|' + date;
  try {
    let rate = state.rateCache[key];
    if (rate == null) {
      rate = await getRate(cur, date);
      state.rateCache[key] = rate;
    }
    if (!div.isConnected) return;
    const rateField = div.querySelector('.line-rate');
    if (!Number(rateField.value)) {
      rateField.value = rate;
      recalcTotals();
    }
  } catch (err) {
    console.warn(`Kurs ${cur} tidak ditemukan:`, err.message);
  }
}

// Penanda lunak: akun valas (nama memuat USD dsb.) diisi valuta IDR.
// Kasus inilah yang dulu membuat jurnal pembelian USD tercatat "rupiah" di akun
// valas. Bukan error (nilainya tetap seimbang), hanya penanda supaya valuta
// baris diperiksa sebelum simpan. Akun bank IDR tidak pernah ditandai, sehingga
// input jurnal 1 baris seperti biasa tidak terganggu.
function auditFxAccount(div) {
  const accSel = div.querySelector('.line-account');
  const curSel = div.querySelector('.line-currency');
  if (!accSel || !curSel) return;
  const acc = state.accountsById[Number(accSel.value)];
  const hint = accountCurrencyHint(acc);
  const isIdr = String(curSel.value || BASE_CURRENCY).trim() === BASE_CURRENCY;
  if (hint && isIdr) {
    curSel.style.borderColor = '#f59e0b';
    curSel.title = `Akun ${acc.code} (${acc.name}) adalah akun valas ${hint}. `
      + `Kalau transaksi ini dalam ${hint}, pilih valuta ${hint} pada baris ini.`;
  } else {
    curSel.style.borderColor = '';
    curSel.title = '';
  }
}

// Isi satu baris dari data (dipakai saat edit jurnal)
function setLineValues(div, v) {
  if (!v) return;
  if (v.account_id) {
    const accSel = div.querySelector('.line-account');
    accSel.value = v.account_id;
    accSel.dispatchEvent(new Event('change'));
  }
  if (v.partner_id) div.querySelector('.line-partner').value = v.partner_id;
  if (v.currency_code) {
    div.querySelector('.line-currency').value = String(v.currency_code).trim();
    applyLineCurrency(div);
  }
  if (v.exchange_rate && Number(v.exchange_rate) > 0) {
    div.querySelector('.line-rate').value = v.exchange_rate;
  }
  if (Number(v.debit) > 0)  div.querySelector('.line-debit').value  = v.debit;
  if (Number(v.credit) > 0) div.querySelector('.line-credit').value = v.credit;
  // v11.53 — keterangan baris ikut dimuat supaya tidak hilang saat Update.
  if (v.memo) div.querySelector('.line-memo').value = v.memo;
  auditFxAccount(div);
}

// ==== v11.67 — kunci akun pada Edit Jurnal ====
// Masalah: dropdown akun mudah terbuka tanpa sengaja (klik / scroll mouse),
// sehingga akun baris berubah dan user tidak yakin akun aslinya yang mana.
// Solusi: baris hasil Edit Jurnal mengunci akun ke nilai dari database dan
// hanya menampilkan chip teks. Mengganti akun harus lewat klik sadar pada chip,
// dan opsi akun asli diberi tanda ★ di dalam dropdown.
function accLabel(id) {
  const a = state.accountsById[Number(id)];
  return a ? `${a.code} — ${a.name}` : '';
}

function renderAccState(div) {
  const sel    = div.querySelector('.line-account');
  const chip   = div.querySelector('.acc-chip');
  const acts   = div.querySelector('.acc-actions');
  const revert = div.querySelector('.acc-revert');
  if (!sel || !chip || !acts) return;

  const origId = div.dataset.accOrigId || '';
  if (!origId) {
    // baris baru (bukan hasil edit) -> dropdown biasa, tanpa kunci
    sel.style.display = '';
    sel.disabled = false;
    chip.style.display = 'none';
    acts.style.display = 'none';
    return;
  }

  const origLabel = accLabel(origId) || `akun #${origId}`;

  // Tandai akun asli di daftar opsi supaya kelihatan saat dropdown dibuka
  [...sel.options].forEach(o => { o.textContent = o.textContent.replace(/^★ /, ''); });
  const origOpt = [...sel.options].find(o => o.value === String(origId));
  if (origOpt) origOpt.textContent = '★ ' + origOpt.textContent;

  const curId   = String(sel.value || '');
  const changed = curId !== String(origId);
  const locked  = div.dataset.accLocked === '1';

  if (locked) {
    sel.style.display = 'none';
    sel.disabled = true;         // dropdown benar-benar tidak bisa dibuka
    chip.style.display = '';
    chip.classList.toggle('acc-chip-changed', changed);
    chip.textContent = (changed ? (accLabel(curId) || '— akun belum dipilih —') : origLabel)
      + (changed ? '  ✏️' : '  🔒');
    chip.title = changed
      ? `AKUN DIUBAH dari akun asli:\n${origLabel}\n\nKlik untuk mengganti lagi.`
      : `Akun asli jurnal ini:\n${origLabel}\n\nKlik untuk mengganti akun baris ini.`;
    acts.style.display = 'none';
  } else {
    sel.style.display = '';
    sel.disabled = false;
    sel.title = `Akun asli jurnal (★): ${origLabel}`;
    chip.style.display = 'none';
    acts.style.display = 'flex';
    revert.style.display = changed ? '' : 'none';
  }
}

function setAccLocked(div, locked) {
  if (!div.dataset.accOrigId) return;
  div.dataset.accLocked = locked ? '1' : '0';
  renderAccState(div);
}

function restoreRowAccount(div) {
  const origId = div.dataset.accOrigId;
  if (!origId) return;
  const sel = div.querySelector('.line-account');
  if (String(sel.value) !== String(origId)) {
    sel.value = String(origId);
    sel.dispatchEvent(new Event('change'));
  }
  setAccLocked(div, true);
}

function restoreAllRowAccounts() {
  document.querySelectorAll('#journalLines .line-row').forEach(r => restoreRowAccount(r));
}

// Daftar akun yang berbeda dari akun asli (dipakai untuk konfirmasi sebelum Update)
function collectAccountChanges() {
  const out = [];
  document.querySelectorAll('#journalLines .line-row').forEach((r, i) => {
    const origId = r.dataset.accOrigId;
    if (!origId) return;
    const nowId = r.querySelector('.line-account').value;
    if (String(nowId) !== String(origId)) {
      out.push({
        row: i + 1,
        from: accLabel(origId) || `akun #${origId}`,
        to:   accLabel(nowId)  || '— kosong —'
      });
    }
  });
  return out;
}

function collectLines() {
  const rows = document.querySelectorAll('#journalLines .line-row');
  const lines = [];
  rows.forEach(r => {
    const account_id = Number(r.querySelector('.line-account').value) || null;
    const partner_id = Number(r.querySelector('.line-partner').value) || null;
    const currency_code = String(r.querySelector('.line-currency').value || BASE_CURRENCY).trim();
    const debit = Number(r.querySelector('.line-debit').value) || 0;
    const credit = Number(r.querySelector('.line-credit').value) || 0;
    if (!account_id && !debit && !credit) return;

    const rate = currency_code === BASE_CURRENCY
      ? 1
      : (Number(r.querySelector('.line-rate').value) || 0);

    // v11.53 — keterangan per baris (kolom memo journal_lines) ikut dikirim,
    // supaya label "Dana masuk dari <partner> untuk <invoice>" tidak terhapus
    // saat jurnal diedit lalu disimpan.
    const memo = String(r.querySelector('.line-memo')?.value || '').trim() || null;

    lines.push({
      account_id, partner_id, currency_code,
      exchange_rate: rate,
      debit, credit,
      memo,
      debit_base: +(debit * rate).toFixed(2),
      credit_base: +(credit * rate).toFixed(2),
      _row: lines.length + 1
    });
  });
  return lines;
}

function recalcTotals() {
  // 1) Preview rupiah per baris
  document.querySelectorAll('#journalLines .line-row').forEach(div => {
    const cur = String(div.querySelector('.line-currency').value || BASE_CURRENCY).trim();
    const rate = cur === BASE_CURRENCY ? 1 : (Number(div.querySelector('.line-rate').value) || 0);
    const d = Number(div.querySelector('.line-debit').value) || 0;
    const c = Number(div.querySelector('.line-credit').value) || 0;
    const base = (d - c) * rate;
    const el = div.querySelector('.line-base');
    el.textContent = fmt(base);
    el.className = 'line-base'
      + (base ? '' : ' base-zero')
      + (base < 0 ? ' base-credit' : '');
  });

  const lines = collectLines();

  // 2) Total NOMINAL per mata uang (valas saja; IDR sudah terwakili di basis)
  const byCur = {};
  lines.forEach(l => {
    const t = byCur[l.currency_code] || (byCur[l.currency_code] = { d: 0, c: 0 });
    t.d += l.debit;
    t.c += l.credit;
  });
  const nonBase = Object.keys(byCur).filter(c => c !== BASE_CURRENCY);
  const curEl = document.getElementById('totalByCurrency');
  if (nonBase.length) {
    curEl.innerHTML = nonBase.map(c => {
      const t = byCur[c];
      return `<span class="sum-cur-item"><b>${esc(c)}</b> — Debit ${num(t.d)} | Kredit ${num(t.c)}</span>`;
    }).join('');
    curEl.style.display = 'flex';
  } else {
    curEl.innerHTML = '';
    curEl.style.display = 'none';
  }

  // 3) Total basis rupiah + status balance
  const totalD = lines.reduce((s, l) => s + l.debit_base, 0);
  const totalC = lines.reduce((s, l) => s + l.credit_base, 0);
  document.getElementById('totalDebit').textContent = fmt(totalD);
  document.getElementById('totalCredit').textContent = fmt(totalC);

  const status = document.getElementById('balanceStatus');
  const saveBtn = document.getElementById('saveBtn');
  const diff = Math.abs(totalD - totalC);

  // Kurs valas wajib ada
  const missingRate = lines.filter(l => l.currency_code !== BASE_CURRENCY && !(l.exchange_rate > 0));
  if (missingRate.length) {
    const curs = [...new Set(missingRate.map(l => l.currency_code))].join(', ');
    status.textContent = `Kurs ${curs} belum diisi`;
    status.className = 'balance-bad';
    saveBtn.disabled = true;
    return;
  }

  if (lines.length >= 2 && totalD > 0 && diff < 0.01) {
    status.textContent = '✓ Balance';
    status.className = 'balance-ok';
    saveBtn.disabled = false;
  } else if (totalD === 0 && totalC === 0) {
    status.textContent = 'Belum ada nilai';
    status.className = 'balance-bad';
    saveBtn.disabled = true;
  } else {
    status.textContent = `Selisih: ${fmt(diff)}`;
    status.className = 'balance-bad';
    saveBtn.disabled = true;
  }
}

function resetForm() {
  document.getElementById('form-journal').reset();
  document.querySelector('[name=journal_date]').value = new Date().toISOString().slice(0, 10);
  document.getElementById('journalLines').innerHTML = '';
  document.getElementById('rateRow').style.display = 'none';
  state.lineCount = 0;
  state.editingId = null;
  state.editingNo = null;
  state.editingReversal = false;   // v11.114
  state.rateCache = {};
  document.getElementById('formTitle').textContent = 'Jurnal Baru';
  document.getElementById('saveBtn').textContent = 'Simpan Jurnal';
  document.getElementById('cancelEditBtn').style.display = 'none';
  addLine();
  addLine();
}

async function onSubmit(e) {
  e.preventDefault();
  const f = e.target;
  const btn = document.getElementById('saveBtn');
  const isEditing = state.editingId !== null;

  if (isEditing && !state.perms.edit) {
    toast('Tidak ada akses edit jurnal', true);
    return;
  }
  if (!isEditing && !state.perms.create) {
    toast('Tidak ada akses membuat jurnal', true);
    return;
  }

  btn.disabled = true;
  btn.textContent = isEditing ? 'Mengupdate...' : 'Menyimpan...';

  try {
    const lines = collectLines();
    if (lines.length < 2) throw new Error('Minimal 2 baris jurnal');

    for (const l of lines) {
      if (!l.account_id) throw new Error(`Baris ${l._row}: akun belum dipilih`);
      const acc = state.accountsById[l.account_id];
      if (acc && (acc.code.startsWith('1-12') || acc.code.startsWith('2-11')) && !l.partner_id) {
        throw new Error(`Baris akun ${acc.code} ${acc.name} wajib pilih partner`);
      }
      if (l.currency_code !== BASE_CURRENCY && !(l.exchange_rate > 0)) {
        throw new Error(`Baris ${l._row}: kurs ${l.currency_code} belum diisi`);
      }
    }

    // v11.67 — akun tidak boleh berubah tanpa disadari saat Update. Kalau ada
    // baris yang akunnya berbeda dari akun asli (★), minta konfirmasi eksplisit.
    if (isEditing) {
      const accChanges = collectAccountChanges();
      if (accChanges.length) {
        const rincian = accChanges
          .map(c => `• Baris ${c.row}: ${c.from}\n   → ${c.to}`)
          .join('\n');
        const lanjut = confirm(
          `AKUN JURNAL DIUBAH:\n\n${rincian}\n\n` +
          `Akun asli ditandai ★ di dropdown. Lanjutkan update jurnal?`
        );
        if (!lanjut) {
          restoreAllRowAccounts();
          toast('Update dibatalkan — akun dikembalikan ke akun asli');
          return;
        }
      }
    }

    // Mata uang header otomatis mengikuti baris bila semua baris satu valuta
    const docCur = String(f.currency_code.value || BASE_CURRENCY).trim();
    let docRate = docCur === BASE_CURRENCY ? 1 : (Number(f.exchange_rate.value) || null);
    if (docCur !== BASE_CURRENCY && !docRate) {
      docRate = await getRate(docCur, f.journal_date.value);
    }
    const headerCur = pickHeaderCurrency(lines, docCur, docRate ?? 1);

    const payload = {
      journal_date: f.journal_date.value,
      description: f.description.value.trim(),
      ref_no: f.ref_no.value.trim() || null,
      currency_code: headerCur.currency_code,
      exchange_rate: headerCur.exchange_rate,
      lines
    };

    if (isEditing) {
      await updateJournal(state.editingId, payload);
      // v11.58 — update_journal_with_lock ikut menyinkronkan riwayat pembayaran
      // invoice (historical_invoice_payments) untuk jurnal penerimaan REC-*.
      if (String(state.editingNo || '').startsWith('REC-')) {
        toast('✓ Jurnal diupdate — riwayat pembayaran invoice ikut disinkronkan');
      } else if (state.editingReversal) {
        // v11.114 — nomor jurnal reversal tidak diubah, hanya tanggal/isi baris.
        toast('✓ Jurnal reversal diupdate (nomor jurnal tetap)');
      } else {
        toast('✓ Jurnal berhasil diupdate');
      }
    } else {
      const header = await createJournal(payload);
      toast(`✓ Jurnal ${header.journal_no} tersimpan`);
    }

    resetForm();
    await renderJournals();
  } catch (err) {
    toast('Gagal simpan: ' + (err.message || err), true);
  } finally {
    btn.disabled = false;
    btn.textContent = state.editingId !== null ? 'Update Jurnal' : 'Simpan Jurnal';
  }
}

// v11.33 — daftar jurnal + pencarian.
// Sebelumnya fungsi ini selalu memuat 20 jurnal terbaru tanpa cara mencari,
// sehingga jurnal bertanggal lama (impor kas KAS-*/KASADJ-*) tidak bisa dibuka.
function onJournalSearch() {
  state.journalQ    = (document.getElementById('journalSearch').value || '').trim();
  state.journalFrom = document.getElementById('journalFrom').value || '';
  state.journalTo   = document.getElementById('journalTo').value || '';
  renderJournals();
}

function onJournalSearchReset() {
  document.getElementById('journalSearch').value = '';
  document.getElementById('journalFrom').value = '';
  document.getElementById('journalTo').value = '';
  state.journalQ = '';
  state.journalFrom = '';
  state.journalTo = '';
  renderJournals();
}

// ============================================================
// TOMBOL "← KEMBALI" (v11.68)
// ------------------------------------------------------------
// Buku Besar (reports-page.js) mengirim journal.html?id=..&q=..&back=<url>
// dengan back = reports.html?tab=bb&akun=..&from=..&to=..&line=..
// URL itu juga disimpan di sessionStorage supaya tombol Kembali tetap muncul
// walau parameter hilang (reload / dibuka dari riwayat), dan hanya dipakai
// bila halaman ini memang dibuka dari halaman laporan (document.referrer).
// Kunci & TTL: BACK_URL_KEY / BACK_URL_TTL di bagian atas file.
// ============================================================
function showBackButton(url) {
  const btn = document.getElementById('backBtn');
  if (!btn || !url) return;
  btn.href = url;
  btn.style.display = 'inline-block';
}

function saveBackUrl(url) {
  try {
    sessionStorage.setItem(BACK_URL_KEY, JSON.stringify({ url, ts: Date.now() }));
  } catch (e) {
    // sessionStorage diblokir/penuh -> tombol Kembali tetap jalan lewat ?back=
  }
}

function readSavedBackUrl() {
  try {
    if (!/reports\.html/i.test(String(document.referrer || ''))) return '';
    const raw = sessionStorage.getItem(BACK_URL_KEY);
    if (!raw) return '';
    const s = JSON.parse(raw);
    if (!s || !s.url || !s.ts) return '';
    if ((Date.now() - Number(s.ts)) > BACK_URL_TTL) return '';
    return s.url;
  } catch (e) {
    return '';
  }
}

// v11.34 — dipakai saat halaman dibuka dari Buku Besar (?back=...): gulir ke
// kartu jurnal yang disorot supaya tombol Edit / Reversal / Hapus langsung
// terlihat tanpa harus mencari.
function scrollToFocusedJournal() {
  const el = document.querySelector('#journalList .journal-list-item.focus');
  if (el) el.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

async function renderJournals() {
  const wrap = document.getElementById('journalList');
  const titleEl = document.getElementById('journalListTitle');
  const isSearch = !!(state.journalQ || state.journalFrom || state.journalTo);
  const limit = isSearch ? 100 : 20;
  if (titleEl) titleEl.textContent = isSearch ? 'Hasil Pencarian Jurnal' : 'Jurnal Terakhir';
  try {
    let list = await listJournals({
      q: state.journalQ || null,
      from: state.journalFrom || null,
      to: state.journalTo || null,
      limit
    });

    // v11.34 — pastikan jurnal yang dituju (?id=, dari tombol "Kelola" di Buku
    // Besar) selalu ikut tampil, walau di luar 20 terbaru / hasil pencarian.
    // getJournal mengembalikan header + lines; yang dipakai di sini hanya
    // field header, jadi aman disisipkan ke daftar.
    if (state.focusId && !list.some(j => Number(j.id) === Number(state.focusId))) {
      try {
        const focus = await getJournal(state.focusId);
        list = [focus, ...list];
      } catch (e) {
        // jurnal sudah dihapus / tidak bisa dibaca -> cukup tampilkan daftar
      }
    }

    if (!list.length) {
      wrap.innerHTML = isSearch
        ? '<div style="color:#9ca3af;font-size:14px;">Tidak ada jurnal yang cocok. Coba kata kunci lain (mis. <b>KASADJ</b> atau <b>KAS-202611</b>) atau longgarkan rentang tanggal.</div>'
        : '<div style="color:#9ca3af;font-size:14px;">Belum ada jurnal.</div>';
      return;
    }

    const ids = list.map(j => j.id);
    const { data: sums } = await supabase
      .from('journal_lines')
      .select('journal_id, debit_base, credit_base, currency_code')
      .in('journal_id', ids);

    const sumMap = {};
    (sums || []).forEach(r => {
      const s = sumMap[r.journal_id] || (sumMap[r.journal_id] = { d: 0, c: 0, curs: new Set() });
      s.d += Number(r.debit_base);
      s.c += Number(r.credit_base);
      if (r.currency_code) s.curs.add(String(r.currency_code).trim());
    });

    // v11.66 — tandai jurnal pembayaran hutang/piutang. Dihapus dari halaman ini
    // TIDAK membatalkan pembayarannya (baris purchase_payments /
    // historical_invoice_payments tetap ada), jadi tombol Hapus diganti tombol
    // "Kelola di Hutang/Piutang" yang membuka tab pembayaran yang benar.
    let payLinks = new Map();
    try {
      payLinks = await findPaymentJournalLinks(ids);
    } catch (err) {
      console.warn('[journal-form] findPaymentJournalLinks:', err.message || err);
    }

    // Halaman tujuan koreksi (Hutang / Piutang) hanya ditawarkan bila role ini
    // memang boleh membukanya (page_access).
    let canHutangPage = false, canPiutangPage = false;
    if (payLinks.size) {
      [canHutangPage, canPiutangPage] = await Promise.all([
        canAccess('hutang'), canAccess('piutang')
      ]);
    }

    wrap.innerHTML = list.map(j => {
      const s = sumMap[j.id] || { d: 0, c: 0, curs: new Set() };
      const headCur = String(j.currency_code || 'IDR').trim();
      let cur = headCur !== 'IDR' ? ` (${headCur} @${j.exchange_rate})` : '';
      if (s.curs.size > 1) cur += ' · multi-valuta';
      const isReversed = j.reversed_by !== null;
      const isReversal = j.reversal_of !== null;
      const payLink    = payLinks.get(Number(j.id));   // 'hutang' | 'piutang' | undefined
      const badge = isReversed
        ? `<span style="background:#fef3c7;color:#92400e;padding:2px 8px;border-radius:4px;font-size:11px;margin-left:6px;">REVERSED</span>`
        : (isReversal
          ? `<span style="background:#dbeafe;color:#1e40af;padding:2px 8px;border-radius:4px;font-size:11px;margin-left:6px;">REVERSAL</span>`
          : '');
      const payPageOk = payLink === 'hutang' ? canHutangPage
                     : payLink === 'piutang' ? canPiutangPage
                     : false;
      const payBadge = payLink === 'hutang'
        ? `<span style="background:#ede9fe;color:#5b21b6;padding:2px 8px;border-radius:4px;font-size:11px;margin-left:6px;">BAYAR HUTANG</span>`
        : (payLink === 'piutang'
          ? `<span style="background:#cffafe;color:#155e75;padding:2px 8px;border-radius:4px;font-size:11px;margin-left:6px;">BAYAR PIUTANG</span>`
          : '');
      const payNote = payLink
        ? `<div style="margin-top:4px;font-size:12px;color:#92400e;">Jurnal pembayaran ${payLink === 'hutang' ? 'hutang' : 'piutang'} — ` +
          `jangan dihapus di sini. Hapus/koreksi dari halaman ` +
          `<b>${payLink === 'hutang' ? 'Hutang' : 'Piutang'}</b> (tab Pembayaran) supaya status invoice ikut dihitung ulang.` +
          (payPageOk ? '' : ' Minta bantuan user yang punya akses halaman tersebut.') +
          `</div>`
        : '';

      const showEdit     = state.perms.edit && (state.isSuperadmin || (!isReversed && !isReversal));
      const showReversal = state.perms.reversal && !isReversed && !isReversal;
      // Jurnal pembayaran: Hapus permanen ditiadakan (tidak menyinkronkan status).
      // v11.114 — superadmin: Hapus juga tersedia untuk jurnal reversal & jurnal
      // yang sudah di-reversal (RPC menghapus pasangannya sekaligus dan menolak
      // bila jurnal masih dirujuk modul lain).
      const showDelete   = state.perms.delete && !payLink && (state.isSuperadmin || !isReversal);

      // v11.114 — keterangan khusus superadmin
      const saNote = state.isSuperadmin && (isReversal || isReversed)
        ? `<div style="margin-top:4px;font-size:12px;color:#1e40af;">Mode superadmin: jurnal ${isReversal
              ? 'REVERSAL bisa diedit tanggalnya'
              : 'sudah di-reversal bisa diedit'}; tombol <b>Hapus</b> menghapus ${isReversal
              ? 'hanya jurnal reversal ini (jurnal asli kembali aktif)'
              : 'jurnal ini <b>beserta jurnal reversal-nya</b>'}.</div>`
        : '';

      const buttons = [];
      if (showEdit) buttons.push(
        `<button class="btn btn-secondary" style="padding:4px 10px;font-size:12px;" data-edit="${j.id}">Edit</button>`
      );
      if (showReversal) buttons.push(
        `<button class="btn btn-secondary" style="padding:4px 10px;font-size:12px;background:#fef3c7;color:#92400e;" data-reverse="${j.id}" data-no="${esc(j.journal_no)}">Reversal</button>`
      );
      if (showDelete) buttons.push(
        `<button class="btn btn-danger" style="padding:4px 10px;font-size:12px;" data-delete="${j.id}" data-no="${esc(j.journal_no)}" data-reversal="${isReversal ? 1 : 0}" data-reversed="${isReversed ? 1 : 0}">Hapus</button>`
      );
      if (payLink && payPageOk) buttons.push(
        `<a class="btn btn-secondary" href="${payLink === 'hutang' ? './hutang.html?tab=payment' : './piutang.html'}"
            style="padding:4px 10px;font-size:12px;text-decoration:none;background:#ede9fe;color:#5b21b6;">Kelola di ${payLink === 'hutang' ? 'Hutang' : 'Piutang'}</a>`
      );

      const buttonsHtml = buttons.length
        ? `<div style="margin-top:6px;display:flex;gap:6px;flex-wrap:wrap;">${buttons.join('')}</div>`
        : '';

      const creator = j.created_by
        ? esc(state.userMap.get(j.created_by) || 'user tidak dikenal')
        : '—';

      return `
        <div class="journal-list-item${Number(j.id) === Number(state.focusId) ? ' focus' : ''}" data-jid="${j.id}">
          <div><b>${esc(j.journal_no)}</b>${badge}${payBadge} — ${esc(j.description || '')}</div>
          <div class="meta">${fmtTgl(j.journal_date)}${cur} · Debit ${fmt(s.d)} · Kredit ${fmt(s.c)} · Input: ${creator}</div>
          ${payNote}
          ${saNote}
          ${buttonsHtml}
        </div>`;
    }).join('') +
      `<div style="color:#6b7280;font-size:12px;margin-top:8px;">
        Menampilkan ${list.length} jurnal${isSearch ? ' hasil pencarian' : ' terbaru'}${list.length >= limit
          ? ` (batas ${limit} — persempit kata kunci atau rentang tanggal untuk melihat sisanya)`
          : ''}.
      </div>`;

    wrap.querySelectorAll('[data-edit]').forEach(btn => {
      btn.addEventListener('click', () => loadEdit(Number(btn.dataset.edit)));
    });
    wrap.querySelectorAll('[data-reverse]').forEach(btn => {
      btn.addEventListener('click', () => onReverse(Number(btn.dataset.reverse), btn.dataset.no));
    });
    wrap.querySelectorAll('[data-delete]').forEach(btn => {
      btn.addEventListener('click', () => onDelete(
        Number(btn.dataset.delete), btn.dataset.no,
        btn.dataset.reversal === '1', btn.dataset.reversed === '1'
      ));
    });
  } catch (err) {
    wrap.innerHTML = `<div style="color:#b91c1c;font-size:13px;">Gagal muat: ${esc(err.message)}</div>`;
  }
}

async function loadEdit(journalId) {
  try {
    if (!state.perms.edit) throw new Error('Tidak ada akses edit jurnal');
    const j = await getJournal(journalId);
    state.editingId = journalId;
    state.editingNo = j.journal_no || null;
    state.editingReversal = !!j.reversal_of;   // v11.114

    const f = document.getElementById('form-journal');
    f.journal_date.value = j.journal_date;
    f.description.value = j.description || '';
    f.ref_no.value = j.ref_no || '';
    f.currency_code.value = String(j.currency_code || 'IDR').trim();
    onCurrencyChange({ target: f.currency_code });
    f.exchange_rate.value = f.currency_code.value !== 'IDR' ? (j.exchange_rate || '') : '';

    document.getElementById('journalLines').innerHTML = '';
    state.lineCount = 0;

    for (const l of j.lines) {
      const lineCur = String(l.currency_code || j.currency_code || 'IDR').trim();
      const lineRate = Number(l.exchange_rate)
        || (lineCur === 'IDR' ? 1 : Number(j.exchange_rate) || 0);

      const row = addLine({
        account_id: l.account_id,
        partner_id: l.partner_id,
        currency_code: lineCur,
        exchange_rate: lineRate,
        debit:  Number(l.debit)  > 0 ? l.debit  : null,
        credit: Number(l.credit) > 0 ? l.credit : null,
        memo:   l.memo || null          // v11.53
      });
      row.dataset.curTouched = '1';
    }
    recalcTotals();

    const baseTitle = j.journal_no && String(j.journal_no).startsWith('REC-')
      ? `Edit Jurnal — ${j.journal_no} (penerimaan piutang: riwayat bayar invoice ikut diperbarui)`
      : `Edit Jurnal — ${j.journal_no}`;
    // v11.114 — superadmin boleh mengedit jurnal reversal / yang sudah di-reversal
    const extraTitle = state.isSuperadmin
      ? (j.reversal_of ? ' · JURNAL REVERSAL (mode superadmin)'
        : (j.reversed_by ? ' · sudah di-reversal (mode superadmin)' : ''))
      : '';
    document.getElementById('formTitle').textContent = baseTitle + extraTitle;
    document.getElementById('saveBtn').textContent = 'Update Jurnal';
    document.getElementById('cancelEditBtn').style.display = 'inline-block';
    f.scrollIntoView({ behavior: 'smooth' });
  } catch (err) {
    toast('Gagal memuat jurnal: ' + err.message, true);
  }
}

// v11.113 — tanggal reversal bisa dipilih user (default hari ini).
// Dipakai untuk koreksi yang harus masuk ke periode yang sama dengan jurnal salah
// (mis. input ganda November → reversal bertanggal November, bukan hari ini).
// Guard di UI: format, bukan tanggal masa depan, periode tujuan belum dikunci.
// Guard akhir tetap di data layer (journals.js) + RPC periode.
async function onReverse(journalId, journalNo) {
  if (!state.perms.reversal) { toast('Tidak ada akses reversal', true); return; }

  const today = new Date().toISOString().slice(0, 10);
  const input = prompt(
    `Reversal jurnal ${journalNo}\n\n` +
    `Tanggal jurnal reversal (format dd-mm-yyyy, contoh 30-11-2026).\n` +
    `Default hari ini: ${fmtTgl(today)}.\n\n` +
    `Isi dengan tanggal di periode yang mau dikoreksi (mis. akhir bulan lalu) ` +
    `supaya koreksi masuk ke periode yang sama — selama periodenya BELUM dikunci.`,
    fmtTgl(today)
  );
  if (input === null) return;                       // user batal
  // v11.169 — terima ketikan dd-mm-yyyy / dd/mm/yyyy / yyyy-mm-dd, simpan sebagai ISO.
  const journalDate = tglKeIso(input);
  if (!journalDate) {
    toast('Format tanggal harus dd-mm-yyyy (contoh 30-11-2026)', true); return;
  }
  if (journalDate > today) {
    toast('Tanggal reversal tidak boleh melewati hari ini', true); return;
  }

  try {
    if (await isPeriodLocked(journalDate)) {
      toast(`Periode ${journalDate.slice(0,7)} sudah dikunci. Pilih tanggal di periode yang masih terbuka.`, true);
      return;
    }
  } catch (err) {
    toast('Gagal cek periode: ' + (err.message || err), true); return;
  }

  if (!confirm(
    `Reversal jurnal ${journalNo} bertanggal ${fmtTgl(journalDate)}?\n\n` +
    `Sistem akan membuat jurnal balik otomatis (nomor JV-${journalDate.slice(0,7).replace('-','')}-xxxx). ` +
    `Jurnal asli tetap tersimpan dengan tanda REVERSED dan tidak diubah tanggalnya.`
  )) return;

  try {
    const header = await reverseJournal(journalId, journalDate);
    toast(`✓ Reversal dibuat: ${header.journal_no} (${fmtTgl(header.journal_date)})`);
    if (state.editingId === journalId) resetForm();
    await renderJournals();
  } catch (err) {
    toast('Gagal reversal: ' + (err.message || err), true);
  }
}

async function onDelete(journalId, journalNo, isReversal = false, isReversed = false) {
  if (!state.perms.delete) { toast('Tidak ada akses hapus jurnal', true); return; }

  // v11.66 — jurnal pembayaran hutang/piutang tidak boleh dihapus dari sini:
  // delete_journal_with_lock tidak menyentuh purchase_payments /
  // historical_invoice_payments, jadi status invoice jadi basi. Arahkan user
  // ke halaman yang benar (tab Pembayaran) alih-alih menghapus.
  try {
    const links = await findPaymentJournalLinks([journalId]);
    const link = links.get(Number(journalId));
    if (link) {
      const label = link === 'hutang' ? 'Hutang' : 'Piutang';
      const url   = link === 'hutang' ? './hutang.html?tab=payment' : './piutang.html';
      const bisaBuka = await canAccess(link);
      const pesan =
        `Jurnal ${journalNo} adalah JURNAL PEMBAYARAN ${link.toUpperCase()}.\n\n` +
        `Jangan dihapus dari halaman Jurnal: hapus jurnal TIDAK membatalkan pembayarannya, ` +
        `sehingga status invoice tetap "paid" padahal jurnalnya hilang.\n\n`;
      if (!bisaBuka) {
        alert(pesan + `Hapus/koreksi pembayaran hanya bisa dilakukan dari halaman ${label} ` +
          `(tab Pembayaran). Role Anda tidak punya akses ke halaman tersebut — ` +
          `minta bantuan user yang berwenang.`);
        return;
      }
      const lanjut = confirm(pesan +
        `Hapus/koreksi pembayaran dari halaman ${label} (tab Pembayaran).\n\n` +
        `Buka halaman ${label} sekarang?`);
      if (lanjut) location.href = url;
      return;
    }
  } catch (err) {
    toast('Gagal memeriksa jenis jurnal: ' + (err.message || err), true);
    return;
  }

  // v11.114 — keterangan khusus jurnal reversal (superadmin)
  const ketReversal = isReversal
    ? `\n\nJurnal ini JURNAL REVERSAL. Yang dihapus hanya jurnal reversal;\n` +
      `jurnal aslinya kembali aktif (bisa di-reversal ulang atau dibiarkan).`
    : (isReversed
      ? `\n\nJurnal ini SUDAH DI-REVERSAL. Jurnal reversal-nya IKUT DIHAPUS\n` +
        `(dua jurnal hilang sekaligus) supaya tidak ada reversal tanpa jurnal asli.`
      : '');

  if (!confirm(
    `HAPUS PERMANEN jurnal ${journalNo}?${ketReversal}\n\n` +
    `Tindakan ini tidak bisa dibatalkan. Untuk koreksi normal, gunakan Reversal.`
  )) return;
  if (!confirm(`Konfirmasi sekali lagi: hapus permanen ${journalNo}?`)) return;
  try {
    await deleteJournal(journalId);
    toast(isReversed
      ? `✓ Jurnal ${journalNo} + reversal-nya dihapus permanen`
      : `✓ Jurnal ${journalNo} dihapus permanen`);
    if (state.editingId === journalId) resetForm();
    // jurnal yang disorot sudah tidak ada -> hentikan penyorotan
    if (Number(state.focusId) === Number(journalId)) state.focusId = null;
    await renderJournals();
  } catch (err) {
    toast('Gagal hapus: ' + (err.message || err), true);
  }
}