// หน้าหลัก (admin) — UPGRADE_SPEC 4.2
// ทักทาย · ยอดรวมทั้งหมดทุก Project · แจ้งเตือนงบ · งานวันนี้/พรุ่งนี้ · การ์ด Project · 5 รายการล่าสุด
import { sb } from '../supabase.js';
import { store } from '../store.js';
import { $, esc, skeletonRows, emptyState, money, signedMoney, setMoneyColor, toISODate, thaiDate, errText } from '../ui.js';
import { loadProjectTotals } from './report.js';
import { showPage } from '../app.js';
import { goToDate } from './schedule.js';
import { txRow } from './money.js';
import { isDone, loadTaskStats, percentOf, progressText, openProject, loadOpenReceivables, dueInfo } from '../progress.js';
import { openAllReceivables } from './receivables.js';
import { openTxForm } from './txform.js';

const BUDGET_WARN = 80;
const BUDGET_OVER = 100;
let recent = [];
let taskStats = new Map();   // project_id → { total, done }

export async function renderHome() {
  if (!sb || !store.user) return;
  renderGreeting();
  showLoading();
  const [{ rows, error }, { stats }] = await Promise.all([loadProjectTotals(), loadTaskStats()]);
  taskStats = stats;
  $('homeArea').querySelector('.hero').classList.remove('is-loading');
  if (error) {
    $('homeAlerts').innerHTML = `<p class="alert is-over">โหลดยอดรวมไม่สำเร็จ: ${esc(errText(error))}</p>`;
    return;
  }
  $('app').classList.toggle('no-projects', rows.length === 0);
  renderTotals(rows);
  renderAlerts(rows);
  renderProjects(rows);
  await Promise.all([renderJobs(), renderRecent(), renderReceivables()]);
}

