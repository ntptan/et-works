// จุดเริ่มต้นของแอป: auth, โหลด project/สิทธิ์, สลับหน้า
import { sb } from './supabase.js';
import { store, remember, recall } from './store.js';
import { $, toast, errText } from './ui.js';
import { ROUTES, startRouter, navigate, initialRoute, allowed as allowedRoute } from './router.js';
import { renderHome } from './pages/home.js';
import { renderDashboard } from './pages/report.js';
import { initMoney, reloadMoney } from './pages/money.js';
import { createProject, createSampleProject } from './pages/projects.js';
import { initSchedule, openNewJob, resetScheduleCache, goToDate, reloadSchedule } from './pages/schedule.js';
import { renderSettings, openNewPassword } from './pages/settings.js';
import { renderProjectPage, refreshProjectPage } from './pages/project.js';
import { renderProjectList } from './pages/projectlist.js';
import { renderReceivablesPage } from './pages/recvpage.js';
import { renderQuotes, renderQuoteEditor } from './pages/quotes.js';
import { renderCustomers } from './pages/customers.js';
import { renderPrices } from './pages/prices.js';
import { renderStock } from './pages/stock.js';
import { renderCustomerPage } from './pages/customer.js';
import { renderDoc } from './pages/doc.js';
import { openCreateMenu } from './pages/create.js';
import { thaiDate, toISODate } from './ui.js';
import { initPwa } from './pwa.js';
import { detachDeviceOnLogout } from './push.js';
import { loadNames, myName } from './people.js';
import { maybeWelcome } from './welcome.js';

let mode = 'login';
let loadedUserId = null;
let loadingUserId = null;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// ok = true → ข้อความแจ้งผลสำเร็จ (สีเขียว) แทนข้อความ error
function authMsg(t, ok = false) {
  $('authMsg').textContent = t || '';
  $('authMsg').classList.toggle('is-ok', ok);
}

// ---------- สลับหน้า ----------
// ใช้จากหน้าอื่น: ไปหน้าที่ต้องการผ่าน router
export function showPage(page) { navigate(page); }

// หัวหน้า (แถบสีกรมท่า): ชื่อหน้า + บรรทัดรองเล็ก ๆ ด้านบน — หน้าอื่นเรียกเปลี่ยนเองได้
export function setPageTitle(title, sub = '') {
  $('pageTitle').textContent = title;
  // ชื่อยาว (เช่นชื่อ Project) → ตัวเล็กลง ไม่ให้แถบหัวสูงจนดันเนื้อหา
  $('pageTitle').classList.toggle('is-long', String(title).length > 16);
  $('pageTitleSmall').textContent = title;
  $('pageSub').textContent = sub;
  $('pageSub').classList.toggle('hidden', !sub);
  document.title = title + ' · ET Works';
}

// แถบแท็บบนของแต่ละหมวด (หน้าในหมวดเดียวกัน สลับได้ในแตะเดียว)
export const TAB_GROUPS = {
  work: [['schedule', 'ตารางงาน'], ['projects', 'Project'], ['stock', 'สต็อก']],
  sales: [['quotes', 'เสนอราคา'], ['receivables', 'เก็บเงิน'], ['customers', 'ลูกค้า'], ['prices', 'ราคา']],
  money: [['money', 'รายการ'], ['report', 'รายงาน']],
};
const tabGroupOf = name => Object.keys(TAB_GROUPS).find(g => TAB_GROUPS[g].some(([k]) => k === name));

// ปุ่มเมนูล่างของหมวด → เปิดแท็บที่ใช้ล่าสุดในหมวดนั้น
function updateNavTargets() {
  document.querySelectorAll('.nav-item[data-route]').forEach(a => {
    const tabs = TAB_GROUPS[a.dataset.route];
    if (!tabs) return;
    const last = recall('tab_' + a.dataset.route);
    a.href = '#/' + (tabs.some(([k]) => k === last) ? last : tabs[0][0]);
  });
}
let inAppNavs = 0;   // จำนวนครั้งที่เปลี่ยนหน้าในแอป → ปุ่มกลับใช้ history.back() ได้

