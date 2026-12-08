-- =====================================================================
-- ET Works: ให้ Edge Function (role service_role) อ่าน/เขียนตารางของแอปได้
-- Supabase project ใหม่ไม่ให้สิทธิ์ตารางกับ service_role อัตโนมัติ
-- → send-push อ่าน push_subscriptions ไม่ได้ และ backup สำรองได้แต่ไฟล์ว่าง
-- service_role ใช้เฉพาะใน Edge Function ฝั่งเซิร์ฟเวอร์ (ไม่มีใน frontend)
-- รันซ้ำได้ ไม่แตะข้อมูล
-- =====================================================================

grant usage on schema public to service_role;

grant select, insert, update, delete on
  public.projects,
  public.project_members,
  public.transactions,
  public.work_schedules,
  public.notification_prefs,
  public.push_subscriptions,
  public.audit_log
to service_role;

grant usage, select on all sequences in schema public to service_role;

notify pgrst, 'reload schema';
