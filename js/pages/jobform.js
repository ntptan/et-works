// ฟอร์มเพิ่ม/แก้/คัดลอกงาน และรายละเอียดงาน (bottom sheet) — UPGRADE_SPEC 4.5
import { sb } from '../supabase.js';
import { icon } from '../icons.js';
import { store, remember, recall } from '../store.js';
import { esc, toISODate, parseDate, thaiDate, toast, openSheet, closeSheet, confirmDialog, errText } from '../ui.js';
import { projectOptions as projectOpts, openProject } from '../progress.js';
import { reloadSchedule, membersOf, attendeeNames, projectName, canEditJob, shortName, timeText } from './schedule.js';
import { renderHome } from './home.js';

const WORK_TYPES = ['ประชุม (Meeting)', 'งานก่อสร้าง', 'นัดคุยกับลูกค้า', 'สำรวจหน้างาน', 'ติดตั้งระบบ',
  'PM / ซ่อมบำรุง', 'ส่งมอบงาน', 'งานเอกสาร', 'งานทั่วไป'];
const OTHER = 'อื่น ๆ';

const hhmm = t => (t ? String(t).slice(0, 5) : '');
const toMin = t => { const [h, m] = hhmm(t).split(':').map(Number); return h * 60 + m; };

// เวลาซ้อนกันไหม (งานที่ไม่ระบุเวลา = ทั้งวัน → ซ้อนทุกงาน)
function timesOverlap(a, b) {
  if (!a.start_time || !b.start_time) return true;
  const aEnd = a.end_time ? toMin(a.end_time) : toMin(a.start_time) + 1;
  const bEnd = b.end_time ? toMin(b.end_time) : toMin(b.start_time) + 1;
  return toMin(a.start_time) < bEnd && toMin(b.start_time) < aEnd;
}

function formHtml(job, defaults) {
  const projectOptions = projectOpts(store.projects, defaults.project);
  return `
  <form class="tx-form job-form" novalidate${job ? ' data-edit' : ''}>
    <label class="sheet-field"><span>Project</span><select name="project">${projectOptions}</select></label>
    <div class="sheet-field"><span>ประเภทงาน</span><div class="chips" data-types></div>
      <input name="customType" class="hidden" placeholder="พิมพ์ประเภทงาน" aria-label="ประเภทงานอื่น"></div>
    <label class="sheet-field"><span>ชื่องาน *</span><input name="title" autocomplete="off" placeholder="เช่น ติดตั้งแผงโซลาร์ หลังคาโรงงาน" value="${esc(defaults.title)}"></label>
    <label class="sheet-field"><span>วันที่ *</span><input name="date" type="date" value="${esc(defaults.date)}"></label>
    <div class="field-pair">
      <label class="sheet-field"><span>เริ่ม</span><input name="start" type="time" value="${esc(hhmm(defaults.start))}"></label>
      <label class="sheet-field"><span>ถึง</span><input name="end" type="time" value="${esc(hhmm(defaults.end))}"></label>
    </div>
    <label class="sheet-field"><span>สถานที่</span><input name="site" autocomplete="off" placeholder="ชื่อสถานที่ หรือที่อยู่" value="${esc(defaults.site)}"></label>
    <div class="sheet-field"><span>คนไป</span><div class="chips" data-people><span class="muted">กำลังโหลด...</span></div></div>
    <label class="sheet-field"><span>หมายเหตุ</span><textarea name="note" rows="2" placeholder="ไม่บังคับ">${esc(defaults.note)}</textarea></label>
    <div class="sheet-warn hidden" role="status"></div>
    <div class="sheet-error error" role="alert"></div>
    <div class="sheet-actions">
      <button type="button" class="secondary" data-cancel>ยกเลิก</button>
      <button type="submit">บันทึก</button>
    </div>
  </form>`;
}

