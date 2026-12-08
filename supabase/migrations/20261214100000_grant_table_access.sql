-- =====================================================================
-- ET Works: ให้ API (ผู้ใช้ที่ login แล้ว) เข้าถึงตารางของแอปได้
-- Supabase project ใหม่บางตัวไม่ "expose" ตารางใหม่ให้ Data API อัตโนมัติ
-- → แอปเจอ "permission denied for table ..." แม้ RLS ถูกต้อง
-- ไฟล์นี้ให้สิทธิ์ระดับตารางกับ role authenticated เท่านั้น (anon = คนที่ยังไม่ login ไม่ได้อะไร)
-- RLS ยังเป็นตัวกำหนดว่าแต่ละคนเห็น/แก้แถวไหนได้เหมือนเดิม
-- รันซ้ำได้ ไม่แตะข้อมูล
-- =====================================================================

grant usage on schema public to authenticated;

grant select, insert, update, delete on
  public.projects,
  public.project_members,
  public.transactions,
  public.work_schedules,
  public.notification_prefs,
  public.push_subscriptions
to authenticated;

-- audit_log: อ่านได้อย่างเดียว (เขียนจาก trigger เท่านั้น)
grant select on public.audit_log to authenticated;
revoke insert, update, delete, truncate on public.audit_log from anon, authenticated;

-- ฟังก์ชันที่ RLS ใช้ตรวจสิทธิ์ ต้องเรียกได้
grant execute on function public.is_project_member(uuid)  to authenticated;
grant execute on function public.is_project_admin(uuid)   to authenticated;
grant execute on function public.is_any_project_admin()   to authenticated;
grant execute on function public.receipt_project_id(text) to authenticated;

notify pgrst, 'reload schema';
