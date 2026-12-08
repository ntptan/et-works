// สร้าง Supabase client จาก js/config.js
// ถ้า config.js ยังว่าง จะลองใช้ค่าเก่าใน localStorage 'team_money_config' (fallback เท่านั้น)
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

function readConfig() {
  if (SUPABASE_URL && SUPABASE_ANON_KEY) return { url: SUPABASE_URL, key: SUPABASE_ANON_KEY };
  try {
    const saved = JSON.parse(localStorage.getItem('team_money_config') || 'null');
    if (saved?.url && saved?.key) return saved;
  } catch { /* ค่าเสีย ข้ามไป */ }
  return null;
}

const cfg = readConfig();

// sb เป็น null ถ้ายังไม่ได้ตั้งค่า — app.js จะแสดงข้อความแจ้ง
export const sb = cfg ? createClient(cfg.url, cfg.key) : null;
