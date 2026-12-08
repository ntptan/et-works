// หน้า Analytics & Profit — กราฟค่าใช้จ่ายและกำไรแยกโครงการ (ย้ายจาก index.html เดิม)
import { sb, fetchAll } from '../supabase.js';
import { store } from '../store.js';
import { $, esc, money, signedMoney, setMoneyColor, errText } from '../ui.js';

// รวมยอดรับ/จ่ายต่อ project จากรายการทั้งหมด (ใช้ร่วมกับหน้าหลัก)
export async function loadProjectTotals() {
  const { data, error } = await fetchAll(() => sb.from('transactions').select('project_id,type,amount').order('id'));
  if (error) return { error };
  const totals = new Map(store.projects.map(p => [p.id, { project: p, income: 0, expense: 0, profit: 0 }]));
  (data || []).forEach(t => {
    const item = totals.get(t.project_id);
    if (!item) return;
    const n = Number(t.amount) || 0;
    if (t.type === 'income') item.income += n;
    else if (t.type === 'expense') item.expense += n;
  });
  const rows = [...totals.values()];
  rows.forEach(x => { x.profit = x.income - x.expense; });
  return { rows };
}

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

export async function renderDashboard() {
  const chart = $('projectChart');
  const { rows, error } = await loadProjectTotals();
  if (error) {
    chart.innerHTML = '';
    $('chartCaption').textContent = 'โหลดข้อมูลกราฟไม่สำเร็จ: ' + errText(error);
    return;
  }
  rows.sort((a, b) => b.expense - a.expense);
  const allIncome = rows.reduce((s, x) => s + x.income, 0);
  const allExpense = rows.reduce((s, x) => s + x.expense, 0);
  const allProfit = allIncome - allExpense;
  $('dashIncome').textContent = '+' + money(allIncome); setMoneyColor($('dashIncome'), allIncome);
  $('dashExpense').textContent = '-' + money(allExpense); setMoneyColor($('dashExpense'), -allExpense);
  $('dashProfit').textContent = signedMoney(allProfit);
  $('dashProfit').className = allProfit >= 0 ? 'profit-positive' : 'profit-negative';
  $('dashProjectCount').textContent = rows.length + ' โครงการ';

  if (!rows.length) {
    chart.innerHTML = '<p class="muted">ยังไม่มี Project ในระบบ</p>';
    $('chartCaption').textContent = 'สร้าง Project เพื่อเริ่มดูผลประกอบการ';
    return;
  }
  const maxExpense = Math.max(0, ...rows.map(x => x.expense));
  const maxAbsProfit = Math.max(0, ...rows.map(x => Math.abs(x.profit)));
  chart.innerHTML = rows.map(x => chartItem(x, maxExpense, maxAbsProfit)).join('');
  $('chartCaption').textContent = 'สรุป ' + rows.length + ' โครงการ • รายรับรวม ' + money(allIncome) +
    ' • ค่าใช้จ่ายรวม ' + money(allExpense) + ' • กำไรสุทธิรวม ' + money(allProfit);
}
