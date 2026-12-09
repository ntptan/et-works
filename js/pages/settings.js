// หน้าตั้งค่า — UPGRADE_SPEC 4.7
// บัญชี (เปลี่ยนรหัสผ่าน) · Project (admin) · สมาชิก (admin) · วิธีติดตั้งแอป
import { setLeaveGuard } from '../router.js';
import { sb } from '../supabase.js';
import { icon } from '../icons.js';
import { store, remember, recall } from '../store.js';
import { personName, hasMyName, myName } from '../people.js';
import { openNameEditor } from '../welcome.js';
import { $, esc, money, toast, openSheet, closeSheet, confirmDialog, formSheet, errText, formSnapshot } from '../ui.js';
import { createProject, editProject, deleteProject } from './projects.js';
import { resetScheduleCache } from './schedule.js';
import { loadProjects } from '../app.js';
import { isStandalone, isIOS, canInstall, promptInstall, onInstallChange } from '../pwa.js';
import { renderAudit } from './audit.js';
import { renderBackup } from './backup.js';
import { pushState, enablePush, disablePush, loadPrefs, savePref, sendTestPush } from '../push.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const ROLE_TH = { admin: 'Admin', member: 'Member' };
let ready = false;
let members = [];
let newRole = 'member';
let memberToken = 0;

const adminProjects = () => store.projects.filter(p => store.projectRoles.get(p.id) === 'admin');

// ---------- รหัสผ่าน (ใช้ทั้งหน้าตั้งค่า และตอนกลับมาจากลิงก์ลืมรหัสผ่าน) ----------
export function openNewPassword({ recovery = false } = {}) {
  formSheet({
    title: recovery ? 'ตั้งรหัสผ่านใหม่' : 'เปลี่ยนรหัสผ่าน',
    submitText: 'บันทึกรหัสผ่าน',
    fields: [
      { name: 'pw', label: 'รหัสผ่านใหม่ (อย่างน้อย 6 ตัว)', type: 'password' },
      { name: 'pw2', label: 'ยืนยันรหัสผ่านใหม่', type: 'password' },
    ],
    validate: v => (v.pw.length < 6 ? 'รหัสผ่านต้องมีอย่างน้อย 6 ตัวอักษร' : v.pw !== v.pw2 ? 'รหัสผ่านทั้งสองช่องไม่ตรงกัน' : ''),
    onSubmit: async v => {
      const { error } = await sb.auth.updateUser({ password: v.pw });
      if (error) return 'เปลี่ยนรหัสผ่านไม่สำเร็จ: ' + errText(error);
      toast('เปลี่ยนรหัสผ่านแล้ว', 'success');
    },
  });
  document.querySelectorAll('#sheet input[type=password]').forEach(i => { i.autocomplete = 'new-password'; });
}

// ---------- Project ----------
function renderProjects() {
  const mine = adminProjects();
  $('settingsProjectList').innerHTML = mine.map(p => `
    <button type="button" class="list-row" data-project="${esc(p.id)}">
      <span class="pm-info"><b>${esc(p.name)}</b><span class="muted">งบ ${money(p.budget)}</span></span>
      <span class="chev" aria-hidden="true">›</span>
    </button>`).join('') || '<p class="muted">ยังไม่มี Project</p>';
}

function openProjectActions(p) {
  const sheet = openSheet(`
    <p class="muted">งบ ${money(p.budget)}</p>
    <div class="sheet-actions"><button type="button" class="secondary" data-del>ลบ Project</button><button type="button" data-edit>แก้ชื่อ / งบ</button></div>`,
  { title: p.name });
  sheet.querySelector('[data-edit]').onclick = () => editProject(p);
  sheet.querySelector('[data-del]').onclick = () => deleteProject(p);
}

// ---------- สมาชิก ----------
function fillMemberProject() {
  const mine = adminProjects();
  const sel = $('memberProject');
  const keep = sel.value || recall('settings_project');
  sel.innerHTML = mine.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
  if (mine.some(p => p.id === keep)) sel.value = keep;
}

