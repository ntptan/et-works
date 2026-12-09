// หน้ารายละเอียด Project (#/project?id=...) — ภาพรวม · ขั้นตอนงาน · เงิน (รายการ + ค้างรับ) · งาน · เมนู ⋯
import { sb } from '../supabase.js';
import { icon } from '../icons.js';
import { store, remember, recall } from '../store.js';
import { personName } from '../people.js';
import { $, esc, money, signedMoney, thaiDate, thaiDateShort, toISODate, toast, openSheet, closeSheet, confirmDialog, errText } from '../ui.js';
import { navigate } from '../router.js';
import { refreshProjects, setPageTitle } from '../app.js';
import { isDone, percentOf, TEMPLATES, loadOpenReceivables, todayISO, dueInfo } from '../progress.js';
import { openReceivableForm, receive } from './receivables.js';
import { openMoneyFor, txRow } from './money.js';
import { openTxForm } from './txform.js';
import { openJobForm, openJobDetail } from './jobform.js';
import { membersOf } from './schedule.js';
import { setTaskDone } from './taskdone.js';
import { editProject, deleteProject } from './projects.js';
import { pickCustomer, customerName, loadCustomers, openCustomerSheet } from './customers.js';
import { STATUS_LABEL } from './quotes.js';
import { loadChain, chainHtml, handleChainClick } from './docchain.js';

let chain = null; // งวดเงิน + เอกสารของ Project ที่เปิดอยู่

let pid = null;
let tasks = [];
let taskJobs = new Map(); // task_id → งานในตารางงานที่ผูกกับขั้นตอนนั้น (เรียงตามวัน)
let names = new Map();   // user_id → ชื่อสั้น (จาก email)
let tab = 'overview';
let txs = [];        // รายการเงินล่าสุดของ Project (แท็บเงิน)
let reorder = false;
let token = 0;

const project = () => store.projects.find(p => p.id === pid);
const isAdmin = () => store.projectRoles.get(pid) === 'admin';
const shortDate = iso => thaiDateShort(toISODate(new Date(iso)));

export const currentProjectId = () => pid;

// ---------- เข้าหน้า ----------
export async function renderProjectPage() {
  const m = location.hash.match(/[?&]id=([^&]+)/);
  const id = m ? decodeURIComponent(m[1]) : recall('project_view');
  let p = store.projects.find(x => x.id === id);
  // Project ใหม่ที่แอปยังไม่รู้จัก (สร้าง/เพิ่มสิทธิ์หลังเปิดแอป) → โหลดรายชื่อใหม่ก่อน
  if (!p && id && await refreshProjects()) p = store.projects.find(x => x.id === id);
  if (!p) {
    toast('ไม่พบ Project นี้ หรือคุณไม่ได้เป็นสมาชิก', 'error');
    navigate('projects', { replace: true });
    return;
  }
  if (pid !== id) { tab = 'overview'; reorder = false; tasks = []; txs = []; taskJobs = new Map(); }
  pid = id;
  remember('project_view', id);
  setPageTitle(p.name, 'Project');
  $('topMore').classList.remove('hidden');
  $('pdTabs').querySelector('[data-tab="money"]').classList.toggle('hidden', !isAdmin());
  if (tab === 'money' && !isAdmin()) tab = 'overview';
  bindOnce();
  if (store.pendingAddSteps === id) { store.pendingAddSteps = null; tab = 'tasks'; setTimeout(openAddTasks, 200); }
  showTab(tab);
  renderCustomerLine();
  await loadTasks();
}

let bound = false;
function bindOnce() {
  if (bound) return;
  bound = true;
  $('pdTabs').onclick = e => {
    const b = e.target.closest('[data-tab]');
    if (b) showTab(b.dataset.tab);
  };
  $('topMore').onclick = () => { if (store.currentPage === 'project') openMenu(); };
  $('pdOverviewPane').onclick = onOverviewClick;
  $('pdTasksPane').onclick = onTasksClick;
  $('pdMoneyPane').onclick = onMoneyClick;
  $('pdJobsPane').onclick = onJobsClick;
}

function showTab(name) {
  tab = name;
  $('pdTabs').querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.tab === name)));
  for (const [key, el] of [['overview', 'pdOverviewPane'], ['tasks', 'pdTasksPane'], ['money', 'pdMoneyPane'], ['jobs', 'pdJobsPane']]) $(el).classList.toggle('hidden', key !== name);
  if (name === 'overview') renderOverview();
  if (name === 'money') renderMoney();
  if (name === 'jobs') renderJobs();
}