// router เรียกฟังก์ชันนี้ทุกครั้งที่ hash เปลี่ยน
function renderRoute(name) {
  const r = ROUTES[name];
  inAppNavs++;
  for (const [key, x] of Object.entries(ROUTES)) $(x.area).classList.toggle('hidden', key !== name);
  const navKey = r.group || name;
  document.querySelectorAll('.nav-item').forEach(a => {
    if (a.dataset.route === navKey) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  const tg = tabGroupOf(name);
  const tabs = $('groupTabs');
  tabs.classList.toggle('hidden', !tg);
  if (tg) {
    remember('tab_' + tg, name);
    tabs.setAttribute('aria-label', 'หมวด' + ROUTES[name].title);
    tabs.innerHTML = TAB_GROUPS[tg].filter(([k]) => allowedRoute(k)).map(([k, l]) =>
      `<a href="#/${k}" data-tab-route="${k}"${k === name ? ' aria-current="page"' : ''}>${l}</a>`).join('');
  }
  updateNavTargets();
  setPageTitle(r.title, name === 'home' ? thaiDate(toISODate(new Date())) : '');
  $('backBtn').classList.toggle('hidden', !r.back);
  if (r.back) $('backBtn').href = '#/' + r.back;
  $('topMore').classList.add('hidden');   // หน้า Project เปิดเอง
  $('app').dataset.page = name;
  $('fabAdd').setAttribute('aria-label', !store.isAdmin ? 'เพิ่มงาน' : 'สร้างใหม่');
  window.scrollTo(0, 0);
  if (name === 'home') renderHome();
  if (name === 'projects') renderProjectList();
  if (name === 'money') reloadMoney();
  if (name === 'receivables') renderReceivablesPage();
  if (name === 'quotes') renderQuotes();
  if (name === 'quote') renderQuoteEditor();
  if (name === 'customers') renderCustomers();
  if (name === 'prices') renderPrices();
  if (name === 'stock') renderStock();
  if (name === 'customer') renderCustomerPage();
  if (name === 'doc') renderDoc();
  if (name === 'report') renderDashboard();
  if (name === 'schedule') {
    // ลิงก์จากแจ้งเตือน เช่น #/schedule?date=2026-12-08 → เปิดที่วันนั้น
    const d = location.hash.match(/[?&]date=(\d{4}-\d{2}-\d{2})/);
    if (d) goToDate(d[1]);
    initSchedule();
  }
  if (name === 'settings') renderSettings();
  if (name === 'project') renderProjectPage();   // ตั้งชื่อหน้าเป็นชื่อ Project เอง
}

// ปุ่ม + : หน้าตารางงาน (หรือ member) = เพิ่มงานทันที, หน้าอื่น = เมนูสร้างใหม่
async function onAdd() {
  // member มีแค่เพิ่มงาน → เปิดฟอร์มเลย · admin ได้เมนูสร้างใหม่เหมือนกันทุกหน้า
  if (!store.isAdmin) {
    if (store.currentPage === 'project') return openCreateMenu();
    if (store.currentPage !== 'schedule') navigate('schedule');
    openNewJob();
    return;
  }
  openCreateMenu();
}

// เมนูตามสิทธิ์: member ไม่เห็นหมวดเงิน
function renderNavForRole() {
  document.querySelectorAll('.nav-item[data-admin]').forEach(a => a.classList.toggle('hidden', !store.isAdmin));
  $('app').classList.toggle('is-member', !store.isAdmin);
  $('fabAdd').querySelector('.nav-add-label').textContent = store.isAdmin ? 'สร้างใหม่' : 'เพิ่มงาน';
}

// ---------- Project ----------
export async function selectProject(id) {
  const p = store.projects.find(x => x.id === id);
  if (!p) return;
  store.currentProject = p;
  store.currentProjectRole = store.projectRoles.get(id) || 'member';
  remember('project', id);
}

// โหลดรายชื่อ Project + สิทธิ์ของผู้ใช้ใหม่ (ไม่เปลี่ยนหน้า) — คืน true ถ้าสำเร็จ
let projectsLoadedAt = 0;
export async function refreshProjects() {
  const { data: rows, error: roleError } = await sb.from('project_members').select('project_id,role').eq('user_id', store.user.id);
  if (roleError) { toast('โหลดสิทธิ์สมาชิกไม่สำเร็จ: ' + errText(roleError), 'error'); return false; }
  const { data, error } = await sb.from('projects').select('*').order('created_at', { ascending: true });
  if (error) { toast('โหลด Project ไม่สำเร็จ: ' + errText(error), 'error'); return false; }
  store.projectRoles = new Map((rows || []).map(x => [x.project_id, x.role]));
  store.isAdmin = (rows || []).some(x => x.role === 'admin');
  store.projects = data || [];
  if (store.currentProject) store.currentProject = store.projects.find(p => p.id === store.currentProject.id) || null;
  projectsLoadedAt = Date.now();
  resetScheduleCache();
  return true;
}

// ใช้เทียบว่ารายชื่อ Project/สิทธิ์/สถานะเปลี่ยนไหม
const projectsSignature = () => store.projects.map(p => `${p.id}:${p.name}:${p.status}:${p.budget}:${store.projectRoles.get(p.id)}`).join('|');

export async function loadProjects() {
  if (!(await refreshProjects())) return;

  if (!store.projects.length) {
    store.currentProject = null;
    store.currentProjectRole = null;
    renderNavForRole();
    navigate(initialRoute(), { replace: true });
    return;
  }
  const saved = recall('project');
  const chosen = store.projects.find(p => p.id === saved) || store.projects[0];
  await selectProject(chosen.id);
  renderNavForRole();
  // ลิงก์เก่า schedule.html ส่งมาที่ #/schedule ก็ใช้ได้
  navigate(initialRoute(), { replace: true });
  // shortcut "เพิ่มรายการเงิน" จากไอคอนแอป: index.html?add#/money
  const qs = new URLSearchParams(location.search);
  if (qs.has('add')) {
    history.replaceState(history.state, '', location.pathname + location.hash);
    onAdd();
  }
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
  $('forgotBtn').classList.toggle('hidden', !login);
  authMsg('');
}

async function resendConfirmation() {
  const email = $('email').value.trim().toLowerCase();
  if (!EMAIL_RE.test(email)) return authMsg('กรุณากรอก Email ให้ถูกต้องก่อนส่งลิงก์ยืนยัน');
  const btn = $('resendConfirmBtn');
  btn.disabled = true;
  try {
    const { error } = await sb.auth.resend({ type: 'signup', email, options: { emailRedirectTo: location.origin + location.pathname } });
    if (error) {
      const text = error.message || '';
      return authMsg(/rate limit/i.test(text)
        ? 'ส่งอีเมลบ่อยเกินกำหนด กรุณารอสักครู่แล้วลองใหม่ หรือให้ผู้ดูแลระบบตรวจสอบ SMTP'
        : 'ส่งอีเมลยืนยันไม่สำเร็จ: ' + errText(error));
    }
    authMsg('ส่งลิงก์ยืนยันไปที่ ' + email + ' แล้ว กรุณาตรวจสอบ Inbox และ Spam', true);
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
      : await sb.auth.signUp({ email, password, options: { emailRedirectTo: location.origin + location.pathname } });
    if (r.error) {
      authMsg(errText(r.error));
      if (mode === 'login' && /email not confirmed/i.test(r.error.message || '')) $('resendConfirmBtn').classList.remove('hidden');
      return;
    }
    if (mode === 'signup') {
      // Supabase ไม่แจ้ง error เมื่อ Email นี้สมัครไว้แล้ว แต่จะคืน identities ว่าง
      if (!r.data?.session && r.data?.user && !r.data.user.identities?.length) {
        authMsg('Email นี้สมัครไว้แล้ว กรุณาเข้าสู่ระบบ หรือกด "ลืมรหัสผ่าน?"');
        return;
      }
      authMsg(r.data?.session
        ? 'สมัครสมาชิกสำเร็จ! กำลังเข้าสู่ระบบ…'
        : 'สมัครสำเร็จ — ส่งลิงก์ยืนยันไปที่ ' + email + ' แล้ว กดลิงก์ในอีเมล (ดูในโฟลเดอร์ Spam ด้วย) แล้วกลับมาเข้าสู่ระบบ', true);
    }
  } catch (e) {
    authMsg('ไม่สามารถสมัคร/เข้าสู่ระบบได้: ' + errText(e));
  } finally {
    btn.disabled = false;
  }
}

// ลืมรหัสผ่าน: ส่งลิงก์ไปที่อีเมล → กลับมาที่หน้านี้ (event PASSWORD_RECOVERY)
async function forgotPassword() {
  const email = $('email').value.trim().toLowerCase();
  if (!EMAIL_RE.test(email)) { authMsg('กรอก Email ของบัญชีก่อน แล้วกด "ลืมรหัสผ่าน?" อีกครั้ง'); $('email').focus(); return; }
  const btn = $('forgotBtn');
  btn.disabled = true;
  const { error } = await sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
  btn.disabled = false;
  if (error) {
    authMsg(/rate limit/i.test(error.message || '') ? 'ส่งอีเมลบ่อยเกินกำหนด กรุณารอสักครู่แล้วลองใหม่' : 'ส่งลิงก์ไม่สำเร็จ: ' + errText(error));
    return;
  }
  authMsg('ถ้ามีบัญชีนี้ในระบบ เราส่งลิงก์ตั้งรหัสผ่านใหม่ไปที่ ' + email + ' แล้ว กรุณาตรวจสอบ Inbox และ Spam', true);
}

function togglePassword() {
  const show = $('password').type === 'password';
  $('password').type = show ? 'text' : 'password';
  $('pwToggle').innerHTML = (show ? 'ซ่อน' : 'แสดง') + '<span class="sr-only">รหัสผ่าน</span>';
  $('pwToggle').setAttribute('aria-pressed', String(show));
}

function renderAuth() {
  const u = store.user;
  $('auth').classList.toggle('hidden', !!u);
  $('app').classList.toggle('hidden', !u);
  const email = u?.email || '';
  const name = u ? myName() : '';
  // อักษรแรกของชื่อ (ข้ามสระหน้า เ แ โ ใ ไ เช่น "เอก" → อ)
  const initial = name.replace(/^[เแโใไ]/, '').slice(0, 1).toUpperCase();
  $('userName').textContent = name;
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
    await Promise.all([loadProjects(), loadNames()]);
    renderAuth();
    loadedUserId = id;
    maybeWelcome(); // ครั้งแรก: ตั้งชื่อเล่น + ชวนเปิดแจ้งเตือน (ไม่รอ)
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
  $('forgotBtn').onclick = forgotPassword;
  $('pwToggle').onclick = togglePassword;
  $('password').addEventListener('keydown', e => { if (e.key === 'Enter') auth(); });
  $('logoutBtn').onclick = async () => {
    await detachDeviceOnLogout();
    const { error } = await sb.auth.signOut();
    if (error) toast('ออกจากระบบไม่สำเร็จ: ' + errText(error), 'error');
  };
  $('fabAdd').onclick = onAdd;
  // ปุ่มกลับบนแถบหัว: ถ้าเปิดมาจากหน้าอื่นในแอป ย้อนแบบปุ่ม back ของมือถือ
  $('backBtn').onclick = e => {
    if (inAppNavs > 1 && history.length > 1) { e.preventDefault(); history.back(); }
  };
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
    // กลับมาเปิดแอปที่ค้างไว้ (PWA ไม่มีดึงหน้าจอลงเพื่อรีเฟรช) → โหลด Project/สิทธิ์ใหม่ แล้ววาดหน้าปัจจุบันใหม่
    if (document.visibilityState === 'visible' && store.user && loadedUserId === store.user.id && Date.now() - projectsLoadedAt > 60000) {
      const before = projectsSignature();
      refreshProjects().then(ok => {
        if (!ok || projectsSignature() === before) return; // ไม่มีอะไรเปลี่ยน → ไม่ต้องวาดใหม่ (คงตำแหน่งเลื่อนเดิม)
        renderNavForRole();
        if (!document.querySelector('#sheet:not(.hidden)')) renderRoute(store.currentPage);
      });
    }
  });
}

