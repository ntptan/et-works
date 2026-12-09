// PWA: ลงทะเบียน service worker, แจ้งเวอร์ชันใหม่, ปุ่มติดตั้ง (Android), ตรวจ iPhone, สถานะออฟไลน์
import { toast } from './ui.js';

let installEvent = null;
const listeners = new Set();
const notify = () => listeners.forEach(fn => fn());

// แจ้งหน้าอื่น (เช่น ตั้งค่า) เมื่อสถานะติดตั้งเปลี่ยน
export function onInstallChange(fn) { listeners.add(fn); }

export const isStandalone = () =>
  matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
export const isIOS = () =>
  /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
export const canInstall = () => !!installEvent;

export async function promptInstall() {
  if (!installEvent) return false;
  installEvent.prompt();
  const { outcome } = await installEvent.userChoice;
  installEvent = null;
  notify();
  return outcome === 'accepted';
}

// แถบ "มีเวอร์ชันใหม่" ด้านล่าง แตะแล้วโหลดใหม่
function showUpdate(worker) {
  if (document.getElementById('updateBar')) return;
  const bar = document.createElement('button');
  bar.id = 'updateBar';
  bar.type = 'button';
  bar.className = 'update-bar';
  bar.textContent = 'มีเวอร์ชันใหม่ — แตะเพื่อโหลด';
  bar.onclick = () => { bar.disabled = true; bar.textContent = 'กำลังโหลด…'; worker.postMessage('SKIP_WAITING'); };
  document.body.appendChild(bar);
}

// แสดงเวอร์ชันจริงจาก service worker (แทนข้อความตายตัวใน index.html)
async function showVersion() {
  const el = document.querySelector('.version');
  const sw = navigator.serviceWorker?.controller;
  if (!el || !sw) return;
  const ch = new MessageChannel();
  ch.port1.onmessage = e => { if (typeof e.data === 'string') el.textContent = 'ET Works ' + e.data.replace(/-.*/, ''); };
  sw.postMessage('GET_VERSION', [ch.port2]);
}

async function registerSW() {
  if (!('serviceWorker' in navigator) || !isSecureContext) return;
  try {
    const reg = await navigator.serviceWorker.register('./sw.js', { scope: './' });
    const watch = w => w && w.addEventListener('statechange', () => {
      if (w.state === 'installed' && navigator.serviceWorker.controller) showUpdate(w);
    });
    showVersion();
    if (reg.waiting && navigator.serviceWorker.controller) showUpdate(reg.waiting);
    reg.addEventListener('updatefound', () => watch(reg.installing));
    // กลับมาเปิดแอป → เช็กเวอร์ชันใหม่
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reg.update().catch(() => {}); });
    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (reloading) return;
      reloading = true;
      location.reload();
    });
  } catch (e) {
    console.warn('ลงทะเบียน service worker ไม่สำเร็จ', e);
  }
}

export function initPwa() {
  window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvent = e; notify(); });
  window.addEventListener('appinstalled', () => { installEvent = null; toast('ติดตั้งแอปแล้ว', 'success'); notify(); });
  window.addEventListener('offline', () => toast('ไม่มีอินเทอร์เน็ต — ข้อมูลจะไม่อัปเดตจนกว่าจะเชื่อมต่อ', 'error'));
  window.addEventListener('online', () => toast('เชื่อมต่ออินเทอร์เน็ตแล้ว', 'success'));
  if (isStandalone()) document.documentElement.classList.add('is-standalone');
  registerSW();
}
