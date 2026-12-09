// หน้ารายละเอียด Project (#/project?id=...) — ความคืบหน้า (ขั้นตอนงาน) · การเงิน + เงินค้างรับ · งาน
import { sb } from '../supabase.js';
import { icon } from '../icons.js';
import { store, remember, recall } from '../store.js';
import { $, esc, money, signedMoney, thaiDate, thaiDateShort, toISODate, toast, openSheet, closeSheet, confirmDialog, errText } from '../ui.js';
import { navigate } from '../router.js';
import { refreshProjects } from '../app.js';
import { isDone, percentOf, TEMPLATES, loadOpenReceivables, todayISO } from '../progress.js';
import { openReceivableForm, receive, recvRow } from './receivables.js';
import { openMoneyFor } from './money.js';
import { openJobForm } from './jobform.js';
import { goToDate } from './schedule.js';

let pid = null;
let tasks = [];
let names = new Map();   // user_id → ชื่อสั้น (จาก email)
let tab = 'tasks';
let reorder = false;
let token = 0;

const project = () => store.projects.find(p => p.id === pid);
const isAdmin = () => store.projectRoles.get(pid) === 'admin';
const short = email => (email || '').split('@')[0];
const shortDate = iso => thaiDateShort(toISODate(new Date(iso)));

// ---------- เข้าหน้า ----------
export async function renderProjectPage() {
  const m = location.hash.match(/[?&]id=([^&]+)/);
  const id = m ? decodeURIComponent(m[1]) : recall('project_view');
  let p = store.projects.find(x => x.id === id);
  // Project ใหม่ที่แอปยังไม่รู้จัก (สร้าง/เพิ่มสิทธิ์หลังเปิดแอป) → โหลดรายชื่อใหม่ก่อน
  if (!p && id && await refreshProjects()) p = store.projects.find(x => x.id === id);
  if (!p) {
    toast('ไม่พบ Project นี้ หรือคุณไม่ได้เป็นสมาชิก', 'error');
    navigate(store.isAdmin ? 'home' : 'schedule', { replace: true });
    return;
  }
  if (pid !== id) { tab = 'tasks'; reorder = false; tasks = []; }
  pid = id;
  remember('project_view', id);
  $('pageTitle').textContent = p.name;
  $('pageTitleSmall').textContent = p.name;
  document.title = p.name + ' · ET Works';
  $('pdBack').href = store.isAdmin ? '#/home' : '#/schedule';
  $('pdTabs').querySelector('[data-tab="money"]').classList.toggle('hidden', !isAdmin());
  if (tab === 'money' && !isAdmin()) tab = 'tasks';
  bindOnce();
  showTab(tab);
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
  // ปุ่ม "กลับ": ถ้ามาจากหน้าอื่นในแอป ย้อนกลับแบบเดียวกับปุ่ม back ของมือถือ
  $('pdBack').onclick = e => {
    if (store.projectFromApp) { e.preventDefault(); store.projectFromApp = false; history.back(); }
  };
  $('pdTasksPane').onclick = onTasksClick;
  $('pdMoneyPane').onclick = onMoneyClick;
  $('pdJobsPane').onclick = onJobsClick;
}

