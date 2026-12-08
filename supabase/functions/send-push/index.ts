// Supabase Edge Function: send-push — ส่ง Web Push ไปยังเครื่องของผู้ใช้
// Secrets ที่ต้องตั้ง (supabase secrets set ...): VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT, PUSH_WEBHOOK_SECRET
// SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY มีให้อัตโนมัติใน Edge Function (ไม่ต้องตั้ง และห้ามอยู่ใน frontend)
// deploy: supabase functions deploy send-push --no-verify-jwt   (ตรวจสิทธิ์เองใน handler.ts)
import { createClient } from 'npm:@supabase/supabase-js@2';
import webpush from 'npm:web-push@3.6.7';
import { CORS, createHandler, type Sub } from './handler.ts';

const env = (k: string) => Deno.env.get(k) ?? '';
webpush.setVapidDetails(env('VAPID_SUBJECT') || 'mailto:admin@example.com', env('VAPID_PUBLIC_KEY'), env('VAPID_PRIVATE_KEY'));

const admin = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
});

const handler = createHandler({
  secret: env('PUSH_WEBHOOK_SECRET'),

  async userFromToken(token) {
    const { data, error } = await admin.auth.getUser(token);
    return error ? null : data.user?.id ?? null;
  },

  async optedOut(userIds, type) {
    const { data, error } = await admin.from('notification_prefs').select('user_id').in('user_id', userIds).eq(type, false);
    if (error) throw error;
    return new Set((data ?? []).map(r => r.user_id as string));
  },

  async subscriptions(userIds) {
    const { data, error } = await admin.from('push_subscriptions').select('id,user_id,endpoint,p256dh,auth').in('user_id', userIds);
    if (error) throw error;
    return (data ?? []) as Sub[];
  },

  async removeSubscriptions(ids) {
    const { error } = await admin.from('push_subscriptions').delete().in('id', ids);
    if (error) console.error('remove subscriptions failed', error.message);
  },

  async send(sub, payload) {
    await webpush.sendNotification(
      { endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } },
      payload,
      { TTL: 60 * 60 * 12, urgency: 'high' },
    );
  },
});

Deno.serve(async req => {
  try {
    return await handler(req);
  } catch (e) {
    console.error('send-push error', (e as Error).message);
    return new Response(JSON.stringify({ error: 'internal error' }), { status: 500, headers: { ...CORS, 'Content-Type': 'application/json' } });
  }
});
