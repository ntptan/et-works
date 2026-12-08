// หน้ารายงาน (Admin) — UPGRADE_SPEC 4.6
// ตัวกรอง Project + ช่วงเวลา · KPI · กราฟรายเดือน (SVG) · รายจ่ายแยกหมวด · เปรียบเทียบ Project · CSV
import { sb, fetchAll } from '../supabase.js';
import { icon } from '../icons.js';
import { store, remember, recall } from '../store.js';
import { taxOf, round2, isMissingTaxColumn, TAX_SETUP_MSG } from '../tax.js';
import { $, esc, money, signedMoney, setMoneyColor, toISODate, errText, toast, downloadCsv } from '../ui.js';

const PERIODS = { month: 'เดือนนี้', '3m': '3 เดือนล่าสุด', '6m': '6 เดือนล่าสุด', year: 'ปีนี้', all: 'ทั้งหมด' };
const MAX_MONTHS = 12;
const TOP_CATS = 8;

const state = { project: 'all', period: 'month', sort: 'profit', month: null };
let data = null;        // ผลคำนวณล่าสุด
let loadToken = 0;
let ready = false;

// ---------- ยอดสะสมทั้งหมดต่อ project (ใช้ร่วมกับหน้าหลัก) ----------
export async function loadProjectTotals() {
  const { data: rows, error } = await fetchAll(() => sb.from('transactions').select('project_id,type,amount').order('id'));
  if (error) return { error };
  const totals = new Map(store.projects.map(p => [p.id, { project: p, income: 0, expense: 0, investment: 0, profit: 0 }]));
  (rows || []).forEach(t => {
    const item = totals.get(t.project_id);
    if (!item) return;
    const n = Number(t.amount) || 0;
    if (t.type === 'income') item.income += n;
    else if (t.type === 'expense') item.expense += n;
    else if (t.type === 'investment') item.investment += n;
  });
  const list = [...totals.values()];
  list.forEach(x => { x.profit = x.income - x.expense; });
  return { rows: list };
}

// ---------- helpers ----------
const adminProjects = () => store.projects.filter(p => store.projectRoles.get(p.id) === 'admin');
const monthKey = d => d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
const keyToDate = k => { const [y, m] = k.split('-').map(Number); return new Date(y, m - 1, 1); };
const monthShort = k => keyToDate(k).toLocaleDateString('th-TH', { month: 'short' });
const monthLong = k => keyToDate(k).toLocaleDateString('th-TH', { month: 'long', year: 'numeric' });
const pct = (a, b) => (b > 0 ? (a / b) * 100 : null);
const pctText = v => (v === null ? '–' : v.toLocaleString('th-TH', { maximumFractionDigits: 1 }) + '%');
const compact = n => '฿' + new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n);

function periodStart(period) {
  const now = new Date();
  if (period === 'month') return new Date(now.getFullYear(), now.getMonth(), 1);
  if (period === '3m') return new Date(now.getFullYear(), now.getMonth() - 2, 1);
  if (period === '6m') return new Date(now.getFullYear(), now.getMonth() - 5, 1);
  if (period === 'year') return new Date(now.getFullYear(), 0, 1);
  return null;
}

function monthsBetween(from, to) {
  const out = [];
  for (let d = new Date(from.getFullYear(), from.getMonth(), 1); d <= to; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) out.push(monthKey(d));
  return out;
}

// ---------- โหลด + คำนวณ ----------
// hasTax = false เมื่อฐานข้อมูลยังไม่มีคอลัมน์ vat/wht (ยังไม่รัน migration) → รายงานส่วนอื่นยังใช้ได้
let hasTax = true;
async function loadPeriod() {
  const cols = 'project_id,type,amount,category,created_at';
  let res = await queryPeriod(cols + ',vat,wht');
  hasTax = !res.error;
  if (res.error && isMissingTaxColumn(res.error)) res = await queryPeriod(cols);
  return res;
}
function queryPeriod(cols) {
  const from = periodStart(state.period);
  return fetchAll(() => {
    let q = sb.from('transactions').select(cols);
    if (state.project !== 'all') q = q.eq('project_id', state.project);
    if (from) q = q.gte('created_at', from.toISOString());
    return q.order('id');
  });
}