function showTab(name) {
  tab = name;
  $('pdTabs').querySelectorAll('[data-tab]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.tab === name)));
  for (const [key, el] of [['tasks', 'pdTasksPane'], ['money', 'pdMoneyPane'], ['jobs', 'pdJobsPane']]) $(el).classList.toggle('hidden', key !== name);
  if (name === 'money') renderMoney();
  if (name === 'jobs') renderJobs();
}

// ---------- ขั้นตอนงาน ----------
async function loadTasks() {
  const my = ++token;
  if (!tasks.length) $('pdTasksPane').innerHTML = '<p class="muted pd-loading">กำลังโหลด…</p>';
  const [{ data, error }, members] = await Promise.all([
    sb.from('project_tasks').select('*').eq('project_id', pid).order('sort').order('created_at'),
    sb.rpc('get_project_members', { p_project_id: pid }),
  ]);
  if (my !== token) return;
  if (error) {
    const missing = /project_tasks/.test(error.message || '') && /exist|schema cache/i.test(error.message || '');
    $('pdTasksPane').innerHTML = `<div class="empty"><p>${esc(missing ? 'ยังไม่ได้เปิดระบบความคืบหน้าใน Supabase (รัน migration 20261217100000 ก่อน)' : 'โหลดขั้นตอนงานไม่สำเร็จ: ' + errText(error))}</p></div>`;
    renderHero();
    return;
  }
  names = new Map((members.data || []).map(x => [x.user_id, short(x.email)]));
  tasks = data || [];
  renderHero();
  renderTasks();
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
  $('pdStatus').className = 'status-pill' + (isDone(p) ? ' is-done' : '');
}

function taskRow(t, { moveUp = false, moveDown = false } = {}) {
  const meta = t.done
    ? [t.done_at ? shortDate(t.done_at) : '', names.get(t.done_by) || ''].filter(Boolean).join(' · ')
    : '';
  const note = t.note ? `<span class="task-note">${esc(t.note)}</span>` : '';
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
      <span class="task-title">${esc(t.title)}</span>${meta ? `<span class="task-meta">${esc(meta)}</span>` : ''}${note}
    </button>${move}
  </li>`;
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
    pane.insertAdjacentHTML('beforeend', statusActions());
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
  pane.innerHTML = body + tools + statusActions();
}

function statusActions() {
  if (!isAdmin()) return '';
  return isDone(project())
    ? '<button type="button" class="secondary block pd-status-btn" data-reopen>เปิด Project อีกครั้ง</button>'
    : '<button type="button" class="secondary block pd-status-btn" data-close>ปิด Project (เสร็จแล้ว)</button>';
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
  if ('close' in d) return setStatus('done');
  if ('reopen' in d) return setStatus('active');
}

async function toggleTask(id) {
  const t = tasks.find(x => x.id === id);
  if (!t) return;
  const next = !t.done;
  Object.assign(t, { done: next, done_at: next ? new Date().toISOString() : null, done_by: next ? store.user.id : null });
  renderHero(); renderTasks();
  const { data, error } = await sb.from('project_tasks').update({ done: next }).eq('id', id).select().single();
  if (error) {
    toast('บันทึกไม่สำเร็จ: ' + errText(error), 'error');
    return loadTasks();
  }
  Object.assign(t, data);
  renderHero(); renderTasks();
  if (next) maybeAskClose();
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
  const doneText = t.done
    ? `เสร็จเมื่อ ${t.done_at ? thaiDate(toISODate(new Date(t.done_at))) : '–'}${names.get(t.done_by) ? ' โดย ' + names.get(t.done_by) : ''}`
    : 'ยังไม่เสร็จ';
  const sheet = openSheet(`<form class="sheet-form" novalidate>
      ${admin
        ? `<label class="sheet-field" for="taskTitle"><span>ชื่อขั้นตอน</span><input id="taskTitle" value="${esc(t.title)}" maxlength="200"></label>`
        : ''}
      <p class="muted">${esc(doneText)}</p>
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
  sheet.querySelector('[data-done]').onclick = () => { closeSheet(); toggleTask(t.id); };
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

// ---------- การเงิน (Admin) ----------
async function renderMoney() {
  const pane = $('pdMoneyPane');
  if (!isAdmin()) { pane.innerHTML = ''; return; }
  const my = token;
  pane.innerHTML = '<p class="muted pd-loading">กำลังโหลด…</p>';
  const [tx, recv, done] = await Promise.all([
    sb.from('transactions').select('type,amount').eq('project_id', pid),
    loadOpenReceivables(pid),
    sb.from('receivables').select('*').eq('project_id', pid).eq('status', 'received').order('received_at', { ascending: false }).limit(5),
  ]);
  if (my !== token || tab !== 'money') return;
  if (tx.error) { pane.innerHTML = `<div class="empty"><p>${esc('โหลดข้อมูลเงินไม่สำเร็จ: ' + errText(tx.error))}</p></div>`; return; }
  const sum = { income: 0, expense: 0, investment: 0 };
  (tx.data || []).forEach(t => { sum[t.type] = (sum[t.type] || 0) + Number(t.amount || 0); });
  const profit = sum.income - sum.expense;
  const p = project();
  const budget = Number(p.budget) || 0;
  const budgetPct = budget > 0 ? Math.round((sum.expense / budget) * 100) : null;
  const openSum = recv.rows.reduce((s, r) => s + Number(r.amount), 0);
  pane.innerHTML = `
    <div class="pd-stats">
      <div class="stat"><span>รายรับ</span><b class="money-positive">${money(sum.income)}</b></div>
      <div class="stat"><span>รายจ่าย</span><b class="money-negative">${money(sum.expense)}</b></div>
      <div class="stat"><span>กำไร</span><b class="${profit >= 0 ? 'profit-positive' : 'profit-negative'}">${signedMoney(profit)}</b></div>
      <div class="stat"><span>${budget > 0 ? 'ใช้งบไป' : 'งบประมาณ'}</span><b>${budget > 0 ? budgetPct + '%' : 'ไม่ได้ตั้ง'}</b></div>
      ${sum.investment ? `<div class="stat stat-invest"><span>เงินลงทุน</span><b class="money-invest">${money(sum.investment)}</b></div>` : ''}
    </div>
    <button type="button" class="secondary block" data-money>ดูรายการเงินของ Project นี้</button>

    <div class="section-head"><h2>เงินค้างรับ</h2><span class="muted">${recv.rows.length ? money(openSum) : ''}</span></div>
    ${recv.error ? `<p class="alert is-over">${esc(missingText(recv.error, 'โหลดเงินค้างรับไม่สำเร็จ: '))}</p>` : ''}
    ${recv.rows.length ? `<ul class="recv-list">${recv.rows.map(r => recvRow(r)).join('')}</ul>` : (recv.error ? '' : '<p class="muted pd-note">ไม่มีเงินค้างรับ</p>')}
    <button type="button" class="secondary block" data-recv-add>+ เพิ่มเงินค้างรับ</button>
    ${done.data?.length ? `<details class="done-box"><summary>ได้รับแล้วล่าสุด (${done.data.length})</summary><ul class="recv-list">${done.data.map(r => recvRow(r)).join('')}</ul></details>` : ''}`;
}

const missingText = (error, prefix) => (/receivables/.test(error.message || '') && /exist|schema cache/i.test(error.message || '')
  ? 'ยังไม่ได้เปิดระบบเงินค้างรับใน Supabase (รัน migration 20261217100000 ก่อน)'
  : prefix + errText(error));


async function onMoneyClick(e) {
  const el = e.target.closest('button');
  if (!el) return;
  const d = el.dataset;
  if ('money' in d) return openMoneyFor(pid);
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
  const row = j => {
    const time = j.start_time ? j.start_time.slice(0, 5) + (j.end_time ? '–' + j.end_time.slice(0, 5) : '') : 'ทั้งวัน';
    return `<button type="button" class="job-row" data-date="${esc(j.work_date)}">
      <span class="job-time">${esc(thaiDateShort(j.work_date))}<small>${esc(time)}</small></span>
      <span class="job-main"><span class="job-name">${esc(j.job_title || 'งาน')}</span>${j.work_site ? `<span class="job-sub">${esc(j.work_site)}</span>` : ''}</span>
    </button>`;
  };
  pane.innerHTML = `
    <div class="section-head"><h2>งานที่จะถึง</h2><span class="muted">${next.data.length} งาน</span></div>
    ${next.data.length ? `<section class="tx-group">${next.data.map(row).join('')}</section>` : '<p class="muted pd-note">ยังไม่มีงานที่จะถึง</p>'}
    <button type="button" class="secondary block" data-job-add>+ เพิ่มงานใน Project นี้</button>
    ${past.data.length ? `<div class="section-head"><h2>งานที่ผ่านมา</h2></div><section class="tx-group">${past.data.map(row).join('')}</section>` : ''}`;
}

function onJobsClick(e) {
  const add = e.target.closest('[data-job-add]');
  if (add) return openJobForm(null, { projectId: pid, date: todayISO() });
  const j = e.target.closest('[data-date]');
  if (j) { goToDate(j.dataset.date); navigate('schedule'); }
}

// ใช้หลังมีการเปลี่ยนแปลงจากที่อื่น (เช่นบันทึกเงิน / แก้ Project)
export function refreshProjectPage() {
  if (store.currentPage !== 'project' || !pid) return;
  if (tab === 'money') renderMoney();
  if (tab === 'jobs') renderJobs();
  renderHero();
}
