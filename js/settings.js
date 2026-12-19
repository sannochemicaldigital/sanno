// js/settings.js
import { supabase } from './supabase-client.js';
import { getSetting } from './auth.js';
// v11.175 — pilihan format tanggal tampilan (satu sumber dengan js/date-format.js)
import { FORMAT_TANGGAL_OPTIONS, FORMAT_TANGGAL_DEFAULT } from './date-format.js?v=11.175';

// Daftar setting yang bisa diatur admin
export const SETTING_DEFS = [
  {
    key: 'so_approval_mode',
    label: 'Mode Approval Sales Order',
    type: 'select',
    options: [
      { value: 'supervisor_only', label: 'Supervisor saja' },
      { value: 'finance_and_supervisor', label: 'Finance + Supervisor (paralel)' }
    ],
    help: 'Menentukan siapa yang harus approve SO sebelum DO terbit.'
  },
  {
    key: 'ppn_rate',
    label: 'Tarif PPN (%)',
    type: 'number',
    step: '0.01',
    help: 'Tarif PPN otomatis untuk penjualan kredit dan tunai.'
  },
  {
    key: 'delivery_by',
    label: 'Mark Delivered Oleh',
    type: 'select',
    options: [
      { value: 'gudang', label: 'Gudang' }
    ],
    help: 'Role yang bertanggung jawab menandai DO sebagai delivered.'
  },
  {
    // v11.175 — format tanggal tampilan, berlaku untuk SEMUA halaman + cetak.
    key: 'date_format',
    label: 'Format Tanggal Tampilan',
    type: 'select',
    options: FORMAT_TANGGAL_OPTIONS,
    default: FORMAT_TANGGAL_DEFAULT,
    help: 'Berlaku untuk semua tanggal di layar maupun dokumen cetak ' +
      '(tabel, kartu, dialog, invoice, DO, laporan). Nilai di database tetap YYYY-MM-DD.'
  }
];

export async function getAllSettings() {
  const { data, error } = await supabase
    .from('app_settings')
    .select('key, value, updated_at')
    .order('key');
  if (error) throw error;
  return Object.fromEntries(data.map(s => [s.key, s]));
}

export async function updateSetting(key, value) {
  const { data: { session } } = await supabase.auth.getSession();
  const { error } = await supabase
    .from('app_settings')
    .upsert({
      key,
      value: String(value),
      updated_by: session?.user?.id ?? null,
      updated_at: new Date().toISOString()
    }, { onConflict: 'key' });
  if (error) throw error;
}