// ครั้งแรกที่เปิด: แสดงโครงร่างแทน ฿0 ที่จะกระโดดเป็นตัวเลขจริง
function showLoading() {
  const hero = $('homeArea').querySelector('.hero');
  if (!hero.dataset.loaded) hero.classList.add('is-loading');
  hero.dataset.loaded = '1';
  for (const id of ['homeProjectList', 'homeRecent']) if (!$(id).children.length) $(id).innerHTML = skeletonRows(2);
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
  $('homeProfit').className = 'hero-value ' + (profit >= 0 ? 'profit-positive' : 'profit-negative');
  $('homeProjectCount').textContent = String(rows.length);
  const investment = rows.reduce((s, x) => s + x.investment, 0);
  $('homeInvest').textContent = money(investment);
  $('homeInvestBox').classList.toggle('hidden', !investment);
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

// ---------- รายการ Project ----------
// แท่ง = ค่าใช้จ่ายคิดเป็นกี่ % ของรายรับ (เกิน 100% = ขาดทุน)
const short = n => money(n).replace(/\.00(?=\D*$)/, '');

// Project ที่ยังไม่มีรายรับแต่มีเงินลงทุน → แท่ง = ใช้เงินลงทุนไปกี่ %
const investOnly = x => x.income <= 0 && x.investment > 0;

function costText(x) {
  const invest = x.investment > 0 ? ` · ลงทุน ${short(x.investment)}` : '';
  if (investOnly(x)) return `จ่าย ${short(x.expense)} (${Math.round(x.expense / x.investment * 100)}% ของเงินลงทุน)${invest}`;
  if (x.income <= 0) return (x.expense > 0 ? 'ยังไม่มีรายรับ' : 'ยังไม่มีรายการ') + invest;
  return `จ่าย ${short(x.expense)} จากรับ ${short(x.income)} (${Math.round(x.expense / x.income * 100)}%)${invest}`;
}

function budgetText(x) {
  if (!(x.project.budget > 0)) return '';
  const pct = budgetPct(x);
  if (pct >= BUDGET_WARN) return ''; // แสดงในกล่องเตือนด้านบนแล้ว ไม่ต้องซ้ำ
  return ` · <span class="${budgetLevel(pct)}">งบใช้ไป ${pct.toFixed(0)}%</span>`;
}

function renderProjects(rows) {
  const sorted = [...rows].sort((a, b) => (b.income + b.expense + b.investment) - (a.income + a.expense + a.investment));
  const active = sorted.filter(x => !isDone(x.project));
  const done = sorted.filter(x => isDone(x.project));
  $('homeProjectList').innerHTML = active.map(projectRow).join('') ||
    '<p class="muted home-projects-empty">ไม่มี Project ที่กำลังทำ</p>';
  $('homeDoneBox').classList.toggle('hidden', !done.length);
  $('homeDoneCount').textContent = String(done.length);
  $('homeDoneList').innerHTML = done.map(projectRow).join('');
  for (const id of ['homeProjectList', 'homeDoneList']) {
    $(id).querySelectorAll('[data-project-id]').forEach(b => b.onclick = () => openProject(b.dataset.projectId));
  }
}

// แถว Project: ชื่อ + กำไร · แถบความคืบหน้า (ถ้ามีขั้นตอนงาน ไม่งั้นแถบค่าใช้จ่าย/รายรับ) · ตัวเลขเงิน
function projectRow(x) {
  const loss = x.profit < 0;
  const s = taskStats.get(x.project.id);
  const pct = percentOf(s);
  let bar;
  if (pct !== null) {
    bar = `<span class="progress-line"><span class="progress-track is-small${pct === 100 ? ' is-complete' : ''}" aria-hidden="true"><i style="width:${pct}%"></i></span>
      <span class="progress-label">${esc(progressText(s))}</span></span>`;
  } else {
    const base = investOnly(x) ? x.investment : x.income;
    const ratio = base > 0 ? x.expense / base : (x.expense > 0 ? 1 : 0);
    const barClass = investOnly(x) ? ' is-invest' : loss ? ' is-loss' : '';
    bar = `<span class="cost-bar${barClass}" aria-hidden="true"><i style="width:${Math.min(100, ratio * 100).toFixed(1)}%"></i></span>`;
  }
  return `<button type="button" class="home-project" data-project-id="${esc(x.project.id)}">
      <span class="home-project-head"><b>${esc(x.project.name || 'Project')}</b>
        <span class="profit ${loss ? 'profit-negative' : 'profit-positive'}">${signedMoney(x.profit)}</span></span>
      ${bar}
      <small>${costText(x)}${budgetText(x)}</small></button>`;
}

// ---------- เงินค้างรับ (การ์ดใต้ยอดรวม) ----------
async function renderReceivables() {
  const { rows, error } = await loadOpenReceivables();
  const card = $('homeRecv');
  if (error || !rows.length) { card.classList.add('hidden'); return; }
  const total = rows.reduce((s, r) => s + Number(r.amount), 0);
  const late = rows.filter(r => dueInfo(r).cls === 'is-late').length;
  const today = rows.filter(r => dueInfo(r).cls === 'is-today').length;
  $('homeRecvTotal').textContent = money(total);
  $('homeRecvNote').innerHTML = [
    `${rows.length} รายการ`,
    today ? `<span class="recv-today">ครบกำหนดวันนี้ ${today}</span>` : '',
    late ? `<span class="recv-due">เลยกำหนด ${late}</span>` : '',
  ].filter(Boolean).join(' · ');
  card.classList.remove('hidden');
  card.onclick = () => openAllReceivables({ onSaved: renderHome });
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
  host.querySelectorAll('[data-project]').forEach(el => el.onclick = () => openHomeSchedule(el.dataset.date));
}

// แตะงาน → ไปหน้าตารางงานที่วันนั้น (ตารางงานรวมทุก Project อยู่แล้ว)
function openHomeSchedule(workDate) {
  goToDate(workDate);
  showPage('schedule');
}

// ---------- 5 รายการล่าสุด ----------
async function renderRecent() {
  const host = $('homeRecent');
  const { data, error } = await sb.from('transactions').select('*').order('created_at', { ascending: false }).limit(5);
  if (error) { host.innerHTML = `<div class="empty">โหลดรายการล่าสุดไม่สำเร็จ: ${esc(errText(error))}</div>`; return; }
  recent = data || [];
  host.innerHTML = recent.length
    ? `<section class="tx-group">${recent.map(txRow).join('')}</section>`
    : emptyState('ยังไม่มีรายการเงิน', 'add', 'บันทึกรายการแรก');
  host.onclick = e => {
    const row = e.target.closest('[data-id]');
    const tx = row && recent.find(t => t.id === row.dataset.id);
    if (tx) openTxForm(tx);
  };
}