function init() {
  initPwa();
  // แตะแจ้งเตือนตอนแอปเปิดอยู่ → service worker ส่งหน้าที่ต้องไปมาให้
  navigator.serviceWorker?.addEventListener('message', e => {
    if (e.data?.type === 'navigate' && typeof e.data.hash === 'string' && e.data.hash.startsWith('#/')) location.hash = e.data.hash;
  });
  if (!sb) {
    authMsg('ยังไม่ได้ตั้งค่าการเชื่อมต่อ Supabase — ผู้ดูแลระบบต้องใส่ค่าในไฟล์ js/config.js');
    $('authBtn').disabled = true;
    return;
  }
  bindEvents();
  sb.auth.onAuthStateChange((event, s) => {
    if (event === 'SIGNED_OUT') { syncSignedInUser(null); return; }
    if (event === 'PASSWORD_RECOVERY') {
      // กลับมาจากลิงก์ลืมรหัสผ่านในอีเมล → ให้ตั้งรหัสใหม่ทันที
      syncSignedInUser(s?.user || null).then(() => openNewPassword({ recovery: true }));
      return;
    }
    if (['INITIAL_SESSION', 'SIGNED_IN', 'USER_UPDATED'].includes(event)) syncSignedInUser(s?.user || null);
  });
  sb.auth.getSession().then(({ data }) => syncSignedInUser(data.session?.user || null));
}

