// หน้าตารางงาน (ปฏิทินรายเดือน + ฟอร์มเพิ่ม/แก้งาน) — ย้ายจาก index.html เดิม ฟังก์ชันเหมือนเดิม
import { sb } from '../supabase.js';
import { store } from '../store.js';
import { $, esc, toISODate, parseDate, thaiDate, toast, confirmDialog, errText } from '../ui.js';

let teamMembers = [];
let monthCursor = firstOfMonth(new Date());
let selectedDate = toISODate(new Date());
let jobs = [];
let editingId = null;
let ready = false;

const memberPalette = [['#dbeafe', '#1e40af', '#60a5fa'], ['#dcfce7', '#166534', '#4ade80'], ['#fce7f3', '#9d174d', '#f472b6'], ['#fef3c7', '#92400e', '#fbbf24'], ['#ede9fe', '#5b21b6', '#a78bfa'], ['#cffafe', '#155e75', '#22d3ee'], ['#ffedd5', '#9a3412', '#fb923c'], ['#f3e8ff', '#6b21a8', '#c084fc']];

function firstOfMonth(d) { return new Date(d.getFullYear(), d.getMonth(), 1); }
function timeRange(j) {
  return [j.start_time ? j.start_time.slice(0, 5) : '', j.end_time ? j.end_time.slice(0, 5) : ''].filter(Boolean).join(' – ') || 'ไม่ระบุเวลา';
}
function changeMonth(n) {
  monthCursor = new Date(monthCursor.getFullYear(), monthCursor.getMonth() + n, 1);
  loadJobs();
}
async function selectDate(date) {
  selectedDate = date;
  $('workDate').value = date;
  resetForm(false);
  await loadJobs();
}

// ใช้จากหน้าหลัก: เปิดตารางงานไปที่วันที่กำหนด
export async function goToDate(date) {
  monthCursor = firstOfMonth(parseDate(date));
  await selectDate(date);
}

export async function loadTeamMembers() {
  if (!store.currentProject) return;
  const { data, error } = await sb.rpc('get_project_members', { p_project_id: store.currentProject.id });
  if (error) {
    teamMembers = [];
    $('attendeeChoices').innerHTML = '<div class="attendee-empty">โหลดรายชื่อสมาชิกไม่สำเร็จ: ' + esc(errText(error)) + '</div>';
    return;
  }
  teamMembers = data || [];
  renderAttendeeChoices([]);
}

function memberColor(id) {
  const ordered = [...teamMembers].sort((a, b) => String(a.email || '').localeCompare(String(b.email || '')));
  const index = ordered.findIndex(m => m.user_id === id);
  return memberPalette[(index < 0 ? 0 : index) % memberPalette.length];
}

function memberBadges(ids) {
  const members = (ids || []).map(id => teamMembers.find(m => m.user_id === id)).filter(Boolean);
  if (!members.length) return '';
  return '<span class="member-badges">' + members.map(m => {
    const p = memberColor(m.user_id);
    return '<span class="member-badge" style="background:' + p[0] + ';color:' + p[1] + ';border:1px solid ' + p[2] + '">' + esc(m.email) + '</span>';
  }).join('') + '</span>';
}

function renderAttendeeChoices(selectedIds = []) {
  const host = $('attendeeChoices');
  const selected = new Set(selectedIds);
  if (!teamMembers.length) { host.innerHTML = '<div class="attendee-empty">ไม่พบสมาชิกใน Project นี้</div>'; return; }
  host.innerHTML = teamMembers.map(m => {
    const p = memberColor(m.user_id);
    const on = selected.has(m.user_id);
    return '<button type="button" class="attendee-choice ' + (on ? 'selected' : '') + '" style="--member-bg:' + p[0] + ';--member-fg:' + p[1] + ';--member-border:' + p[2] + '" data-member="' + esc(m.user_id) + '" aria-pressed="' + on + '">' + (on ? '✓ ' : '') + esc(m.email) + '</button>';
  }).join('');
  host.querySelectorAll('[data-member]').forEach(b => b.onclick = () => {
    const id = b.dataset.member;
    const ids = selectedAttendeeIds();
    renderAttendeeChoices(ids.includes(id) ? ids.filter(x => x !== id) : [...ids, id]);
  });
}

function selectedAttendeeIds() {
  return Array.from($('attendeeChoices').querySelectorAll('[data-member].selected')).map(b => b.dataset.member);
}

function attendeeLabel(j) {
  const ids = j.attendee_ids || [];
  if (ids.length) return ids.map(id => teamMembers.find(m => m.user_id === id)?.email || 'สมาชิกทีม').join(', ');
  return j.attendees || 'ยังไม่ระบุผู้เข้าหน้างาน';
}

