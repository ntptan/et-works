// ค่าเชื่อมต่อ Supabase ของ ET Works
// เอามาจาก Supabase Dashboard → Project Settings → API
//   - Project URL
//   - Publishable key (หรือ anon key) — key นี้เปิดเผยได้ เพราะข้อมูลถูกป้องกันด้วย RLS
// ห้ามใส่ service_role key หรือ secret key ในไฟล์นี้เด็ดขาด
export const SUPABASE_URL = 'https://eoctiheguqdadikotdty.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_Kq7M8YTaZmMnjBiRv1wp0Q_glJNrHeE';

// Web Push: VAPID public key (เปิดเผยได้) — ได้จากคำสั่ง npx web-push generate-vapid-keys
// ส่วน private key ให้ตั้งเป็น Supabase Secret เท่านั้น ห้ามใส่ในไฟล์นี้
export const VAPID_PUBLIC_KEY = 'BNIR6VULQlDz9BaQh20u7Pa5knC7_bpQTUZXCdtoSLb9RwHYXVrGRjoavEbtASayUkBICrHRy2qDJ9UiATPybJM';