async function loadMembers() {
  const projectId = $('memberProject').value;
  const host = $('memberList');
  if (!projectId) { host.innerHTML = ''; return; }
  const token = ++memberToken;
  host.innerHTML = '<p class="muted">กำลังโหลด…</p>';
  const { data, error } = await sb.rpc('get_project_members', { p_project_id: projectId });
  if (token !== memberToken) return;
  if (error) { host.innerHTML = `<div class="empty">โหลดรายชื่อสมาชิกไม่สำเร็จ: ${esc(errText(error))}</div>`; return; }
  members = (data || []).sort((a, b) => (a.role === b.role ? personName(a.user_id, a.email).localeCompare(personName(b.user_id, b.email), 'th') : a.role === 'admin' ? -1 : 1));
  const admins = members.filter(m => m.role === 'admin').length;
  host.innerHTML = `<p class="muted small-note left">${members.length} คน · Admin ${admins} คน</p>` + members.map(m => `
    <button type="button" class="list-row" data-user="${esc(m.user_id)}">
      <span class="pm-info"><b>${esc(personName(m.user_id, m.email))}${m.user_id === store.user.id ? ' (ฉัน)' : ''}</b><span class="muted">${esc(m.email)}</span></span>
      <span class="role-badge role-${m.role === 'admin' ? 'admin' : 'member'}">${ROLE_TH[m.role] || esc(m.role)}</span>
    </button>`).join('');
}

const isLastAdmin = m => m.role === 'admin' && members.filter(x => x.role === 'admin').length <= 1;

function openMemberActions(m) {
  const projectId = $('memberProject').value;
  const other = m.role === 'admin' ? 'member' : 'admin';
  const locked = isLastAdmin(m);
  const sheet = openSheet(`
    <p>Role ปัจจุบัน: <b>${ROLE_TH[m.role] || esc(m.role)}</b></p>
    ${locked ? '<p class="muted">นี่คือ Admin คนสุดท้ายของ Project นี้ ต้องเพิ่ม Admin คนอื่นก่อน จึงจะเปลี่ยน role หรือเอาออกได้</p>' : ''}
    <div class="sheet-actions">
      <button type="button" class="secondary" data-remove${locked ? ' disabled' : ''}>เอาออกจาก Project</button>
      <button type="button" data-role${locked ? ' disabled' : ''}>เปลี่ยนเป็น ${ROLE_TH[other]}</button>
    </div>`, { title: personName(m.user_id, m.email) });
  sheet.querySelector('[data-role]').onclick = () => changeRole(projectId, m, other);
  sheet.querySelector('[data-remove]').onclick = () => removeMember(projectId, m);
}

async function changeRole(projectId, m, role) {
  if (isLastAdmin(m)) return toast('ต้องมี Admin อย่างน้อย 1 คนใน Project', 'error');
  const self = m.user_id === store.user.id;
  if (self && role === 'member') {
    const ok = await confirmDialog({ title: 'ลดสิทธิ์ตัวเอง', message: 'คุณจะเปลี่ยนตัวเองเป็น Member ของ Project นี้\nจะไม่เห็นข้อมูลเงินของ Project นี้อีก ต้องให้ Admin คนอื่นเปลี่ยนกลับ', okText: 'เปลี่ยนเป็น Member', danger: true });
    if (!ok) return;
  } else closeSheet();
  const { error } = await sb.from('project_members').update({ role }).eq('project_id', projectId).eq('user_id', m.user_id);
  if (error) return toast('เปลี่ยน role ไม่สำเร็จ: ' + errText(error), 'error');
  toast(`เปลี่ยน ${m.email} เป็น ${ROLE_TH[role]} แล้ว`, 'success');
  await afterMemberChange(self);
}

