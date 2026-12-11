// hash router: #/home, #/projects, #/project?id=, #/schedule, #/money, #/receivables, #/quotes, #/report, #/settings ...
// ปุ่ม back ของมือถือย้อนหน้าได้ เพราะทุกการเปลี่ยนหน้าเปลี่ยน hash
import { store, remember, recall } from './store.js';
import { askDiscard, sheetDirty } from './ui.js';

// ---------- กันออกจากหน้าที่แก้ไขค้างไว้ ----------
// หน้าที่มีฟอร์ม (เช่นใบเสนอราคา) ตั้ง guard = () => แก้ไขแล้วหรือยัง · ล้างเองทุกครั้งที่เปลี่ยนหน้า
let leaveGuard = null;
let bypass = false;
export function setLeaveGuard(fn) { leaveGuard = fn; }
const pageDirty = () => { try { return !!leaveGuard?.(); } catch { return false; } };

// แตะลิงก์/ปุ่มที่พาออกจากหน้า → ถามก่อน ถ้าตกลงค่อยทำต่อ
document.addEventListener('click', async e => {
  const el = e.target.closest('a[href^="#/"], [data-go], #backBtn');
  if (!el || bypass || el.closest('#sheet') || !pageDirty()) return;
  e.preventDefault(); e.stopImmediatePropagation();
  if (!(await askDiscard())) return;
  leaveGuard = null;
  el.click();
}, true);

// ปิดแท็บ / รีเฟรช ตอนแก้ไขค้าง → เบราว์เซอร์ถาม
window.addEventListener('beforeunload', e => {
  if (pageDirty() || sheetDirty()) { e.preventDefault(); e.returnValue = ''; }
});

export const ROUTES = {
  home: { area: 'homeArea', title: 'วันนี้', admin: false },
  // group = ปุ่มเมนูล่างที่สว่าง: work (งาน) · sales (ขาย) · money (เงิน)
  projects: { area: 'projectsArea', title: 'งาน', admin: false, group: 'work' },
  project: { area: 'projectDetailArea', title: 'Project', admin: false, group: 'work', back: 'projects' },   // #/project?id=...
  schedule: { area: 'scheduleArea', title: 'งาน', admin: false, group: 'work' },
  stock: { area: 'stockArea', title: 'งาน', admin: false, group: 'work' },
  money: { area: 'projectArea', title: 'เงิน', admin: true, group: 'money' },
  report: { area: 'dashboardArea', title: 'เงิน', admin: true, group: 'money' },
  quotes: { area: 'quotesArea', title: 'ขาย', admin: true, group: 'sales' },
  receivables: { area: 'receivablesArea', title: 'ขาย', admin: true, group: 'sales' },   // ?mode=open|received|invoice|receipt
  customers: { area: 'customersArea', title: 'ขาย', admin: true, group: 'sales' },
  prices: { area: 'pricesArea', title: 'ขาย', admin: true, group: 'sales' },
  quote: { area: 'quoteArea', title: 'ใบเสนอราคา', admin: true, group: 'sales', back: 'quotes' },   // #/quote?id=... | ?new
  customer: { area: 'customerArea', title: 'ลูกค้า', admin: true, group: 'sales', back: 'customers' },   // #/customer?id=...
  doc: { area: 'docArea', title: 'เอกสาร', admin: true, group: 'sales', back: 'quotes' },   // #/doc?quote=... | ?invoice=...
  settings: { area: 'settingsArea', title: 'ตั้งค่า', admin: false },
};

// ชื่อหน้าจากเวอร์ชันเก่าที่เคยจำไว้ใน localStorage
const LEGACY = { records: 'money', dashboard: 'report' };

let onRender = () => {};

export function routeFromHash() {
  const name = location.hash.replace(/^#\/?/, '').split(/[/?]/)[0];
  return ROUTES[name] ? name : null;
}

// หน้าเริ่มต้นตามสิทธิ์
export function defaultRoute() {
  return 'home';
}

export function allowed(name) {
  return !!ROUTES[name] && (store.isAdmin || !ROUTES[name].admin);
}

// เลือกหน้าแรกหลัง login: hash ใน URL → หน้าที่จำไว้ → ค่าเริ่มต้น
export function initialRoute() {
  const fromHash = routeFromHash();
  if (fromHash && allowed(fromHash)) return fromHash;
  const saved = recall('page');
  const name = LEGACY[saved] || saved;
  return allowed(name) ? name : defaultRoute();
}

// ไปหน้าที่กำหนด (เพิ่มประวัติ ให้ปุ่ม back ใช้ได้)
export function navigate(name, { replace = false } = {}) {
  if (!allowed(name)) name = defaultRoute();
  const hash = '#/' + name;
  if (location.hash === hash) { onRender(name); return; }
  // เปิดแอปจากลิงก์ที่มีพารามิเตอร์ (เช่นแจ้งเตือน #/project?id=… หรือ #/schedule?date=…) → คงพารามิเตอร์ไว้
  if (replace && routeFromHash() === name) { onRender(name); return; }
  if (replace) { history.replaceState(history.state, '', hash); onRender(name); }
  else location.hash = hash; // → hashchange → onRender
}

export function startRouter(render) {
  onRender = name => {
    leaveGuard = null;
    store.currentPage = name;
    remember('page', name);
    render(name);
  };
  window.addEventListener('hashchange', async e => {
    if (!store.user) return;
    // ปุ่ม back ของมือถือ (หรือโค้ดเปลี่ยนหน้า) ตอนแก้ไขค้าง → ใส่หน้าเดิมกลับ แล้วถาม
    if (!bypass && pageDirty()) {
      history.pushState(history.state, '', e.oldURL);
      if (!(await askDiscard())) return;
      leaveGuard = null;
      bypass = true;
      history.back();
      return;
    }
    bypass = false;
    const name = routeFromHash();
    if (!name || !allowed(name)) { navigate(defaultRoute(), { replace: true }); return; }
    onRender(name);
  });
}