// ---------- ขั้นตอนงาน ----------
async function loadTasks() {
  const my = ++token;
  if (!tasks.length) $('pdTasksPane').innerHTML = '<p class="muted pd-loading">กำลังโหลด…</p>';
  const [{ data, error }, members, linked] = await Promise.all([
    sb.from('project_tasks').select('*').eq('project_id', pid).order('sort').order('created_at'),
    sb.rpc('get_project_members', { p_project_id: pid }),
    sb.from('work_schedules').select('*').eq('project_id', pid).not('task_id', 'is', null).order('work_date').order('start_time'),
  ]);
  if (my !== token) return;
  if (error) {
    const missing = /project_tasks/.test(error.message || '') && /exist|schema cache/i.test(error.message || '');
    $('pdTasksPane').innerHTML = `<div class="empty"><p>${esc(missing ? 'ยังไม่ได้เปิดระบบความคืบหน้าใน Supabase (รัน migration 20261217100000 ก่อน)' : 'โหลดขั้นตอนงานไม่สำเร็จ: ' + errText(error))}</p></div>`;
    renderHero();
    return;
  }
  names = new Map((members.data || []).map(x => [x.user_id, personName(x.user_id, x.email)]));
  tasks = data || [];
  // งานที่ผูกขั้นตอน (ถ้ายังไม่รัน migration 20261219100000 จะ error → ข้ามไป ไม่ขวางหน้า)
  taskJobs = new Map();
  (linked.error ? [] : linked.data || []).forEach(j => {
    if (!taskJobs.has(j.task_id)) taskJobs.set(j.task_id, []);
    taskJobs.get(j.task_id).push(j);
  });
  renderHero();
  renderTasks();
  if (tab === 'overview') renderOverview();
}

function renderHero() {
  const p = project();
  const total = tasks.length, done = tasks.filter(t => t.done).length;
  const pct = percentOf({ total, done });
  $('pdPercent').textContent = pct === null ? '–' : pct + '%';
  $('pdBar').style.width = (pct || 0) + '%';
  $('pdBar').parentElement.classList.toggle('is-complete', pct === 100);
  $('pdSummary').textContent = total ? `เสร็จ ${done} จาก ${total} ขั้น${total - done ? ` · เหลือ ${total - done} ขั้น` : ''}` : 'ยังไม่มีขั้นตอนงาน';
  const latest = tasks.filter(t => t.done && t.done_at).sort((a, b) => b.done_at.localeCompare(a.done_at))[0];
  $('pdLatest').textContent = latest ? `ล่าสุด: ${latest.title} · ${shortDate(latest.done_at)}${names.get(latest.done_by) ? ' · ' + names.get(latest.done_by) : ''}` : '';
  $('pdStatus').textContent = isDone(p) ? 'เสร็จแล้ว' : 'กำลังทำ';
  setPageTitle(p.name, 'Project');
  $('pdStatus').className = 'status-pill' + (isDone(p) ? ' is-done' : '');
}

function taskRow(t, { moveUp = false, moveDown = false } = {}) {
  const meta = t.done
    ? [t.done_at ? shortDate(t.done_at) : '', names.get(t.done_by) || ''].filter(Boolean).join(' · ')
    : '';
  const note = t.note ? `<span class="task-note">${esc(t.note)}</span>` : '';
  const detail = t.done && t.done_note ? `<span class="task-detail">${esc(t.done_note)}</span>` : '';
  const move = reorder
    ? `<span class="task-move">
        <button type="button" class="icon-btn" data-up="${esc(t.id)}" aria-label="เลื่อนขึ้น: ${esc(t.title)}"${moveUp ? '' : ' disabled'}>${icon('up')}</button>
        <button type="button" class="icon-btn" data-down="${esc(t.id)}" aria-label="เลื่อนลง: ${esc(t.title)}"${moveDown ? '' : ' disabled'}>${icon('down')}</button>
      </span>`
    : '';
  return `<li class="task-row${t.done ? ' is-done' : ''}">
    <button type="button" class="task-check" data-toggle="${esc(t.id)}" role="checkbox" aria-checked="${t.done}"
      aria-label="${t.done ? 'ยกเลิกเสร็จ' : 'ทำเครื่องหมายว่าเสร็จ'}: ${esc(t.title)}">${icon('check')}</button>
    <button type="button" class="task-body" data-open="${esc(t.id)}">
      <span class="task-title">${esc(t.title)}</span>${meta ? `<span class="task-meta">${esc(meta)}</span>` : ''}${detail}${note}${jobChip(t)}
    </button>${move}
  </li>`;
}

// ป้ายงานที่นัดไว้สำหรับขั้นตอนนี้ (งานถัดไป หรือจำนวนงานที่ผ่านมา)
function jobChip(t) {
  const jobs = taskJobs.get(t.id) || [];
  if (!jobs.length) return '';
  const next = jobs.find(j => j.work_date >= todayISO());
  const text = next && !t.done
    ? `นัด ${thaiDateShort(next.work_date)}${next.start_time ? ' ' + next.start_time.slice(0, 5) : ''}${jobs.length > 1 ? ` · ${jobs.length} งาน` : ''}`
    : `${jobs.length} งานในตารางงาน`;
  return `<span class="task-job">${icon('cal')}${esc(text)}</span>`;
}

