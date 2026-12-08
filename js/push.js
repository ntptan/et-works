// Web Push ฝั่งหน้าเว็บ: เปิด/ปิดแจ้งเตือนของเครื่องนี้, ตัวเลือกประเภท, ส่งทดสอบ
import { sb } from './supabase.js';
import { store } from './store.js';
import { VAPID_PUBLIC_KEY } from './config.js';
import { isIOS, isStandalone } from './pwa.js';

export const PREF_KEYS = ['new_transaction', 'assigned_work', 'daily_reminder', 'budget_alert'];
const DEFAULT_PREFS = Object.fromEntries(PREF_KEYS.map(k => [k, true]));

const supported = () => 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;

function keyToBytes(base64url) {
  const pad = '='.repeat((4 - (base64url.length % 4)) % 4);
  const raw = atob((base64url + pad).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}

async function currentSubscription() {
  if (!supported()) return null;
  const reg = await navigator.serviceWorker.getRegistration();
  return reg ? reg.pushManager.getSubscription() : null;
}

// สถานะของเครื่องนี้ ใช้เลือกว่าจะแสดงอะไรในหน้าตั้งค่า
// unsupported | ios-install | no-key | denied | off | on
export async function pushState() {
  if (isIOS() && !isStandalone()) return 'ios-install';   // iPhone ต้องติดตั้งแอปก่อน (iOS 16.4+)
  if (!supported() || !isSecureContext) return 'unsupported';
  if (!VAPID_PUBLIC_KEY) return 'no-key';
  if (Notification.permission === 'denied') return 'denied';
  const sub = await currentSubscription();
  return sub && Notification.permission === 'granted' ? 'on' : 'off';
}

// เรียกจากปุ่ม "เปิดแจ้งเตือน" เท่านั้น (ห้ามขอ permission เอง)
export async function enablePush() {
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error(permission === 'denied' ? 'คุณปิดสิทธิ์แจ้งเตือนไว้ — เปิดได้ที่การตั้งค่าของเบราว์เซอร์/แอป' : 'ยังไม่ได้อนุญาตการแจ้งเตือน');
  const reg = await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyToBytes(VAPID_PUBLIC_KEY) });
  const { endpoint, keys } = sub.toJSON();
  const { error } = await sb.rpc('register_push_subscription', {
    p_endpoint: endpoint, p_p256dh: keys.p256dh, p_auth: keys.auth, p_user_agent: navigator.userAgent,
  });
  if (error) throw error;
}

// ปิดแจ้งเตือนเฉพาะเครื่องนี้ (เครื่องอื่นของบัญชีเดียวกันยังได้รับ)
export async function disablePush() {
  const sub = await currentSubscription();
  if (!sub) return;
  const { error } = await sb.from('push_subscriptions').delete().eq('endpoint', sub.endpoint);
  await sub.unsubscribe().catch(() => {});
  if (error) throw error;
}

// ก่อนออกจากระบบ: ถอดเครื่องนี้ออกจากบัญชี เพื่อไม่ให้แจ้งเตือนของคนเดิมเด้งบนเครื่องที่คนอื่นใช้ต่อ
export async function detachDeviceOnLogout() {
  try {
    const sub = await currentSubscription();
    if (sub) await sb.from('push_subscriptions').delete().eq('endpoint', sub.endpoint);
  } catch { /* ออกจากระบบต่อได้แม้ลบไม่สำเร็จ */ }
}

export async function loadPrefs() {
  const { data, error } = await sb.from('notification_prefs').select(PREF_KEYS.join(',')).eq('user_id', store.user.id).maybeSingle();
  if (error) throw error;
  return { ...DEFAULT_PREFS, ...(data || {}) };
}

export async function savePref(key, value) {
  const { error } = await sb.from('notification_prefs')
    .upsert({ user_id: store.user.id, [key]: value, updated_at: new Date().toISOString() }, { onConflict: 'user_id' });
  if (error) throw error;
}

export async function sendTestPush() {
  const { data, error } = await sb.functions.invoke('send-push', {
    body: { user_ids: [store.user.id], type: 'test', title: 'ทดสอบแจ้งเตือน ET Works', body: 'ถ้าเห็นข้อความนี้ แปลว่าแจ้งเตือนใช้งานได้แล้ว', url: '#/settings' },
  });
  if (error) throw error;
  return data; // { devices, sent, failed, removed }
}