async function loadJobs() {
  if (!store.currentProject) return;
  const start = toISODate(monthCursor);
  const end = toISODate(new Date(monthCursor.getFullYear(), monthCursor.getMonth() + 1, 0));
  const { data, error } = await sb.from('work_schedules').select('*')
    .eq('project_id', store.currentProject.id).gte('work_date', start).lte('work_date', end)
    .order('start_time', { ascending: true });
  if (error) { $('dayJobs').innerHTML = '<div class="empty">โหลดตารางงานไม่สำเร็จ: ' + esc(errText(error)) + '</div>'; return; }
  jobs = data || [];
  renderCalendar();
  renderDayJobs();
}

function dayCell(dateObj, other, today) {
  const iso = toISODate(dateObj);
  const items = jobs.filter(j => j.work_date === iso);
  const cls = ['day', other ? 'other' : '', iso === today ? 'today' : '', iso === selectedDate ? 'selected' : ''].filter(Boolean).join(' ');
  const events = items.slice(0, 2).map(j => {
    const people = (j.attendee_ids || []).map(id => teamMembers.find(m => m.user_id === id)).filter(Boolean);
    const badges = people.length ? '<span class="day-members">' + people.map(m => {
      const p = memberColor(m.user_id);
      const label = (m.email || 'สมาชิก').split('@')[0];
      return '<span class="day-member" title="' + esc(m.email) + '" style="background:' + p[0] + ';color:' + p[1] + '">' + esc(label) + '</span>';
    }).join('') + '</span>' : '';
    const text = esc(j.work_type || 'งานทั่วไป') + ' · ' + esc(j.job_title);
    return '<span class="day-events" title="' + text + '">' + text + '</span>' + badges;
  }).join('');
  const more = items.length > 2 ? '<span class="day-more">+' + (items.length - 2) + ' งาน</span>' : '';
  return '<button type="button" class="' + cls + '" data-date="' + iso + '"><span class="day-num">' + dateObj.getDate() + '</span>' + events + more + '</button>';
}

function renderCalendar() {
  const y = monthCursor.getFullYear(), m = monthCursor.getMonth();
  $('monthTitle').textContent = monthCursor.toLocaleDateString('th-TH', { month: 'long', year: 'numeric' });
  const offset = new Date(y, m, 1).getDay();
  const today = toISODate(new Date());
  let out = ['อา.', 'จ.', 'อ.', 'พ.', 'พฤ.', 'ศ.', 'ส.'].map(x => '<div class="weekday">' + x + '</div>').join('');
  for (let i = 0; i < 42; i++) {
    const d = new Date(y, m, i - offset + 1); // Date จัดการเดือนก่อน/ถัดไปให้เอง
    out += dayCell(d, d.getMonth() !== m, today);
  }
  $('calendar').innerHTML = out;
  $('calendar').querySelectorAll('[data-date]').forEach(b => b.onclick = () => {
    const d = b.dataset.date;
    if (parseDate(d).getMonth() !== m) monthCursor = firstOfMonth(parseDate(d));
    selectDate(d);
  });
}

function canEdit(j) {
  return j.created_by === store.user.id || store.currentProjectRole === 'admin';
}

function renderDayJobs() {
  const list = jobs.filter(j => j.work_date === selectedDate);
  $('selectedTitle').textContent = thaiDate(selectedDate);
  $('dayCount').textContent = list.length + ' งาน';
  if (!list.length) {
    $('dayJobs').innerHTML = '<div class="empty">วันนี้ยังไม่มีงาน<br><span class="muted">กดปุ่ม + เพื่อเพิ่มงาน</span></div>';
    return;
  }
  $('dayJobs').innerHTML = list.map(j =>
    '<article class="job"><div class="job-head"><div><div class="job-title">' + esc(j.job_title) + '</div><div class="job-meta">' +
    (j.work_site ? '📍 ' + esc(j.work_site) + '<br>' : '') + '🕒 ' + esc(timeRange(j)) + '<br>👷 ' +
    (j.attendee_ids?.length ? memberBadges(j.attendee_ids) : esc(attendeeLabel(j))) +
    (j.note ? '<br>📝 ' + esc(j.note) : '') + '</div></div><div class="job-actions">' +
    (canEdit(j) ? '<button type="button" class="secondary" data-edit="' + j.id + '">แก้ไข</button><button type="button" class="danger" data-delete="' + j.id + '">ลบ</button>' : '') +
    '</div></div></article>'
  ).join('');
  $('dayJobs').querySelectorAll('[data-edit]').forEach(b => b.onclick = () => editJob(b.dataset.edit));
  $('dayJobs').querySelectorAll('[data-delete]').forEach(b => b.onclick = () => deleteJob(b.dataset.delete));
}