function renderTasks() {
  const pane = $('pdTasksPane');
  const admin = isAdmin();
  if (!tasks.length) {
    pane.innerHTML = admin
      ? `<div class="empty pd-empty"><p>ยังไม่มีขั้นตอนงาน เริ่มจากชุดสำเร็จรูปแล้วค่อยแก้ทีหลังได้</p>
          <div class="template-list">${TEMPLATES.map(t => `<button type="button" class="secondary" data-template="${t.key}">${esc(t.label)} <small>${t.steps.length} ขั้น</small></button>`).join('')}
          <button type="button" class="secondary" data-add>เพิ่มขั้นตอนเอง</button></div></div>`
      : '<div class="empty"><p>ยังไม่มีขั้นตอนงาน ให้ Admin ของ Project เพิ่มขั้นตอนก่อน</p></div>';
    return;
  }
  let body;
  if (reorder) {
    body = `<div class="section-head"><h2>จัดลำดับขั้นตอน</h2></div>
      <ul class="task-list">${tasks.map((t, i) => taskRow(t, { moveUp: i > 0, moveDown: i < tasks.length - 1 })).join('')}</ul>`;
  } else {
    const open = tasks.filter(t => !t.done), done = tasks.filter(t => t.done);
    body = (open.length
      ? `<div class="section-head"><h2>เหลือ ${open.length} ขั้น</h2></div><ul class="task-list">${open.map(t => taskRow(t)).join('')}</ul>`
      : '<p class="alert is-ok">ทำครบทุกขั้นตอนแล้ว</p>') +
      (done.length ? `<div class="section-head"><h2>เสร็จแล้ว ${done.length} ขั้น</h2></div><ul class="task-list">${done.map(t => taskRow(t)).join('')}</ul>` : '');
  }
  const tools = admin
    ? `<div class="pd-tools">
        ${reorder ? '' : '<button type="button" class="secondary" data-add>+ เพิ่มขั้นตอน</button>'}
        ${tasks.length > 1 ? `<button type="button" class="secondary" data-reorder>${reorder ? 'เสร็จ' : 'จัดลำดับ'}</button>` : ''}
      </div>`
    : '';
  pane.innerHTML = body + tools;
}

async function onTasksClick(e) {
  const el = e.target.closest('button');
  if (!el || el.disabled) return;
  const d = el.dataset;
  if (d.toggle) return toggleTask(d.toggle);
  if (d.open) return openTaskSheet(tasks.find(t => t.id === d.open));
  if (d.up || d.down) return move(d.up || d.down, d.up ? -1 : 1);
  if ('add' in d) return openAddTasks();
  if (d.template) return applyTemplate(d.template, el);
  if ('reorder' in d) { reorder = !reorder; return renderTasks(); }
}

async function toggleTask(id) {
  const t = tasks.find(x => x.id === id);
  if (!t) return;
  // เสร็จ → ถามรายละเอียดก่อน, ยกเลิกเสร็จ → ยืนยันก่อน (taskdone.js)
  const data = await setTaskDone(t, !t.done, { tasks });
  if (!data) return;
  Object.assign(t, data);
  renderHero(); renderTasks();
  if (tab === 'overview') renderOverview();
  // รอ sheet ยืนยันปิด (history.back) ก่อนเปิดคำถามปิด Project
  if (data.done) setTimeout(maybeAskClose, 250);
}

// ครบ 100% → ชวนปิด Project (เฉพาะ Admin และ Project ที่ยังเปิดอยู่)
async function maybeAskClose() {
  if (!isAdmin() || isDone(project()) || !tasks.length || tasks.some(t => !t.done)) return;
  const ok = await confirmDialog({
    title: 'ครบทุกขั้นตอนแล้ว',
    message: `"${project().name}" ทำครบ 100% แล้ว\nปิด Project นี้เป็น "เสร็จแล้ว" ไหม? (เปิดใหม่ได้ภายหลัง)`,
    okText: 'ปิด Project',
  });
  if (ok) setStatus('done', true);
}

async function setStatus(status, confirmed = false) {
  const p = project();
  if (!confirmed) {
    const ok = await confirmDialog(status === 'done'
      ? { title: 'ปิด Project', message: `ปิด "${p.name}" เป็น "เสร็จแล้ว"?\nยังดู แก้ไข และบันทึกเงินได้ตามปกติ แค่ย้ายไปอยู่หมวดเสร็จแล้วในหน้าหลัก`, okText: 'ปิด Project' }
      : { title: 'เปิด Project อีกครั้ง', message: `ย้าย "${p.name}" กลับไปเป็น "กำลังทำ"?`, okText: 'เปิดอีกครั้ง' });
    if (!ok) return;
  }
  const { error } = await sb.from('projects')
    .update({ status, closed_at: status === 'done' ? new Date().toISOString() : null }).eq('id', p.id);
  if (error) {
    const missing = /status|closed_at/.test(error.message || '') && /column|schema cache/i.test(error.message || '');
    return toast(missing ? 'ยังไม่ได้เพิ่มคอลัมน์สถานะใน Supabase (รัน migration 20261217100000 ก่อน)' : 'เปลี่ยนสถานะไม่สำเร็จ: ' + errText(error), 'error');
  }
  Object.assign(p, { status, closed_at: status === 'done' ? new Date().toISOString() : null });
  toast(status === 'done' ? 'ปิด Project แล้ว' : 'เปิด Project อีกครั้งแล้ว', 'success');
  renderHero(); renderTasks();
  if (tab === 'overview') renderOverview();
}

async function move(id, dir) {
  const i = tasks.findIndex(t => t.id === id), j = i + dir;
  if (i < 0 || j < 0 || j >= tasks.length) return;
  [tasks[i], tasks[j]] = [tasks[j], tasks[i]];
  renderTasks();
  // เขียนลำดับใหม่เฉพาะแถวที่ sort ไม่ตรงกับตำแหน่ง
  const changed = tasks.map((t, k) => ({ t, k: k + 1 })).filter(x => x.t.sort !== x.k);
  const results = await Promise.all(changed.map(x => sb.from('project_tasks').update({ sort: x.k }).eq('id', x.t.id)));
  const fail = results.find(r => r.error);
  if (fail) { toast('จัดลำดับไม่สำเร็จ: ' + errText(fail.error), 'error'); return loadTasks(); }
  changed.forEach(x => { x.t.sort = x.k; });
}

