// หน้าตารางงาน — รวมทุก Project ที่เป็นสมาชิก (UPGRADE_SPEC 4.5)
// มุมมองสัปดาห์ / เดือน · งานของวันที่เลือก · งานของฉัน 7 วัน
import { sb } from '../supabase.js';
import { icon } from '../icons.js';
import { store } from '../store.js';
import { personName } from '../people.js';
import { $, esc, toISODate, parseDate, thaiDate, toast, errText, emptyState } from '../ui.js';
import { openJobForm, openJobDetail } from './jobform.js';

const PALETTE = ['#0A6E7F', '#C2410C', '#7C3AED', '#15803D', '#B45309', '#BE185D', '#1D4ED8', '#4D7C0F'];
const WEEKDAYS = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'];

let view = 'week';
let selected = toISODate(new Date());
let filterProject = 'all';
let jobs = [];
let ready = false;
let loadToken = 0;
const membersCache = new Map(); // project_id → [{ user_id, email }]

// ---------- helpers ----------
export function projectColor(id) {
  const i = store.projects.findIndex(p => p.id === id);
  return PALETTE[(i < 0 ? 0 : i) % PALETTE.length];
}
export const projectName = id => store.projects.find(p => p.id === id)?.name || 'Project';
// ลบ/ย้าย Project: คนสร้างงานหรือ Admin · แก้ไข: บวกคนที่ไปงานนั้นด้วย (migration 20261220100000)
export const canDeleteJob = j => j.created_by === store.user?.id || store.projectRoles.get(j.project_id) === 'admin';
export const canEditJob = j => canDeleteJob(j) || (j.attendee_ids || []).includes(store.user?.id);
export function timeText(j) {
  if (!j.start_time) return 'ทั้งวัน';
  return j.start_time.slice(0, 5) + (j.end_time ? '–' + j.end_time.slice(0, 5) : '');
}

// รายชื่อสมาชิกของ project (cache ไว้)
export async function membersOf(projectId) {
  if (membersCache.has(projectId)) return membersCache.get(projectId);
  const { data, error } = await sb.rpc('get_project_members', { p_project_id: projectId });
  if (error) { toast('โหลดรายชื่อสมาชิกไม่สำเร็จ: ' + errText(error), 'error'); return []; }
  const list = (data || []).sort((a, b) => personName(a.user_id, a.email).localeCompare(personName(b.user_id, b.email), 'th'));
  membersCache.set(projectId, list);
  return list;
}

// ชื่อคนไป: จาก attendee_ids หรือข้อความเดิมใน attendees (งานเก่า)
export function attendeeNames(j) {
  const ids = j.attendee_ids || [];
  if (!ids.length) return j.attendees || '';
  const members = membersCache.get(j.project_id) || [];
  return ids.map(id => personName(id, members.find(m => m.user_id === id)?.email)).join(', ');
}

const addDays = (iso, n) => { const d = parseDate(iso); d.setDate(d.getDate() + n); return toISODate(d); };
const weekStart = iso => addDays(iso, -parseDate(iso).getDay());

function range() {
  if (view === 'week') { const s = weekStart(selected); return [s, addDays(s, 6)]; }
  const d = parseDate(selected);
  const first = toISODate(new Date(d.getFullYear(), d.getMonth(), 1));
  const s = weekStart(first);
  return [s, addDays(s, 41)];
}

// ---------- โหลดข้อมูล ----------
function scheduleQuery(from, to) {
  let q = sb.from('work_schedules').select('*').gte('work_date', from).lte('work_date', to);
  if (filterProject !== 'all') q = q.eq('project_id', filterProject);
  return q.order('work_date', { ascending: true }).order('start_time', { ascending: true, nullsFirst: true });
}

async function loadMembersFor(list) {
  const ids = [...new Set(list.filter(j => j.attendee_ids?.length).map(j => j.project_id))];
  await Promise.all(ids.map(membersOf));
}

export async function reloadSchedule() {
  if (!store.projects.length) { renderNoProjects(); return; }
  const token = ++loadToken;
  const [from, to] = range();
  const { data, error } = await scheduleQuery(from, to);
  if (token !== loadToken) return;
  if (error) { $('dayJobs').innerHTML = `<div class="empty">โหลดตารางงานไม่สำเร็จ: ${esc(errText(error))}</div>`; return; }
  jobs = data || [];
  await loadMembersFor(jobs);
  if (token !== loadToken) return;
  renderCalendar();
  renderDay();
  renderMyJobs();
}

