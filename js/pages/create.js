// ปุ่ม + กลางแถบเมนู: เมนู "สร้างใหม่" — เลือก Project ให้เองถ้ากดจากหน้า Project
import { store } from '../store.js';
import { icon } from '../icons.js';
import { esc, openSheet, closeSheet, toast } from '../ui.js';
import { navigate } from '../router.js';
import { openTxForm } from './txform.js';
import { openJobForm } from './jobform.js';
import { openReceivableForm } from './receivables.js';
import { currentProjectId, openAddTasksFor } from './project.js';
import { selectedDate } from './schedule.js';
import { todayISO, isDone } from '../progress.js';

const isAdminOf = id => store.projectRoles.get(id) === 'admin';

// รายการในเมนู: [key, ไอคอน, ชื่อ, คำอธิบาย, ต้องเป็น Admin]
const ITEMS = [
  ['expense', 'out', 'บันทึกรายจ่าย', 'ค่าของ ค่าแรง ค่าเดินทาง', true],
  ['income', 'in', 'บันทึกรายรับ', 'เงินที่ลูกค้าจ่ายแล้ว', true],
  ['job', 'cal', 'เพิ่มงานในตาราง', 'นัดเข้าหน้างาน ใครไปบ้าง', false],
  ['recv', 'coin', 'เพิ่มเงินค้างรับ', 'งวดที่รอลูกค้าจ่าย', true],
  ['steps', 'steps', 'เพิ่มขั้นตอนงาน', 'รายการที่ต้องทำให้ครบ', true],
  ['quote', 'doc', 'สร้างใบเสนอราคา', 'ส่งราคาให้ลูกค้า พิมพ์เป็น PDF', true],
];

export function openCreateMenu() {
  const pid = store.currentPage === 'project' ? currentProjectId() : null;
  const project = pid && store.projects.find(p => p.id === pid);
  const canAdmin = pid ? isAdminOf(pid) : store.isAdmin;
  const items = ITEMS.filter(([, , , , admin]) => !admin || canAdmin);
  const sheet = openSheet(`
    ${project ? `<p class="create-for">ใน Project <b>${esc(project.name)}</b></p>` : ''}
    <div class="action-list">${items.map(([key, ic, label, sub]) => `
      <button type="button" class="action-item" data-create="${key}">
        <span class="action-ic is-${key}">${icon(ic)}</span>
        <span class="action-text"><b>${esc(label)}</b><small>${esc(sub)}</small></span>
      </button>`).join('')}
    </div>`, { title: 'สร้างใหม่' });
  sheet.querySelector('.action-list').onclick = e => {
    const b = e.target.closest('[data-create]');
    if (b) run(b.dataset.create, pid);
  };
}

function run(key, pid) {
  // ปิดเมนูก่อน แล้วเปิดฟอร์มถัดไป (ให้ปุ่ม back ของมือถือย้อนทีละชั้น)
  closeSheet();
  const go = fn => setTimeout(fn, 120);
  if (key === 'expense' || key === 'income') return go(() => openTxForm(null, { projectId: pid || undefined, type: key }));
  if (key === 'job') return go(() => openJobForm(null, { projectId: pid || undefined, date: store.currentPage === 'schedule' ? selectedDate() : todayISO() }));
  if (key === 'recv') return go(() => openReceivableForm(null, { projectId: pid || undefined, onSaved: () => refreshAfter() }));
  if (key === 'quote') { location.hash = '#/quote?id=new' + (pid ? '&project=' + encodeURIComponent(pid) : ''); return; }
  if (key === 'steps') {
    if (pid) return go(() => openAddTasksFor(pid));
    return go(pickProjectForSteps);
  }
}

// เพิ่มขั้นตอนจากหน้าอื่น: เลือก Project ก่อน แล้วไปหน้า Project นั้น
function pickProjectForSteps() {
  const list = store.projects.filter(p => isAdminOf(p.id) && !isDone(p));
  if (!list.length) return toast('ยังไม่มี Project ที่กำลังทำ', 'error');
  const sheet = openSheet(`<div class="action-list">${list.map(p => `
      <button type="button" class="action-item" data-pick="${esc(p.id)}">
        <span class="action-ic is-steps">${icon('folder')}</span><span class="action-text"><b>${esc(p.name)}</b></span>
      </button>`).join('')}</div>`, { title: 'เพิ่มขั้นตอนใน Project ไหน' });
  sheet.querySelector('.action-list').onclick = e => {
    const b = e.target.closest('[data-pick]');
    if (!b) return;
    closeSheet();
    store.pendingAddSteps = b.dataset.pick;
    setTimeout(() => { location.hash = '#/project?id=' + encodeURIComponent(b.dataset.pick); }, 120);
  };
}

// หลังบันทึกเงินค้างรับจากเมนู → วาดหน้าปัจจุบันใหม่
function refreshAfter() {
  window.dispatchEvent(new CustomEvent('et:data-changed', { detail: { what: 'receivables' } }));
}