const nextSort = () => tasks.reduce((m, t) => Math.max(m, t.sort || 0), 0) + 1;

async function insertSteps(titles) {
  const start = nextSort();
  const rows = titles.map((title, k) => ({ project_id: pid, title, sort: start + k }));
  const { error } = await sb.from('project_tasks').insert(rows);
  if (error) return 'เพิ่มขั้นตอนไม่สำเร็จ: ' + errText(error);
  await loadTasks();
  return '';
}

async function applyTemplate(key, btn) {
  const tpl = TEMPLATES.find(t => t.key === key);
  if (!tpl) return;
  btn.disabled = true;
  const fail = await insertSteps(tpl.steps);
  btn.disabled = false;
  if (fail) return toast(fail, 'error');
  toast(`เพิ่ม ${tpl.steps.length} ขั้นตอนแล้ว แตะชื่อขั้นตอนเพื่อแก้ได้`, 'success');
}

// จากเมนู + : เพิ่มขั้นตอนให้ Project ที่เปิดอยู่
export function openAddTasksFor(id) {
  if (id !== pid) return;
  showTab('tasks');
  openAddTasks();
}

// เพิ่มหลายขั้นในครั้งเดียว: หนึ่งบรรทัดต่อหนึ่งขั้น
function openAddTasks() {
  const sheet = openSheet(`<form class="sheet-form" novalidate>
      <label class="sheet-field" for="taskLines"><span>ชื่อขั้นตอน (หนึ่งบรรทัดต่อหนึ่งขั้น)</span>
        <textarea id="taskLines" rows="5" placeholder="เช่น&#10;เดินสาย DC&#10;ติดตั้ง Inverter"></textarea></label>
      <div class="sheet-error error" role="alert"></div>
      <div class="sheet-actions"><button type="button" class="secondary" data-cancel>ยกเลิก</button><button type="submit">เพิ่ม</button></div>
    </form>`, { title: 'เพิ่มขั้นตอน' });
  const form = sheet.querySelector('form');
  sheet.querySelector('[data-cancel]').onclick = closeSheet;
  form.querySelector('textarea').focus();
  form.onsubmit = async e => {
    e.preventDefault();
    const lines = form.querySelector('textarea').value.split('\n').map(s => s.trim()).filter(Boolean);
    const err = sheet.querySelector('.sheet-error');
    if (!lines.length) { err.textContent = 'กรุณาพิมพ์ชื่อขั้นตอนอย่างน้อย 1 บรรทัด'; return; }
    if (lines.some(l => l.length > 200)) { err.textContent = 'ชื่อขั้นตอนยาวได้ไม่เกิน 200 ตัวอักษร'; return; }
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    const fail = await insertSteps(lines);
    btn.disabled = false;
    if (fail) { err.textContent = fail; return; }
    closeSheet();
    toast(`เพิ่ม ${lines.length} ขั้นตอนแล้ว`, 'success');
  };
}

