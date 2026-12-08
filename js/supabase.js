// สร้าง Supabase client จาก js/config.js เท่านั้น (ไม่ใช้ Supabase เก่าของ team-money แล้ว)
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';
import { SUPABASE_URL, SUPABASE_ANON_KEY } from './config.js';

// ล้างค่า URL/key ของ Supabase เก่าที่หน้าเว็บเดิมเคยเขียนไว้ในเครื่องผู้ใช้
localStorage.removeItem('team_money_config');

// sb เป็น null ถ้ายังไม่ได้ใส่ค่าใน config.js — app.js จะแสดงข้อความแจ้ง
export const sb = SUPABASE_URL && SUPABASE_ANON_KEY ? createClient(SUPABASE_URL, SUPABASE_ANON_KEY) : null;

// ดึงทุกแถว ทีละ 1,000 (Supabase คืนได้สูงสุด 1,000 แถวต่อครั้ง)
// build = () => query ใหม่ทุกครั้ง เช่น () => sb.from('transactions').select('type,amount')
export async function fetchAll(build, pageSize = 1000) {
  const all = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await build().range(from, from + pageSize - 1);
    if (error) return { data: null, error };
    all.push(...(data || []));
    if (!data || data.length < pageSize) return { data: all, error: null };
  }
}