// ---------- ปฏิทิน ----------
function dots(list) {
  const colors = [...new Set(list.map(j => projectColor(j.project_id)))].slice(0, 3);
  return colors.map(c => `<i class="dot" style="background:${c}"></i>`).join('');
}

function dayCell(iso, { other = false } = {}) {
  const list = jobs.filter(j => j.work_date === iso);
  const d = parseDate(iso);
  const cls = ['day', other && 'other', iso === toISODate(new Date()) && 'today', iso === selected && 'selected'].filter(Boolean).join(' ');
  const label = `${thaiDate(iso)} ${list.length ? list.length + ' งาน' : 'ไม่มีงาน'}`;
  // ชื่อสำหรับโปรแกรมอ่านหน้าจออยู่ใน sr-only ส่วนตัวเลขที่เห็นซ่อนจากโปรแกรมอ่าน
  return `<button type="button" class="${cls}" data-date="${iso}" aria-pressed="${iso === selected}">
    <span class="sr-only">${esc(label)}</span>
    ${view === 'week' ? `<span class="day-wd" aria-hidden="true">${WEEKDAYS[d.getDay()]}</span>` : ''}
    <span class="day-num" aria-hidden="true">${d.getDate()}</span>
    <span class="day-dots" aria-hidden="true">${dots(list)}</span>
    ${list.length && view === 'month' ? `<span class="day-count" aria-hidden="true">${list.length}</span>` : ''}
  </button>`;
}

function renderCalendar() {
  const [from] = range();
  const cal = $('calendar');
  cal.className = 'calendar is-' + view;
  if (view === 'week') {
    const end = addDays(from, 6);
    const a = parseDate(from), b = parseDate(end);
    $('calTitle').textContent = `${a.getDate()} ${a.toLocaleDateString('th-TH', { month: 'short' })} – ${b.toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: 'numeric' })}`;
    cal.innerHTML = Array.from({ length: 7 }, (_, i) => dayCell(addDays(from, i))).join('');
  } else {
    const month = parseDate(selected).getMonth();
    $('calTitle').textContent = parseDate(selected).toLocaleDateString('th-TH', { month: 'long', year: 'numeric' });
    cal.innerHTML = WEEKDAYS.map(w => `<span class="weekday">${w}</span>`).join('') +
      Array.from({ length: 42 }, (_, i) => { const iso = addDays(from, i); return dayCell(iso, { other: parseDate(iso).getMonth() !== month }); }).join('');
  }
}

// ---------- การ์ดงาน ----------
export function jobCard(j, { showDate = false } = {}) {
  const who = attendeeNames(j);
  const date = showDate ? `${parseDate(j.work_date).toLocaleDateString('th-TH', { weekday: 'short', day: 'numeric', month: 'short' })} · ` : '';
  return `<button type="button" class="job-card" data-job="${esc(j.id)}" style="--pc:${projectColor(j.project_id)}">
    <span class="job-time">${esc(date + timeText(j))}</span>
    <span class="job-name">${esc(j.job_title)}</span>
    <span class="job-sub">${esc(projectName(j.project_id))}${j.task_id && j.work_type ? ' · ' + esc(j.work_type) : ''}</span>
    ${j.work_site ? `<span class="job-sub">${icon('pin')} ${esc(j.work_site)}</span>` : ''}
    ${who ? `<span class="job-sub">${icon('user')} ${esc(who)}</span>` : ''}
  </button>`;
}

function bindCards(host, list) {
  host.onclick = e => {
    const el = e.target.closest('[data-job]');
    const j = el && list.find(x => x.id === el.dataset.job);
    if (j) openJobDetail(j);
  };
}

const thaiDayMonth = iso => parseDate(iso).toLocaleDateString('th-TH', { day: 'numeric', month: 'short' });

function renderDay() {
  const list = jobs.filter(j => j.work_date === selected);
  $('selectedTitle').textContent = thaiDate(selected);
  $('dayCount').textContent = list.length + ' งาน';
  $('dayJobs').innerHTML = list.length ? list.map(j => jobCard(j)).join('')
    : (selected === toISODate(new Date())
      ? emptyState('ไม่มีงานวันนี้')
      : emptyState('ไม่มีงานในวันที่เลือก'));
  // ปุ่มใหญ่ใต้รายการ (แบบเดียวกับ "สร้าง Project") — เพิ่มงานในวันที่เลือก
  const add = $('schedAdd');
  add.hidden = false;
  add.textContent = selected === toISODate(new Date()) ? 'เพิ่มตารางงานวันนี้' : 'เพิ่มตารางงาน ' + thaiDayMonth(selected);
  bindCards($('dayJobs'), list);
  drawMyJobs();
}