// แตะชื่อขั้นตอน: ดูรายละเอียด / หมายเหตุ · Admin แก้ชื่อและลบได้
function openTaskSheet(t) {
  if (!t) return;
  const admin = isAdmin();
  const jobs = taskJobs.get(t.id) || [];
  const today = todayISO();
  const past = jobs.filter(j => j.work_date < today).reverse();   // ล่าสุดก่อน
  const coming = jobs.filter(j => j.work_date >= today);
  const doneText = t.done
    ? `เสร็จเมื่อ ${t.done_at ? thaiDate(toISODate(new Date(t.done_at))) : '–'}${names.get(t.done_by) ? ' โดย ' + names.get(t.done_by) : ''}`
    : 'ยังไม่เสร็จ';
  const sheet = openSheet(`<form class="sheet-form" novalidate>
      ${admin
        ? `<label class="sheet-field" for="taskTitle"><span>ชื่อขั้นตอน</span><input id="taskTitle" value="${esc(t.title)}" maxlength="200"></label>`
        : ''}
      <p class="muted">${esc(doneText)}</p>
      ${t.done && t.done_note ? `<div class="task-detail-box"><small>รายละเอียดงานที่ทำ</small><p>${esc(t.done_note).replace(/\n/g, '<br>')}</p></div>` : ''}
      <div class="task-jobs">
        ${past.length ? `<div class="section-head"><h2>ทำไปแล้ว ${past.length} งาน</h2></div><section class="tx-group">${past.map(jobRow).join('')}</section>` : ''}
        ${coming.length ? `<div class="section-head"><h2>นัดไว้ ${coming.length} งาน</h2></div><section class="tx-group">${coming.map(jobRow).join('')}</section>` : ''}
        ${jobs.length ? '' : '<div class="section-head"><h2>งานของขั้นตอนนี้</h2></div><p class="muted">ยังไม่มีงานในตารางงานที่ผูกกับขั้นตอนนี้</p>'}
        <button type="button" class="secondary block" data-plan>${icon('cal')} นัดงานสำหรับขั้นตอนนี้</button>
      </div>
      <label class="sheet-field" for="taskNote"><span>หมายเหตุ (ถ้ามี)</span>
        <textarea id="taskNote" rows="3" maxlength="500" placeholder="เช่น รอของ 2 วัน">${esc(t.note || '')}</textarea></label>
      <div class="sheet-error error" role="alert"></div>
      <div class="sheet-actions">
        <button type="button" class="secondary" data-done>${t.done ? 'ยกเลิกเสร็จ' : 'ทำเครื่องหมายว่าเสร็จ'}</button>
        <button type="submit">บันทึก</button>
      </div>
      ${admin ? '<button type="button" class="ghost-danger block" data-delete>ลบขั้นตอนนี้</button>' : ''}
    </form>`, { title: admin ? 'ขั้นตอนงาน' : t.title });
  const form = sheet.querySelector('form');
  const err = sheet.querySelector('.sheet-error');
  // เปิด sheet ถัดไปทับ sheet นี้เลย (ไม่ต้องปิดก่อน) ประวัติปุ่มย้อนกลับจะเหลือชั้นเดียว
  sheet.querySelector('[data-done]').onclick = () => toggleTask(t.id);
  sheet.querySelector('[data-plan]').onclick = () => openJobForm(null, { projectId: pid, taskId: t.id, title: t.title, date: todayISO() });
  sheet.querySelector('.task-jobs').addEventListener('click', e => {
    const b = e.target.closest('[data-job]');
    if (b) showJob(jobs.find(j => j.id === b.dataset.job));
  });
  sheet.querySelector('[data-delete]')?.addEventListener('click', () => deleteTask(t));
  form.onsubmit = async e => {
    e.preventDefault();
    const patch = { note: form.querySelector('#taskNote').value.trim() || null };
    if (admin) {
      const title = form.querySelector('#taskTitle').value.trim();
      if (!title) { err.textContent = 'กรุณาระบุชื่อขั้นตอน'; return; }
      patch.title = title;
    }
    const { error } = await sb.from('project_tasks').update(patch).eq('id', t.id);
    if (error) { err.textContent = 'บันทึกไม่สำเร็จ: ' + errText(error); return; }
    closeSheet();
    toast('บันทึกแล้ว', 'success');
    loadTasks();
  };
}

async function deleteTask(t) {
  const ok = await confirmDialog({ title: 'ลบขั้นตอน', message: `ลบขั้นตอน "${t.title}" ใช่หรือไม่?`, okText: 'ลบ', danger: true });
  if (!ok) return;
  const { error } = await sb.from('project_tasks').delete().eq('id', t.id);
  if (error) return toast('ลบไม่สำเร็จ: ' + errText(error), 'error');
  toast('ลบขั้นตอนแล้ว', 'success');
  loadTasks();
}

// ---------- ภาพรวม ----------
let overviewData = null;   // { sum, recv, nextJob, quotes } ของ Project ที่เปิดอยู่

async function loadOverviewData() {
  const admin = isAdmin();
  const today = todayISO();
  const [tx, recv, job, quotes] = await Promise.all([
    admin ? sb.from('transactions').select('type,amount').eq('project_id', pid) : Promise.resolve({ data: [] }),
    admin ? loadOpenReceivables(pid) : Promise.resolve({ rows: [] }),
    sb.from('work_schedules').select('*').eq('project_id', pid).gte('work_date', today).order('work_date').order('start_time').limit(1),
    admin ? sb.from('quotations').select('id,doc_no,status,total').eq('project_id', pid).order('created_at', { ascending: false }) : Promise.resolve({ data: [] }),
  ]);
  const sum = { income: 0, expense: 0, investment: 0 };
  (tx.data || []).forEach(t => { sum[t.type] = (sum[t.type] || 0) + Number(t.amount || 0); });
  return { sum, error: tx.error, recv: recv.rows || [], nextJob: job.data?.[0] || null, quotes: quotes.error ? [] : (quotes.data || []) };
}

