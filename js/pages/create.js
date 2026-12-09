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
import { pickInvoice, pickReceipt } from './doclists.js';
import { addCustomerAndOpen } from './customers.js';
import { createProject } from './projects.js';
import { openPriceRefForm } from './priceref.js';

const isAdminOf = id => store.projectRoles.get(id) === 'admin';

// รายการในเมนู แบ่งเป็นกลุ่ม: [key, ไอคอน, ชื่อ, ต้องเป็น Admin]
const GROUPS = [
  ['งาน', [
    ['job', 'cal', 'เพิ่มตารางงาน', false],
    ['project', 'folder', 'สร้าง Project', true],
    ['steps', 'steps', 'เพิ่มขั้นตอน', true],
  ]],
  ['เงิน', [
    ['expense', 'out', 'รายจ่าย', true],
    ['income', 'in', 'รายรับ', true],
    ['recv', 'coin', 'เงินค้างรับ', true],
  ]],
  ['ขาย', [
    ['quote', 'doc', 'ใบเสนอราคา', true],
    ['invoice', 'doc', 'ใบแจ้งหนี้', true],
    ['receipt', 'doc', 'ใบเสร็จ', true],
    ['customer', 'user', 'ลูกค้าใหม่', true],
  ]],
  ['ราคา', [
    ['priceRef', 'tag', 'เพิ่มรายการราคา', true],
    ['prices', 'coin', 'รายการราคา', true],
  ]],
];
// ในหน้า Project ไม่มีเรื่องขายที่ผูกกับ Project ได้ตรง ๆ (ใบแจ้งหนี้/ใบเสร็จเลือกจากงวด) แต่ยังเปิดได้

// กลุ่มที่ตรงกับหน้าที่เปิดอยู่ขึ้นก่อน (อยู่หน้าขาย → กลุ่มขายอยู่บนสุด)
const PAGE_GROUP = {
  schedule: 'งาน', projects: 'งาน', project: 'งาน', home: 'งาน',
  money: 'เงิน', report: 'เงิน',
  quotes: 'ขาย', quote: 'ขาย', receivables: 'ขาย', customers: 'ขาย', customer: 'ขาย', doc: 'ขาย',
  prices: 'ราคา',
};
function orderForPage(groups) {
  const first = PAGE_GROUP[store.currentPage];
  return [...groups].sort((a, b) => Number(b[0] === first) - Number(a[0] === first));
}

export function openCreateMenu() {
  const pid = store.currentPage === 'project' ? currentProjectId() : null;
  const project = pid && store.projects.find(p => p.id === pid);
  const canAdmin = pid ? isAdminOf(pid) : store.isAdmin;
  const groups = orderForPage(GROUPS.map(([name, items]) => [name, items.filter(([key, , , admin]) => (!admin || canAdmin) && !(key === 'project' && pid))]).filter(([, items]) => items.length));
  const sheet = openSheet(`
    ${project ? `<p class="create-for">ใน Project <b>${esc(project.name)}</b></p>` : ''}
    <div class="create-groups">${groups.map(([name, items]) => `
      <section class="create-group"><h3>${esc(name)}</h3><div class="create-grid">${items.map(([key, ic, label]) => `
        <button type="button" class="create-tile" data-create="${key}">
          <span class="action-ic is-${key}">${icon(ic)}</span><b>${esc(label)}</b>
        </button>`).join('')}</div></section>`).join('')}
    </div>`, { title: 'สร้างใหม่' });
  sheet.querySelector('.create-groups').onclick = e => {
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
  // เปลี่ยนหน้าหลังปิดเมนู (ปิดเมนูใช้ history.back ถ้าเปลี่ยนทันทีจะถูกย้อนกลับ)
  if (key === 'quote') return go(() => { location.hash = '#/quote?id=new' + (pid ? '&project=' + encodeURIComponent(pid) : ''); });
  if (key === 'invoice') return go(pickInvoice);
  if (key === 'receipt') return go(pickReceipt);
  if (key === 'customer') return go(addCustomerAndOpen);
  if (key === 'project') return go(createProject);
  if (key === 'prices') return go(() => { location.hash = '#/prices'; });
  if (key === 'priceRef') return go(() => openPriceRefForm());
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
