// หน้ารายการเงิน — ตัวกรอง, สรุป, การ์ดจัดกลุ่มตามวัน, โหลดเพิ่ม, export CSV (UPGRADE_SPEC 4.3)
import { sb, fetchAll } from '../supabase.js';
import { store } from '../store.js';
import { $, esc, money, signedMoney, setMoneyColor, toISODate, thaiDateShort, toast, errText } from '../ui.js';
import { navigate } from '../router.js';
import { openTxForm } from './txform.js';
import { openProjectManager } from './projects.js';

const PAGE = 100;
const filters = { project: 'all', type: 'all', month: '', q: '' };
let rows = [];
let loadToken = 0;      // กันผลลัพธ์เก่ามาทับเมื่อเปลี่ยนตัวกรองเร็ว ๆ
let searchTimer = null;

const projectName = id => store.projects.find(p => p.id === id)?.name || 'Project';

// ---------- query ตามตัวกรอง ----------
function monthRange(ym) {
  const [y, m] = ym.split('-').map(Number);
  return [new Date(y, m - 1, 1).toISOString(), new Date(y, m, 1).toISOString()];
}
// ตัดอักขระที่มีความหมายพิเศษใน filter ของ PostgREST ออก
const safeTerm = s => s.replace(/[,()%*\\]/g, ' ').trim();

function filtered(select) {
  let q = sb.from('transactions').select(select);
  if (filters.project !== 'all') q = q.eq('project_id', filters.project);
  if (filters.type !== 'all') q = q.eq('type', filters.type);
  if (filters.month) {
    const [from, to] = monthRange(filters.month);
    q = q.gte('created_at', from).lt('created_at', to);
  }
  const term = safeTerm(filters.q);
  if (term) {
    const like = `%${term}%`;
    q = q.or(['description', 'category', 'note', 'recorded_by'].map(c => `${c}.ilike.${like}`).join(','));
  }
  return q;
}

// ---------- ตัวกรอง ----------
function fillProjectFilter() {
  const mine = store.projects.filter(p => store.projectRoles.get(p.id) === 'admin');
  if (filters.project !== 'all' && !mine.some(p => p.id === filters.project)) filters.project = 'all';
  $('fProject').innerHTML = '<option value="all">ทุก Project</option>' +
    mine.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
  $('fProject').value = filters.project;
}

function fillMonthFilter() {
  const now = new Date();
  let html = '<option value="">ทุกเดือน</option>';
  for (let i = 0; i < 24; i++) {
    const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
    const v = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
    html += `<option value="${v}">${d.toLocaleDateString('th-TH', { month: 'short', year: 'numeric' })}</option>`;
  }
  $('fMonth').innerHTML = html;
  $('fMonth').value = filters.month;
}

// ---------- แสดงผล ----------
export function txRow(t) {
  const inc = t.type === 'income';
  const initial = (t.category || (inc ? 'รับ' : 'จ่าย')).trim().charAt(0);
  const meta = [projectName(t.project_id), t.category, t.recorded_by?.split('@')[0]].filter(Boolean).map(esc).join(' · ');
  return `<button type="button" class="tx-row" data-id="${esc(t.id)}">
    <span class="tx-icon ${inc ? 'is-income' : 'is-expense'}" aria-hidden="true">${esc(initial)}</span>
    <span class="tx-main"><span class="tx-desc">${esc(t.description || t.category || (inc ? 'รายรับ' : 'รายจ่าย'))}</span>
      <span class="tx-meta">${meta}</span>${t.note ? `<span class="tx-note">${esc(t.note)}</span>` : ''}</span>
    <span class="tx-amount ${inc ? 'money-positive' : 'money-negative'}">${inc ? '+' : '-'}${money(t.amount)}</span>
  </button>`;
}

function renderList(hasMore) {
  const list = $('txList');
  if (!rows.length) {
    const filteredNow = filters.project !== 'all' || filters.type !== 'all' || filters.month || filters.q;
    list.innerHTML = `<div class="empty">${filteredNow ? 'ไม่พบรายการที่ตรงกับตัวกรอง' : 'ยังไม่มีรายการ กดปุ่ม + เพื่อบันทึกรายการแรก'}</div>`;
    $('txMore').classList.add('hidden');
    return;
  }
  const groups = new Map();
  rows.forEach(t => {
    const day = toISODate(new Date(t.created_at));
    if (!groups.has(day)) groups.set(day, []);
    groups.get(day).push(t);
  });
  list.innerHTML = [...groups].map(([day, items]) => {
    const net = items.reduce((s, t) => s + (t.type === 'income' ? 1 : -1) * Number(t.amount), 0);
    return `<section class="tx-group"><h3 class="tx-day"><span>${thaiDateShort(day)}</span>
      <span class="${net >= 0 ? 'money-positive' : 'money-negative'}">${signedMoney(net)}</span></h3>${items.map(txRow).join('')}</section>`;
  }).join('');
  $('txMore').classList.toggle('hidden', !hasMore);
}