async function renderOverview() {
  const pane = $('pdOverviewPane');
  const my = token;
  const forPid = pid;
  if (!overviewData || overviewData.pid !== pid) pane.innerHTML = '<p class="muted pd-loading">กำลังโหลด…</p>';
  const d = await loadOverviewData();
  if (my !== token || forPid !== pid || tab !== 'overview') return;
  overviewData = { ...d, pid };
  const p = project();
  const admin = isAdmin();
  const open = tasks.filter(t => !t.done).slice(0, 3);
  const profit = d.sum.income - d.sum.expense;
  const recvSum = d.recv.reduce((s, r) => s + Number(r.amount), 0);
  const late = d.recv.filter(r => dueInfo(r).cls === 'is-late').length;
  const budget = Number(p.budget) || 0;
  const budgetPct = budget > 0 ? Math.round(d.sum.expense / budget * 100) : null;
  const job = d.nextJob;

  pane.innerHTML = `
    ${admin ? `<button type="button" class="card ov-money" data-go-tab="money">
      <span class="ov-cell"><small>กำไรตอนนี้</small><b class="${profit >= 0 ? 'profit-positive' : 'profit-negative'}">${signedMoney(profit)}</b></span>
      <span class="ov-cell"><small>ค้างรับ</small><b>${money(recvSum)}</b>${late ? `<em class="recv-due">เลยกำหนด ${late}</em>` : ''}</span>
      <span class="ov-cell"><small>ใช้งบ</small><b class="${budgetPct >= 100 ? 'is-over' : budgetPct >= 80 ? 'is-warn' : ''}">${budgetPct === null ? 'ไม่ได้ตั้ง' : budgetPct + '%'}</b></span>
    </button>` : ''}

    <div class="card ov-block">
      <div class="section-head"><h2>ขั้นต่อไป</h2><button type="button" class="link-btn" data-go-tab="tasks">ทั้งหมด</button></div>
      ${tasks.length
        ? (open.length ? `<ul class="task-list is-compact">${open.map(t => taskRow(t)).join('')}</ul>` : '<p class="alert is-ok">ทำครบทุกขั้นตอนแล้ว</p>')
        : `<p class="muted">ยังไม่มีขั้นตอนงาน</p>${admin ? '<button type="button" class="secondary small" data-go-tab="tasks">ตั้งขั้นตอนงาน</button>' : ''}`}
    </div>

    <div class="card ov-block">
      <div class="section-head"><h2>งานถัดไป</h2><button type="button" class="link-btn" data-go-tab="jobs">ทั้งหมด</button></div>
      ${job ? jobRow(job) : '<p class="muted">ยังไม่มีงานนัดไว้</p>'}
    </div>

    ${customerCard(p)}

    ${admin && d.quotes.length ? `<div class="card ov-block">
      <div class="section-head"><h2>ใบเสนอราคา</h2></div>
      <div class="doc-mini">${d.quotes.map(q => `<a class="doc-mini-row" href="#/quote?id=${esc(q.id)}"><b>${esc(q.doc_no || 'ร่าง')}</b><span class="q-status is-${esc(q.status)}">${esc(STATUS_LABEL[q.status] || q.status)}</span><span>${money(q.total)}</span></a>`).join('')}</div>
    </div>` : ''}`;
}

// การ์ดลูกค้า: ชื่อ ผู้ติดต่อ และปุ่มโทร/อีเมล (แตะได้ทันทีหน้างาน)
function customerCard(p) {
  const c = p.customer_id && customerCache.get(p.customer_id);
  if (!c) {
    return isAdmin() ? `<div class="card ov-block"><div class="section-head"><h2>ลูกค้า</h2></div>
      <p class="muted">ยังไม่ได้ระบุลูกค้า</p><button type="button" class="secondary small" data-pick-customer>เลือกลูกค้า</button></div>` : '';
  }
  return `<div class="card ov-block">
    <div class="section-head"><h2>ลูกค้า</h2>${isAdmin() ? '<button type="button" class="link-btn" data-pick-customer>เปลี่ยน</button>' : ''}</div>
    <button type="button" class="cust-line" data-customer="${esc(c.id)}"><b>${esc(c.name)}</b>${c.contact_name ? `<small>${esc(c.contact_name)}</small>` : ''}</button>
    <div class="contact-actions">
      ${c.phone ? `<a class="button secondary small" href="tel:${esc(c.phone.replace(/[^\d+]/g, ''))}">${icon('phone')} โทร ${esc(c.phone)}</a>` : ''}
      ${c.email ? `<a class="button secondary small" href="mailto:${esc(c.email)}">${icon('mail')} อีเมล</a>` : ''}
    </div>
  </div>`;
}

let customerCache = new Map();
async function renderCustomerLine() {
  const p = project();
  if (p?.customer_id && !customerCache.has(p.customer_id)) {
    const { rows } = await loadCustomers();
    customerCache = new Map(rows.map(c => [c.id, c]));
  }
  $('pdCustomer').textContent = p?.customer_id ? customerName(customerCache.get(p.customer_id)) : '';
  if (tab === 'overview' && overviewData?.pid === pid) renderOverview();
}

function onOverviewClick(e) {
  const t = e.target.closest('[data-go-tab]');
  if (t) return showTab(t.dataset.goTab);
  const el = e.target.closest('button');
  if (!el) return;
  if (el.dataset.toggle) return toggleTask(el.dataset.toggle);
  if (el.dataset.open) return openTaskSheet(tasks.find(x => x.id === el.dataset.open));
  if (el.dataset.job) return showJob(overviewData?.nextJob);
  if ('pickCustomer' in el.dataset) return chooseCustomer();
  if (el.dataset.customer) return openCustomerSheet(customerCache.get(el.dataset.customer), { onSaved: () => { customerCache.clear(); renderCustomerLine(); } });
}

async function chooseCustomer() {
  const p = project();
  const picked = await pickCustomer(p.customer_id);
  if (picked === undefined) return;
  const { error } = await sb.from('projects').update({ customer_id: picked }).eq('id', p.id);
  if (error) return toast('บันทึกลูกค้าไม่สำเร็จ: ' + errText(error), 'error');
  p.customer_id = picked;
  customerCache.clear();
  toast(picked ? 'ผูกลูกค้ากับ Project แล้ว' : 'เอาลูกค้าออกแล้ว', 'success');
  renderCustomerLine();
}

