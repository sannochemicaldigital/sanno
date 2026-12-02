// js/ubah-password-page.js
// v11.81 — halaman "Ganti Password" (dipakai user sendiri).
//   Aturan main:
//   * Halaman ini TIDAK memakai requirePageAccess(), karena justru di sinilah
//     user yang wajib ganti password harus tetap bisa masuk.
//   * Verifikasi password lama + kebijakan password dilakukan di server
//     (RPC self_change_password). Validasi di sini hanya untuk UX cepat.
import {
  changePassword,
  checkSessionState,
  logout,
  PASSWORD_MIN_LENGTH
} from './auth.js?v=11.81.0';

const BUILD = 'v11.81.0';
document.body.dataset.build = BUILD;

const $ = (id) => document.getElementById(id);
const form = $('pwForm');
const oldEl = $('oldPassword');
const newEl = $('newPassword');
const confEl = $('confirmPassword');
const saveBtn = $('saveBtn');
const msgBox = $('msgBox');
const noticeEl = $('noticeWajib');
const whoBox = $('whoBox');

let account = null;
let ready = false;

const forced = new URLSearchParams(location.search).get('wajib') === '1';

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => (
    { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
  ));
}

function showMsg(kind, text) {
  msgBox.className = `msg ${kind} show`;
  msgBox.textContent = text;
}

function hideMsg() {
  msgBox.className = 'msg';
  msgBox.textContent = '';
}

// ============================================================
// VALIDASI LOKAL (server tetap memeriksa ulang)
// ============================================================
function ruleChecks() {
  const oldPw = oldEl.value;
  const newPw = newEl.value;
  const conf = confEl.value;
  const uname = String(account?.username || '').toLowerCase();
  return {
    len: newPw.length >= PASSWORD_MIN_LENGTH,
    mix: /[A-Za-z]/.test(newPw) && /[0-9]/.test(newPw),
    diff: newPw !== '' && newPw !== oldPw,
    match: newPw !== '' && newPw === conf,
    uname: uname === '' || newPw.toLowerCase() !== uname
  };
}

function paintRules() {
  const c = ruleChecks();
  document.querySelectorAll('#rules li').forEach((li) => {
    const key = li.dataset.rule;
    li.classList.toggle('ok', c[key] === true);
  });
}

function localError() {
  const c = ruleChecks();
  if (!oldEl.value) return 'Password saat ini wajib diisi.';
  if (!c.len) return `Password baru minimal ${PASSWORD_MIN_LENGTH} karakter.`;
  if (!c.mix) return 'Password baru harus memuat huruf dan angka.';
  if (!c.uname) return 'Password baru tidak boleh sama dengan username.';
  if (!c.diff) return 'Password baru tidak boleh sama dengan password lama.';
  if (!c.match) return 'Ulangi password baru dengan tepat sama.';
  return null;
}

// ============================================================
// SUBMIT
// ============================================================
async function onSubmit(e) {
  e.preventDefault();
  if (!ready) return;
  hideMsg();

  const err = localError();
  if (err) {
    showMsg('error', err);
    return;
  }

  saveBtn.disabled = true;
  saveBtn.textContent = 'Menyimpan…';
  try {
    await changePassword(oldEl.value, newEl.value);
    showMsg('ok', 'Password berhasil diganti. Mengarahkan ke dashboard…');
    form.querySelectorAll('input, button').forEach((el) => { el.disabled = true; });
    setTimeout(() => location.replace('./dashboard.html'), 1300);
  } catch (e2) {
    const msg = e2?.message || 'Gagal mengganti password';
    showMsg('error', msg);
    saveBtn.disabled = false;
    saveBtn.textContent = 'Simpan Password Baru';
  }
}

// ============================================================
// INISIALISASI
// ============================================================
(async () => {
  try {
    const state = await checkSessionState();
    if (state.status === 'inactive') {
      location.replace('./index.html?msg=nonaktif');
      return;
    }
    if (state.status !== 'ok' || !state.account) {
      location.replace('./index.html');
      return;
    }

    account = state.account;
    const label = account.full_name
      ? `${esc(account.full_name)} — <b>${esc(account.username || account.email)}</b>`
      : `<b>${esc(account.username || account.email)}</b>`;
    whoBox.innerHTML = `Masuk sebagai ${label}` +
      (account.role ? ` <span style="color:#9ca3af;">(${esc(account.role)})</span>` : '');

    if (forced || account.must_change_password) {
      noticeEl.classList.add('show');
    }

    [oldEl, newEl, confEl].forEach((el) => el.addEventListener('input', paintRules));
    $('showPass').addEventListener('change', (ev) => {
      const type = ev.target.checked ? 'text' : 'password';
      [oldEl, newEl, confEl].forEach((el) => { el.type = type; });
    });
    form.addEventListener('submit', onSubmit);
    $('logoutBtn').addEventListener('click', logout);

    paintRules();
    ready = true;
    console.info(`[ubah-password-page] build ${BUILD}`);
  } catch (e) {
    showMsg('error', e?.message || 'Gagal memuat status akun');
  }
})();
