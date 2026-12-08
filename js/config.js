// ค่าเชื่อมต่อ Supabase ของ ET Works
// เอามาจาก Supabase Dashboard → Project Settings → API
//   - Project URL
//   - Publishable key (หรือ anon key) — key นี้เปิดเผยได้ เพราะข้อมูลถูกป้องกันด้วย RLS
// ห้ามใส่ service_role key หรือ secret key ในไฟล์นี้เด็ดขาด
export const SUPABASE_URL = '';
export const SUPABASE_ANON_KEY = '';