async function renderMyJobs() {
  const host = $('myJobs');
  const today = toISODate(new Date());
  const { data, error } = await sb.from('work_schedules').select('*')
    .gte('work_date', today).lte('work_date', addDays(today, 6))
    .contains('attendee_ids', [store.user.id])
    .order('work_date', { ascending: true }).order('start_time', { ascending: true, nullsFirst: true });
  if (error) { host.innerHTML = `<div class="empty">โหลดงานของฉันไม่สำเร็จ: ${esc(errText(error))}</div>`; return; }
  myList = data || [];
  myLoaded = true;
  await loadMembersFor(myList);
  drawMyJobs();
}

// ไม่แสดงงานของวันที่เลือก (อยู่ในรายการด้านบนแล้ว)
let myList = [], myLoaded = false;
function drawMyJobs() {
  const host = $('myJobs');
  if (!host || !myLoaded) return;
  const list = myList.filter(j => j.work_date !== selected);
  host.innerHTML = list.length ? list.map(j => jobCard(j, { showDate: true })).join('')
    : emptyState(myList.length ? 'งานของคุณอยู่ในวันที่เลือกด้านบนแล้ว' : 'ไม่มีงานที่คุณต้องไปใน 7 วันนี้');
  bindCards(host, list);
}

function renderNoProjects() {
  // ระบบใหม่ที่ยังไม่มี Project: ให้ผู้ใช้คนแรกสร้างได้ (ฝั่ง DB อนุญาตเมื่อยังไม่มี admin เลย)
  $('calendar').innerHTML = '<div class="empty">ยังไม่มี Project ที่คุณเป็นสมาชิก<br>' +
    '<button type="button" class="small" data-action="createProject">สร้าง Project แรก</button></div>';
  $('dayJobs').innerHTML = '';
  $('myJobs').innerHTML = '';
  $('schedAdd').hidden = true;
}

// ---------- ตัวกรอง / ตัวเลือก ----------
function fillProjectFilter() {
  if (filterProject !== 'all' && !store.projects.some(p => p.id === filterProject)) filterProject = 'all';
  $('sProject').innerHTML = '<option value="all">ทุก Project</option>' +
    store.projects.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
  $('sProject').value = filterProject;
}

function setView(v) {
  view = v;
  document.querySelectorAll('[data-view]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.view === v)));
  reloadSchedule();
}

function shift(dir) {
  if (view === 'week') selected = addDays(selected, 7 * dir);
  else { const d = parseDate(selected); selected = toISODate(new Date(d.getFullYear(), d.getMonth() + dir, 1)); }
  reloadSchedule();
}

// ---------- จุดเข้าใช้จากที่อื่น ----------
export function selectedDate() { return selected; }

// เปิดที่วันที่กำหนด (ใช้จากหน้าหลัก)
export function goToDate(date) {
  selected = date;
  if (ready) reloadSchedule();
}

// เคลียร์ cache สมาชิก (เมื่อรายชื่อ Project หรือสมาชิกเปลี่ยน)
export function resetScheduleCache() { membersCache.clear(); }

// ปุ่ม + บนหน้าตารางงาน
export function openNewJob() {
  if (!store.projects.length) return toast('ยังไม่มี Project ให้เพิ่มงาน', 'error');
  openJobForm(null, { date: selected, projectId: filterProject !== 'all' ? filterProject : undefined });
}

// เรียกทุกครั้งที่เปิดหน้าตารางงาน
export async function initSchedule() {
  if (!ready) {
    ready = true;
    $('calPrev').onclick = () => shift(-1);
    $('calNext').onclick = () => shift(1);
    $('schedAdd').onclick = openNewJob;
    $('calToday').onclick = () => { selected = toISODate(new Date()); reloadSchedule(); };
    $('sProject').onchange = e => { filterProject = e.target.value; reloadSchedule(); };
    document.querySelectorAll('[data-view]').forEach(b => b.onclick = () => setView(b.dataset.view));
    $('calendar').onclick = e => {
      const day = e.target.closest('[data-date]');
      if (!day) return;
      const before = range().join();
      selected = day.dataset.date;
      if (range().join() !== before) reloadSchedule(); // เดือนเปลี่ยน → โหลดใหม่
      else { renderCalendar(); renderDay(); }
    };
  }
  fillProjectFilter();
  await reloadSchedule();
}