async function removeMember(projectId, m) {
  if (isLastAdmin(m)) return toast('ต้องมี Admin อย่างน้อย 1 คนใน Project', 'error');
  const self = m.user_id === store.user.id;
  const name = store.projects.find(p => p.id === projectId)?.name || 'Project';
  const ok = await confirmDialog({
    title: 'เอาสมาชิกออก',
    message: `เอา ${m.email} ออกจาก "${name}" ใช่หรือไม่?\nรายการเงินและงานที่เคยบันทึกไว้จะยังอยู่ครบ${self ? '\nคุณจะไม่เห็น Project นี้อีก' : ''}`,
    okText: 'เอาออก', danger: true,
  });
  if (!ok) return;
  const { error } = await sb.from('project_members').delete().eq('project_id', projectId).eq('user_id', m.user_id);
  if (error) return toast('เอาสมาชิกออกไม่สำเร็จ: ' + errText(error), 'error');
  toast(`เอา ${m.email} ออกแล้ว`, 'success');
  await afterMemberChange(self);
}

async function addMember(e) {
  e.preventDefault();
  const out = $('memberMsg');
  out.textContent = '';
  const projectId = $('memberProject').value;
  const email = $('memberEmail').value.trim().toLowerCase();
  if (store.projectRoles.get(projectId) !== 'admin') { out.textContent = 'เฉพาะ Admin ของ Project เท่านั้น'; return; }
  if (!EMAIL_RE.test(email)) { out.textContent = 'กรุณากรอก Email ให้ถูกต้อง'; return; }
  const existing = members.find(m => String(m.email).toLowerCase() === email);
  if (existing && isLastAdmin(existing) && newRole === 'member') { out.textContent = 'ต้องมี Admin อย่างน้อย 1 คนใน Project'; return; }
  const btn = $('addMemberBtn');
  btn.disabled = true;
  const { error } = await sb.rpc('add_project_member', { p_project_id: projectId, p_email: email, p_role: newRole });
  btn.disabled = false;
  if (error) { out.textContent = 'เพิ่มสมาชิกไม่สำเร็จ: ' + errText(error); return; }
  toast(existing ? `เปลี่ยน ${email} เป็น ${ROLE_TH[newRole]} แล้ว` : `เพิ่ม ${email} เป็น ${ROLE_TH[newRole]} แล้ว`, 'success');
  $('memberEmail').value = '';
  await afterMemberChange(email === store.user.email?.toLowerCase());
}

async function afterMemberChange(self) {
  resetScheduleCache();
  if (self) { await loadProjects(); return; } // สิทธิ์ตัวเองเปลี่ยน → โหลดเมนูใหม่ทั้งหมด
  await loadMembers();
}

