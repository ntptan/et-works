// ดาวน์โหลดข้อมูลสำรอง (JSON) ของ Project ที่ตัวเองเป็น Admin — เก็บไว้นอก Supabase
import { sb, fetchAll } from '../supabase.js';
import { store } from '../store.js';
import { $, toISODate, toast, errText } from '../ui.js';

const adminProjects = () => store.projects.filter(p => store.projectRoles.get(p.id) === 'admin');

// ดึงทั้งตารางเฉพาะ Project ที่เลือก (RLS กรองซ้ำอีกชั้น)
function rowsOf(table, ids) {
  return fetchAll(() => sb.from(table).select('*').in('project_id', ids).order('created_at'));
}

async function collect(projects) {
  const ids = projects.map(p => p.id);
  const [tx, jobs] = await Promise.all([rowsOf('transactions', ids), rowsOf('work_schedules', ids)]);
  const err = tx.error || jobs.error;
  if (err) throw err;
  // สมาชิกพร้อม email (ผ่าน RPC เดิม)
  const members = [];
  for (const p of projects) {
    const { data, error } = await sb.rpc('get_project_members', { p_project_id: p.id });
    if (error) throw error;
    (data || []).forEach(m => members.push({ project_id: p.id, ...m }));
  }
  // ประวัติการแก้ไข: ใส่ถ้ามี (ฐานข้อมูลที่ยังไม่รัน migration audit_log ก็ยังสำรองได้)
  const audit = await fetchAll(() => sb.from('audit_log').select('*').in('project_id', ids).order('id'));
  // ตารางที่เพิ่มทีหลัง: ใส่ถ้ามี (ยังไม่รัน migration ก็ยังสำรองส่วนอื่นได้)
  const extra = {};
  for (const [name, q] of [
    ['project_tasks', () => sb.from('project_tasks').select('*').in('project_id', ids).order('created_at')],
    ['receivables', () => sb.from('receivables').select('*').in('project_id', ids).order('created_at')],
    ['customers', () => sb.from('customers').select('*').order('created_at')],
    ['quotations', () => sb.from('quotations').select('*').order('created_at')],
    ['company_info', () => sb.from('company_info').select('*').order('id')],
    ['receipts', () => sb.from('receipts').select('*').order('created_at')],
  ]) {
    const r = await fetchAll(q);
    extra[name] = r.error ? null : r.data;
  }
  return {
    app: 'et-works', version: 1, created_at: new Date().toISOString(), exported_by: store.user.email,
    counts: { projects: projects.length, project_members: members.length, transactions: tx.data.length, work_schedules: jobs.data.length, audit_log: audit.data?.length ?? null,
      ...Object.fromEntries(Object.entries(extra).map(([k, v]) => [k, v?.length ?? null])) },
    data: { projects, project_members: members, transactions: tx.data, work_schedules: jobs.data, audit_log: audit.data ?? null, ...extra },
  };
}

async function download() {
  const btn = $('backupBtn');
  const projects = adminProjects();
  if (!projects.length) return toast('ยังไม่มี Project ที่คุณเป็น Admin', 'error');
  btn.disabled = true; btn.textContent = 'กำลังเตรียมไฟล์…';
  try {
    const backup = await collect(projects);
    const blob = new Blob([JSON.stringify(backup, null, 1)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `et-works-backup-${toISODate(new Date())}.json`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    const c = backup.counts;
    toast(`ดาวน์โหลดแล้ว: ${c.projects} Project · ${c.transactions} รายการเงิน · ${c.work_schedules} งาน`, 'success');
  } catch (e) {
    toast('สำรองข้อมูลไม่สำเร็จ: ' + errText(e), 'error');
  } finally {
    btn.disabled = false; btn.textContent = 'ดาวน์โหลดข้อมูลสำรอง (JSON)';
  }
}

let bound = false;
export function renderBackup() {
  if (!bound) { bound = true; $('backupBtn').onclick = download; }
}
