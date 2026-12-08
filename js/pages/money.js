// หน้ารายการเงิน + จัดการ Project (ย้ายจาก index.html เดิม)
// เปลี่ยน prompt()/alert()/confirm() เป็น sheet / toast / confirmDialog
import { sb } from '../supabase.js';
import { store } from '../store.js';
import { $, esc, money, signedMoney, setMoneyColor, toISODate, toast, confirmDialog, formSheet, errText } from '../ui.js';
import { loadProjects, selectProject } from '../app.js';
import { renderDashboard } from './report.js';
import { renderHome } from './home.js';

const trashIcon = '<svg class="ui-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3M7 7l1 13h8l1-13M10 11v5M14 11v5"/></svg>';
let txCache = [];

function msg(text) { $('txMsg').textContent = text || ''; }

function txRow(t) {
  const inc = t.type === 'income';
  return `<tr><td>${new Date(t.created_at).toLocaleDateString('th-TH')}</td><td>${inc ? 'เงินเข้า' : 'ค่าใช้จ่าย'}</td>` +
    `<td>${esc(t.description || '-')}</td><td>${esc(t.category || '-')}</td>` +
    `<td class="${inc ? 'money-positive' : 'money-negative'}" style="font-weight:700">${inc ? '+' : '-'}${money(t.amount)}</td>` +
    `<td>${esc(t.recorded_by || '-')}</td><td>${esc(t.note || '-')}</td>` +
    `<td style="white-space:nowrap"><button class="secondary" type="button" data-edit-tx="${esc(t.id)}">✏️ แก้ไข</button> ` +
    `<button class="danger" type="button" data-delete-tx="${esc(t.id)}">${trashIcon} ลบ</button></td></tr>`;
}

function renderSummary(income, expense) {
  const p = store.currentProject;
  $('budget').textContent = money(p?.budget);
  $('income').textContent = '+' + money(income); setMoneyColor($('income'), income);
  $('expense').textContent = '-' + money(expense); setMoneyColor($('expense'), -expense);
  $('balance').textContent = signedMoney(income - expense); setMoneyColor($('balance'), income - expense);
  const pct = p?.budget > 0 ? Math.min(100, expense / p.budget * 100) : 0;
  $('progress').style.width = pct + '%';
  $('progressText').textContent = pct.toFixed(1) + '% ของงบถูกใช้ไป';
}

// โหลดรายการของ project ที่เลือก
export async function refresh() {
  if (!store.currentProject) { txCache = []; $('txTable').innerHTML = ''; renderSummary(0, 0); return; }
  const { data, error } = await sb.from('transactions').select('*')
    .eq('project_id', store.currentProject.id).order('created_at', { ascending: false });
  if (error) { msg('โหลดรายการไม่สำเร็จ: ' + errText(error)); return; }
  txCache = data || [];
  let income = 0, expense = 0;
  txCache.forEach(t => { if (t.type === 'income') income += Number(t.amount); else expense += Number(t.amount); });
  renderSummary(income, expense);
  $('txTable').innerHTML = txCache.map(txRow).join('');
  await renderDashboard();
}

async function addTransaction() {
  msg('');
  if (!store.currentProject) return msg('สร้าง Project ก่อน');
  const type = $('type').value, description = $('desc').value.trim(), category = $('category').value.trim(), note = $('note').value.trim();
  const amount = Number($('amount').value);
  if (!amount || amount <= 0) return msg('กรอกจำนวนเงิน');
  const btn = $('addTx');
  btn.disabled = true;
  const { error } = await sb.from('transactions').insert({
    project_id: store.currentProject.id, type, description, amount, category, note,
    user_id: store.user.id, recorded_by: store.user.email,
  });
  btn.disabled = false;
  if (error) return msg('บันทึกไม่สำเร็จ: ' + errText(error));
  ['desc', 'amount', 'category', 'note'].forEach(id => { $(id).value = ''; });
  toast('บันทึกรายการแล้ว', 'success');
  await refresh();
}

