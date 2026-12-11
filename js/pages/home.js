// หน้า "วันนี้" — ต้องจัดการ (เงินค้างรับ งบ ใบเสนอราคา Project ที่ครบแล้ว) · งานวันนี้/พรุ่งนี้ · Project ล่าสุด · กำไรรวม
import { sb } from '../supabase.js';
import { icon } from '../icons.js';
import { store } from '../store.js';
import { personName, myName } from '../people.js';
import { $, esc, money, signedMoney, toISODate, errText, skeletonRows } from '../ui.js';
import { showPage } from '../app.js';
import { goToDate } from './schedule.js';
import { isDone, percentOf, openProject, loadOpenReceivables, dueInfo, projectName, todayISO } from '../progress.js';
import { loadProjectCards, projectCard, bindCards } from './projectlist.js';
import { loadStock, isLow } from '../stock.js';

const BUDGET_WARN = 80;
const BUDGET_OVER = 100;
let token = 0;

export async function renderHome() {
  if (!sb || !store.user) return;
  const my = ++token;
  if (!$('homeProjectList').children.length) $('homeProjectList').innerHTML = skeletonRows(2);
  if (!$('todayFocus').children.length) $('todayFocus').innerHTML = '<p class="muted">กำลังดูว่ามีอะไรต้องจัดการ…</p>';
  const [cards, recv, quotes, activity, stock] = await Promise.all([
    loadProjectCards(),
    store.isAdmin ? loadOpenReceivables() : Promise.resolve({ rows: [] }),
    store.isAdmin ? sb.from('quotations').select('id,doc_no,title,valid_until,status').eq('status', 'sent') : Promise.resolve({ data: [] }),
    loadActivity(),
    store.isAdmin ? loadStock() : Promise.resolve({ list: [] }),
  ]);
  if (my !== token) return;
  $('app').classList.toggle('no-projects', store.projects.length === 0);
  renderFocus(cards.cards, recv.rows || [], quotes.data || [], stock.error ? [] : stock.list.filter(isLow));
  renderRecentProjects(cards.cards, activity);
  renderMoneyCard(cards.cards, cards.error);
  await renderJobs();
}

// ---------- ต้องจัดการ ----------
function renderFocus(cards, recv, quotes, lowStock = []) {
  const box = $('todayFocus');
  if (!store.isAdmin) return;   // member: renderJobs() เขียนสรุปงานแทน
  const today = todayISO();
  const items = [];
  recv.forEach(r => {
    const d = dueInfo(r, today);
    if (d.cls === 'is-late' || d.cls === 'is-today') {
      items.push({ level: d.cls === 'is-late' ? 'red' : 'amber', go: '#/receivables',
        title: `${d.cls === 'is-late' ? 'ทวงเงิน' : 'รับเงินวันนี้'} ${money(r.amount)}`, sub: `${projectName(r.project_id)} · ${r.description} · ${d.text}` });
    }
  });
  cards.forEach(x => {
    const t = x.totals, b = Number(x.project.budget) || 0;
    if (!t || !(b > 0) || isDone(x.project)) return;
    const pct = t.expense / b * 100;
    if (pct >= BUDGET_WARN) {
      items.push({ level: pct >= BUDGET_OVER ? 'red' : 'amber', project: x.project.id,
        title: pct >= BUDGET_OVER ? `ใช้งบเกิน ${Math.round(pct)}%` : `ใช้งบไปแล้ว ${Math.round(pct)}%`,
        sub: `${x.project.name} · ${pct >= BUDGET_OVER ? 'เกิน ' + money(t.expense - b) : 'เหลือ ' + money(b - t.expense)}` });
    }
    if (percentOf(x.stats) === 100) items.push({ level: 'green', project: x.project.id, title: 'ทำครบทุกขั้นแล้ว ปิด Project ได้', sub: x.project.name });
  });
  quotes.forEach(q => {
    if (!q.valid_until) return;
    const days = Math.round((new Date(q.valid_until) - new Date(today)) / 86400000);
    if (days <= 3) items.push({ level: days < 0 ? 'red' : 'amber', go: '#/quote?id=' + q.id,
      title: days < 0 ? 'ใบเสนอราคาเลยกำหนดยืนราคา' : (days ? `ใบเสนอราคาหมดอายุใน ${days} วัน` : 'ใบเสนอราคาหมดอายุวันนี้'), sub: `${q.doc_no || ''} ${q.title || ''}`.trim() + ' · ตามลูกค้า' });
  });
  if (lowStock.length) {
    items.push({ level: 'amber', go: '#/stock?low=1', title: `ของในสต็อกใกล้หมด ${lowStock.length} รายการ`,
      sub: lowStock.slice(0, 3).map(x => x.name).join(', ') + (lowStock.length > 3 ? ' …' : '') + ' · สั่งเพิ่ม' });
  }
  const order = { red: 0, amber: 1, green: 2 };
  items.sort((a, b) => order[a.level] - order[b.level]);
  if (!items.length) {
    box.innerHTML = `<div class="focus-ok">${icon('check')}<span><b>เรียบร้อย ไม่มีอะไรค้าง</b><small>ไม่มีเงินเลยกำหนด งบไม่เกิน ใบเสนอราคายังไม่หมดอายุ ของไม่ขาดสต็อก</small></span></div>`;
    return;
  }
  const shown = items.slice(0, 5);
  box.innerHTML = `<div class="section-head"><h2>ต้องจัดการ</h2><span class="focus-count">${items.length}</span></div>
    <ul class="focus-list">${shown.map(it => `<li><a class="focus-item is-${it.level}" href="${it.go ? esc(it.go) : '#/project?id=' + encodeURIComponent(it.project)}">
      <span class="focus-dot" aria-hidden="true"></span><span class="focus-text"><b>${esc(it.title)}</b><small>${esc(it.sub)}</small></span>${icon('chev')}</a></li>`).join('')}</ul>
    ${items.length > shown.length ? `<p class="muted small-note left">และอีก ${items.length - shown.length} เรื่อง</p>` : ''}`;
}

