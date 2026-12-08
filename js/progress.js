// ข้อมูลที่ใช้ร่วมกัน: สถานะ Project, ความคืบหน้า (project_tasks), เงินค้างรับ (receivables)
import { sb, fetchAll } from './supabase.js';
import { store } from './store.js';
import { esc, toISODate } from './ui.js';

// ---------- สถานะ Project ----------
export const isDone = p => p?.status === 'done';

// Project ที่ยังทำอยู่ขึ้นก่อน แล้วตามด้วยที่เสร็จแล้ว (คงลำดับเดิมในแต่ละกลุ่ม)
export const activeFirst = list => [...list.filter(p => !isDone(p)), ...list.filter(isDone)];

// <option> สำหรับฟอร์ม: Project ที่เสร็จแล้วอยู่ท้ายและมีคำต่อท้าย
export function projectOptions(list, selected) {
  return activeFirst(list).map(p =>
    `<option value="${esc(p.id)}"${p.id === selected ? ' selected' : ''}>${esc(p.name)}${isDone(p) ? ' (เสร็จแล้ว)' : ''}</option>`).join('');
}

// ---------- ไปหน้ารายละเอียด Project ----------
export function openProject(id) {
  store.projectFromApp = true; // ปุ่ม "กลับ" ใช้ history.back() ได้
  location.hash = '#/project?id=' + encodeURIComponent(id);
}

// ---------- ความคืบหน้า ----------
// project_id → { total, done }
export async function loadTaskStats() {
  const { data, error } = await fetchAll(() => sb.from('project_tasks').select('project_id,done').order('id'));
  const stats = new Map();
  if (error) return { stats, error };
  (data || []).forEach(t => {
    const s = stats.get(t.project_id) || { total: 0, done: 0 };
    s.total++;
    if (t.done) s.done++;
    stats.set(t.project_id, s);
  });
  return { stats };
}

export const percentOf = s => (s && s.total ? Math.round((s.done / s.total) * 100) : null);

export function progressText(s) {
  if (!s || !s.total) return 'ยังไม่มีขั้นตอนงาน';
  const left = s.total - s.done;
  return left ? `${percentOf(s)}% · เหลือ ${left} ขั้น` : '100% · ครบทุกขั้นแล้ว';
}

// ชุดขั้นตอนสำเร็จรูป (แก้/เพิ่มได้ที่นี่)
export const TEMPLATES = [
  { key: 'solar', label: 'ติดตั้ง Solar', steps: ['สำรวจหน้างาน', 'ออกแบบระบบ', 'สั่งอุปกรณ์', 'ติดตั้งโครงสร้าง', 'ติดตั้งแผง', 'เดินสาย', 'ติดตั้ง Inverter', 'ทดสอบระบบ', 'ส่งมอบงาน'] },
  { key: 'pm', label: 'ซ่อมบำรุง / PM', steps: ['ตรวจเช็กหน้างาน', 'เสนอราคา / สั่งอะไหล่', 'ซ่อม / เปลี่ยนอุปกรณ์', 'ทดสอบระบบ', 'ส่งมอบงาน'] },
  { key: 'electric', label: 'งานไฟฟ้า / เดินสาย', steps: ['สำรวจหน้างาน', 'สั่งวัสดุ', 'เดินท่อ / รางสาย', 'ร้อยสาย / ต่อสาย', 'ทดสอบ', 'ส่งมอบงาน'] },
];

// ---------- เงินค้างรับ ----------
export const todayISO = () => toISODate(new Date());

// เฉพาะ Project ที่เป็น Admin (RLS กรองให้อยู่แล้ว)
export async function loadOpenReceivables(projectId = null) {
  let q = sb.from('receivables').select('*').eq('status', 'open').order('due_date', { ascending: true });
  if (projectId) q = q.eq('project_id', projectId);
  const { data, error } = await q;
  return { rows: data || [], error };
}

export function dueInfo(r, today = todayISO()) {
  if (r.status === 'received') return { cls: 'is-received', text: 'ได้รับแล้ว' };
  if (r.due_date < today) {
    const days = Math.round((new Date(today) - new Date(r.due_date)) / 86400000);
    return { cls: 'is-late', text: `เลยกำหนด ${days} วัน` };
  }
  if (r.due_date === today) return { cls: 'is-today', text: 'ครบกำหนดวันนี้' };
  return { cls: '', text: '' };
}

export const projectName = id => store.projects.find(p => p.id === id)?.name || 'Project';
