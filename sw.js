// Service worker ของ ET Works (Phase 2 PWA)
// - เก็บไฟล์หน้าเว็บ (app shell) ไว้ในเครื่อง แบบ stale-while-revalidate: เปิดจากที่เก็บไว้ทันที แล้วอัปเดตเบื้องหลัง
// - ไม่ยุ่งกับ request ไป Supabase เลย (ข้อมูลเงิน/งานต้องสดเสมอ และไม่ค้างในเครื่อง)
// - เปลี่ยน VERSION ทุกครั้งที่ deploy เพื่อให้ผู้ใช้เห็นข้อความ "มีเวอร์ชันใหม่"
// - Web Push (Phase 3): แสดงแจ้งเตือน และแตะแล้วเปิดหน้าที่เกี่ยวข้องในแอป

const VERSION = 'v4.7.1-stocklink';
const SHELL_CACHE = 'etworks-shell-' + VERSION;
const CDN_CACHE = 'etworks-cdn-v1';

const SHELL = [
  './', './index.html', './manifest.json', './css/style.css',
  './js/app.js', './js/config.js', './js/supabase.js', './js/store.js', './js/router.js', './js/ui.js', './js/pwa.js', './js/push.js', './js/receipt.js', './js/tax.js',
  './js/icons.js', './js/progress.js', './js/txtype.js',
  './js/pages/home.js', './js/pages/money.js', './js/pages/txform.js', './js/pages/projects.js',
  './js/pages/schedule.js', './js/pages/jobform.js', './js/pages/report.js', './js/pages/settings.js', './js/pages/audit.js', './js/pages/backup.js',
  './js/pages/project.js', './js/pages/projectlist.js', './js/pages/receivables.js', './js/pages/recvpage.js', './js/pages/create.js',
  './js/pages/customers.js', './js/pages/customer.js', './js/pages/quotes.js', './js/pages/doc.js', './js/pages/taskdone.js', './js/mappicker.js', './js/people.js', './js/welcome.js', './js/pages/salesreceipt.js', './js/pages/doclists.js', './js/pages/docchain.js', './js/pdfshare.js', './js/pages/prices.js', './js/pricebook.js', './js/quoteref.js', './js/pages/priceref.js', './js/stock.js', './js/pages/stock.js',
  './icons/192.png', './icons/512.png', './icons/apple-touch-icon.png', './icons/favicon-32.png', './icons/badge-96.png',
];
// CDN ที่เก็บไว้ได้ (ไฟล์ library / ฟอนต์ ไม่ใช่ข้อมูลผู้ใช้)
const CDN_HOSTS = ['esm.sh', 'fonts.googleapis.com', 'fonts.gstatic.com', 'cdn.jsdelivr.net'];

self.addEventListener('install', event => {
  // cache: 'reload' = ดึงจาก server จริง ไม่เอาไฟล์เก่าใน cache ของเบราว์เซอร์ (GitHub Pages เก็บไว้ 10 นาที)
  // ไม่งั้นเวอร์ชันใหม่อาจได้ JS ใหม่แต่ CSS เก่า หน้าตาเพี้ยน
  event.waitUntil(caches.open(SHELL_CACHE).then(c => c.addAll(SHELL.map(u => new Request(u, { cache: 'reload' })))));
  // ไม่ skipWaiting เอง — รอผู้ใช้แตะ "โหลดเวอร์ชันใหม่" เพื่อไม่ให้หน้าเปลี่ยนกลางคันตอนกรอกฟอร์ม
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const keep = [SHELL_CACHE, CDN_CACHE];
    for (const key of await caches.keys()) if (key.startsWith('etworks-') && !keep.includes(key)) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener('message', event => {
  if (event.data === 'SKIP_WAITING') self.skipWaiting();
  // หน้าตั้งค่าถามเลขเวอร์ชันที่ใช้อยู่จริง
  if (event.data === 'GET_VERSION') event.ports[0]?.postMessage(VERSION);
});

async function staleWhileRevalidate(request, cacheName, event) {
  const cache = await caches.open(cacheName);
  const cached = await cache.match(request, { ignoreSearch: request.mode === 'navigate' });
  // ไฟล์ของเว็บเอง: ถาม server ทุกครั้ง (no-cache = ตรวจ ETag) ให้ cache อัปเดตทันรอบถัดไป
  const fresh = cacheName === SHELL_CACHE && request.mode !== 'navigate' ? new Request(request, { cache: 'no-cache' }) : request;
  const network = fetch(fresh).then(res => {
    if (res && (res.ok || res.type === 'opaque')) cache.put(request, res.clone());
    return res;
  }).catch(() => null);
  if (cached) { event.waitUntil(network); return cached; }
  const res = await network;
  if (res) return res;
  // ออฟไลน์และยังไม่เคยเก็บ: หน้าเว็บใช้ index.html ที่เก็บไว้
  if (request.mode === 'navigate') return (await cache.match('./index.html')) || Response.error();
  return Response.error();
}

self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin === self.location.origin) {
    event.respondWith(staleWhileRevalidate(req, SHELL_CACHE, event));
  } else if (CDN_HOSTS.includes(url.hostname)) {
    event.respondWith(staleWhileRevalidate(req, CDN_CACHE, event));
  }
  // อย่างอื่น (Supabase API, Storage, Auth) → ปล่อยให้เบราว์เซอร์ส่งตรง ไม่ cache
});

// ---------- Web Push ----------
self.addEventListener('push', event => {
  let data = {};
  try { data = event.data ? event.data.json() : {}; } catch { data = { body: event.data?.text() }; }
  const title = data.title || 'ET Works';
  event.waitUntil(self.registration.showNotification(title, {
    body: data.body || '',
    icon: './icons/192.png',
    badge: './icons/badge-96.png',
    lang: 'th',
    tag: data.tag || undefined,
    renotify: !!data.tag,
    data: { url: data.url || '#/' },
  }));
});

// แตะแจ้งเตือน → ใช้หน้าต่างแอปที่เปิดอยู่ (ถ้ามี) แล้วพาไปหน้าที่เกี่ยวข้อง ไม่งั้นเปิดใหม่
self.addEventListener('notificationclick', event => {
  event.notification.close();
  // รับเฉพาะลิงก์ภายในแอป (#/...) กันข้อมูลแปลก ๆ ใน payload
  const raw = String(event.notification.data?.url || '');
  const hash = raw.startsWith('#/') ? raw : '#/';
  const target = new URL('./index.html' + hash, self.registration.scope).href;
  event.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const win = wins.find(w => w.url.startsWith(self.registration.scope));
    if (win) {
      await win.focus();
      win.postMessage({ type: 'navigate', hash });
      return;
    }
    await self.clients.openWindow(target);
  })());
});
