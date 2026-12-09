// ชื่อเล่นผู้ใช้ (ตาราง profiles) — ใช้แสดง "ชานนท์" แทน chanon.prommai ทั้งแอป
// โหลดครั้งเดียวตอนเข้าระบบ (เห็นได้เฉพาะชื่อของคนที่อยู่ Project เดียวกัน)
import { sb } from './supabase.js';
import { store } from './store.js';

const names = new Map(); // user_id → ชื่อเล่น
let ready = false;        // โหลดตาราง profiles ได้ (รัน migration แล้ว)
export const NAME_MAX = 40;

export async function loadNames() {
  const { data, error } = await sb.from('profiles').select('id,display_name');
  names.clear();
  ready = !error;
  if (error) return false; // ยังไม่ได้รัน migration ก็ใช้อีเมลแทนไปก่อน
  (data || []).forEach(p => { if (p.display_name) names.set(p.id, p.display_name); });
  return true;
}

// ชื่อที่ใช้แสดง: ชื่อเล่น → ส่วนหน้า @ ของอีเมล → "สมาชิก"
export function personName(userId, email) {
  return names.get(userId) || String(email || '').split('@')[0] || 'สมาชิก';
}

export const namesReady = () => ready;
export const myName = () => personName(store.user?.id, store.user?.email);
export const hasMyName = () => names.has(store.user?.id);

// บันทึกชื่อเล่นของตัวเอง (ว่าง = ลบชื่อ กลับไปใช้อีเมล)
export async function saveMyName(raw) {
  const display_name = String(raw || '').replace(/\s+/g, ' ').trim() || null;
  if (display_name && display_name.length > NAME_MAX) throw new Error(`ชื่อยาวเกิน ${NAME_MAX} ตัวอักษร`);
  const { error } = await sb.from('profiles').upsert({ id: store.user.id, display_name }, { onConflict: 'id' });
  if (error) throw error;
  if (display_name) names.set(store.user.id, display_name); else names.delete(store.user.id);
  window.dispatchEvent(new CustomEvent('et:names-changed'));
}
