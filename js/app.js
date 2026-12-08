// จุดเริ่มต้นของแอป: auth, โหลด project/สิทธิ์, สลับหน้า
import { sb } from './supabase.js';
import { store, remember, recall } from './store.js';
import { $, toast, errText } from './ui.js';
import { ROUTES, startRouter, navigate, initialRoute } from './router.js';
import { renderHome } from './pages/home.js';
import { renderDashboard } from './pages/report.js';
import { initMoney, refresh, createProject, createSampleProject, openQuickAdd } from './pages/money.js';
import { initSchedule, loadScheduleProject, loadTeamMembers, isScheduleReady, focusJobForm } from './pages/schedule.js';

let mode = 'login';
let loadedUserId = null;
let loadingUserId = null;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function authMsg(t) { $('authMsg').textContent = t || ''; }

// ---------- สลับหน้า ----------
// ใช้จากหน้าอื่น: ไปหน้าที่ต้องการผ่าน router
export function showPage(page) { navigate(page); }

// router เรียกฟังก์ชันนี้ทุกครั้งที่ hash เปลี่ยน
function renderRoute(name) {
  for (const [key, r] of Object.entries(ROUTES)) $(r.area).classList.toggle('hidden', key !== name);
  document.querySelectorAll('.nav-item').forEach(a => {
    if (a.dataset.route === name) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  $('pageTitle').textContent = ROUTES[name].title;
  document.title = ROUTES[name].title + ' · ET Works';
  $('fabAdd').setAttribute('aria-label', name === 'schedule' || !store.isAdmin ? 'เพิ่มงาน' : 'เพิ่มรายการเงิน');
  window.scrollTo(0, 0);
  if (name === 'home') renderHome();
  if (name === 'report') renderDashboard();
  if (name === 'schedule') initSchedule();
}

// ปุ่ม + : หน้าตารางงาน (หรือ member) = เพิ่มงาน, หน้าอื่น = เพิ่มรายการเงิน
async function onAdd() {
  if (store.currentPage === 'schedule' || !store.isAdmin) {
    if (store.currentPage !== 'schedule') navigate('schedule');
    await initSchedule();
    focusJobForm();
    return;
  }
  openQuickAdd();
}

// เมนูตามสิทธิ์: member เห็นแค่ตารางงาน + ตั้งค่า
function renderNavForRole() {
  document.querySelectorAll('.nav-item[data-admin]').forEach(a => a.classList.toggle('hidden', !store.isAdmin));
  $('app').classList.toggle('is-member', !store.isAdmin);
  $('fabAdd').querySelector('.nav-add-label').textContent = store.isAdmin ? 'เพิ่มรายการ' : 'เพิ่มงาน';
}

// ---------- Project ----------
function renderAdminTools() {
  $('teamAdminPanel').classList.toggle('hidden', store.currentProjectRole !== 'admin');
}

export async function selectProject(id) {
  const p = store.projects.find(x => x.id === id);
  if (!p) return;
  store.currentProject = p;
  store.currentProjectRole = store.projectRoles.get(id) || 'member';
  renderAdminTools();
  remember('project', id);
  if ($('projectSelect').value !== id) $('projectSelect').value = id;
  $('projectName').textContent = p.name;
  // member ไม่มีสิทธิ์ดูเงิน ไม่ต้องโหลด
  if (store.isAdmin) { await refresh(); renderHome(); }
  if (isScheduleReady() && store.currentPage === 'schedule') await loadScheduleProject();
}

export async function loadProjects() {
  const { data: rows, error: roleError } = await sb.from('project_members').select('project_id,role').eq('user_id', store.user.id);
  if (roleError) return toast('โหลดสิทธิ์สมาชิกไม่สำเร็จ: ' + errText(roleError), 'error');
  store.projectRoles = new Map((rows || []).map(x => [x.project_id, x.role]));
  store.isAdmin = (rows || []).some(x => x.role === 'admin');

  const { data, error } = await sb.from('projects').select('*').order('created_at', { ascending: true });
  if (error) return toast('โหลด Project ไม่สำเร็จ: ' + errText(error), 'error');
  store.projects = data || [];

  const sel = $('projectSelect');
  sel.innerHTML = '';
  if (!store.projects.length) {
    store.currentProject = null;
    store.currentProjectRole = null;
    $('projectName').textContent = 'ยังไม่มี Project ที่ได้รับมอบหมาย';
    renderAdminTools();
    renderNavForRole();
    navigate(initialRoute(), { replace: true });
    return;
  }
  store.projects.forEach(p => {
    const o = document.createElement('option');
    o.value = p.id;
    o.textContent = p.name;
    sel.appendChild(o);
  });
  const saved = recall('project');
  const chosen = store.projects.find(p => p.id === saved) || store.projects[0];
  sel.value = chosen.id;
  await selectProject(chosen.id);
  renderNavForRole();
  // ลิงก์เก่า schedule.html ส่งมาที่ #/schedule ก็ใช้ได้
  navigate(initialRoute(), { replace: true });
}

async function addTeamMember() {
  const email = $('teamMemberEmail').value.trim().toLowerCase();
  const role = $('teamMemberRole').value;
  const out = $('teamAdminMsg');
  out.textContent = '';
  if (!store.currentProject || store.currentProjectRole !== 'admin') { out.textContent = 'เฉพาะ Admin ของ Project เท่านั้น'; return; }
  if (!EMAIL_RE.test(email)) { out.textContent = 'กรุณากรอก Email สมาชิกให้ถูกต้อง'; return; }
  const btn = $('addTeamMemberBtn');
  btn.disabled = true;
  const { error } = await sb.rpc('add_project_member', { p_project_id: store.currentProject.id, p_email: email, p_role: role });
  btn.disabled = false;
  if (error) { out.textContent = 'เพิ่มสมาชิกไม่สำเร็จ: ' + errText(error); return; }
  toast('เพิ่มสมาชิก ' + email + ' แล้ว', 'success');
  $('teamMemberEmail').value = '';
  await loadTeamMembers();
}

// ---------- Auth ----------
function setMode(m) {
  mode = m;
  const login = m === 'login';
  $('authTitle').textContent = login ? 'เข้าสู่ระบบ' : 'สมัครสมาชิก';
  $('authBtn').textContent = login ? 'เข้าสู่ระบบ' : 'สมัครสมาชิก';
  $('loginTab').classList.toggle('secondary', !login);
  $('signupTab').classList.toggle('secondary', login);
  $('loginTab').setAttribute('aria-pressed', String(login));
  $('signupTab').setAttribute('aria-pressed', String(!login));
  $('password').autocomplete = login ? 'current-password' : 'new-password';
  $('password').setAttribute('minlength', '6');
  authMsg('');
}

async function resendConfirmation() {
  const email = $('email').value.trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return authMsg('กรุณากรอก Email ให้ถูกต้องก่อนส่งลิงก์ยืนยัน');
  const btn = $('resendConfirmBtn');
  btn.disabled = true;
  try {
    const { error } = await sb.auth.resend({ type: 'signup', email });
    if (error) {
      const text = error.message || '';
      return authMsg(/rate limit/i.test(text)
        ? 'ส่งอีเมลบ่อยเกินกำหนด กรุณารอสักครู่แล้วลองใหม่ หรือให้ผู้ดูแลระบบตรวจสอบ SMTP'
        : 'ส่งอีเมลยืนยันไม่สำเร็จ: ' + errText(error));
    }
    authMsg('ส่งลิงก์ยืนยันไปที่ ' + email + ' แล้ว กรุณาตรวจสอบ Inbox และ Spam');
  } catch (e) {
    authMsg('ส่งอีเมลไม่สำเร็จ: ' + errText(e));
  } finally {
    btn.disabled = false;
  }
}

async function auth() {
  authMsg('');
  $('resendConfirmBtn').classList.add('hidden');
  const email = $('email').value.trim().toLowerCase(), password = $('password').value;
  if (!email || !password) return authMsg('กรอก Email และ Password ก่อน');
  if (!EMAIL_RE.test(email)) return authMsg('รูปแบบ Email ไม่ถูกต้อง');
  if (password.length < 6) return authMsg('Password ต้องมีอย่างน้อย 6 ตัวอักษร');
  const btn = $('authBtn');
  btn.disabled = true;
  try {
    const r = mode === 'login'
      ? await sb.auth.signInWithPassword({ email, password })
      : await sb.auth.signUp({ email, password });
    if (r.error) {
      authMsg(errText(r.error));
      if (mode === 'login' && /email not confirmed/i.test(r.error.message || '')) $('resendConfirmBtn').classList.remove('hidden');
      return;
    }
    if (mode === 'signup') {
      authMsg(r.data?.session
        ? 'สมัครสมาชิกสำเร็จ! บัญชีนี้จะปรากฏในรายชื่อ Work Schedules ของทุก Project อัตโนมัติ'
        : 'สมัครสมาชิกสำเร็จ กรุณายืนยัน Email บัญชีจะถูกเพิ่มเป็นสมาชิกทั่วไปในทุก Project อัตโนมัติ');
    }
  } catch (e) {
    authMsg('ไม่สามารถสมัคร/เข้าสู่ระบบได้: ' + errText(e));
  } finally {
    btn.disabled = false;
  }
}

function renderAuth() {
  const u = store.user;
  $('auth').classList.toggle('hidden', !!u);
  $('app').classList.toggle('hidden', !u);
  const email = u?.email || '';
  const initial = email ? email[0] : '';
  $('userEmail').textContent = email;
  $('avatarBtn').textContent = initial;
  $('settingsAvatar').textContent = initial;
  if (u) $('avatarBtn').setAttribute('aria-label', 'ตั้งค่าบัญชี ' + email);
}

async function syncSignedInUser(nextUser) {
  store.user = nextUser || null;
  renderAuth();
  if (!store.user) { loadedUserId = null; loadingUserId = null; return; }
  const id = store.user.id;
  if (loadedUserId === id || loadingUserId === id) return;
  loadingUserId = id;
  try {
    await loadProjects();
    loadedUserId = id;
  } finally {
    if (loadingUserId === id) loadingUserId = null;
  }
}

// ---------- ผูก event ----------
function bindEvents() {
  $('loginTab').onclick = () => setMode('login');
  $('signupTab').onclick = () => setMode('signup');
  $('authBtn').onclick = auth;
  $('resendConfirmBtn').onclick = resendConfirmation;
  $('logoutBtn').onclick = async () => {
    const { error } = await sb.auth.signOut();
    if (error) toast('ออกจากระบบไม่สำเร็จ: ' + errText(error), 'error');
  };
  $('addTeamMemberBtn').onclick = addTeamMember;
  $('fabAdd').onclick = onAdd;
  initMoney();
  startRouter(renderRoute);

  // ปุ่มที่ใช้ data-go="page" / data-action="..." ใน index.html
  const actions = { createProject, createSampleProject };
  document.addEventListener('click', e => {
    const go = e.target.closest('[data-go]');
    if (go) { showPage(go.dataset.go); return; }
    const act = e.target.closest('[data-action]');
    if (act && actions[act.dataset.action]) actions[act.dataset.action]();
  });

  // จำหน้าปัจจุบันเมื่อสลับแอป และกลับมาหน้าเดิม
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && store.user) {
      remember('page', store.currentPage);
      if (store.currentProject) remember('project', store.currentProject.id);
    }
  });
}

function init() {
  if (!sb) {
    authMsg('ยังไม่ได้ตั้งค่าการเชื่อมต่อ Supabase — ผู้ดูแลระบบต้องใส่ค่าในไฟล์ js/config.js');
    $('authBtn').disabled = true;
    return;
  }
  bindEvents();
  sb.auth.onAuthStateChange((event, s) => {
    if (event === 'SIGNED_OUT') { syncSignedInUser(null); return; }
    if (['INITIAL_SESSION', 'SIGNED_IN', 'USER_UPDATED'].includes(event)) syncSignedInUser(s?.user || null);
  });
  sb.auth.getSession().then(({ data }) => syncSignedInUser(data.session?.user || null));
}

init();