function resetForm(clearMessage = true) {
  editingId = null;
  $('jobForm').reset();
  renderAttendeeChoices([]);
  $('workDate').value = selectedDate;
  $('formTitle').textContent = 'เพิ่มงาน';
  $('saveJob').textContent = 'บันทึกงาน';
  $('cancelEdit').style.display = 'none';
  if (clearMessage) $('formMsg').textContent = '';
}

function editJob(id) {
  const j = jobs.find(x => x.id === id);
  if (!j) return;
  editingId = id;
  selectedDate = j.work_date;
  $('workDate').value = j.work_date;
  $('workType').value = j.work_type || 'งานทั่วไป';
  $('jobTitle').value = j.job_title || '';
  $('workSite').value = j.work_site || '';
  renderAttendeeChoices(j.attendee_ids || []);
  $('startTime').value = j.start_time || '';
  $('endTime').value = j.end_time || '';
  $('jobNote').value = j.note || '';
  $('formTitle').textContent = 'แก้ไขงาน';
  $('saveJob').textContent = 'บันทึกการแก้ไข';
  $('cancelEdit').style.display = 'inline-block';
  renderCalendar();
  renderDayJobs();
  $('formTitle').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

async function saveJob(e) {
  e.preventDefault();
  $('formMsg').textContent = '';
  if (!store.currentProject) return;
  const work_date = $('workDate').value, job_title = $('jobTitle').value.trim();
  const start_time = $('startTime').value || null, end_time = $('endTime').value || null;
  if (!work_date || !job_title) { $('formMsg').textContent = 'กรุณากรอกวันที่และชื่องาน'; return; }
  if (start_time && end_time && end_time < start_time) { $('formMsg').textContent = 'เวลาสิ้นสุดต้องไม่น้อยกว่าเวลาเริ่ม'; return; }
  const payload = {
    project_id: store.currentProject.id, work_date, job_title, work_type: $('workType').value,
    work_site: $('workSite').value.trim() || null, start_time, end_time,
    attendee_ids: selectedAttendeeIds(), attendees: null, note: $('jobNote').value.trim() || null,
  };
  $('saveJob').disabled = true;
  const result = editingId
    ? await sb.from('work_schedules').update(payload).eq('id', editingId).select().single()
    : await sb.from('work_schedules').insert({ ...payload, created_by: store.user.id }).select().single();
  $('saveJob').disabled = false;
  if (result.error) { $('formMsg').textContent = 'บันทึกไม่สำเร็จ: ' + errText(result.error); return; }
  toast(editingId ? 'บันทึกการแก้ไขแล้ว' : 'เพิ่มงานแล้ว', 'success');
  selectedDate = work_date;
  monthCursor = firstOfMonth(parseDate(work_date));
  resetForm();
  await loadJobs();
}

async function deleteJob(id) {
  const j = jobs.find(x => x.id === id);
  if (!j) return;
  const ok = await confirmDialog({ title: 'ลบงาน', message: 'ยืนยันลบงาน "' + j.job_title + '" ใช่หรือไม่?', okText: 'ลบงาน', danger: true });
  if (!ok) return;
  const { error } = await sb.from('work_schedules').delete().eq('id', id);
  if (error) { toast('ลบไม่สำเร็จ: ' + errText(error), 'error'); return; }
  toast('ลบงานแล้ว', 'success');
  await loadJobs();
}

export function isScheduleReady() { return ready; }

// ปุ่ม + บนหน้าตารางงาน: เลื่อนไปฟอร์มเพิ่มงาน
export function focusJobForm() {
  resetForm();
  $('formTitle').scrollIntoView({ behavior: 'smooth', block: 'start' });
  $('jobTitle').focus({ preventScroll: true });
}

export async function initSchedule() {
  if (ready) return;
  ready = true;
  $('prevMonth').onclick = () => changeMonth(-1);
  $('nextMonth').onclick = () => changeMonth(1);
  $('todayBtn').onclick = () => goToDate(toISODate(new Date()));
  $('jobForm').onsubmit = saveJob;
  $('cancelEdit').onclick = () => resetForm();
  await loadScheduleProject();
}

export async function loadScheduleProject() {
  if (!store.currentProject) {
    // ระบบใหม่ที่ยังไม่มี Project: ให้ผู้ใช้คนแรกสร้างได้ (ฝั่ง DB อนุญาตเมื่อยังไม่มี admin เลย)
    $('calendar').innerHTML = '<div class="empty">ยังไม่มี Project ที่คุณเป็นสมาชิก<br>' +
      '<button type="button" class="small" data-action="createProject">สร้าง Project แรก</button></div>';
    $('dayJobs').innerHTML = '';
    $('attendeeChoices').innerHTML = '';
    return;
  }
  teamMembers = [];
  await loadTeamMembers();
  await loadJobs();
}