async function renderSummary(token) {
  const { data, error } = await fetchAll(() => filtered('type,amount').order('id'));
  if (token !== loadToken) return;
  if (error) { toast('คำนวณยอดรวมไม่สำเร็จ: ' + errText(error), 'error'); return; }
  let income = 0, expense = 0;
  data.forEach(t => { if (t.type === 'income') income += Number(t.amount); else expense += Number(t.amount); });
  $('sumIncome').textContent = money(income);
  $('sumExpense').textContent = money(expense);
  $('sumBalance').textContent = signedMoney(income - expense);
  setMoneyColor($('sumBalance'), income - expense);
}

// งบของ Project ที่เลือก (ใช้รายจ่ายทั้งหมดของ Project ไม่สนตัวกรองอื่น)
async function renderBudget(token) {
  const box = $('budgetBox');
  const p = store.projects.find(x => x.id === filters.project);
  if (!p) { box.classList.add('hidden'); return; }
  const { data, error } = await fetchAll(() => sb.from('transactions').select('amount').eq('project_id', p.id).eq('type', 'expense').order('id'));
  if (token !== loadToken || error) return;
  const spent = data.reduce((s, t) => s + Number(t.amount), 0);
  const pct = p.budget > 0 ? spent / p.budget * 100 : 0;
  $('budgetTitle').textContent = 'งบ ' + p.name;
  $('budgetText').textContent = `ใช้ไป ${money(spent)} จาก ${money(p.budget)} (${pct.toFixed(0)}%)`;
  const bar = $('budgetBar');
  bar.style.width = Math.min(100, pct) + '%';
  bar.className = pct >= 100 ? 'is-over' : pct >= 80 ? 'is-warn' : '';
  box.classList.remove('hidden');
}

// ---------- โหลดข้อมูล ----------
async function loadPage(append) {
  const token = append ? loadToken : ++loadToken;
  const from = append ? rows.length : 0;
  const more = $('txMore');
  if (append) { more.disabled = true; more.textContent = 'กำลังโหลด…'; }
  else $('txList').innerHTML = '<div class="empty">กำลังโหลด…</div>';
  const { data, error } = await filtered('*').order('created_at', { ascending: false }).range(from, from + PAGE - 1);
  more.disabled = false; more.textContent = 'โหลดเพิ่ม';
  if (token !== loadToken) return;
  if (error) { $('txList').innerHTML = `<div class="empty">โหลดรายการไม่สำเร็จ: ${esc(errText(error))}</div>`; return; }
  rows = append ? rows.concat(data) : data;
  renderList(data.length === PAGE);
  if (!append) { renderSummary(token); renderBudget(token); }
}

// เรียกเมื่อเปิดหน้า หรือหลังบันทึก/ลบ
export function reloadMoney() {
  fillProjectFilter();
  return loadPage(false);
}

// เปิดหน้ารายการเงินที่กรอง Project ไว้แล้ว (ใช้จากหน้าหลัก)
export function openMoneyFor(projectId) {
  filters.project = projectId;
  navigate('money');
}

// ปุ่ม + : เปิดฟอร์มเพิ่ม โดยเลือก Project ตามตัวกรองปัจจุบัน
export function openQuickAdd() {
  openTxForm(null, { projectId: filters.project !== 'all' ? filters.project : undefined });
}

// ---------- export CSV ----------
const csvCell = v => {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;        // กัน formula injection ใน Excel
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
};

async function exportCsv() {
  const btn = $('exportCsvBtn');
  btn.disabled = true; btn.textContent = 'กำลังเตรียมไฟล์…';
  const { data, error } = await fetchAll(() => filtered('*').order('created_at', { ascending: true }));
  btn.disabled = false; btn.textContent = 'Export CSV';
  if (error) return toast('Export ไม่สำเร็จ: ' + errText(error), 'error');
  if (!data.length) return toast('ไม่มีรายการให้ export', 'error');
  const head = ['วันที่', 'Project', 'ประเภท', 'รายละเอียด', 'หมวดหมู่', 'จำนวนเงิน', 'ผู้บันทึก', 'หมายเหตุ'];
  const lines = data.map(t => [
    toISODate(new Date(t.created_at)), projectName(t.project_id), t.type === 'income' ? 'รายรับ' : 'รายจ่าย',
    t.description, t.category, Number(t.amount).toFixed(2), t.recorded_by, t.note,
  ].map(csvCell).join(','));
  const blob = new Blob(['﻿' + [head.join(','), ...lines].join('\r\n')], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `et-works-รายการเงิน-${toISODate(new Date())}.csv`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  toast(`Export ${data.length} รายการแล้ว`, 'success');
}

// ---------- ผูก event ----------
export function initMoney() {
  fillMonthFilter();
  const onFilter = key => e => { filters[key] = e.target.value; loadPage(false); };
  $('fProject').onchange = onFilter('project');
  $('fType').onchange = onFilter('type');
  $('fMonth').onchange = onFilter('month');
  $('fSearch').oninput = e => {
    clearTimeout(searchTimer);
    searchTimer = setTimeout(() => { filters.q = e.target.value; loadPage(false); }, 300);
  };
  $('txMore').onclick = () => loadPage(true);
  $('exportCsvBtn').onclick = exportCsv;
  $('manageProjectsBtn').onclick = openProjectManager;
  $('txList').onclick = e => {
    const row = e.target.closest('[data-id]');
    const tx = row && rows.find(t => t.id === row.dataset.id);
    if (tx) openTxForm(tx);
  };
}
