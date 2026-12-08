// Supabase Edge Function: backup — สำรองข้อมูลทุกคืน (เรียกจาก pg_cron ผ่าน public.run_backup())
// Secret ที่ใช้: PUSH_WEBHOOK_SECRET (ตัวเดียวกับ send-push)
// SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY มีให้อัตโนมัติใน Edge Function (ห้ามอยู่ใน frontend)
// deploy: supabase functions deploy backup --no-verify-jwt   (ตรวจ secret เองใน handler.ts)
import { createClient } from 'npm:@supabase/supabase-js@2';
import { createHandler } from './handler.ts';

const env = (k: string) => Deno.env.get(k) ?? '';
const admin = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), {
  auth: { persistSession: false, autoRefreshToken: false },
});
const PAGE = 1000;

// รายการไฟล์ทั้งหมดในโฟลเดอร์ (ทีละ 1000)
async function listAll(bucket: string, folder = ''): Promise<{ name: string; id: string | null }[]> {
  const out: { name: string; id: string | null }[] = [];
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await admin.storage.from(bucket).list(folder, { limit: PAGE, offset });
    if (error) throw error;
    out.push(...(data ?? []));
    if (!data || data.length < PAGE) return out;
  }
}

async function removeIn(bucket: string, paths: string[]) {
  for (let i = 0; i < paths.length; i += 100) {
    const { error } = await admin.storage.from(bucket).remove(paths.slice(i, i + 100));
    if (error) throw error;
  }
}

const handler = createHandler({
  secret: env('PUSH_WEBHOOK_SECRET'),
  now: () => new Date(),

  async dumpTable(name) {
    const rows: unknown[] = [];
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await admin.from(name).select('*').range(from, from + PAGE - 1);
      if (error) {
        console.warn('backup: ข้ามตาราง', name, error.message);
        return null;
      }
      rows.push(...(data ?? []));
      if (!data || data.length < PAGE) return rows;
    }
  },

  async listUsers() {
    const users: { id: string; email?: string; created_at?: string }[] = [];
    for (let page = 1; ; page++) {
      const { data, error } = await admin.auth.admin.listUsers({ page, perPage: PAGE });
      if (error) throw error;
      users.push(...data.users);
      if (data.users.length < PAGE) return users;
    }
  },

  async saveBackup(name, json) {
    const { error } = await admin.storage.from('backups')
      .upload(name, new Blob([json], { type: 'application/json' }), { contentType: 'application/json', upsert: true });
    if (error) throw error;
  },

  async listBackups() {
    return (await listAll('backups')).map(f => f.name);
  },

  removeBackups: names => removeIn('backups', names),

  // โฟลเดอร์ใน receipts มี id = null
  async receiptFolders() {
    return (await listAll('receipts')).filter(f => f.id === null).map(f => f.name);
  },

  async receiptFiles(folder) {
    return (await listAll('receipts', folder)).filter(f => f.id !== null).map(f => `${folder}/${f.name}`);
  },

  removeReceipts: paths => removeIn('receipts', paths),
});

Deno.serve(async req => {
  try {
    return await handler(req);
  } catch (e) {
    console.error('backup error', (e as Error).message);
    return new Response(JSON.stringify({ error: 'backup failed' }), { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
});
