// ตรรกะของ send-push (แยกจาก index.ts เพื่อทดสอบได้โดยไม่ต้องต่อ Supabase จริง)
//
// เรียกได้ 2 แบบ:
//  1) ระบบ (trigger / pg_cron ผ่าน pg_net): header `x-push-secret` = Secret PUSH_WEBHOOK_SECRET → ส่งหาใครก็ได้
//  2) ผู้ใช้ที่ login (ปุ่ม "ทดสอบแจ้งเตือน"): header Authorization: Bearer <access token> → ส่งได้เฉพาะหาตัวเอง
// ไม่มีทั้งสองอย่าง → 401

export type PushType = 'new_transaction' | 'assigned_work' | 'daily_reminder' | 'budget_alert' | 'test';
const PREF_TYPES = ['new_transaction', 'assigned_work', 'daily_reminder', 'budget_alert'];
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_USERS = 200;

export interface Sub { id: string; user_id: string; endpoint: string; p256dh: string; auth: string }
export interface Deps {
  secret: string;
  // คืน user id จาก access token (null ถ้า token ไม่ถูกต้อง)
  userFromToken(token: string): Promise<string | null>;
  // user ที่ปิดแจ้งเตือนประเภทนี้
  optedOut(userIds: string[], type: string): Promise<Set<string>>;
  subscriptions(userIds: string[]): Promise<Sub[]>;
  removeSubscriptions(ids: string[]): Promise<void>;
  // ส่ง push จริง — throw error ที่มี statusCode เมื่อ push service ปฏิเสธ
  send(sub: Sub, payload: string): Promise<void>;
}

export const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const json = (status: number, data: unknown) =>
  new Response(JSON.stringify(data), { status, headers: { ...CORS, 'Content-Type': 'application/json' } });

// เทียบ secret แบบเวลาคงที่ (กันเดาทีละตัวอักษร)
function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

const clip = (v: unknown, n: number) => String(v ?? '').slice(0, n);

export function createHandler(deps: Deps) {
  return async (req: Request): Promise<Response> => {
    if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
    if (req.method !== 'POST') return json(405, { error: 'method not allowed' });

    // ---- ตรวจสิทธิ์ ----
    const given = req.headers.get('x-push-secret') ?? '';
    const isSystem = deps.secret.length >= 16 && given !== '' && safeEqual(given, deps.secret);
    let caller: string | null = null;
    if (!isSystem) {
      const token = (req.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '');
      caller = token ? await deps.userFromToken(token) : null;
      if (!caller) return json(401, { error: 'unauthorized' });
    }

    // ---- ตรวจข้อมูล ----
    let body: Record<string, unknown>;
    try { body = await req.json(); } catch { return json(400, { error: 'invalid json' }); }
    const type = String(body.type ?? 'test') as PushType;
    if (![...PREF_TYPES, 'test'].includes(type)) return json(400, { error: 'invalid type' });
    let userIds = Array.isArray(body.user_ids) ? [...new Set(body.user_ids.map(String))].filter(id => UUID_RE.test(id)) : [];
    if (!isSystem) {
      // ผู้ใช้ทั่วไปส่งได้เฉพาะหาตัวเอง และเฉพาะแบบทดสอบ
      if (type !== 'test' || userIds.some(id => id !== caller)) return json(403, { error: 'forbidden' });
      userIds = [caller!];
    }
    if (!userIds.length) return json(400, { error: 'no user_ids' });
    if (userIds.length > MAX_USERS) return json(400, { error: 'too many user_ids' });

    // ---- เคารพตัวเลือกของผู้ใช้ ----
    if (type !== 'test') {
      const out = await deps.optedOut(userIds, type);
      userIds = userIds.filter(id => !out.has(id));
    }
    const subs = userIds.length ? await deps.subscriptions(userIds) : [];
    const payload = JSON.stringify({
      title: clip(body.title || 'ET Works', 120),
      body: clip(body.body, 300),
      url: clip(body.url || '#/', 200),
      type,
      tag: type === 'daily_reminder' ? 'daily' : undefined,
    });

    // ---- ส่งทุกเครื่อง; 404/410 = เครื่องเลิกรับแล้ว → ลบ ----
    let sent = 0, failed = 0;
    const gone: string[] = [];
    await Promise.all(subs.map(async s => {
      try { await deps.send(s, payload); sent++; }
      catch (e) {
        const code = (e as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) gone.push(s.id);
        else { failed++; console.error('push failed', code, (e as Error).message); }
      }
    }));
    if (gone.length) await deps.removeSubscriptions(gone);
    return json(200, { users: userIds.length, devices: subs.length, sent, failed, removed: gone.length });
  };
}