function summarize(rows, allTime) {
  const projects = adminProjects().filter(p => state.project === 'all' || p.id === state.project);
  const byProject = new Map(projects.map(p => [p.id, { project: p, income: 0, expense: 0 }]));
  const byMonth = new Map();
  const byCat = new Map();
  const taxMonths = new Map();
  const tax = { vatSales: 0, vatPurchase: 0, whtWithheld: 0, whtDeducted: 0 };
  let income = 0, expense = 0, investment = 0, first = null;

  rows.forEach(t => {
    const n = Number(t.amount) || 0;
    // เงินลงทุนไม่ใช่รายรับ/รายจ่าย: นับแยก ไม่เข้ากราฟกำไร หมวด หรือภาษี
    if (t.type === 'investment') { investment += n; return; }
    const isIncome = t.type === 'income';
    const d = new Date(t.created_at);
    if (!first || d < first) first = d;
    const k = monthKey(d);
    const m = byMonth.get(k) || { income: 0, expense: 0 };
    const p = byProject.get(t.project_id);
    if (isIncome) { income += n; m.income += n; if (p) p.income += n; }
    else { expense += n; m.expense += n; if (p) p.expense += n; const c = (t.category || '').trim() || 'ไม่ระบุหมวด'; byCat.set(c, (byCat.get(c) || 0) + n); }
    byMonth.set(k, m);
    // ภาษี: รายรับ → ภาษีขาย / ถูกหัก ณ ที่จ่าย · รายจ่าย → ภาษีซื้อ / หักไว้ต้องนำส่ง
    const { vat, wht } = taxOf(t);
    if (vat || wht) {
      const tm = taxMonths.get(k) || { vatSales: 0, vatPurchase: 0, whtWithheld: 0, whtDeducted: 0 };
      for (const target of [tax, tm]) {
        if (isIncome) { target.vatSales += vat; target.whtDeducted += wht; }
        else { target.vatPurchase += vat; target.whtWithheld += wht; }
      }
      taxMonths.set(k, tm);
    }
  });

  // เดือนที่แสดงในกราฟ
  const now = new Date();
  let months = monthsBetween(periodStart(state.period) || first || now, now);
  const clipped = months.length > MAX_MONTHS;
  if (clipped) months = months.slice(-MAX_MONTHS);
  const monthly = months.map(k => { const m = byMonth.get(k) || { income: 0, expense: 0 }; return { key: k, ...m, profit: m.income - m.expense }; });

  const spentAll = new Map((allTime || []).map(x => [x.project.id, x.expense]));
  const compare = [...byProject.values()].map(x => {
    const budget = Number(x.project.budget) || 0;
    return { ...x, profit: x.income - x.expense, budget, used: budget > 0 ? pct(spentAll.get(x.project.id) || 0, budget) : null };
  });

  const cats = [...byCat.entries()].sort((a, b) => b[1] - a[1]);
  const taxMonthly = [...taxMonths.entries()].sort((a, b) => a[0].localeCompare(b[0])).map(([key, v]) => ({ key, ...v }));
  return { tax, taxMonthly, income, expense, investment, profit: income - expense, monthly, clipped, cats, compare, count: rows.length };
}

export async function renderDashboard() {
  if (!ready) bind();
  fillProjectFilter();
  renderFilterState();
  const token = ++loadToken;
  $('dashboardArea').classList.add('is-loading');
  $('reportRange').textContent = 'กำลังโหลด…';
  const [period, all] = await Promise.all([loadPeriod(), loadProjectTotals()]);
  if (token !== loadToken) return;
  $('dashboardArea').classList.remove('is-loading');
  if (period.error || all.error) {
    const msg = 'โหลดรายงานไม่สำเร็จ: ' + errText(period.error || all.error);
    $('reportRange').textContent = msg;
    toast(msg, 'error');
    return;
  }
  data = summarize(period.data || [], all.rows);
  const last = data.monthly[data.monthly.length - 1];
  state.month = last?.key || null;
  renderRange();
  renderKpi();
  renderMonthly();
  renderCats();
  renderTax();
  renderCompare();
  renderProjectChart();
}

