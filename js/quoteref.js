// แหล่งอ้างอิงราคาในรายการใบเสนอราคา (ร้าน/ซัพ ลิงก์ ไฟล์ใบเสนอราคาจากซัพ) — ใช้ภายใน ลูกค้าไม่เห็น
// ไฟล์อยู่ใน bucket "quote-refs" แบบ private ที่ <uuid>.<ext> — RLS ให้เฉพาะ Admin
// ไม่ลบไฟล์ที่บันทึกแล้ว เพราะใบที่คัดลอกไปอาจใช้ไฟล์เดียวกัน
import { sb } from './supabase.js';
import { prepareReceipt } from './receipt.js';

const BUCKET = 'quote-refs';
const MAX_PDF = 10 * 1024 * 1024; // ต้องตรงกับ file_size_limit ของ bucket
export const REF_ACCEPT = 'image/*,application/pdf';
export const isPdfRef = path => /\.pdf$/i.test(path || '');

const bucket = () => sb.storage.from(BUCKET);

// ย่อรูปเหมือนใบเสร็จ · PDF รับได้ถึง 10 MB
async function prepareRef(file) {
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
    if (file.size > MAX_PDF) throw new Error('ไฟล์ PDF ใหญ่เกิน 10 MB');
    return { blob: file, type: 'application/pdf', ext: 'pdf' };
  }
  return prepareReceipt(file);
}

// อัปโหลดแล้วคืน path · throw Error ข้อความภาษาไทย
export async function uploadRef(file) {
  const prepared = await prepareRef(file);
  const path = `${crypto.randomUUID()}.${prepared.ext}`;
  const { error } = await bucket().upload(path, prepared.blob, { contentType: prepared.type, upsert: false });
  if (error) throw new Error(refErrText(error));
  return path;
}

// ลบไฟล์ที่เพิ่งอัปโหลดแต่ยังไม่ได้บันทึก (ไม่ขัดขวางงานหลัก)
export async function removeRef(path) {
  if (!path) return;
  try {
    const { error } = await bucket().remove([path]);
    if (error) console.warn('ลบไฟล์อ้างอิงไม่สำเร็จ', error.message);
  } catch (e) { console.warn('ลบไฟล์อ้างอิงไม่สำเร็จ', e); }
}

// เปิดไฟล์ในแท็บใหม่ · เปิดแท็บก่อน await เพื่อไม่ให้ iPhone บล็อก popup
export async function openRef(path) {
  const win = window.open('', '_blank');
  try {
    const { data, error } = await bucket().createSignedUrl(path, 600);
    if (error) throw error;
    if (win) win.location.href = data.signedUrl; else location.href = data.signedUrl;
  } catch (e) {
    win?.close();
    throw new Error(refErrText(e));
  }
}

// ลิงก์ที่ผู้ใช้พิมพ์ → URL ที่เปิดได้ (ไม่ใส่ http ก็ได้) หรือ '' ถ้าไม่ใช่ลิงก์
export function safeUrl(text) {
  const t = String(text || '').trim();
  if (!t) return '';
  const withProto = /^[a-z][a-z0-9+.-]*:/i.test(t) ? t : 'https://' + t;
  try {
    const u = new URL(withProto);
    return u.protocol === 'http:' || u.protocol === 'https:' ? u.href : '';
  } catch { return ''; }
}

// ชื่อโดเมนสั้น ๆ สำหรับแสดง เช่น shopee.co.th
export function urlHost(text) {
  const u = safeUrl(text);
  try { return u ? new URL(u).hostname.replace(/^www\./, '') : ''; } catch { return ''; }
}

export function refErrText(e) {
  const m = String(e?.message || e || '');
  if (/bucket not found/i.test(m)) return 'ยังไม่ได้เปิดที่เก็บไฟล์อ้างอิงใน Supabase (รัน migration quote_refs ก่อน)';
  if (/row-level security|unauthorized|403/i.test(m)) return 'ไม่มีสิทธิ์แนบไฟล์อ้างอิง (เฉพาะ Admin)';
  if (/exceeded|too large|413/i.test(m)) return 'ไฟล์ใหญ่เกิน 10 MB';
  if (/mime|type .* not supported/i.test(m)) return 'แนบได้เฉพาะรูปภาพหรือไฟล์ PDF';
  if (/failed to fetch|network/i.test(m)) return 'เชื่อมต่ออินเทอร์เน็ตไม่ได้ ลองใหม่อีกครั้ง';
  return m || 'เกิดข้อผิดพลาด';
}
