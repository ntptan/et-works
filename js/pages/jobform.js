// ฟอร์มเพิ่ม/แก้/คัดลอกงาน และรายละเอียดงาน (bottom sheet) — UPGRADE_SPEC 4.5
import { sb } from '../supabase.js';
import { icon } from '../icons.js';
import { store, remember, recall } from '../store.js';
import { personName } from '../people.js';
import { esc, toISODate, parseDate, thaiDate, toast, openSheet, closeSheet, confirmDialog, errText } from '../ui.js';
import { projectOptions as projectOpts, openProject } from '../progress.js';
import { setTaskDone, saveErr } from './taskdone.js';
import { openWithdrawForm } from './stock.js';
import { mountMapPicker, mapsUrl, coordText } from '../mappicker.js';
import { reloadSchedule, membersOf, attendeeNames, projectName, canEditJob, canDeleteJob, timeText } from './schedule.js';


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
    <label class="sheet-field"><span>ชื่องาน *</span><input name="title" autocomplete="off" placeholder="เช่น ติดตั้งแผงโซลาร์ หลังคาโรงงาน" value="${esc(defaults.title)}"></label>
    <label class="sheet-field"><span>วันที่ *</span><input name="date" type="date" value="${esc(defaults.date)}"></label>
    <div class="field-pair">
      <label class="sheet-field"><span>เริ่ม</span><input name="start" type="time" value="${esc(hhmm(defaults.start))}"></label>
      <label class="sheet-field"><span>ถึง</span><input name="end" type="time" value="${esc(hhmm(defaults.end))}"></label>
    </div>
    <div class="sheet-field"><span>ขั้นตอน <small class="muted">(ไม่บังคับ)</small></span>
      <div class="chips step-chips" data-steps><span class="muted">กำลังโหลด...</span></div>
      <small class="field-hint" data-step-hint></small>
    </div>
    <div class="sheet-field"><label for="jobSite">สถานที่</label>
      <input id="jobSite" name="site" autocomplete="off" placeholder="ชื่อสถานที่ เช่น โรงงาน ABC บางนา" value="${esc(defaults.site)}">
      <div class="site-loc" data-loc></div>
      <div data-loc-picker></div>
    </div>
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
export async function openJobForm(job = null, { date, projectId, copyFrom, taskId, title: presetTitle } = {}) {
  if (!store.projects.length) return toast('ยังไม่มี Project ให้เพิ่มงาน', 'error');
  const src = job || copyFrom;
  const pick = id => store.projects.find(p => p.id === id)?.id;
  const defaults = {
    project: src?.project_id || pick(projectId) || pick(recall('job_project')) || store.projects[0].id,
    title: src?.job_title || presetTitle || '',
    task: src ? (src.task_id || '') : (taskId || ''),
    date: job?.work_date || date || (copyFrom ? nextDay(copyFrom.work_date) : toISODate(new Date())),
    start: src?.start_time, end: src?.end_time,
    site: src?.work_site || '', note: src?.note || '',
    loc: src?.site_lat != null && src?.site_lng != null ? { lat: src.site_lat, lng: src.site_lng } : null,
  };
  const state = {
    people: new Set(src?.attendee_ids || []),
    task: defaults.task,   // ขั้นตอนที่ผูก ('' = งานอื่นที่ไม่อยู่ในขั้นตอน)
    steps: [],             // ขั้นตอนของ Project ที่เลือก
    allSteps: false,       // กด "ดูทั้งหมด" แล้ว
    warned: false,
    loc: defaults.loc,     // พิกัดที่ปักหมุด { lat, lng } หรือ null
    picker: null,          // แผนที่ที่เปิดอยู่
  };

  const title = job ? 'แก้ไขงาน' : copyFrom ? 'คัดลอกงาน' : 'เพิ่มงาน';
  const sheet = openSheet(formHtml(job, defaults), { title, onClose: () => state.picker?.destroy() });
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

  // ชิปขั้นตอนของ Project: ยังไม่เสร็จขึ้นก่อน, เสร็จแล้วมี ✓ · "ไม่ผูกขั้นตอน" = งานทั่วไป เช่น ประชุม
  // ขั้นตอนเยอะ → แสดงเฉพาะที่ยังไม่เสร็จ 4 อันแรก (+ อันที่เลือกไว้) แล้วมีชิป "ดูทั้งหมด"
  const STEP_PEEK = 4;
  function renderSteps() {
    const box = form.querySelector('[data-steps]');
    const hint = form.querySelector('[data-step-hint]');
    const steps = [...state.steps.filter(t => !t.done), ...state.steps.filter(t => t.done)];
    if (!steps.length) {
      box.innerHTML = '';
      hint.textContent = 'Project นี้ยังไม่มีขั้นตอน (ตั้งขั้นตอนได้ที่หน้า Project)';
      return;
    }
    const peek = steps.filter(t => !t.done).slice(0, STEP_PEEK);
    const picked = steps.find(t => t.id === state.task);
    if (picked && !peek.includes(picked)) peek.push(picked);
    const shown = state.allSteps || steps.length <= STEP_PEEK + 1 ? steps : peek;
    const more = steps.length - shown.length;
    box.innerHTML = shown.map(t => `<button type="button" class="chip${t.done ? ' is-done' : ''}" data-step="${esc(t.id)}" aria-pressed="${state.task === t.id}">${t.done ? '✓ ' : ''}${esc(t.title)}</button>`).join('')
      + `<button type="button" class="chip is-other" data-step="" aria-pressed="${!state.task}">ไม่ผูกขั้นตอน</button>`
      + (more > 0 ? `<button type="button" class="chip is-more" data-steps-all>ดูทั้งหมด (+${more})</button>` : '');
    hint.textContent = 'งานนี้จะแสดงในขั้นตอนที่เลือก ดูย้อนหลังได้ว่าแต่ละขั้นตอนทำงานอะไรไปแล้ว';
  }

  async function loadSteps() {
    const projectId = f.project.value;
    const { data, error } = await sb.from('project_tasks').select('id,title,done,sort').eq('project_id', projectId).order('sort').order('created_at');
    if (f.project.value !== projectId) return;
    state.steps = error ? [] : (data || []);
    if (!state.steps.some(t => t.id === state.task)) state.task = '';
    renderSteps();
  }

  async function renderPeople() {
    const box = form.querySelector('[data-people]');
    const projectId = f.project.value;
    const members = await membersOf(projectId);
    if (f.project.value !== projectId) return; // เปลี่ยน project ระหว่างโหลด
    // คนที่ไม่ได้อยู่ใน project นี้แล้ว ตัดออก
    state.people = new Set([...state.people].filter(id => members.some(m => m.user_id === id)));
    box.innerHTML = members.length ? members.map(m =>
      `<button type="button" class="chip" data-person="${esc(m.user_id)}" aria-pressed="${state.people.has(m.user_id)}">${esc(personName(m.user_id, m.email))}${m.user_id === store.user.id ? ' (ฉัน)' : ''}</button>`).join('')
      : '<span class="muted">ยังไม่มีสมาชิกใน Project นี้</span>';
    if (job?.attendees && !job.attendee_ids?.length) box.insertAdjacentHTML('beforeend', `<span class="muted">เดิม: ${esc(job.attendees)}</span>`);
  }

  // ปักหมุดสถานที่: ปุ่มเปิดแผนที่ / แสดงว่าปักแล้ว / ลบหมุด
  function renderLoc() {
    const box = form.querySelector('[data-loc]');
    const open = !!state.picker;
    box.innerHTML = state.loc
      ? `<span class="loc-set">${icon('pin')} ปักหมุดแล้ว <small>${esc(coordText(state.loc))}</small></span>
         ${open ? '' : '<button type="button" class="link-btn" data-loc-open>ย้ายหมุด</button>'}
         <button type="button" class="link-btn danger-link" data-loc-clear>ลบหมุด</button>`
      : open ? '<span class="loc-none">ยังไม่ได้ปักหมุด</span>' : `<button type="button" class="secondary loc-btn" data-loc-open>${icon('pin')} ปักหมุดบนแผนที่</button>`;
  }
  function closePicker() { state.picker?.destroy(); state.picker = null; renderLoc(); }
  form.querySelector('[data-loc]').onclick = e => {
    if (e.target.closest('[data-loc-clear]')) { state.loc = null; closePicker(); return; }
    if (!e.target.closest('[data-loc-open]')) return;
    state.picker = mountMapPicker(form.querySelector('[data-loc-picker]'), {
      initial: state.loc,
      query: state.loc ? '' : f.site.value.trim(),
      onChange: loc => { state.loc = loc; renderLoc(); },
      onName: name => { if (!f.site.value.trim()) f.site.value = name; },
      onDone: closePicker,
    });
    renderLoc();
    form.querySelector('[data-loc-picker]').scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  };
  renderLoc();

  form.querySelector('[data-steps]').onclick = e => {
    if (e.target.closest('[data-steps-all]')) { state.allSteps = true; renderSteps(); return; }
    const chip = e.target.closest('[data-step]');
    if (!chip) return;
    state.task = chip.dataset.step;
    const step = state.steps.find(t => t.id === state.task);
    // ยังไม่ได้พิมพ์ชื่องาน → ใช้ชื่อขั้นตอนเป็นชื่องานให้ก่อน
    if (step && !f.title.value.trim()) f.title.value = step.title;
    renderSteps();
  };
  form.querySelector('[data-people]').onclick = e => {
    const chip = e.target.closest('[data-person]');
    if (!chip) return;
    const id = chip.dataset.person;
    state.people.has(id) ? state.people.delete(id) : state.people.add(id);
    chip.setAttribute('aria-pressed', String(state.people.has(id)));
    resetWarn();
  };
  f.project.onchange = () => { resetWarn(); state.allSteps = false; renderPeople(); loadSteps(); };
  // คนที่ไปงาน (ไม่ใช่คนสร้าง/Admin) แก้ได้ แต่ย้ายไป Project อื่นไม่ได้
  if (job && !canDeleteJob(job)) f.project.disabled = true;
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
      if (error) { errBox.textContent = saveErr(error); return; }
      remember('job_project', payload.project_id);
      toast(job ? 'บันทึกการแก้ไขแล้ว' : copyFrom ? 'คัดลอกงานแล้ว' : 'เพิ่มงานแล้ว', 'success');
      closeSheet();
      afterChange();
    } finally {
      submit.disabled = false;
    }
  };

  await Promise.all([renderPeople(), loadSteps()]);
  if (!job && !copyFrom) f.title.focus();
}

