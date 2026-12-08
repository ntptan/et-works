// หน้าหลัก (admin) — UPGRADE_SPEC 4.2
// ทักทาย · ยอดรวมทั้งหมดทุก Project · แจ้งเตือนงบ · งานวันนี้/พรุ่งนี้ · การ์ด Project · 5 รายการล่าสุด
import { sb } from '../supabase.js';
import { store } from '../store.js';
import { $, esc, money, signedMoney, setMoneyColor, toISODate, thaiDate, errText } from '../ui.js';
import { loadProjectTotals } from './report.js';
import { selectProject, showPage } from '../app.js';
import { goToDate, loadScheduleProject } from './schedule.js';
import { openMoneyFor, txRow } from './money.js';
import { openTxForm } from './txform.js';

const BUDGET_WARN = 80;
const BUDGET_OVER = 100;
let recent = [];

export async function renderHome() {
  if (!sb || !store.user) return;
  renderGreeting();
  const { rows, error } = await loadProjectTotals();
  if (error) {
    $('homeAlerts').innerHTML = `<p class="alert is-over">โหลดยอดรวมไม่สำเร็จ: ${esc(errText(error))}</p>`;
    return;
  }
  $('app').classList.toggle('no-projects', rows.length === 0);
  renderTotals(rows);
  renderAlerts(rows);
  renderProjects(rows);
  await Promise.all([renderJobs(), renderRecent()]);
}

// ---------- ทักทาย ----------
function renderGreeting() {
  const name = (store.user.email || '').split('@')[0];
  $('homeGreeting').textContent = 'สวัสดี, ' + name;
  $('homeToday').textContent = thaiDate(toISODate(new Date()));
}

// ---------- ยอดรวมทั้งหมดตั้งแต่เริ่ม ----------
function renderTotals(rows) {
  const income = rows.reduce((s, x) => s + x.income, 0);
  const expense = rows.reduce((s, x) => s + x.expense, 0);
  const profit = income - expense;
  $('homeIncome').textContent = money(income); setMoneyColor($('homeIncome'), income);
  $('homeExpense').textContent = money(expense); setMoneyColor($('homeExpense'), -expense);
  $('homeProfit').textContent = signedMoney(profit);
  $('homeProfit').className = profit >= 0 ? 'profit-positive' : 'profit-negative';
  $('homeProjectCount').textContent = String(rows.length);
}

const budgetPct = x => (x.project.budget > 0 ? x.expense / x.project.budget * 100 : 0);
const budgetLevel = pct => (pct >= BUDGET_OVER ? 'is-over' : pct >= BUDGET_WARN ? 'is-warn' : '');

// ---------- แจ้งเตือนงบ ≥ 80% ----------
function renderAlerts(rows) {
  const hot = rows.map(x => ({ x, pct: budgetPct(x) })).filter(a => a.pct >= BUDGET_WARN).sort((a, b) => b.pct - a.pct);
  $('homeAlerts').innerHTML = hot.map(({ x, pct }) => {
    const over = pct >= BUDGET_OVER;
    const text = over
      ? `ใช้งบเกินแล้ว ${pct.toFixed(0)}% (เกิน ${money(x.expense - x.project.budget)})`
      : `ใช้งบไปแล้ว ${pct.toFixed(0)}% เหลือ ${money(x.project.budget - x.expense)}`;
    return `<p class="alert ${over ? 'is-over' : 'is-warn'}"><b>${esc(x.project.name)}</b> ${text}</p>`;
  }).join('');
}

// ---------- การ์ด Project ----------
function renderProjects(rows) {
  $('homeProjectList').innerHTML = rows.map(x => {
    const pct = budgetPct(x);
    const budget = x.project.budget > 0
      ? `<span class="bar"><span class="${budgetLevel(pct)}" style="width:${Math.min(100, pct)}%"></span></span>
         <small>งบ ${money(x.project.budget)} · ใช้ไป ${pct.toFixed(0)}%</small>`
      : '<small>ยังไม่ได้ตั้งงบ</small>';
    return `<button type="button" class="home-project" data-money-project="${esc(x.project.id)}">
      <span class="home-project-head"><b>${esc(x.project.name || 'Project')}</b>
        <span class="profit ${x.profit >= 0 ? 'profit-positive' : 'profit-negative'}">${x.profit >= 0 ? 'กำไร' : 'ขาดทุน'} ${money(Math.abs(x.profit))}</span></span>
      ${budget}</button>`;
  }).join('');
  $('homeProjectList').querySelectorAll('[data-money-project]').forEach(b => b.onclick = () => openMoneyFor(b.dataset.moneyProject));
}