// ---------- เมนู ⋯ ----------
function openMenu() {
  const p = project();
  if (!p) return;
  const admin = isAdmin();
  const items = admin ? [
    ['edit', 'edit', 'แก้ไขชื่อและงบประมาณ'],
    ['customer', 'user', p.customer_id ? 'เปลี่ยนลูกค้า' : 'เลือกลูกค้า'],
    ['quote', 'doc', 'สร้างใบเสนอราคา'],
    [isDone(p) ? 'reopen' : 'close', isDone(p) ? 'open' : 'lock', isDone(p) ? 'เปิด Project อีกครั้ง' : 'ปิด Project (เสร็จแล้ว)'],
    ['delete', 'trash', 'ลบ Project'],
  ] : [['jobs', 'cal', 'ดูงานของ Project นี้']];
  const sheet = openSheet(`<div class="action-list">${items.map(([k, ic, label]) => `
      <button type="button" class="action-item${k === 'delete' ? ' is-danger' : ''}" data-menu="${k}">
        <span class="action-ic">${icon(ic)}</span><span class="action-text"><b>${esc(label)}</b></span></button>`).join('')}</div>`,
    { title: p.name });
  sheet.querySelector('.action-list').onclick = e => {
    const b = e.target.closest('[data-menu]');
    if (!b) return;
    const k = b.dataset.menu;
    closeSheet();
    setTimeout(() => {
      if (k === 'edit') editProject(p);
      if (k === 'customer') chooseCustomer();
      if (k === 'quote') location.hash = '#/quote?id=new&project=' + encodeURIComponent(p.id);
      if (k === 'close') setStatus('done');
      if (k === 'reopen') setStatus('active');
      if (k === 'delete') deleteProject(p);
      if (k === 'jobs') showTab('jobs');
    }, 120);
  };
}

// ---------- เงิน (Admin): สรุป · ค้างรับ · รายการเงินของ Project ----------
async function renderMoney() {
  const pane = $('pdMoneyPane');
  if (!isAdmin()) { pane.innerHTML = ''; return; }
  const my = token;
  if (!pane.dataset.pid || pane.dataset.pid !== pid) pane.innerHTML = '<p class="muted pd-loading">กำลังโหลด…</p>';
  pane.dataset.pid = pid;
  const [tx, list, recv, quote] = await Promise.all([
    sb.from('transactions').select('type,amount').eq('project_id', pid),
    sb.from('transactions').select('*').eq('project_id', pid).order('created_at', { ascending: false }).limit(30),
    loadChain({ projectId: pid }),
    sb.from('quotations').select('id,doc_no,status').eq('project_id', pid).eq('status', 'accepted').order('created_at', { ascending: false }).limit(1),
  ]);
  if (my !== token || tab !== 'money') return;
  const error = tx.error || list.error;
  if (error) { pane.innerHTML = `<div class="empty"><p>${esc('โหลดข้อมูลเงินไม่สำเร็จ: ' + errText(error))}</p></div>`; return; }
  txs = list.data || [];
  const sum = { income: 0, expense: 0, investment: 0 };
  (tx.data || []).forEach(t => { sum[t.type] = (sum[t.type] || 0) + Number(t.amount || 0); });
  const profit = sum.income - sum.expense;
  const p = project();
  const budget = Number(p.budget) || 0;
  const budgetPct = budget > 0 ? Math.round((sum.expense / budget) * 100) : null;
  chain = recv;
  const openRows = recv.rows.filter(x => x.r.status !== 'received');
  const openSum = openRows.reduce((s, x) => s + Number(x.r.amount), 0);
  const q = quote.data?.[0] || null;
  pane.innerHTML = `
    <div class="pd-stats">
      <div class="stat"><span>รายรับ</span><b class="money-positive">${money(sum.income)}</b></div>
      <div class="stat"><span>รายจ่าย</span><b class="money-negative">${money(sum.expense)}</b></div>
      <div class="stat"><span>กำไร</span><b class="${profit >= 0 ? 'profit-positive' : 'profit-negative'}">${signedMoney(profit)}</b></div>
      <div class="stat"><span>${budget > 0 ? `ใช้งบ (งบ ${money(budget)})` : 'งบประมาณ'}</span><b>${budget > 0 ? budgetPct + '%' : 'ไม่ได้ตั้ง'}</b></div>
      ${sum.investment ? `<div class="stat stat-invest"><span>เงินลงทุน</span><b class="money-invest">${money(sum.investment)}</b></div>` : ''}
    </div>
    <div class="btn-row two">
      <button type="button" class="secondary" data-add-tx="expense">${icon('out')} รายจ่าย</button>
      <button type="button" class="secondary" data-add-tx="income">${icon('in')} รายรับ</button>
    </div>

    <div class="section-head"><h2>งวดเงินและเอกสาร</h2><span class="muted">${openRows.length ? 'ค้างรับ ' + money(openSum) : ''}</span></div>
    ${recv.error ? `<p class="alert is-over">${esc(missingText(recv.error, 'โหลดเงินค้างรับไม่สำเร็จ: '))}</p>` : chainHtml(recv, { quote: q, quoteLabel: q ? 'ลูกค้าตกลงแล้ว' : '' })}
    <button type="button" class="secondary block" data-recv-add>+ เพิ่มงวดเงินค้างรับ</button>

    <div class="section-head"><h2>รายการเงินล่าสุด</h2>${txs.length >= 30 ? '<button type="button" class="link-btn" data-money>ดูทั้งหมด</button>' : ''}</div>
    ${txs.length ? `<section class="tx-group">${txs.map(txRow).join('')}</section>` : '<p class="muted pd-note">ยังไม่มีรายการเงิน</p>'}`;
}