// ---------- ตัวกรอง ----------
function fillProjectFilter() {
  const list = adminProjects();
  if (state.project !== 'all' && !list.some(p => p.id === state.project)) state.project = 'all';
  $('rProject').innerHTML = '<option value="all">ทุก Project</option>' +
    list.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
  $('rProject').value = state.project;
}

function renderFilterState() {
  document.querySelectorAll('[data-period]').forEach(b => {
    const on = b.dataset.period === state.period;
    b.setAttribute('aria-checked', String(on));
  });
  $('rSort').value = state.sort;
}

function renderRange() {
  const name = state.project === 'all' ? 'ทุก Project' : (store.projects.find(p => p.id === state.project)?.name || '');
  const from = periodStart(state.period);
  const range = from ? `${from.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: 'numeric' })} – วันนี้` : 'ตั้งแต่เริ่มบันทึก';
  $('reportRange').textContent = `${name} · ${PERIODS[state.period]} (${range}) · ${data.count.toLocaleString('th-TH')} รายการ`;
}

// ---------- KPI ----------
function renderKpi() {
  $('dashIncome').textContent = money(data.income); setMoneyColor($('dashIncome'), data.income);
  $('dashExpense').textContent = money(data.expense); setMoneyColor($('dashExpense'), -data.expense);
  $('dashProfit').textContent = signedMoney(data.profit);
  $('dashProfit').className = data.profit >= 0 ? 'profit-positive' : 'profit-negative';
  const m = pct(data.profit, data.income);
  $('dashMargin').textContent = pctText(m);
  $('dashMargin').className = m === null ? '' : m >= 0 ? 'profit-positive' : 'profit-negative';
  $('dashInvest').textContent = money(data.investment);
  $('dashInvestBox').classList.toggle('hidden', !data.investment);
}

// ---------- กราฟรายเดือน (SVG) ----------
function niceStep(range) {
  const raw = range / 4 || 1;
  const pow = 10 ** Math.floor(Math.log10(raw));
  return [1, 2, 2.5, 5, 10].map(x => x * pow).find(x => x >= raw);
}

// แท่งปลายมน 4px ด้านบน ฐานตรงติดเส้น 0
function barPath(x, y0, w, h) {
  if (h <= 0) return '';
  const r = Math.min(4, w / 2, h);
  return `M${x},${y0}V${y0 - h + r}Q${x},${y0 - h} ${x + r},${y0 - h}H${x + w - r}Q${x + w},${y0 - h} ${x + w},${y0 - h + r}V${y0}Z`;
}

