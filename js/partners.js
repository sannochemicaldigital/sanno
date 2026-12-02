// js/partners.js
import { supabase } from './supabase-client.js';

// v11.77 — type 'both' = customer SEKALIGUS vendor (ada di production).
// Halaman yang meminta 'customer' (Sales Order) atau 'vendor' (Hutang) WAJIB ikut
// menampilkan partner 'both'; kalau tidak, pelanggan bertipe both hilang dari
// dropdown. Pola sama dengan hutang-page.js: .in('type', ['vendor','both']).
// 'third_party' tetap murni (tidak ikut both).
const TYPE_WITH_BOTH = new Set(['customer', 'vendor']);

export async function listPartners(type = null) {
  let q = supabase.from('partners').select('*').eq('is_active', true).order('name');
  if (type) q = TYPE_WITH_BOTH.has(type) ? q.in('type', [type, 'both']) : q.eq('type', type);
  const { data, error } = await q;
  if (error) throw error;
  return data;
}

export async function createPartner(p) {
  const { data, error } = await supabase.from('partners').insert(p).select().single();
  if (error) throw error;
  return data;
}

export async function updatePartner(id, patch) {
  const { data, error } = await supabase
    .from('partners')
    .update(patch)
    .eq('id', id)
    .select()
    .single();
  if (error) throw error;
  return data;
}