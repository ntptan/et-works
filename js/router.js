// hash router: #/home, #/projects, #/project?id=, #/schedule, #/money, #/receivables, #/quotes, #/report, #/settings ...
// ปุ่ม back ของมือถือย้อนหน้าได้ เพราะทุกการเปลี่ยนหน้าเปลี่ยน hash
import { store, remember, recall } from './store.js';

export const ROUTES = {
  home: { area: 'homeArea', title: 'วันนี้', admin: false },
  projects: { area: 'projectsArea', title: 'Project', admin: false },
  project: { area: 'projectDetailArea', title: 'Project', admin: false, back: 'projects' },   // #/project?id=...
  schedule: { area: 'scheduleArea', title: 'ตารางงาน', admin: false },
  money: { area: 'projectArea', title: 'เงิน', admin: true, group: 'money' },
  receivables: { area: 'receivablesArea', title: 'เงิน', admin: true, group: 'money' },
  quotes: { area: 'quotesArea', title: 'เงิน', admin: true, group: 'money' },
  report: { area: 'dashboardArea', title: 'เงิน', admin: true, group: 'money' },
  quote: { area: 'quoteArea', title: 'ใบเสนอราคา', admin: true, group: 'money', back: 'quotes' },   // #/quote?id=... | ?new
  customers: { area: 'customersArea', title: 'ลูกค้า', admin: true, group: 'money', back: 'quotes' },
  doc: { area: 'docArea', title: 'เอกสาร', admin: true, group: 'money', back: 'quotes' },   // #/doc?quote=... | ?invoice=...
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
    store.currentPage = name;
    remember('page', name);
    render(name);
  };
  window.addEventListener('hashchange', () => {
    if (!store.user) return;
    const name = routeFromHash();
    if (!name || !allowed(name)) { navigate(defaultRoute(), { replace: true }); return; }
    onRender(name);
  });
}