// เปิดฟอร์ม: job = แก้งานเดิม, copyFrom = คัดลอกงานไปวันอื่น, ไม่มีทั้งคู่ = เพิ่มใหม่
export async function openJobForm(job = null, { date, projectId, copyFrom } = {}) {
  if (!store.projects.length) return toast('ยังไม่มี Project ให้เพิ่มงาน', 'error');
  const src = job || copyFrom;
  const pick = id => store.projects.find(p => p.id === id)?.id;
  const defaults = {
    project: src?.project_id || pick(projectId) || pick(recall('job_project')) || store.projects[0].id,
    title: src?.job_title || '',
    date: job?.work_date || date || (copyFrom ? nextDay(copyFrom.work_date) : toISODate(new Date())),
    start: src?.start_time, end: src?.end_time,
    site: src?.work_site || '', note: src?.note || '',
  };
  const state = {
    type: src ? (src.work_type || '') : (recall('job_type') || ''),
    people: new Set(src?.attendee_ids || []),
    warned: false,
  };
  if (state.type && !WORK_TYPES.includes(state.type) && state.type !== OTHER) state.custom = state.type;

  const title = job ? 'แก้ไขงาน' : copyFrom ? 'คัดลอกงาน' : 'เพิ่มงาน';
  const sheet = openSheet(formHtml(job, defaults), { title });
  const form = sheet.querySelector('form');
  const f = form.elements;
  const errBox = form.querySelector('.sheet-error');
  const warnBox = form.querySelector('.sheet-warn');
  const submit = form.querySelector('[type=submit]');

  function resetWarn() {
    state.warned = false;
    warnBox.classList.add('hidden');
    submit.textContent = 'บันทึก';
  }

  function renderTypes() {
    const types = [...WORK_TYPES];
    if (state.custom) types.push(state.custom);
    const current = state.custom && state.type === state.custom ? state.custom : state.type;
    form.querySelector('[data-types]').innerHTML = [...types, OTHER].map(t =>
      `<button type="button" class="chip" data-type="${esc(t)}" aria-pressed="${t === current}">${esc(t)}</button>`).join('');
    f.customType.classList.toggle('hidden', state.type !== OTHER);
  }

  async function renderPeople() {
    const box = form.querySelector('[data-people]');
    const projectId = f.project.value;
    const members = await membersOf(projectId);
    if (f.project.value !== projectId) return; // เปลี่ยน project ระหว่างโหลด
    // คนที่ไม่ได้อยู่ใน project นี้แล้ว ตัดออก
    state.people = new Set([...state.people].filter(id => members.some(m => m.user_id === id)));
    box.innerHTML = members.length ? members.map(m =>
      `<button type="button" class="chip" data-person="${esc(m.user_id)}" aria-pressed="${state.people.has(m.user_id)}">${esc(shortName(m.email))}${m.user_id === store.user.id ? ' (ฉัน)' : ''}</button>`).join('')
      : '<span class="muted">ยังไม่มีสมาชิกใน Project นี้</span>';
    if (job?.attendees && !job.attendee_ids?.length) box.insertAdjacentHTML('beforeend', `<span class="muted">เดิม: ${esc(job.attendees)}</span>`);
  }

  form.querySelector('[data-types]').onclick = e => {
    const chip = e.target.closest('[data-type]');
    if (!chip) return;
    state.type = state.type === chip.dataset.type ? '' : chip.dataset.type;
    renderTypes();
    if (state.type === OTHER) f.customType.focus();
  };
  form.querySelector('[data-people]').onclick = e => {
    const chip = e.target.closest('[data-person]');
    if (!chip) return;
    const id = chip.dataset.person;
    state.people.has(id) ? state.people.delete(id) : state.people.add(id);
    chip.setAttribute('aria-pressed', String(state.people.has(id)));
    resetWarn();
  };
  f.project.onchange = () => { resetWarn(); renderPeople(); };
  [f.date, f.start, f.end].forEach(el => el.addEventListener('change', resetWarn));
  form.querySelector('[data-cancel]').onclick = () => closeSheet();

  form.onsubmit = async e => {
    e.preventDefault();
    errBox.textContent = '';
    const payload = readForm(f, state);
    const msg = validate(payload);
    if (msg) { errBox.textContent = msg; return; }
    submit.disabled = true;
    try {
      // คนเดียวกันมีงานเวลาซ้อน → เตือนครั้งแรก กดบันทึกอีกครั้งเพื่อยืนยัน
      if (!state.warned) {
        const clash = await findClashes(payload, job?.id);
        if (clash) { warnBox.innerHTML = clash; warnBox.classList.remove('hidden'); warnBox.scrollIntoView({ block: 'center', behavior: 'smooth' }); state.warned = true; submit.textContent = 'บันทึกต่อ'; return; }
      }
      const { error } = job
        ? await sb.from('work_schedules').update(payload).eq('id', job.id)
        : await sb.from('work_schedules').insert({ ...payload, created_by: store.user.id });
      if (error) { errBox.textContent = 'บันทึกไม่สำเร็จ: ' + errText(error); return; }
      remember('job_project', payload.project_id);
      if (payload.work_type) remember('job_type', payload.work_type);
      toast(job ? 'บันทึกการแก้ไขแล้ว' : copyFrom ? 'คัดลอกงานแล้ว' : 'เพิ่มงานแล้ว', 'success');
      closeSheet();
      afterChange();
    } finally {
      submit.disabled = false;
    }
  };

  renderTypes();
  await renderPeople();
  if (!job && !copyFrom) f.title.focus();
}

function nextDay(iso) { const d = parseDate(iso); d.setDate(d.getDate() + 1); return toISODate(d); }

function readForm(f, state) {
  const type = state.type === OTHER ? f.customType.value.trim() : state.type;
  return {
    project_id: f.project.value,
    work_type: type || null,
    job_title: f.title.value.trim(),
    work_date: f.date.value,
    start_time: f.start.value || null,
    end_time: f.end.value || null,
    work_site: f.site.value.trim() || null,
    attendee_ids: [...state.people],
    note: f.note.value.trim() || null,
    // ไม่แตะคอลัมน์ attendees (ข้อความเดิม) เพื่อเก็บข้อมูลเก่าไว้
  };
}

