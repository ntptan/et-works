// สต็อกของ — เรียก function ใน Supabase (migration 20261227100000)
// ช่าง (member) เห็นชื่อ/จำนวน และเบิก/คืนได้ · ทุนเห็นเฉพาะ Admin
import { sb } from './supabase.js';
import { errText } from './ui.js';

const missing = m => /stock_(list|receive|withdraw|return|adjust|my_outs|items|moves)/.test(m) && /exist|schema cache|could not find/i.test(m);

// ข้อความ error ภาษาไทย (ข้อความจาก function เป็นไทยอยู่แล้ว)
export function stockErrText(error) {
  const m = error?.message || String(error || '');
  if (missing(m)) return 'ยังไม่ได้เปิดระบบสต็อกใน Supabase (รัน migration 20261227100000 ก่อน)';
  if (/stock_items_name_uq|duplicate key/i.test(m)) return 'มีของชื่อนี้ในสต็อกแล้ว';
  if (/stock_moves_item_id_fkey|foreign key/i.test(m)) return 'ลบไม่ได้ เพราะของนี้มีประวัติรับ/เบิกแล้ว (ปรับยอดเป็น 0 แทนได้)';
  if (/[ก-๙]/.test(m) && !/row-level|permission denied/i.test(m)) return m;
  return errText(error);
}

const num = v => Number(v) || 0;

// แสดงจำนวน: ไม่เกิน 3 ตำแหน่ง ตัด 0 ท้าย (12.5, 3, 1,250)
export function fmtQty(n) {
  return num(n).toLocaleString('th-TH', { maximumFractionDigits: 3 });
}

// ใกล้หมด = ตั้งขั้นต่ำไว้ และเหลือไม่เกินขั้นต่ำ
export function isLow(item) {
  return item?.min_qty !== null && item?.min_qty !== undefined && num(item.qty) <= num(item.min_qty);
}

async function call(fn, args) {
  const { data, error } = await sb.rpc(fn, args);
  return { data, error };
}

export async function loadStock() {
  const { data, error } = await call('stock_list', {});
  return { list: (data || []).map(r => ({ ...r, qty: num(r.qty), min_qty: r.min_qty === null ? null : num(r.min_qty) })), error };
}

// p = { itemId, name, unit, qty, unitCost, shop, note, date }
export function receiveStock(p) {
  return call('stock_receive', {
    p_item_id: p.itemId || null, p_name: p.name || null, p_unit: p.unit || null, p_qty: p.qty,
    p_unit_cost: p.unitCost ?? null, p_shop: p.shop || null, p_note: p.note || null, p_date: p.date || null,
  });
}

// p = { itemId, projectId, qty, note, jobId }
export function withdrawStock(p) {
  return call('stock_withdraw', {
    p_item_id: p.itemId, p_project_id: p.projectId, p_qty: p.qty, p_note: p.note || null, p_job_id: p.jobId || null,
  });
}

export function returnStock(moveId, qty) {
  return call('stock_return', { p_move_id: moveId, p_qty: qty });
}

export function adjustStock(itemId, qty, note) {
  return call('stock_adjust', { p_item_id: itemId, p_qty: qty, p_note: note || null });
}

// รายการเบิกที่ยังคืนได้ (ช่าง = ของตัวเอง · Admin = ทุกคน)
export async function myOuts(limit = 50) {
  const { data, error } = await call('stock_my_outs', { p_limit: limit });
  return { list: (data || []).map(r => ({ ...r, qty: num(r.qty), returnable: num(r.returnable) })), error };
}

// ประวัติของ 1 รายการ (Admin อ่านตารางได้ตรง)
export async function itemMoves(itemId, limit = 60) {
  const { data, error } = await sb.from('stock_moves')
    .select('id, kind, qty, unit_cost, project_id, tx_id, job_id, ref_move_id, shop, note, moved_on, created_by, created_at')
    .eq('item_id', itemId).order('created_at', { ascending: false }).limit(limit);
  return { list: data || [], error };
}

// รับเข้าสต็อกทั้งหมด (ใช้ในสมุดราคา: เป็นประวัติทุน)
export async function stockInMoves(limit = 500) {
  const { data, error } = await sb.from('stock_moves')
    .select('id, item_id, qty, unit_cost, shop, note, moved_on, stock_items(name, unit)')
    .eq('kind', 'in').order('created_at', { ascending: false }).limit(limit);
  return { list: data || [], error };
}

// แก้ชื่อ/หน่วย/ขั้นต่ำ/หมายเหตุ (Admin)
export async function updateStockItem(id, patch) {
  const { error } = await sb.from('stock_items').update(patch).eq('id', id);
  return { error };
}

export async function deleteStockItem(id) {
  const { error } = await sb.from('stock_items').delete().eq('id', id);
  return { error };
}

// อ่านจำนวนจากช่องกรอก ("1,250.5" → 1250.5) · ไม่ใช่ตัวเลข = NaN
export function parseQty(text) {
  const t = String(text ?? '').replace(/,/g, '').trim();
  if (t === '') return NaN;
  const n = Number(t);
  return Number.isFinite(n) ? Math.round(n * 1000) / 1000 : NaN;
}
