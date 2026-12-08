// หน้ารายการเงิน — ตัวกรอง, สรุป, การ์ดจัดกลุ่มตามวัน, โหลดเพิ่ม, export CSV (UPGRADE_SPEC 4.3)
import { sb, fetchAll } from '../supabase.js';
import { icon } from '../icons.js';
import { store } from '../store.js';
import { $, esc, skeletonRows, emptyState, money, signedMoney, setMoneyColor, toISODate, thaiDateShort, toast, errText, downloadCsv } from '../ui.js';
import { navigate } from '../router.js';
import { openTxForm } from './txform.js';
import { openProjectManager } from './projects.js';
import { taxOf } from '../tax.js';
import { typeLabel, isInflow, cashSign, amountClass } from '../txtype.js';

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
  const inflow = isInflow(t.type);
  const initial = (t.category || typeLabel(t.type)).trim().charAt(0);
  const proj = `<b class="tx-proj">${esc(projectName(t.project_id))}</b>`;
  const meta = [proj].concat([t.category, t.recorded_by?.split('@')[0], t.vat ? 'VAT' : '', t.wht ? 'หัก ณ ที่จ่าย' : ''].filter(Boolean).map(esc)).join(' · ');
  return `<button type="button" class="tx-row" data-id="${esc(t.id)}">
    <span class="tx-icon is-${esc(t.type)}" aria-hidden="true">${esc(initial)}</span>
    <span class="tx-main"><span class="tx-desc">${esc(t.description || t.category || typeLabel(t.type))}</span>
      <span class="tx-meta">${t.receipt_path ? `${icon('clip', 'tx-clip')}<span class="sr-only">มีใบเสร็จ</span> ` : ''}${meta}</span>${t.note ? `<span class="tx-note">${esc(t.note)}</span>` : ''}</span>
    <span class="tx-amount ${amountClass(t.type)}">${inflow ? '+' : '-'}${money(t.amount)}</span>
  </button>`;
}

// ยอดสุทธิของวัน: แสดงเฉพาะวันที่มีหลายรายการ (รายการเดียวซ้ำกับยอดในแถว) · ยอด 0 เป็นสีเทา
function dayTotal(items) {
  if (items.length < 2) return '';
  const net = items.reduce((s, t) => s + cashSign(t.type) * Number(t.amount), 0);
  const cls = Math.abs(net) < 0.005 ? 'muted' : net > 0 ? 'money-positive' : 'money-negative';
  return `<span class="${cls}">${items.length} รายการ · ${Math.abs(net) < 0.005 ? money(0) : signedMoney(net)}</span>`;
}

function renderList(hasMore) {
  const list = $('txList');
  if (!rows.length) {
    const filteredNow = filters.project !== 'all' || filters.type !== 'all' || filters.month || filters.q;
    list.innerHTML = filteredNow
      ? emptyState('ไม่พบรายการที่ตรงกับตัวกรอง', 'clearFilters', 'ล้างตัวกรอง')
      : emptyState('ยังไม่มีรายการเงิน', 'add', 'บันทึกรายการแรก');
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
    return `<section class="tx-group"><h2 class="tx-day"><span>${thaiDateShort(day)}</span>${dayTotal(items)}</h2>${items.map(txRow).join('')}</section>`;
  }).join('');
  $('txMore').classList.toggle('hidden', !hasMore);
}

async function renderSummary(token) {
  const { data, error } = await fetchAll(() => filtered('type,amount').order('id'));
  if (token !== loadToken) return;
  if (error) { toast('คำนวณยอดรวมไม่สำเร็จ: ' + errText(error), 'error'); return; }
  const sum = { income: 0, expense: 0, investment: 0 };
  data.forEach(t => { sum[t.type in sum ? t.type : 'expense'] += Number(t.amount); });
  // คงเหลือ = เงินเข้า (รายรับ + เงินลงทุน) − รายจ่าย
  const balance = sum.income + sum.investment - sum.expense;
  $('sumIncome').textContent = money(sum.income);
  $('sumExpense').textContent = money(sum.expense);
  $('sumInvest').textContent = money(sum.investment);
  $('sumInvestBox').classList.toggle('hidden', !sum.investment);
  $('sumBalance').textContent = signedMoney(balance);
  setMoneyColor($('sumBalance'), balance);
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
  else $('txList').innerHTML = skeletonRows(5);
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
async function exportCsv() {
  const btn = $('exportCsvBtn');
  btn.disabled = true; btn.textContent = 'กำลังเตรียมไฟล์…';
  const { data, error } = await fetchAll(() => filtered('*').order('created_at', { ascending: true }));
  btn.disabled = false; btn.textContent = 'Export CSV';
  if (error) return toast('Export ไม่สำเร็จ: ' + errText(error), 'error');
  if (!data.length) return toast('ไม่มีรายการให้ export', 'error');
  const head = ['วันที่', 'Project', 'ประเภท', 'รายละเอียด', 'หมวดหมู่', 'จำนวนเงิน', 'ผู้บันทึก', 'หมายเหตุ', 'ใบเสร็จ', 'ยอดก่อน VAT', 'VAT', 'หัก ณ ที่จ่าย', 'ยอดรับ/จ่ายจริง'];
  const rows = data.map(t => [
    toISODate(new Date(t.created_at)), projectName(t.project_id), typeLabel(t.type),
    t.description, t.category, Number(t.amount).toFixed(2), t.recorded_by, t.note, t.receipt_path ? 'มี' : '',
    ...(x => [x.base, x.vat, x.wht, x.net].map(v => v.toFixed(2)))(taxOf(t)),
  ]);
  downloadCsv(`et-works-transactions-${toISODate(new Date())}.csv`, head, rows);
  toast(`Export ${data.length} รายการแล้ว`, 'success');
}

// ---------- ผูก event ----------
// ล้างตัวกรองทั้งหมด (ปุ่มในหน้าว่าง)
function clearFilters() {
  Object.assign(filters, { project: 'all', type: 'all', month: '', q: '' });
  $('fProject').value = 'all'; $('fType').value = 'all'; $('fMonth').value = ''; $('fSearch').value = '';
  loadPage(false);
}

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
    if (e.target.closest('[data-empty-action="clearFilters"]')) return clearFilters();
    const row = e.target.closest('[data-id]');
    const tx = row && rows.find(t => t.id === row.dataset.id);
    if (tx) openTxForm(tx);
  };
}