function nextDay(iso) { const d = parseDate(iso); d.setDate(d.getDate() + 1); return toISODate(d); }

function readForm(f, state) {
  const step = state.steps.find(t => t.id === state.task);
  return {
    project_id: f.project.value,
    work_type: step ? step.title : null,   // ไม่มีช่องประเภทแล้ว — ใช้ชื่อขั้นตอนแทน
    job_title: f.title.value.trim(),
    work_date: f.date.value,
    start_time: f.start.value || null,
    end_time: f.end.value || null,
    work_site: f.site.value.trim() || null,
    site_lat: state.loc ? state.loc.lat : null,
    site_lng: state.loc ? state.loc.lng : null,
    attendee_ids: [...state.people],
    note: f.note.value.trim() || null,
    task_id: step ? step.id : null,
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
  const nameOf = id => personName(id, members.find(m => m.user_id === id)?.email);
  const items = clashes.slice(0, 3).map(j => {
    const who = (j.attendee_ids || []).filter(id => p.attendee_ids.includes(id)).map(nameOf).join(', ');
    return `<li><b>${esc(who)}</b> มีงาน "${esc(j.job_title)}" ${esc(timeText(j))}</li>`;
  }).join('');
  return `<p>${icon('alert')} มีคนติดงานอื่นในเวลานี้</p><ul>${items}</ul><p>กด "บันทึกต่อ" ถ้าต้องการบันทึกอยู่ดี</p>`;
}

// แจ้งหน้าที่เปิดอยู่ให้โหลดข้อมูลใหม่ (app.js ฟัง event นี้)
function afterChange() {
  window.dispatchEvent(new CustomEvent('et:data-changed'));
}

// ---------- รายละเอียดงาน ----------
export function openJobDetail(j) {
  const who = attendeeNames(j);
  const map = mapsUrl(j);
  const pinned = j.site_lat != null;
  const row = (label, value) => value ? `<div class="detail-row"><dt>${label}</dt><dd>${value}</dd></div>` : '';
  const editable = canEditJob(j);
  const deletable = canDeleteJob(j);
  const sheet = openSheet(`<div class="detail-stack">
    <dl class="job-detail">
      ${row('วันที่', esc(thaiDate(j.work_date)))}
      ${row('เวลา', esc(timeText(j)))}
      ${row('Project', esc(projectName(j.project_id)))}
      ${j.task_id ? '<div class="detail-row" data-step-row><dt>ขั้นตอน</dt><dd class="muted">กำลังโหลด…</dd></div>' : ''}
      ${row('สถานที่', map ? `${esc(j.work_site || 'ตามหมุด')}<a class="map-link" href="${map}" target="_blank" rel="noopener">${pinned ? 'นำทาง' : 'ค้นในแผนที่'} ↗</a>${pinned ? '' : '<small class="muted">ยังไม่ได้ปักหมุด อาจเปิดผิดที่</small>'}` : '')}
      ${row('คนไป', esc(who))}
      ${row('หมายเหตุ', esc(j.note || '').replace(/\n/g, '<br>'))}
    </dl>
    <div data-step-action></div>
    <div class="sheet-actions">
      <button type="button" class="secondary" data-copy>คัดลอกไปวันอื่น</button>
      ${editable ? '<button type="button" data-edit>แก้ไข</button>' : ''}
    </div>
    <button type="button" class="secondary block st-job-btn" data-stock>${icon('box')} เบิกของจากสต็อกไปงานนี้</button>
    <button type="button" class="link-btn block" data-project>ดูความคืบหน้า Project</button>
    ${deletable ? '<button type="button" class="ghost-danger block" data-delete>ลบงานนี้</button>'
      : `<p class="muted small-note">${editable ? 'คุณแก้ไขงานนี้ได้เพราะมีชื่อไปงาน · ลบได้เฉพาะคนสร้างงานหรือ Admin' : 'แก้ไขได้เฉพาะคนที่ไป คนสร้างงาน หรือ Admin ของ Project'}</p>`}
  </div>`, { title: j.job_title || 'งาน' });
  sheet.querySelector('[data-copy]').onclick = () => openJobForm(null, { copyFrom: j });
  // ปิด sheet (history.back) ก่อน แล้วค่อยเปลี่ยนหน้า กันประวัติของปุ่มย้อนกลับสลับกัน
  sheet.querySelector('[data-project]').onclick = () => { closeSheet(); setTimeout(() => openProject(j.project_id), 150); };
  sheet.querySelector('[data-edit]')?.addEventListener('click', () => openJobForm(j));
  sheet.querySelector('[data-stock]').onclick = () => openWithdrawForm({ projectId: j.project_id, jobId: j.id });
  sheet.querySelector('[data-delete]')?.addEventListener('click', () => deleteJob(j));
  if (j.task_id) showStep(sheet, j);
}

// ขั้นตอนที่งานนี้ผูกไว้ + ปุ่ม "ขั้นตอนนี้เสร็จแล้ว" (ทำงานเสร็จหน้างาน → อัปเดตความคืบหน้าได้ทันที)
async function showStep(sheet, j) {
  const { data: t, error } = await sb.from('project_tasks').select('*').eq('id', j.task_id).maybeSingle();
  const rowEl = sheet.querySelector('[data-step-row] dd');
  if (!rowEl?.isConnected) return; // sheet ถูกปิด/เปลี่ยนไปแล้ว
  if (error || !t) { rowEl.textContent = error ? 'โหลดขั้นตอนไม่สำเร็จ' : 'ขั้นตอนถูกลบไปแล้ว'; return; }
  rowEl.classList.remove('muted');
  rowEl.innerHTML = `${esc(t.title)} <span class="step-pill${t.done ? ' is-done' : ''}">${t.done ? 'เสร็จแล้ว' : 'ยังไม่เสร็จ'}</span>`
    + (t.done && t.done_note ? `<br><span class="muted">${esc(t.done_note).replace(/\n/g, '<br>')}</span>` : '');
  if (t.done) return;
  const box = sheet.querySelector('[data-step-action]');
  box.innerHTML = `<button type="button" class="block ok-btn" data-step-done>${icon('check')} ขั้นตอนนี้เสร็จแล้ว</button>`;
  box.querySelector('[data-step-done]').onclick = async () => {
    const saved = await setTaskDone(t, true);
    if (saved) afterChange();
  };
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

