-- 20261221100000 พิกัดสถานที่ของงาน (ปักหมุดจากแผนที่) — ปุ่ม "เปิดแผนที่" จะไปตรงจุด ไม่ต้องเดาจากชื่อ
-- - เพิ่มคอลัมน์ site_lat / site_lng (nullable) · work_site (ชื่อสถานที่) ใช้เหมือนเดิม
-- - ต้องมีครบคู่หรือไม่มีเลย และอยู่ในช่วงพิกัดที่ถูกต้อง
-- แบบเพิ่มเท่านั้น · รันซ้ำได้

alter table public.work_schedules add column if not exists site_lat double precision;
alter table public.work_schedules add column if not exists site_lng double precision;

alter table public.work_schedules drop constraint if exists work_schedules_site_coords_check;
alter table public.work_schedules add constraint work_schedules_site_coords_check check (
  (site_lat is null and site_lng is null)
  or (site_lat is not null and site_lng is not null
      and site_lat between -90 and 90 and site_lng between -180 and 180)
);

notify pgrst, 'reload schema';