function setNewRole(role) {
  newRole = role;
  document.querySelectorAll('[data-role-pick]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.rolePick === role)));
}

// ---------- การแจ้งเตือน ----------
const PUSH_TEXT = {
  'ios-install': 'บน iPhone ต้อง<b>ติดตั้งแอปลงหน้าจอโฮมก่อน</b> (iOS 16.4 ขึ้นไป) แล้วเปิดแอปจากไอคอน จึงจะเปิดแจ้งเตือนได้ — ดูวิธีในหัวข้อ "ติดตั้งแอป" ด้านล่าง',
  unsupported: 'เบราว์เซอร์นี้ไม่รองรับการแจ้งเตือน ลองใช้ Chrome (Android) หรือแอปที่ติดตั้งบน iPhone',
  'no-key': 'ผู้ดูแลระบบยังไม่ได้ตั้งค่าการแจ้งเตือน (VAPID key ใน js/config.js)',
  denied: 'การแจ้งเตือนถูกปิดไว้ในเครื่องนี้ — เปิดได้ที่ การตั้งค่าของเครื่อง → แอป/เว็บไซต์ → การแจ้งเตือน แล้วกลับมาหน้านี้',
};

async function renderPush() {
  const box = $('pushBox');
  const state = await pushState();
  $('prefBox').classList.toggle('hidden', state !== 'on');
  if (PUSH_TEXT[state]) { box.innerHTML = `<p class="muted">${PUSH_TEXT[state]}</p>`; return; }
  if (state === 'off') {
    box.innerHTML = '<p class="muted">รับแจ้งเตือนรายการเงิน งานที่ได้รับมอบหมาย และสรุปงานทุกเช้าบนเครื่องนี้</p>' +
      '<button type="button" id="pushOnBtn" class="block">เปิดแจ้งเตือนบนเครื่องนี้</button>';
    $('pushOnBtn').onclick = () => runPush($('pushOnBtn'), enablePush, 'เปิดแจ้งเตือนแล้ว');
    return;
  }
  box.innerHTML = `<p class="install-done">${icon('check')} เปิดแจ้งเตือนบนเครื่องนี้แล้ว</p>` +
    '<div class="btn-row"><button type="button" id="pushTestBtn" class="secondary">ทดสอบแจ้งเตือน</button>' +
    '<button type="button" id="pushOffBtn" class="secondary">ปิดบนเครื่องนี้</button></div>';
  $('pushOffBtn').onclick = () => runPush($('pushOffBtn'), disablePush, 'ปิดแจ้งเตือนบนเครื่องนี้แล้ว');
  $('pushTestBtn').onclick = testPush;
  await renderPrefs();
}

async function runPush(btn, fn, okText) {
  btn.disabled = true;
  try { await fn(); toast(okText, 'success'); }
  catch (e) { toast(e?.message?.startsWith('คุณ') || e?.message?.startsWith('ยัง') ? e.message : 'ทำรายการไม่สำเร็จ: ' + errText(e), 'error'); }
  finally { btn.disabled = false; renderPush(); }
}

async function testPush() {
  const btn = $('pushTestBtn');
  btn.disabled = true;
  try {
    const r = await sendTestPush();
    if (!r?.devices) toast('ไม่พบเครื่องที่เปิดแจ้งเตือน ลองปิดแล้วเปิดใหม่', 'error');
    else toast(`ส่งแล้ว ${r.sent}/${r.devices} เครื่อง — รอสักครู่`, r.sent ? 'success' : 'error');
  } catch (e) {
    toast('ส่งทดสอบไม่สำเร็จ: ' + (/not found|404|failed to send/i.test(e?.message || '') ? 'ยังไม่ได้ deploy Edge Function send-push' : errText(e)), 'error');
  } finally { btn.disabled = false; }
}

async function renderPrefs() {
  document.querySelectorAll('[data-admin-pref]').forEach(el => el.classList.toggle('hidden', !store.isAdmin));
  try {
    const prefs = await loadPrefs();
    document.querySelectorAll('[data-pref]').forEach(el => { el.checked = !!prefs[el.dataset.pref]; });
  } catch (e) { toast('โหลดตัวเลือกแจ้งเตือนไม่สำเร็จ: ' + errText(e), 'error'); }
}

async function onPrefChange(e) {
  const el = e.target.closest('[data-pref]');
  if (!el) return;
  el.disabled = true;
  try { await savePref(el.dataset.pref, el.checked); }
  catch (err) { el.checked = !el.checked; toast('บันทึกไม่สำเร็จ: ' + errText(err), 'error'); }
  finally { el.disabled = false; }
}

// ---------- ติดตั้งแอป ----------
const ICON_SHARE = '<svg class="step-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v12M8 7l4-4 4 4"/><path d="M6 11H5v10h14V11h-1"/></svg>';
const ICON_ADD = '<svg class="step-icon" viewBox="0 0 24 24" aria-hidden="true"><rect x="4" y="4" width="16" height="16" rx="4"/><path d="M12 8v8M8 12h8"/></svg>';
const ICON_MENU = '<svg class="step-icon" viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="5" r="1.6"/><circle cx="12" cy="12" r="1.6"/><circle cx="12" cy="19" r="1.6"/></svg>';

function renderInstall() {
  const box = $('installBox');
  if (isStandalone()) {
    box.innerHTML = `<p class="install-done">${icon('check')} ติดตั้งแล้ว — กำลังใช้งานแบบแอป</p>`;
    return;
  }
  const ios = `<ol class="install-steps">
      <li>${ICON_SHARE}<span>เปิดเว็บนี้ใน <b>Safari</b> แล้วแตะปุ่ม <b>แชร์</b> (สี่เหลี่ยมมีลูกศรขึ้น)</span></li>
      <li>${ICON_ADD}<span>เลื่อนลงแล้วเลือก <b>"เพิ่มไปยังหน้าจอโฮม"</b></span></li>
      <li><img src="icons/apple-touch-icon.png" class="step-app" alt=""><span>แตะ <b>"เพิ่ม"</b> แล้วเปิด ET Works จากไอคอนบนหน้าจอ</span></li>
    </ol>`;
  const android = `<ol class="install-steps">
      <li>${ICON_MENU}<span>เปิดเว็บนี้ใน <b>Chrome</b> แล้วแตะเมนู <b>⋮</b> มุมขวาบน</span></li>
      <li>${ICON_ADD}<span>เลือก <b>"ติดตั้งแอป"</b> หรือ <b>"เพิ่มลงในหน้าจอหลัก"</b></span></li>
    </ol>`;
  if (canInstall()) {
    box.innerHTML = '<p class="muted">ติดตั้งแล้วเปิดได้จากไอคอนบนหน้าจอ เต็มจอ ไม่มีแถบเบราว์เซอร์</p><button type="button" id="installBtn" class="block">ติดตั้งแอป ET Works</button>';
    $('installBtn').onclick = async () => { if (await promptInstall()) toast('กำลังติดตั้ง…', 'success'); };
  } else if (isIOS()) {
    box.innerHTML = '<h3>iPhone / iPad</h3>' + ios;
  } else {
    box.innerHTML = '<h3>Android (Chrome)</h3>' + android + '<h3>iPhone (Safari)</h3>' + ios;
  }
}

// "อยู่ใน 6 Project · Admin ทั้งหมด" อ่านง่ายกว่า "Admin 6 Project · สมาชิก 6 Project"
function roleText(total, admins) {
  if (!total) return 'ยังไม่มี Project';
  const role = admins === total ? 'Admin ทั้งหมด' : admins ? `Admin ${admins} Project` : 'Member';
  return `อยู่ใน ${total} Project · ${role}`;
}

// ---------- ข้อมูลบริษัท (หัวใบเสนอราคา / ใบแจ้งหนี้) ----------
const COMPANY_FIELDS = [
  ['name', 'ชื่อบริษัท', 'input'], ['address', 'ที่อยู่', 'textarea'], ['tax_id', 'เลขประจำตัวผู้เสียภาษี', 'input'],
  ['branch', 'สาขา (ว่าง = สำนักงานใหญ่)', 'input'],
  ['phone', 'เบอร์โทร', 'input'], ['email', 'อีเมล', 'input'], ['bank', 'บัญชีรับโอน (แสดงในใบแจ้งหนี้)', 'textarea'],
];
async function renderCompany() {
  const box = $('companyBox');
  const { data, error } = await sb.from('company_info').select('*').maybeSingle();
  if (error) {
    const missing = /company_info/.test(error.message || '') && /exist|schema cache/i.test(error.message || '');
    box.innerHTML = `<p class="muted">${esc(missing ? 'ยังไม่ได้เปิดระบบเอกสารใน Supabase (รัน migration 20261218100000 ก่อน)' : 'โหลดข้อมูลบริษัทไม่สำเร็จ: ' + errText(error))}</p>`;
    return;
  }
  const c = data || {};
  box.innerHTML = `<form id="companyForm" class="sheet-form" novalidate>
    ${COMPANY_FIELDS.map(([k, label, tag]) => `<label class="sheet-field" for="co_${k}"><span>${esc(label)}</span>${tag === 'textarea'
      ? `<textarea id="co_${k}" rows="2" maxlength="500">${esc(c[k] || '')}</textarea>`
      : `<input id="co_${k}" maxlength="200"${k === 'phone' ? ' type="tel" inputmode="tel"' : k === 'email' ? ' type="email" inputmode="email"' : k === 'tax_id' ? ' inputmode="numeric"' : ''} value="${esc(c[k] || '')}">`}</label>`).join('')}
    ${'vat_registered' in c || !data ? `<label class="switch-row"><span><b>จดทะเบียน VAT แล้ว</b><small>เปิด = ออก "ใบเสร็จรับเงิน/ใบกำกับภาษี" · ปิด = ออก "ใบเสร็จรับเงิน" ไม่มี VAT</small></span><input id="co_vat" type="checkbox" role="switch"${c.vat_registered ? ' checked' : ''}></label>` : ''}
    <div class="error" role="alert"></div>
    <button type="submit" class="block">บันทึกข้อมูลบริษัท</button>
  </form>`;
  const form = $('companyForm');
  // แก้ข้อมูลบริษัทแล้วยังไม่บันทึก → ถามก่อนออกจากหน้าตั้งค่า
  let base = formSnapshot(form);
  setLeaveGuard(() => form.isConnected && formSnapshot(form) !== base);
  form.onsubmit = async e => {
    e.preventDefault();
    const fields = COMPANY_FIELDS.filter(([k]) => k !== 'branch' || 'branch' in c || !data);
    const payload = { id: true, ...Object.fromEntries(fields.map(([k]) => [k, form.querySelector('#co_' + k).value.trim() || null])) };
    const vat = form.querySelector('#co_vat');
    if (vat) payload.vat_registered = vat.checked;
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    const { error: err } = await sb.from('company_info').upsert(payload);
    btn.disabled = false;
    form.querySelector('.error').textContent = err ? 'บันทึกไม่สำเร็จ: ' + errText(err) : '';
    if (!err) { base = formSnapshot(form); toast('บันทึกข้อมูลบริษัทแล้ว', 'success'); }
  };
}

// ---------- render ----------
export async function renderSettings() {
  if (!ready) bind();
  renderInstall();
  renderPush();
  $('userRole').textContent = roleText(store.projects.length, adminProjects().length);
  const admin = store.isAdmin;
  $('settingsProjects').classList.toggle('hidden', !admin);
  $('settingsMembers').classList.toggle('hidden', !admin);
  $('settingsAudit').classList.toggle('hidden', !admin);
  $('settingsBackup').classList.toggle('hidden', !admin);
  $('settingsCustomers').classList.toggle('hidden', !admin);
  $('settingsCompany').classList.toggle('hidden', !admin);
  document.querySelectorAll('.set-admin-title, .set-admin-group').forEach(el => el.classList.toggle('hidden', !admin));
  if (!admin) return;
  renderBackup();
  renderCompany();
  renderProjects();
  fillMemberProject();
  await Promise.all([loadMembers(), renderAudit(adminProjects())]);
}

function bind() {
  ready = true;
  onInstallChange(() => { if (store.currentPage === 'settings') renderInstall(); });
  $('prefBox').addEventListener('change', onPrefChange);
  $('changePwBtn').onclick = () => openNewPassword();
  $('editNameBtn').onclick = () => openNameEditor(hasMyName() ? myName() : '');
  // เปลี่ยนชื่อเล่นแล้ว: รายชื่อสมาชิกที่เปิดอยู่ใช้ชื่อใหม่
  window.addEventListener('et:names-changed', () => { if (store.currentPage === 'settings') loadMembers(); });
  $('newProjectBtn').onclick = createProject;
  $('settingsProjectList').onclick = e => {
    const row = e.target.closest('[data-project]');
    const p = row && store.projects.find(x => x.id === row.dataset.project);
    if (p) openProjectActions(p);
  };
  $('memberProject').onchange = () => { remember('settings_project', $('memberProject').value); loadMembers(); };
  $('memberList').onclick = e => {
    const row = e.target.closest('[data-user]');
    const m = row && members.find(x => x.user_id === row.dataset.user);
    if (m) openMemberActions(m);
  };
  document.querySelectorAll('[data-role-pick]').forEach(b => { b.onclick = () => setNewRole(b.dataset.rolePick); });
  $('addMemberForm').onsubmit = addMember;
}
