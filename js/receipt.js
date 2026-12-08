// ใบเสร็จ: เตรียมไฟล์ (ย่อรูปในเครื่อง), อัปโหลด/ย้าย/ลบใน Storage, ลิงก์ชั่วคราวสำหรับเปิดดู
// ไฟล์อยู่ใน bucket "receipts" แบบ private ที่ <project_id>/<uuid>.<ext> — RLS ให้เฉพาะ Admin ของ Project
import { sb } from './supabase.js';

const BUCKET = 'receipts';
const MAX_SIDE = 1600;               // ด้านยาวสุดของรูปหลังย่อ (อ่านตัวหนังสือในใบเสร็จได้ชัด)
const MAX_BYTES = 5 * 1024 * 1024;   // ต้องตรงกับ file_size_limit ของ bucket
const KEEP_AS_IS = ['image/jpeg', 'image/png', 'image/webp'];
export const RECEIPT_ACCEPT = 'image/*,application/pdf';

const bucket = () => sb.storage.from(BUCKET);
export const isPdfPath = path => /\.pdf$/i.test(path || '');

// เปิดรูปเป็น bitmap (รองรับทั้งเบราว์เซอร์ใหม่และเก่า)
async function decodeImage(file) {
  if ('createImageBitmap' in window) {
    try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { /* ลองอีกวิธี */ }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    return img;
  } finally { URL.revokeObjectURL(url); }
}

async function shrinkImage(file) {
  const img = await decodeImage(file);
  const w = img.width, h = img.height;
  const scale = Math.min(1, MAX_SIDE / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale);
  canvas.height = Math.round(h * scale);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';                         // PNG โปร่งใส → พื้นขาว
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  img.close?.();
  const blob = await new Promise(res => canvas.toBlob(res, 'image/jpeg', 0.82));
  if (!blob) throw new Error('shrink failed');
  return blob;
}

// คืน { blob, type, ext } พร้อมอัปโหลด หรือ throw Error ข้อความภาษาไทย
export async function prepareReceipt(file) {
  if (file.type === 'application/pdf' || /\.pdf$/i.test(file.name)) {
    if (file.size > MAX_BYTES) throw new Error('ไฟล์ PDF ใหญ่เกิน 5 MB');
    return { blob: file, type: 'application/pdf', ext: 'pdf' };
  }
  if (!file.type.startsWith('image/') && !/\.(heic|heif|jpe?g|png|webp)$/i.test(file.name)) {
    throw new Error('แนบได้เฉพาะรูปภาพหรือไฟล์ PDF');
  }
  try {
    return { blob: await shrinkImage(file), type: 'image/jpeg', ext: 'jpg' };
  } catch {
    // ย่อไม่ได้ แต่เป็นไฟล์ที่ bucket รับอยู่แล้ว → ส่งไฟล์เดิม
    if (KEEP_AS_IS.includes(file.type) && file.size <= MAX_BYTES) {
      return { blob: file, type: file.type, ext: file.type.split('/')[1].replace('jpeg', 'jpg') };
    }
    throw new Error('เปิดรูปนี้ไม่ได้ ลองถ่ายใหม่ หรือเลือกรูปแบบ JPG/PNG');
  }
}

const newPath = (projectId, ext) => `${projectId}/${crypto.randomUUID()}.${ext}`;

export async function uploadReceipt(projectId, prepared) {
  const path = newPath(projectId, prepared.ext);
  const { error } = await bucket().upload(path, prepared.blob, { contentType: prepared.type, upsert: false });
  if (error) throw error;
  return path;
}

// ย้ายไฟล์ไปโฟลเดอร์ของ Project ใหม่ (เมื่อแก้รายการแล้วเปลี่ยน Project)
export async function moveReceipt(path, projectId) {
  if (path.startsWith(projectId + '/')) return path;
  const to = newPath(projectId, path.split('.').pop());
  const { error } = await bucket().move(path, to);
  if (error) throw error;
  return to;
}

// ลบแบบไม่ขัดขวางงานหลัก (ไฟล์ค้างดีกว่าบันทึกรายการไม่ได้)
export async function removeReceipt(path) {
  if (!path) return;
  try {
    const { error } = await bucket().remove([path]);
    if (error) console.warn('ลบใบเสร็จไม่สำเร็จ', error.message);
  } catch (e) { console.warn('ลบใบเสร็จไม่สำเร็จ', e); }
}

// ลิงก์เปิดดู ใช้ได้ 10 นาที
export async function receiptUrl(path) {
  const { data, error } = await bucket().createSignedUrl(path, 600);
  if (error) throw error;
  return data.signedUrl;
}

// ข้อความ error ของ Storage ที่ผู้ใช้เข้าใจ
export function receiptErrText(e) {
  const m = String(e?.message || e || '');
  if (/bucket not found/i.test(m)) return 'ยังไม่ได้เปิดระบบใบเสร็จใน Supabase (รัน migration receipts ก่อน)';
  if (/row-level security|unauthorized|403/i.test(m)) return 'ไม่มีสิทธิ์จัดการใบเสร็จของ Project นี้';
  if (/exceeded|too large|413/i.test(m)) return 'ไฟล์ใหญ่เกิน 5 MB';
  if (/mime|type .* not supported/i.test(m)) return 'แนบได้เฉพาะรูปภาพหรือไฟล์ PDF';
  if (/failed to fetch|network/i.test(m)) return 'เชื่อมต่ออินเทอร์เน็ตไม่ได้ ลองใหม่อีกครั้ง';
  return m || 'เกิดข้อผิดพลาด';
}
