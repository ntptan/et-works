// จัดการ Project (สร้าง / แก้ชื่อ-งบ / ลบ) — ใช้จากหน้าตั้งค่าและหน้ารายการเงิน
import { sb } from '../supabase.js';
import { store } from '../store.js';
import { esc, money, toast, openSheet, closeSheet, confirmDialog, formSheet, errText } from '../ui.js';
import { loadProjects, selectProject, refreshProjects } from '../app.js';
import { navigate } from '../router.js';
import { isDone, activeFirst, openProject } from '../progress.js';

const changed = () => window.dispatchEvent(new CustomEvent('et:data-changed'));

const toNumber = v => Number(String(v || 0).replace(/,/g, ''));
const budgetValid = v => {
  const n = toNumber(v);
  return Number.isFinite(n) && n >= 0 ? '' : 'กรุณากรอกงบประมาณเป็นตัวเลขตั้งแต่ 0 ขึ้นไป';
};
const projectFields = p => [
  { name: 'name', label: 'ชื่อ Project', value: p?.name || '', placeholder: 'เช่น ติดตั้ง Solar', required: true },
  { name: 'budget', label: 'งบประมาณ (บาท)', type: 'number', value: String(p?.budget ?? 0) },
];

export function createProject() {
  if (!store.isAdmin && store.projects.length) return toast('เฉพาะ Admin เท่านั้น', 'error');
  formSheet({
    title: 'สร้าง Project',
    submitText: 'สร้าง Project',
    fields: projectFields(null),
    validate: v => (!v.name ? 'กรุณาระบุชื่อ Project' : budgetValid(v.budget)),
    onSubmit: async v => {
      const { data, error } = await sb.rpc('create_project_for_admin', { p_name: v.name, p_budget: toNumber(v.budget) });
      if (error) return 'สร้าง Project ไม่สำเร็จ: ' + errText(error);
      toast('สร้าง Project แล้ว', 'success');
      await loadProjects();
      await selectProject(data.id);
      setTimeout(() => openProject(data.id), 150);   // ไปหน้า Project ใหม่ทันที (ตั้งขั้นตอน/ลูกค้าต่อได้)
    },
  });
}

export function editProject(p) {
  formSheet({
    title: 'แก้ไข Project',
    fields: projectFields(p),
    validate: v => (!v.name ? 'กรุณาระบุชื่อ Project' : budgetValid(v.budget)),
    onSubmit: async v => {
      const { error } = await sb.from('projects').update({ name: v.name, budget: toNumber(v.budget) }).eq('id', p.id);
      if (error) return 'แก้ไข Project ไม่สำเร็จ: ' + errText(error);
      toast('บันทึกการแก้ไข Project แล้ว', 'success');
      await refreshProjects();
      changed();
    },
  });
}

export async function deleteProject(p) {
  const ok = await confirmDialog({
    title: 'ลบ Project',
    message: `ลบ Project "${p.name}" ใช่หรือไม่?\nรายการเงินทั้งหมดของ Project นี้จะถูกลบด้วย และกู้คืนไม่ได้`,
    okText: 'ลบ Project', danger: true, requireText: p.name,
  });
  if (!ok) return;
  const { error } = await sb.rpc('delete_project', { p_project_id: p.id });
  if (error) return toast('ลบ Project ไม่สำเร็จ: ' + errText(error), 'error');
  toast('ลบ Project แล้ว', 'success');
  if (store.currentProject?.id === p.id) store.currentProject = null;
  await refreshProjects();
  if (store.currentPage === 'project') navigate('projects', { replace: true });
  else changed();
}

// sheet รายชื่อ Project ที่เป็น admin พร้อมปุ่มแก้ไข / ลบ
export function openProjectManager() {
  const mine = activeFirst(store.projects.filter(p => store.projectRoles.get(p.id) === 'admin'));
  const rows = mine.map(p => `
    <div class="pm-row">
      <div class="pm-info"><b>${esc(p.name)}</b><span class="muted">งบ ${money(p.budget)}${isDone(p) ? ' · เสร็จแล้ว' : ''}</span></div>
      <button type="button" class="secondary small" data-edit="${esc(p.id)}">แก้ไข</button>
      <button type="button" class="ghost-danger small" data-del="${esc(p.id)}">ลบ</button>
    </div>`).join('') || '<p class="muted">ยังไม่มี Project</p>';
  const sheet = openSheet(`<div class="pm-list">${rows}</div>
    <div class="sheet-actions"><button type="button" data-new>สร้าง Project ใหม่</button></div>`, { title: 'จัดการ Project' });
  const find = id => mine.find(p => p.id === id);
  sheet.querySelector('[data-new]').onclick = createProject;
  sheet.querySelector('.pm-list').onclick = e => {
    const ed = e.target.closest('[data-edit]');
    const del = e.target.closest('[data-del]');
    if (ed) editProject(find(ed.dataset.edit));
    if (del) deleteProject(find(del.dataset.del));
  };
}

export async function createSampleProject() {
  const { data, error } = await sb.rpc('create_project_for_admin', { p_name: 'ตัวอย่างงานติดตั้ง Solar', p_budget: 100000 });
  if (error) return toast('สร้าง Project ไม่สำเร็จ: ' + errText(error), 'error');
  const base = { project_id: data.id, user_id: store.user.id, recorded_by: store.user.email };
  const tx = await sb.from('transactions').insert([
    { ...base, type: 'income', description: 'รับมัดจำโครงการ', amount: 50000, category: 'มัดจำ' },
    { ...base, type: 'expense', description: 'ซื้ออุปกรณ์ไฟฟ้า', amount: 18000, category: 'วัสดุ/อุปกรณ์' },
    { ...base, type: 'expense', description: 'ค่าแรงติดตั้ง', amount: 8000, category: 'ค่าแรง' },
  ]);
  if (tx.error) toast('สร้าง Project แล้ว แต่เพิ่มข้อมูลตัวอย่างไม่สำเร็จ: ' + errText(tx.error), 'error');
  else toast('สร้าง Project ตัวอย่างแล้ว', 'success');
  closeSheet();
  await loadProjects();
  changed();
}