function renderMonthly() {
  const host = $('monthChart');
  const list = data.monthly;
  $('monthNote').textContent = data.clipped ? `กราฟแสดง ${MAX_MONTHS} เดือนล่าสุด (ตัวเลขด้านบนรวมทั้งช่วง)` : '';
  if (!data.count) {
    host.innerHTML = '<div class="empty">ยังไม่มีรายการในช่วงนี้</div>';
    $('monthReadout').innerHTML = '';
    $('monthTable').innerHTML = '';
    return;
  }
  const W = Math.max(300, host.clientWidth || 340);
  const H = 220, L = 48, R = 8, T = 12, B = 28;
  const pw = W - L - R, ph = H - T - B;
  const hi = Math.max(0, ...list.flatMap(m => [m.income, m.expense, m.profit]));
  const lo = Math.min(0, ...list.map(m => m.profit));
  const step = niceStep(hi - lo);
  const top = Math.ceil(hi / step) * step || step;
  const bottom = Math.floor(lo / step) * step;
  const y = v => T + ((top - v) / (top - bottom)) * ph;
  const gw = pw / list.length;
  const bw = Math.max(4, Math.min(18, (gw - 12) / 2));
  const cx = i => L + gw * i + gw / 2;
  const showEvery = gw < 34 ? 2 : 1;

  const ticks = [];
  for (let v = bottom; v <= top + step / 2; v += step) ticks.push(v);
  const grid = ticks.map(v => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="${v === 0 ? 'axis-zero' : 'grid'}"/>
    <text x="${L - 6}" y="${y(v) + 4}" class="tick" text-anchor="end">${v === 0 ? '0' : compact(v)}</text>`).join('');
  const y0 = y(0);
  const groups = list.map((m, i) => {
    const c = cx(i);
    const label = (i % showEvery === 0 || i === list.length - 1)
      ? `<text x="${c}" y="${H - 8}" class="tick" text-anchor="middle">${monthShort(m.key)}${m.key.endsWith('-01') || i === 0 ? ' ' + String(keyToDate(m.key).getFullYear() + 543).slice(2) : ''}</text>` : '';
    return `<g data-month="${m.key}">
      <rect class="col-band" x="${L + gw * i + 1}" y="${T}" width="${gw - 2}" height="${ph}" rx="6"/>
      <path class="bar-income" d="${barPath(c - bw - 1, y0, bw, y0 - y(m.income))}"/>
      <path class="bar-expense" d="${barPath(c + 1, y0, bw, y0 - y(m.expense))}"/>
      ${label}
      <rect class="hit" x="${L + gw * i}" y="0" width="${gw}" height="${H}"/>
    </g>`;
  }).join('');
  const pts = list.map((m, i) => `${cx(i)},${y(m.profit)}`).join(' ');
  const line = list.length > 1 ? `<polyline class="profit-line" points="${pts}"/>` : '';
  const dots = list.map((m, i) => `<circle class="profit-dot" cx="${cx(i)}" cy="${y(m.profit)}" r="4"/>`).join('');

  host.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="กราฟรายรับ รายจ่าย และกำไรรายเดือน">
    ${grid}${groups}<g class="no-hit">${line}${dots}</g></svg>`;
  host.querySelector('svg').addEventListener('click', onChartPick);
  host.querySelector('svg').addEventListener('mouseover', onChartPick);
  renderReadout();
  renderMonthTable();
}

function onChartPick(e) {
  const g = e.target.closest('[data-month]');
  if (!g || g.dataset.month === state.month) return;
  state.month = g.dataset.month;
  renderReadout();
}

function renderReadout() {
  const m = data.monthly.find(x => x.key === state.month);
  document.querySelectorAll('#monthChart [data-month]').forEach(g => g.classList.toggle('is-active', g.dataset.month === state.month));
  if (!m) { $('monthReadout').innerHTML = ''; return; }
  $('monthReadout').innerHTML = `<b>${esc(monthLong(m.key))}</b>
    <span>รับ <b class="money-positive">${money(m.income)}</b></span>
    <span>จ่าย <b class="money-negative">${money(m.expense)}</b></span>
    <span>กำไร <b class="${m.profit >= 0 ? 'profit-positive' : 'profit-negative'}">${signedMoney(m.profit)}</b></span>`;
}

function renderMonthTable() {
  $('monthTable').innerHTML = `<table class="data-table"><thead><tr><th>เดือน</th><th>รายรับ</th><th>รายจ่าย</th><th>กำไร</th></tr></thead><tbody>` +
    data.monthly.map(m => `<tr><td>${esc(monthLong(m.key))}</td><td>${money(m.income)}</td><td>${money(m.expense)}</td>
      <td class="${m.profit >= 0 ? 'profit-positive' : 'profit-negative'}">${signedMoney(m.profit)}</td></tr>`).join('') +
    '</tbody></table>';
}

// ---------- รายจ่ายแยกหมวด ----------
function renderCats() {
  let cats = data.cats;
  if (cats.length > TOP_CATS) {
    const rest = cats.slice(TOP_CATS - 1);
    cats = [...cats.slice(0, TOP_CATS - 1), [`อื่น ๆ (${rest.length} หมวด)`, rest.reduce((s, c) => s + c[1], 0)]];
  }
  $('catTotal').textContent = data.expense ? 'รวม ' + money(data.expense) : '';
  if (!cats.length) { $('catBars').innerHTML = '<div class="empty">ไม่มีรายจ่ายในช่วงนี้</div>'; return; }
  const max = cats[0][1];
  $('catBars').innerHTML = cats.map(([name, v]) => `<div class="cat-row">
      <div class="cat-head"><span class="cat-name">${esc(name)}</span>
        <span class="cat-val">${money(v)} <small>${pctText(pct(v, data.expense))}</small></span></div>
      <span class="cat-track"><span style="width:${Math.max(1, (v / max) * 100)}%"></span></span>
    </div>`).join('');
}

// ---------- สรุปภาษี ----------
const vatNet = x => round2(x.vatSales - x.vatPurchase);
function taxRow(label, note, value, cls = '') {
  return `<div class="${cls}"><dt>${esc(label)}${note ? `<small>${esc(note)}</small>` : ''}</dt><dd>${esc(value)}</dd></div>`;
}
function renderTax() {
  const box = $('taxSummary');
  $('taxCsvBtn').classList.toggle('hidden', !hasTax || !data.taxMonthly.length);
  $('taxTableWrap').classList.toggle('hidden', !hasTax || !data.taxMonthly.length);
  if (!hasTax) { box.innerHTML = `<div class="empty">${esc(TAX_SETUP_MSG)}</div>`; return; }
  const t = data.tax;
  const net = vatNet(t);
  const profitExVat = round2((data.income - t.vatSales) - (data.expense - t.vatPurchase));
  box.innerHTML = '<dl class="tax-list">' +
    taxRow('ภาษีขาย', 'VAT ในรายรับ', money(t.vatSales)) +
    taxRow('ภาษีซื้อ', 'VAT ในรายจ่าย', money(t.vatPurchase)) +
    taxRow(net >= 0 ? 'VAT ที่ต้องชำระ' : 'VAT ขอคืนได้', 'ภาษีขาย − ภาษีซื้อ', money(Math.abs(net)), 'is-total') +
    taxRow('หัก ณ ที่จ่ายที่ต้องนำส่ง', 'เราหักไว้จากรายจ่าย', money(t.whtWithheld)) +
    taxRow('ภาษีที่ถูกหัก ณ ที่จ่าย', 'ลูกค้าหักจากรายรับ (เครดิตภาษี)', money(t.whtDeducted)) +
    taxRow('กำไร (ไม่รวม VAT)', 'สำหรับกิจการที่จด VAT', signedMoney(profitExVat), 'is-total') +
    '</dl>' + (data.taxMonthly.length ? '' : '<p class="muted small-note left">ยังไม่มีรายการที่ใส่ VAT / หัก ณ ที่จ่าย ในช่วงนี้</p>');
  $('taxTable').innerHTML = `<table class="data-table"><thead><tr><th>เดือน</th><th>ภาษีขาย</th><th>ภาษีซื้อ</th><th>VAT สุทธิ</th><th>หักนำส่ง</th><th>ถูกหัก</th></tr></thead><tbody>` +
    data.taxMonthly.map(m => `<tr><td>${esc(monthLong(m.key))}</td><td>${money(m.vatSales)}</td><td>${money(m.vatPurchase)}</td>
      <td>${signedMoney(vatNet(m))}</td><td>${money(m.whtWithheld)}</td><td>${money(m.whtDeducted)}</td></tr>`).join('') + '</tbody></table>';
}

function exportTaxCsv() {
  if (!data?.taxMonthly.length) return toast('ไม่มีข้อมูลภาษีให้ export', 'error');
  const head = ['เดือน', 'ภาษีขาย', 'ภาษีซื้อ', 'VAT สุทธิ (+ ชำระ / − ขอคืน)', 'หัก ณ ที่จ่ายที่ต้องนำส่ง', 'ภาษีที่ถูกหัก ณ ที่จ่าย'];
  const line = (label, m) => [label, m.vatSales.toFixed(2), m.vatPurchase.toFixed(2), vatNet(m).toFixed(2), m.whtWithheld.toFixed(2), m.whtDeducted.toFixed(2)];
  const rows = data.taxMonthly.map(m => line(m.key, m));
  rows.push(line('รวม', data.tax));
  downloadCsv(`et-works-tax-${state.period}-${toISODate(new Date())}.csv`, head, rows);
  toast('Export ภาษี ' + data.taxMonthly.length + ' เดือนแล้ว', 'success');
}

// ---------- เปรียบเทียบ Project ----------
function sortedCompare() {
  const by = {
    profit: (a, b) => b.profit - a.profit,
    expense: (a, b) => b.expense - a.expense,
    budget: (a, b) => (b.used ?? -1) - (a.used ?? -1),
    name: (a, b) => a.project.name.localeCompare(b.project.name, 'th'),
  }[state.sort];
  return [...data.compare].sort(by);
}

function usedCell(x) {
  if (x.used === null) return '<span class="muted">ไม่ได้ตั้งงบ</span>';
  const cls = x.used >= 100 ? 'is-over' : x.used >= 80 ? 'is-warn' : '';
  const warn = x.used >= 80 ? icon('alert') + ' ' : '';
  return `<span class="used ${cls}">${warn}${pctText(x.used)}</span>
    <span class="bar"><span class="${cls}" style="width:${Math.min(100, x.used)}%"></span></span>`;
}

function renderCompare() {
  const rows = sortedCompare();
  if (!rows.length) { $('projectCompare').innerHTML = '<div class="empty">ยังไม่มี Project</div>'; return; }
  $('projectCompare').innerHTML = `<table class="data-table cmp-table">
    <thead><tr><th>Project</th><th>งบ</th><th>รับ</th><th>จ่าย</th><th>กำไร</th><th>ใช้งบ</th></tr></thead><tbody>` +
    rows.map(x => `<tr>
      <th scope="row">${esc(x.project.name)}</th>
      <td data-label="งบ">${x.budget ? money(x.budget) : '–'}</td>
      <td data-label="รับ" class="money-positive">${money(x.income)}</td>
      <td data-label="จ่าย" class="money-negative">${money(x.expense)}</td>
      <td data-label="กำไร" class="${x.profit >= 0 ? 'profit-positive' : 'profit-negative'}">${signedMoney(x.profit)}</td>
      <td data-label="ใช้งบ" class="used-cell">${usedCell(x)}</td>
    </tr>`).join('') + '</tbody></table>';
}

function exportCsv() {
  if (!data?.compare.length) return toast('ไม่มีข้อมูลให้ export', 'error');
  const head = ['Project', 'งบประมาณ', 'รายรับ', 'รายจ่าย', 'กำไร', '% กำไร', '% ใช้งบ (สะสม)'];
  const num = v => (v === null ? '' : v.toFixed(2));
  const rows = sortedCompare().map(x => [x.project.name, x.budget ? x.budget.toFixed(2) : '', x.income.toFixed(2),
    x.expense.toFixed(2), x.profit.toFixed(2), num(pct(x.profit, x.income)), num(x.used)]);
  rows.push(['รวม', '', data.income.toFixed(2), data.expense.toFixed(2), data.profit.toFixed(2), num(pct(data.profit, data.income)), '']);
  downloadCsv(`et-works-project-summary-${state.period}-${toISODate(new Date())}.csv`, head, rows);
  toast('Export สรุป ' + data.compare.length + ' Project แล้ว', 'success');
}

// ---------- กราฟเดิม: ค่าใช้จ่ายและกำไรแยก Project ----------
function chartItem(item, maxExpense, maxAbsProfit) {
  const expenseWidth = maxExpense > 0 ? (item.expense / maxExpense) * 100 : 0;
  const profitWidth = maxAbsProfit > 0 ? (Math.abs(item.profit) / maxAbsProfit) * 50 : 0;
  const profitLeft = item.profit >= 0 ? 50 : 50 - profitWidth;
  const profitColor = item.profit > 0 ? 'var(--income)' : item.profit < 0 ? 'var(--loss)' : 'var(--muted)';
  const profitClass = item.profit >= 0 ? 'profit-positive' : 'profit-negative';
  return `<section class="project-chart-item">
      <div class="project-chart-head">
        <span class="project-chart-name">${esc(item.project.name || 'ไม่ระบุชื่อ Project')}</span>
        <span class="project-chart-profit ${profitClass}">${item.profit >= 0 ? 'กำไร ' : 'ขาดทุน '}${money(Math.abs(item.profit))}</span>
      </div>
      <div class="project-chart-meta">
        <span>รายรับ ${money(item.income)}</span>
        <span>ค่าใช้จ่าย ${money(item.expense)}</span>
      </div>
      <div class="metric-row">
        <span class="metric-label">ค่าใช้จ่าย</span>
        <div class="metric-track"><div class="metric-fill" style="width:${expenseWidth}%"></div></div>
        <span class="metric-value">${money(item.expense)}</span>
      </div>
      <div class="metric-row">
        <span class="metric-label">กำไรสุทธิ</span>
        <div class="metric-track profit-track"><div class="metric-fill" style="left:${profitLeft}%;width:${profitWidth}%;background:${profitColor}"></div></div>
        <span class="metric-value ${profitClass}">${item.profit < 0 ? '-' : ''}${money(Math.abs(item.profit))}</span>
      </div>
      <div class="profit-axis"><span>ขาดทุน ←</span><span>0</span><span>→ กำไร</span></div>
    </section>`;
}

function renderProjectChart() {
  const rows = [...data.compare].sort((a, b) => b.expense - a.expense);
  if (!rows.length) {
    $('projectChart').innerHTML = '<p class="muted">ยังไม่มี Project ในระบบ</p>';
    $('chartCaption').textContent = '';
    return;
  }
  const maxExpense = Math.max(0, ...rows.map(x => x.expense));
  const maxAbsProfit = Math.max(0, ...rows.map(x => Math.abs(x.profit)));
  $('projectChart').innerHTML = rows.map(x => chartItem(x, maxExpense, maxAbsProfit)).join('');
  $('chartCaption').textContent = `สรุป ${rows.length} โครงการ • รายรับ ${money(data.income)} • ค่าใช้จ่าย ${money(data.expense)} • กำไรสุทธิ ${money(data.profit)}`;
}

// ---------- ผูก event ครั้งแรก ----------
function bind() {
  ready = true;
  state.project = recall('report_project') || 'all';
  state.period = PERIODS[recall('report_period')] ? recall('report_period') : 'month';
  state.sort = recall('report_sort') || 'profit';
  $('rProject').onchange = e => { state.project = e.target.value; remember('report_project', state.project); renderDashboard(); };
  document.querySelectorAll('[data-period]').forEach(b => b.onclick = () => {
    state.period = b.dataset.period; remember('report_period', state.period); renderDashboard();
  });
  $('rSort').onchange = e => { state.sort = e.target.value; remember('report_sort', state.sort); renderCompare(); };
  $('reportCsvBtn').onclick = exportCsv;
  $('taxCsvBtn').onclick = exportTaxCsv;
  // หมุนจอ / ย่อขยายหน้าต่าง → วาดกราฟใหม่ให้พอดีความกว้าง
  let t;
  window.addEventListener('resize', () => {
    clearTimeout(t);
    t = setTimeout(() => { if (data && !$('dashboardArea').classList.contains('hidden')) { const keep = state.month; renderMonthly(); state.month = keep; renderReadout(); } }, 150);
  });
}
