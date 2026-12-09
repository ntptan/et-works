// ประวัติการแก้ไข (audit log) ในหน้าตั้งค่า — เฉพาะ Admin ของ Project
import { sb } from '../supabase.js';
import { typeLabel } from '../txtype.js';
import { store, remember, recall } from '../store.js';
import { personName } from '../people.js';
import { $, esc, money, thaiDateShort, toISODate, errText } from '../ui.js';

const PAGE = 50;
let rows = [];
let names = new Map();   // user_id → email ของสมาชิก Project (ใช้แสดงชื่อในประวัติสมาชิก/คนไปหน้างาน)
let token = 0;

const TABLES = { transactions: 'รายการเงิน', work_schedules: 'งาน', project_members: 'สมาชิก', projects: 'Project',
  project_tasks: 'ขั้นตอนงาน', receivables: 'เงินค้างรับ', quotations: 'ใบเสนอราคา' };
const VERBS = { insert: 'เพิ่ม', update: 'แก้', delete: 'ลบ' };
const projectName = id => store.projects.find(p => p.id === id)?.name || 'Project ที่ถูกลบ';
const dateOf = iso => thaiDateShort(toISODate(new Date(iso)));
const timeOf = iso => new Date(iso).toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit' });

// ---------- แปลงค่าแต่ละคอลัมน์เป็นข้อความ ----------
const FIELDS = {
  amount: ['จำนวนเงิน', v => money(v)],
  vat: ['VAT', v => (v ? money(v) : 'ไม่มี')],
  wht: ['หัก ณ ที่จ่าย', v => (v ? money(v) : 'ไม่มี')],
  type: ['ประเภท', v => typeLabel(v)],
  description: ['รายละเอียด'], category: ['หมวดหมู่'], note: ['หมายเหตุ'],
  created_at: ['วันที่', v => dateOf(v)],
  project_id: ['Project', v => projectName(v)],
  receipt_path: ['ใบเสร็จ', v => (v ? 'มี' : 'ไม่มี')],
  job_title: ['ชื่องาน'], work_type: ['ประเภทงาน'], work_site: ['สถานที่'],
  work_date: ['วันที่', v => thaiDateShort(v)],
  start_time: ['เวลาเริ่ม', v => String(v).slice(0, 5)], end_time: ['เวลาสิ้นสุด', v => String(v).slice(0, 5)],
  attendee_ids: ['คนไปหน้างาน', v => (v || []).map(id => personName(id, names.get(id))).join(', ') || 'ไม่มี'],
  attendees: ['คนไปหน้างาน (เดิม)'],
  role: ['สิทธิ์', v => (v === 'admin' ? 'Admin' : 'Member')],
  name: ['ชื่อ'], budget: ['งบ', v => money(v)],
  status: ['สถานะ', v => ({ active: 'กำลังทำ', done: 'เสร็จแล้ว', open: 'ค้างรับ', received: 'ได้รับแล้ว' }[v] || v)],
  title: ['ขั้นตอน'], done: ['เสร็จ', v => (v ? 'เสร็จ' : 'ยังไม่เสร็จ')],
  due_date: ['ครบกำหนด', v => thaiDateShort(v)],
};
const show = (key, v) => (v === null || v === undefined || v === '' ? '–' : (FIELDS[key][1] || String)(v));

// รายการไหน (ชื่อสั้น ๆ ที่คนอ่านแล้วรู้)
function subject(r) {
  const d = r.new_data || r.old_data || {};
  if (r.table_name === 'transactions') return `"${d.description || d.category || typeLabel(d.type)}" ${money(d.amount)}`;
  if (r.table_name === 'work_schedules') return `"${d.job_title || 'งาน'}" ${d.work_date ? thaiDateShort(d.work_date) : ''}`;
  if (r.table_name === 'project_tasks') return `"${d.title || 'ขั้นตอน'}"`;
  if (r.table_name === 'receivables') return `"${d.description || ''}" ${money(d.amount)}`;
  if (r.table_name === 'quotations') return `${d.doc_no || ''} ${d.title || ''} ${d.total != null ? money(d.total) : ''}`.trim();
  if (r.table_name === 'project_members') return d.user_id ? personName(d.user_id, names.get(d.user_id)) : 'ผู้ใช้';
  return `"${d.name || ''}"`;
}

function changes(r) {
  if (r.action !== 'update' || !r.old_data) return '';
  const list = Object.keys(r.old_data).filter(k => FIELDS[k])
    .map(k => `${FIELDS[k][0]}: ${show(k, r.old_data[k])} → ${show(k, r.new_data?.[k])}`);
  return list.slice(0, 5).join(' · ');
}

function rowHtml(r) {
  const who = r.actor_id || r.actor_email ? personName(r.actor_id, r.actor_email) : 'ระบบ';
  const diff = changes(r);
  return `<li class="audit-row is-${esc(r.action)}">
    <span class="audit-text"><b>${esc(who)}</b> ${VERBS[r.action]}${esc(TABLES[r.table_name] || r.table_name)} ${esc(subject(r))}</span>
    ${diff ? `<span class="audit-diff">${esc(diff)}</span>` : ''}
    <span class="audit-time">${esc(dateOf(r.at))} ${esc(timeOf(r.at))}</span>
  </li>`;
}

// ---------- โหลด ----------
async function loadNames(projectId) {
  const { data } = await sb.rpc('get_project_members', { p_project_id: projectId });
  names = new Map((data || []).map(m => [m.user_id, m.email]));
}

async function loadPage(append) {
  const projectId = $('auditProject').value;
  const list = $('auditList'), more = $('auditMore');
  if (!projectId) { list.innerHTML = ''; more.classList.add('hidden'); return; }
  const my = append ? token : ++token;
  if (!append) { list.innerHTML = '<li class="empty">กำลังโหลด…</li>'; rows = []; await loadNames(projectId); }
  more.disabled = true;
  const { data, error } = await sb.from('audit_log').select('*').eq('project_id', projectId)
    .order('at', { ascending: false }).range(rows.length, rows.length + PAGE - 1);
  more.disabled = false;
  if (my !== token) return;
  if (error) {
    const missing = /audit_log/.test(error.message || '') && /exist|schema cache/i.test(error.message || '');
    list.innerHTML = `<li class="empty">${esc(missing ? 'ยังไม่ได้เปิดระบบประวัติใน Supabase (รัน migration audit_log ก่อน)' : 'โหลดประวัติไม่สำเร็จ: ' + errText(error))}</li>`;
    more.classList.add('hidden');
    return;
  }
  rows = rows.concat(data);
  list.innerHTML = rows.length ? rows.map(rowHtml).join('') : '<li class="empty">ยังไม่มีประวัติการแก้ไข</li>';
  more.classList.toggle('hidden', data.length < PAGE);
}

// ---------- เรียกจากหน้าตั้งค่า ----------
let bound = false;
export function renderAudit(adminProjects) {
  const sel = $('auditProject');
  if (!bound) {
    bound = true;
    sel.onchange = () => { remember('audit_project', sel.value); loadPage(false); };
    $('auditMore').onclick = () => loadPage(true);
  }
  const keep = sel.value || recall('audit_project');
  sel.innerHTML = adminProjects.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
  if (adminProjects.some(p => p.id === keep)) sel.value = keep;
  return loadPage(false);
}