function validate(p) {
  if (!p.job_title) return 'กรุณากรอกชื่องาน';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(p.work_date)) return 'กรุณาเลือกวันที่';
  if (p.end_time && !p.start_time) return 'กรุณาใส่เวลาเริ่มด้วย';
  if (p.start_time && p.end_time && p.end_time < p.start_time) return 'เวลาเลิกต้องไม่ก่อนเวลาเริ่ม';
  return '';
}

// หางานวันเดียวกันที่มีคนเดียวกันและเวลาซ้อนกัน คืน HTML ข้อความเตือน หรือ '' ถ้าไม่ชน
async function findClashes(p, selfId) {
  if (!p.attendee_ids.length) return '';
  const { data, error } = await sb.from('work_schedules').select('*')
    .eq('work_date', p.work_date).overlaps('attendee_ids', p.attendee_ids);
  if (error) return ''; // เช็กไม่ได้ก็ไม่ขวางการบันทึก
  const clashes = (data || []).filter(j => j.id !== selfId && timesOverlap(j, p));
  if (!clashes.length) return '';
  const members = await membersOf(p.project_id);
  const nameOf = id => shortName(members.find(m => m.user_id === id)?.email);
  const items = clashes.slice(0, 3).map(j => {
    const who = (j.attendee_ids || []).filter(id => p.attendee_ids.includes(id)).map(nameOf).join(', ');
    return `<li><b>${esc(who)}</b> มีงาน "${esc(j.job_title)}" ${esc(timeText(j))}</li>`;
  }).join('');
  return `<p>${icon('alert')} มีคนติดงานอื่นในเวลานี้</p><ul>${items}</ul><p>กด "บันทึกต่อ" ถ้าต้องการบันทึกอยู่ดี</p>`;
}

function afterChange() {
  if (store.currentPage === 'schedule') reloadSchedule();
  if (store.currentPage === 'home') renderHome();
}

// ---------- รายละเอียดงาน ----------
export function openJobDetail(j) {
  const who = attendeeNames(j);
  const map = j.work_site ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(j.work_site)}` : '';
  const row = (label, value) => value ? `<div class="detail-row"><dt>${label}</dt><dd>${value}</dd></div>` : '';
  const editable = canEditJob(j);
  const sheet = openSheet(`
    <dl class="job-detail">
      ${row('วันที่', esc(thaiDate(j.work_date)))}
      ${row('เวลา', esc(timeText(j)))}
      ${row('Project', esc(projectName(j.project_id)))}
      ${row('ประเภท', esc(j.work_type || ''))}
      ${row('สถานที่', map ? `${esc(j.work_site)}<br><a href="${map}" target="_blank" rel="noopener">เปิดแผนที่ ↗</a>` : '')}
      ${row('คนไป', esc(who))}
      ${row('หมายเหตุ', esc(j.note || '').replace(/\n/g, '<br>'))}
    </dl>
    <button type="button" class="secondary block" data-project>ดูความคืบหน้า Project</button>
    <div class="sheet-actions">
      <button type="button" class="secondary" data-copy>คัดลอกไปวันอื่น</button>
      ${editable ? '<button type="button" data-edit>แก้ไข</button>' : ''}
    </div>
    ${editable ? '<button type="button" class="ghost-danger block" data-delete>ลบงานนี้</button>' : '<p class="muted small-note">แก้ไข/ลบได้เฉพาะคนสร้างงานหรือ Admin ของ Project</p>'}
  `, { title: j.job_title || 'งาน' });
  sheet.querySelector('[data-copy]').onclick = () => openJobForm(null, { copyFrom: j });
  // ปิด sheet (history.back) ก่อน แล้วค่อยเปลี่ยนหน้า กันประวัติของปุ่มย้อนกลับสลับกัน
  sheet.querySelector('[data-project]').onclick = () => { closeSheet(); setTimeout(() => openProject(j.project_id), 150); };
  sheet.querySelector('[data-edit]')?.addEventListener('click', () => openJobForm(j));
  sheet.querySelector('[data-delete]')?.addEventListener('click', () => deleteJob(j));
}

async function deleteJob(j) {
  const ok = await confirmDialog({
    title: 'ลบงาน',
    message: `ลบงาน "${j.job_title}" วันที่ ${thaiDate(j.work_date)} ใช่หรือไม่?\nเมื่อลบแล้วจะกู้คืนไม่ได้`,
    okText: 'ลบงาน', danger: true,
  });
  if (!ok) return;
  const { error } = await sb.from('work_schedules').delete().eq('id', j.id);
  if (error) return toast('ลบงานไม่สำเร็จ: ' + errText(error), 'error');
  toast('ลบงานแล้ว', 'success');
  afterChange();
}

