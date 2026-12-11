// ตรรกะของ Edge Function backup (แยกจาก index.ts เพื่อทดสอบได้โดยไม่ต้องต่อ Supabase จริง)
// เรียกได้เฉพาะระบบ (pg_cron ผ่าน pg_net) ที่ส่ง header x-push-secret ถูกต้อง
//  1) ดึงทุกตาราง → backups/YYYY-MM-DD.json (วันที่ตามเวลาไทย)
//  2) ลบไฟล์สำรองที่เก่ากว่า KEEP_DAYS วัน
//  3) ลบไฟล์ใบเสร็จของ Project ที่ไม่มีอยู่แล้ว (ผู้ใช้ลบเองไม่ได้ เพราะสิทธิ์หายไปพร้อม Project)

export const TABLES = [
  'projects', 'project_members', 'transactions', 'work_schedules',
  'notification_prefs', 'push_subscriptions', 'audit_log', 'project_tasks', 'receivables',
  'customers', 'quotations', 'company_info', 'doc_counters', 'profiles', 'receipts', 'price_refs', 'stock_items', 'stock_moves',
];
export const KEEP_DAYS = 30;
const FILE_RE = /^(\d{4}-\d{2}-\d{2})\.json$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface Deps {
  secret: string;
  now(): Date;
  // ทั้งตาราง (คืน null ถ้าตารางยังไม่มี เช่นยังไม่รัน migration นั้น)
  dumpTable(name: string): Promise<unknown[] | null>;
  listUsers(): Promise<{ id: string; email?: string; created_at?: string }[]>;
  saveBackup(name: string, json: string): Promise<void>;
  listBackups(): Promise<string[]>;
  removeBackups(names: string[]): Promise<void>;
  receiptFolders(): Promise<string[]>;
  receiptFiles(folder: string): Promise<string[]>;
  removeReceipts(paths: string[]): Promise<void>;
}

const json = (status: number, data: unknown) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });

function safeEqual(a: string, b: string): boolean {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

// วันที่ YYYY-MM-DD ตามเวลาไทย (UTC+7)
export const thaiDay = (d: Date) => new Date(d.getTime() + 7 * 3600_000).toISOString().slice(0, 10);

export function createHandler(deps: Deps) {
  return async (req: Request): Promise<Response> => {
    if (req.method !== 'POST') return json(405, { error: 'method not allowed' });
    const given = req.headers.get('x-push-secret') ?? '';
    if (deps.secret.length < 16 || !given || !safeEqual(given, deps.secret)) return json(401, { error: 'unauthorized' });

    // ---- 1) สำรอง ----
    const now = deps.now();
    const counts: Record<string, number | null> = {};
    const data: Record<string, unknown> = {};
    for (const t of TABLES) {
      const rows = await deps.dumpTable(t);
      data[t] = rows;
      counts[t] = rows ? rows.length : null;
    }
    const users = (await deps.listUsers()).map(u => ({ id: u.id, email: u.email ?? null, created_at: u.created_at ?? null }));
    data.users = users;
    counts.users = users.length;
    const file = thaiDay(now) + '.json';
    await deps.saveBackup(file, JSON.stringify({ app: 'et-works', version: 1, created_at: now.toISOString(), counts, data }));

    // ---- 2) ลบไฟล์สำรองเก่า ----
    const cutoff = thaiDay(new Date(now.getTime() - KEEP_DAYS * 86400_000));
    const old = (await deps.listBackups()).filter(n => { const m = FILE_RE.exec(n); return m && m[1] < cutoff; });
    if (old.length) await deps.removeBackups(old);

    // ---- 3) ใบเสร็จของ Project ที่ถูกลบ ----
    // ข้ามขั้นนี้ถ้าอ่านตาราง projects ไม่ได้ (กันลบใบเสร็จทั้งหมดผิดพลาด)
    // ล้มเหลวได้โดยไม่กระทบไฟล์สำรองที่บันทึกแล้ว (เช่นยังไม่ได้สร้าง bucket receipts)
    let orphanFiles = 0, receiptsError: string | null = null;
    const projects = data.projects as { id: string }[] | null;
    if (projects) {
      try {
        const alive = new Set(projects.map(p => p.id));
        for (const folder of await deps.receiptFolders()) {
          if (!UUID_RE.test(folder) || alive.has(folder)) continue;
          const files = await deps.receiptFiles(folder);
          if (files.length) { await deps.removeReceipts(files); orphanFiles += files.length; }
        }
      } catch (e) { receiptsError = (e as Error).message; }
    }

    return json(200, { file, counts, removed_backups: old.length, removed_orphan_receipts: orphanFiles, receipts_error: receiptsError });
  };
}