const missingText = (error, prefix) => (/receivables/.test(error.message || '') && /exist|schema cache/i.test(error.message || '')
  ? 'ยังไม่ได้เปิดระบบเงินค้างรับใน Supabase (รัน migration 20261217100000 ก่อน)'
  : prefix + errText(error));


async function onMoneyClick(e) {
  if (handleChainClick(e, chain, { onChanged: renderMoney })) return;
  const row = e.target.closest('.tx-row[data-id]');
  if (row) { const t = txs.find(x => x.id === row.dataset.id); if (t) openTxForm(t); return; }
  const el = e.target.closest('button');
  if (!el) return;
  const d = el.dataset;
  if ('money' in d) return openMoneyFor(pid);
  if (d.addTx) return openTxForm(null, { projectId: pid, type: d.addTx });
  if ('recvAdd' in d) return openReceivableForm(null, { projectId: pid, onSaved: renderMoney });
  if (d.recvEdit || d.recvReceive) {
    const id = d.recvEdit || d.recvReceive;
    const { data, error } = await sb.from('receivables').select('*').eq('id', id).single();
    if (error) return toast('โหลดรายการไม่สำเร็จ: ' + errText(error), 'error');
    if (d.recvReceive) return receive(data, { onSaved: renderMoney });
    return openReceivableForm(data, { onSaved: renderMoney });
  }
}

// ---------- งานในตารางงาน ----------
async function renderJobs() {
  const pane = $('pdJobsPane');
  const my = token;
  pane.innerHTML = '<p class="muted pd-loading">กำลังโหลด…</p>';
  const today = todayISO();
  const [next, past] = await Promise.all([
    sb.from('work_schedules').select('*').eq('project_id', pid).gte('work_date', today).order('work_date').order('start_time').limit(20),
    sb.from('work_schedules').select('*').eq('project_id', pid).lt('work_date', today).order('work_date', { ascending: false }).limit(10),
  ]);
  if (my !== token || tab !== 'jobs') return;
  const error = next.error || past.error;
  if (error) { pane.innerHTML = `<div class="empty"><p>${esc('โหลดงานไม่สำเร็จ: ' + errText(error))}</p></div>`; return; }
  jobList = [...next.data, ...past.data];
  const row = jobRow;
  pane.innerHTML = `
    <div class="section-head"><h2>งานที่จะถึง</h2><span class="muted">${next.data.length} งาน</span></div>
    ${next.data.length ? `<section class="tx-group">${next.data.map(row).join('')}</section>` : '<p class="muted pd-note">ยังไม่มีงานที่จะถึง</p>'}
    <button type="button" class="secondary block" data-job-add>+ เพิ่มงานใน Project นี้</button>
    ${past.data.length ? `<div class="section-head"><h2>งานที่ผ่านมา</h2></div><section class="tx-group">${past.data.map(row).join('')}</section>` : ''}`;
}

function onJobsClick(e) {
  const add = e.target.closest('[data-job-add]');
  if (add) return openJobForm(null, { projectId: pid, date: todayISO() });
  const j = e.target.closest('[data-job]');
  if (j) showJob(jobList.find(x => x.id === j.dataset.job));
}

// แถวงาน: วัน/เวลา ชื่องาน สถานที่ และขั้นตอนที่ผูกไว้
let jobList = [];
function jobRow(j) {
  const time = j.start_time ? j.start_time.slice(0, 5) + (j.end_time ? '–' + j.end_time.slice(0, 5) : '') : 'ทั้งวัน';
  const step = j.task_id && tasks.find(t => t.id === j.task_id);
  return `<button type="button" class="job-row" data-job="${esc(j.id)}">
    <span class="job-time">${esc(thaiDateShort(j.work_date))}<small>${esc(time)}</small></span>
    <span class="job-main"><span class="job-name">${esc(j.job_title || 'งาน')}</span>${j.work_site ? `<span class="job-sub">${esc(j.work_site)}</span>` : ''}${j.note ? `<span class="job-sub job-note">${esc(j.note)}</span>` : ''}${step ? `<span class="job-step${step.done ? ' is-done' : ''}">${icon(step.done ? 'check' : 'steps')}${esc(step.title)}</span>` : ''}</span>
  </button>`;
}

// รายละเอียดงาน (โหลดรายชื่อสมาชิกก่อน เพื่อแสดงชื่อคนไป)
async function showJob(j) {
  if (!j) return;
  await membersOf(j.project_id);
  openJobDetail(j);
}

// ใช้หลังมีการเปลี่ยนแปลงจากที่อื่น (เช่นบันทึกเงิน / แก้ Project)
export function refreshProjectPage() {
  if (store.currentPage !== 'project' || !pid) return;
  if (!project()) return navigate('projects', { replace: true });
  if (tab === 'overview') renderOverview();
  if (tab === 'money') renderMoney();
  if (tab === 'jobs') renderJobs();
  loadTasks();   // โหลดขั้นตอน + งานที่ผูกใหม่ (เช่นเพิ่งเพิ่มงานให้ขั้นตอน) แล้ววาด hero/ขั้นตอนใหม่
  renderCustomerLine();
}