init();

export { onAdd };

// ฟอร์มต่าง ๆ บันทึกแล้ว → วาดหน้าที่เปิดอยู่ใหม่ (ไม่เลื่อนกลับขึ้นบน)
const REFRESH = {
  home: renderHome, money: reloadMoney, projects: renderProjectList, project: refreshProjectPage,
  receivables: renderReceivablesPage, schedule: reloadSchedule, quotes: renderQuotes, customers: renderCustomers, customer: renderCustomerPage, prices: renderPrices, stock: renderStock,
};
window.addEventListener('et:data-changed', () => REFRESH[store.currentPage]?.());
// เปลี่ยนชื่อเล่นแล้ว: อัปเดตหัวบัญชี และหน้าที่เปิดอยู่
window.addEventListener('et:names-changed', () => { renderAuth(); REFRESH[store.currentPage]?.(); });

// ---------- แถบหัวเล็กแบบ iOS ----------
// large title เลื่อนพ้นจอ → แสดงแถบหัวเล็กเบลอด้านบน
const titleWatcher = new IntersectionObserver(([e]) => {
  $('app').classList.toggle('is-scrolled', !e.isIntersecting && e.boundingClientRect.top < 0);
}, { threshold: 0 });
titleWatcher.observe($('pageTitle'));

// ปุ่ม "เพิ่ม…" ในหน้าว่าง ทำงานเหมือนปุ่ม +
document.addEventListener('click', e => { if (e.target.closest('[data-empty-action="add"]')) onAdd(); });
