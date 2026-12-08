// หน้าหลัก — สรุปรวมทุก project + ตารางงานวันนี้ (ย้ายจาก index.html เดิม)
import { sb } from '../supabase.js';
import { store } from '../store.js';
import { $, esc, money, signedMoney, setMoneyColor, toISODate } from '../ui.js';
import { loadProjectTotals } from './report.js';
import { selectProject, showPage } from '../app.js';
import { goToDate, loadScheduleProject } from './schedule.js';
import { openMoneyFor } from './money.js';

export async function renderHome() {
  if (!sb || !store.user) return;
  const { rows, error } = await loadProjectTotals();
  if (error) return;
  $('app').classList.toggle('no-projects', rows.length === 0);
  const income = rows.reduce((s, x) => s + x.income, 0);
  const expense = rows.reduce((s, x) => s + x.expense, 0);
  const profit = income - expense;
  $('homeIncome').textContent = '+' + money(income); setMoneyColor($('homeIncome'), income);
  $('homeExpense').textContent = '-' + money(expense); setMoneyColor($('homeExpense'), -expense);
  $('homeProfit').textContent = signedMoney(profit);
  $('homeProfit').className = profit >= 0 ? 'profit-positive' : 'profit-negative';
  $('homeProjectCount').textContent = String(rows.length);
  $('homeProjectList').innerHTML = rows.length ? rows.map(x =>
    '<button type="button" class="home-project" data-money-project="' + esc(x.project.id) + '"><b>' + esc(x.project.name || 'Project') + '</b><small>รายรับ ' + money(x.income) +
    ' · ค่าใช้จ่าย ' + money(x.expense) + '</small><span class="profit ' + (x.profit >= 0 ? 'profit-positive' : 'profit-negative') + '">' +
    (x.profit >= 0 ? 'กำไร ' : 'ขาดทุน ') + money(Math.abs(x.profit)) + '</span></button>'
  ).join('') : '<p class="muted">ยังไม่มี Project เริ่มต้นด้วยการกด “สร้าง Project” ด้านบน</p>';
  $('homeProjectList').querySelectorAll('[data-money-project]').forEach(b => b.onclick = () => openMoneyFor(b.dataset.moneyProject));
  await renderHomeSchedule();
}

async function renderHomeSchedule() {
  const host = $('homeScheduleList');
  const summary = $('homeScheduleSummary');
  const today = toISODate(new Date());
  const { data, error } = await sb.from('work_schedules').select('*').eq('work_date', today).order('start_time', { ascending: true });
  if (error) {
    host.innerHTML = '<div class="home-schedule-empty">ไม่สามารถโหลดตารางงานได้ในขณะนี้</div>';
    summary.textContent = 'ตารางงานวันนี้';
    return;
  }
  const list = data || [];
  summary.innerHTML = 'วันนี้มีงาน <span class="home-schedule-count">' + list.length + '</span> รายการ';
  if (!list.length) { host.innerHTML = '<div class="home-schedule-empty">วันนี้ยังไม่มีงานที่ลงตารางไว้</div>'; return; }
  const names = new Map(store.projects.map(p => [p.id, p.name || 'Project']));
  host.innerHTML = '<div class="home-schedule-list">' + list.map(j => {
    const time = j.start_time ? String(j.start_time).slice(0, 5) : 'ไม่ระบุเวลา';
    // แก้ P5: คอลัมน์สถานที่จริงคือ work_site
    return '<div class="home-schedule-item" role="button" tabindex="0" data-project="' + esc(j.project_id) + '" data-date="' + esc(j.work_date) + '">' +
      '<div class="home-schedule-date">' + time + '<small>เวลา</small></div><div><div class="home-schedule-title">' +
      esc(j.job_title || 'งานตามกำหนด') + '</div><div class="home-schedule-meta">' + esc(names.get(j.project_id) || 'Project') +
      (j.work_site ? ' · ' + esc(j.work_site) : '') + '</div></div><span class="home-schedule-type">' + esc(j.work_type || 'งานทั่วไป') + '</span></div>';
  }).join('') + '</div>';
  host.querySelectorAll('[data-project]').forEach(el => {
    const open = () => openHomeSchedule(el.dataset.project, el.dataset.date);
    el.onclick = open;
    el.onkeydown = e => { if (e.key === 'Enter') open(); };
  });
}

async function openHomeSchedule(projectId, workDate) {
  if (store.projects.some(p => p.id === projectId) && store.currentProject?.id !== projectId) await selectProject(projectId);
  showPage('schedule');
  await loadScheduleProject();
  await goToDate(workDate);
}