// ---------- งานวันนี้และพรุ่งนี้ (ทุก Project) ----------
async function memberEmails(projectIds) {
  const map = new Map();
  await Promise.all(projectIds.map(async id => {
    const { data } = await sb.rpc('get_project_members', { p_project_id: id });
    (data || []).forEach(m => map.set(m.user_id, m.email));
  }));
  return map;
}

function attendeeText(j, emails) {
  const ids = j.attendee_ids || [];
  if (ids.length) return ids.map(id => (emails.get(id) || 'สมาชิก').split('@')[0]).join(', ');
  return j.attendees || ''; // งานเก่าที่เก็บเป็นข้อความ
}

function jobRow(j, emails, names) {
  const time = j.start_time ? j.start_time.slice(0, 5) + (j.end_time ? '–' + j.end_time.slice(0, 5) : '') : 'ทั้งวัน';
  const who = attendeeText(j, emails);
  const meta = [names.get(j.project_id), j.work_site].filter(Boolean).map(esc).join(' · ');
  return `<button type="button" class="job-row" data-project="${esc(j.project_id)}" data-date="${esc(j.work_date)}">
    <span class="job-time">${esc(time)}</span>
    <span class="job-main"><span class="job-name">${esc(j.job_title || 'งาน')}</span>
      ${meta ? `<span class="job-sub">${meta}</span>` : ''}${who ? `<span class="job-sub">คนไป: ${esc(who)}</span>` : ''}</span>
  </button>`;
}

async function renderJobs() {
  const host = $('homeJobs');
  const today = toISODate(new Date());
  const now = new Date();
  const tomorrow = toISODate(new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1));
  const { data, error } = await sb.from('work_schedules').select('*')
    .gte('work_date', today).lte('work_date', tomorrow)
    .order('work_date', { ascending: true }).order('start_time', { ascending: true });
  if (error) { host.innerHTML = `<div class="empty">โหลดตารางงานไม่สำเร็จ: ${esc(errText(error))}</div>`; return; }
  const jobs = data || [];
  const emails = await memberEmails([...new Set(jobs.filter(j => j.attendee_ids?.length).map(j => j.project_id))]);
  const names = new Map(store.projects.map(p => [p.id, p.name]));
  host.innerHTML = [[today, 'วันนี้'], [tomorrow, 'พรุ่งนี้']].map(([day, label]) => {
    const list = jobs.filter(j => j.work_date === day);
    return `<section class="tx-group"><h3 class="tx-day"><span>${label}</span><span class="muted">${list.length} งาน</span></h3>
      ${list.length ? list.map(j => jobRow(j, emails, names)).join('') : '<p class="job-empty">ไม่มีงาน</p>'}</section>`;
  }).join('');
  host.querySelectorAll('[data-project]').forEach(el => el.onclick = () => openHomeSchedule(el.dataset.project, el.dataset.date));
}

async function openHomeSchedule(projectId, workDate) {
  if (store.projects.some(p => p.id === projectId) && store.currentProject?.id !== projectId) await selectProject(projectId);
  showPage('schedule');
  await loadScheduleProject();
  await goToDate(workDate);
}

// ---------- 5 รายการล่าสุด ----------
async function renderRecent() {
  const host = $('homeRecent');
  const { data, error } = await sb.from('transactions').select('*').order('created_at', { ascending: false }).limit(5);
  if (error) { host.innerHTML = `<div class="empty">โหลดรายการล่าสุดไม่สำเร็จ: ${esc(errText(error))}</div>`; return; }
  recent = data || [];
  host.innerHTML = recent.length
    ? `<section class="tx-group">${recent.map(txRow).join('')}</section>`
    : '<div class="empty">ยังไม่มีรายการ กดปุ่ม + เพื่อบันทึกรายการแรก</div>';
  host.onclick = e => {
    const row = e.target.closest('[data-id]');
    const tx = row && recent.find(t => t.id === row.dataset.id);
    if (tx) openTxForm(tx);
  };
}