function editTransaction(id) {
  const tx = txCache.find(t => t.id === id);
  if (!tx) return toast('ไม่พบรายการ', 'error');
  formSheet({
    title: 'แก้ไขรายการ',
    fields: [
      { name: 'date', label: 'วันที่', type: 'date', value: toISODate(new Date(tx.created_at)), required: true },
      { name: 'type', label: 'ประเภท', type: 'select', value: tx.type, options: [{ value: 'income', label: 'เงินเข้า' }, { value: 'expense', label: 'ค่าใช้จ่าย' }] },
      { name: 'amount', label: 'จำนวนเงิน (บาท)', type: 'number', value: tx.amount, required: true },
      { name: 'description', label: 'รายละเอียด', value: tx.description || '' },
      { name: 'category', label: 'หมวดหมู่', value: tx.category || '' },
      { name: 'note', label: 'หมายเหตุ', type: 'textarea', value: tx.note || '' },
    ],
    validate: v => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(v.date)) return 'กรุณาเลือกวันที่';
      const n = Number(v.amount.replace(/,/g, ''));
      if (!Number.isFinite(n) || n <= 0) return 'กรุณากรอกจำนวนเงินมากกว่า 0';
      return '';
    },
    onSubmit: async v => {
      const { error } = await sb.from('transactions').update({
        created_at: new Date(v.date + 'T12:00:00').toISOString(),
        type: v.type, description: v.description, amount: Number(v.amount.replace(/,/g, '')),
        category: v.category, note: v.note,
      }).eq('id', id).eq('project_id', store.currentProject.id);
      if (error) return 'แก้ไขรายการไม่สำเร็จ: ' + errText(error);
      toast('บันทึกการแก้ไขแล้ว', 'success');
      await refresh();
    },
  });
}

async function deleteTransaction(id) {
  const ok = await confirmDialog({ title: 'ลบรายการ', message: 'ยืนยันลบรายการนี้ใช่หรือไม่?\nเมื่อลบแล้วจะไม่สามารถกู้คืนได้', okText: 'ลบรายการ', danger: true });
  if (!ok) return;
  const { error } = await sb.from('transactions').delete().eq('id', id).eq('project_id', store.currentProject.id);
  if (error) return toast('ลบรายการไม่สำเร็จ: ' + errText(error), 'error');
  toast('ลบรายการแล้ว', 'success');
  await refresh();
}

// ปุ่ม + : เพิ่มรายการเงินแบบเร็ว (ฟอร์มเต็มพร้อมชิปหมวดหมู่ทำในขั้น 3)
export function openQuickAdd() {
  const adminProjects = store.projects.filter(p => store.projectRoles.get(p.id) === 'admin');
  if (!adminProjects.length) return toast('สร้าง Project ก่อน แล้วค่อยบันทึกรายการ', 'error');
  const current = adminProjects.find(p => p.id === store.currentProject?.id) || adminProjects[0];
  formSheet({
    title: 'เพิ่มรายการเงิน',
    fields: [
      { name: 'type', label: 'ประเภท', type: 'select', value: localStorage.getItem('etworks_last_type') || 'expense', options: [{ value: 'expense', label: 'ค่าใช้จ่าย' }, { value: 'income', label: 'เงินเข้า' }] },
      { name: 'amount', label: 'จำนวนเงิน (บาท)', type: 'number', placeholder: '0.00', required: true },
      { name: 'project', label: 'Project', type: 'select', value: current.id, options: adminProjects.map(p => ({ value: p.id, label: p.name })) },
      { name: 'description', label: 'รายละเอียด', placeholder: 'เช่น ซื้อสายไฟ' },
      { name: 'category', label: 'หมวดหมู่', placeholder: 'เช่น อุปกรณ์' },
      { name: 'date', label: 'วันที่', type: 'date', value: toISODate(new Date()) },
    ],
    validate: v => {
      const n = Number(v.amount.replace(/,/g, ''));
      return Number.isFinite(n) && n > 0 ? '' : 'กรุณากรอกจำนวนเงินมากกว่า 0';
    },
    onSubmit: async v => {
      const isToday = v.date === toISODate(new Date());
      const { error } = await sb.from('transactions').insert({
        project_id: v.project, type: v.type, amount: Number(v.amount.replace(/,/g, '')),
        description: v.description, category: v.category, note: '',
        user_id: store.user.id, recorded_by: store.user.email,
        // วันนี้ = เวลาปัจจุบัน, วันอื่น = 12:00
        created_at: isToday ? new Date().toISOString() : new Date(v.date + 'T12:00:00').toISOString(),
      });
      if (error) return 'บันทึกไม่สำเร็จ: ' + errText(error);
      localStorage.setItem('etworks_last_type', v.type);
      toast('บันทึกรายการแล้ว', 'success');
      if (v.project === store.currentProject?.id) await refresh();
      if (store.currentPage === 'home') renderHome();
    },
  });
  // focus ช่องจำนวนเงินทันที
  document.getElementById('f_amount')?.focus();
}

// ---------- Project ----------
const budgetValid = v => {
  const n = Number(String(v).replace(/,/g, '') || 0);
  return Number.isFinite(n) && n >= 0 ? '' : 'กรุณากรอกงบประมาณเป็นตัวเลขตั้งแต่ 0 ขึ้นไป';
};