// ---------- Project ล่าสุด (มีความเคลื่อนไหวล่าสุด 3 อัน) ----------
async function loadActivity() {
  const [tx, tasks] = await Promise.all([
    store.isAdmin ? sb.from('transactions').select('project_id,created_at').order('created_at', { ascending: false }).limit(60) : Promise.resolve({ data: [] }),
    sb.from('project_tasks').select('project_id,done_at').not('done_at', 'is', null).order('done_at', { ascending: false }).limit(60),
  ]);
  const last = new Map();
  const bump = (id, at) => { if (at && (!last.has(id) || last.get(id) < at)) last.set(id, at); };
  (tx.data || []).forEach(t => bump(t.project_id, t.created_at));
  (tasks.data || []).forEach(t => bump(t.project_id, t.done_at));
  return last;
}

function renderRecentProjects(cards, activity) {
  const active = cards.filter(x => !isDone(x.project));
  const key = x => activity.get(x.project.id) || x.project.created_at || '';
  const top = [...active].sort((a, b) => key(b).localeCompare(key(a))).slice(0, 3);
  const host = $('homeProjectList');
  host.innerHTML = top.length ? top.map(projectCard).join('') : '<p class="muted home-projects-empty">ไม่มี Project ที่กำลังทำ</p>';
  bindCards(host);
}

// ---------- กำไรรวม → หน้ารายงาน ----------
function renderMoneyCard(cards, error) {
  const card = $('todayMoney');
  if (!store.isAdmin || !store.projects.length) { card.classList.add('hidden'); return; }
  card.classList.remove('hidden');
  if (error) { card.innerHTML = `<span class="muted">โหลดยอดเงินไม่สำเร็จ: ${esc(errText(error))}</span>`; return; }
  const sum = cards.reduce((s, x) => { if (x.totals) { s.income += x.totals.income; s.expense += x.totals.expense; } return s; }, { income: 0, expense: 0 });
  const profit = sum.income - sum.expense;
  card.innerHTML = `<span class="mc-label">กำไรรวมทุก Project</span>
    <b class="mc-value ${profit >= 0 ? 'profit-positive' : 'profit-negative'}">${signedMoney(profit)}</b>
    <span class="mc-row"><span>รับ ${money(sum.income)}</span><span>จ่าย ${money(sum.expense)}</span></span>
    <span class="mc-link">ดูรายงาน ${icon('chev')}</span>`;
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
  if (ids.length) return ids.map(id => personName(id, emails.get(id))).join(', ');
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
  if (!store.isAdmin) {
    const n = day => jobs.filter(j => j.work_date === day).length;
    const name = myName();
    $('todayFocus').innerHTML = `<div class="focus-ok is-plain">${icon('cal')}<span><b>สวัสดี ${esc(name)} · วันนี้มี ${n(today)} งาน</b><small>พรุ่งนี้ ${n(tomorrow)} งาน · แตะงานเพื่อดูในตารางงาน</small></span></div>`;
  }
}

// แตะงาน → ไปหน้าตารางงานที่วันนั้น (ตารางงานรวมทุก Project อยู่แล้ว)
function openHomeSchedule(workDate) {
  goToDate(workDate);
  showPage('schedule');
}