export function createProject() {
  if (!store.isAdmin) return toast('เฉพาะ Admin เท่านั้น', 'error');
  formSheet({
    title: 'สร้าง Project',
    submitText: 'สร้าง Project',
    fields: [
      { name: 'name', label: 'ชื่อ Project', placeholder: 'เช่น ติดตั้ง Solar', required: true },
      { name: 'budget', label: 'งบประมาณ (บาท)', type: 'number', value: '0' },
    ],
    validate: v => (!v.name ? 'กรุณาระบุชื่อ Project' : budgetValid(v.budget)),
    onSubmit: async v => {
      const { data, error } = await sb.rpc('create_project_for_admin', { p_name: v.name, p_budget: Number(v.budget.replace(/,/g, '')) || 0 });
      if (error) return 'สร้าง Project ไม่สำเร็จ: ' + errText(error);
      toast('สร้าง Project แล้ว', 'success');
      await loadProjects();
      await selectProject(data.id);
    },
  });
}

function editProject() {
  const p = store.currentProject;
  if (!p) return toast('ยังไม่ได้เลือก Project', 'error');
  formSheet({
    title: 'แก้ไข Project',
    fields: [
      { name: 'name', label: 'ชื่อ Project', value: p.name, required: true },
      { name: 'budget', label: 'งบประมาณ (บาท)', type: 'number', value: String(p.budget ?? 0) },
    ],
    validate: v => (!v.name ? 'กรุณาระบุชื่อ Project' : budgetValid(v.budget)),
    onSubmit: async v => {
      const { error } = await sb.from('projects').update({ name: v.name, budget: Number(v.budget.replace(/,/g, '')) || 0 }).eq('id', p.id);
      if (error) return 'แก้ไข Project ไม่สำเร็จ: ' + errText(error);
      toast('บันทึกการแก้ไข Project แล้ว', 'success');
      await loadProjects();
      await selectProject(p.id);
    },
  });
}

async function deleteProject() {
  const p = store.currentProject;
  if (!p) return toast('ยังไม่ได้เลือก Project', 'error');
  const ok = await confirmDialog({
    title: 'ลบ Project',
    message: `ต้องการลบ Project "${p.name}" ใช่หรือไม่?\nรายการเงินเข้าและค่าใช้จ่ายทั้งหมดของ Project นี้จะถูกลบด้วย และไม่สามารถกู้คืนได้`,
    okText: 'ลบ Project', danger: true, requireText: p.name,
  });
  if (!ok) return;
  const { error } = await sb.rpc('delete_project', { p_project_id: p.id });
  if (error) return toast('ลบ Project ไม่สำเร็จ: ' + errText(error), 'error');
  toast('ลบ Project แล้ว', 'success');
  store.currentProject = null;
  await loadProjects();
  if (!store.projects.length) { $('projectName').textContent = 'ยังไม่มี Project'; await refresh(); }
}

export async function createSampleProject() {
  if (!store.isAdmin) return toast('เฉพาะ Admin เท่านั้น', 'error');
  const { data, error } = await sb.rpc('create_project_for_admin', { p_name: 'ตัวอย่างงานติดตั้ง Solar', p_budget: 100000 });
  if (error) return toast('สร้างโครงการไม่สำเร็จ: ' + errText(error), 'error');
  const base = { project_id: data.id, user_id: store.user.id, recorded_by: store.user.email };
  const tx = await sb.from('transactions').insert([
    { ...base, type: 'income', description: 'รับมัดจำโครงการ', amount: 50000, category: 'รายรับ' },
    { ...base, type: 'expense', description: 'ซื้ออุปกรณ์ไฟฟ้า', amount: 18000, category: 'อุปกรณ์' },
    { ...base, type: 'expense', description: 'ค่าแรงติดตั้ง', amount: 8000, category: 'ค่าแรง' },
  ]);
  if (tx.error) toast('สร้างโครงการแล้ว แต่เพิ่มข้อมูลตัวอย่างไม่สำเร็จ: ' + errText(tx.error), 'error');
  else toast('สร้างโครงการตัวอย่างแล้ว', 'success');
  await loadProjects();
}

export function initMoney() {
  $('newProjectBtn').onclick = createProject;
  $('editProjectBtn').onclick = editProject;
  $('deleteProjectBtn').onclick = deleteProject;
  $('addTx').onclick = addTransaction;
  $('projectSelect').onchange = () => selectProject($('projectSelect').value);
  $('txTable').onclick = e => {
    const edit = e.target.closest('[data-edit-tx]');
    const del = e.target.closest('[data-delete-tx]');
    if (edit) editTransaction(edit.dataset.editTx);
    if (del) deleteTransaction(del.dataset.deleteTx);
  };
}
