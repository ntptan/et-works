-- =====================================================================
-- ET Works: ให้ทุกคนเป็น Admin ของทุก Project (ตามที่เจ้าของระบบขอ)
-- 1) ผู้ใช้ทุกคนที่มีอยู่ → Admin ของทุก Project ที่มีอยู่
-- 2) คนที่สมัครใหม่ → Admin ของทุก Project อัตโนมัติ
-- 3) Project ที่สร้างใหม่ → ผู้ใช้ทุกคนเป็น Admin
-- ผล: ทุกคนเห็นและจัดการเงิน สมาชิก งาน รายงาน ได้ทุก Project
-- ไม่ลบข้อมูลใด ๆ (เปลี่ยนแค่ role) — การเปลี่ยนจะถูกบันทึกใน audit_log ถ้ารัน migration นั้นแล้ว
-- รันซ้ำได้
--
-- ถ้าอยากกลับไปใช้แบบเดิม (คนใหม่เป็น Member): รันส่วน handle_new_user และ create_project_for_admin
-- จาก supabase/000_full_schema.sql อีกครั้ง แล้วปรับสิทธิ์รายคนในแอป (ตั้งค่า → สมาชิก)
-- =====================================================================

-- 1) ทุกคน × ทุก Project = admin
insert into public.project_members (project_id, user_id, role)
select p.id, u.id, 'admin'
from public.projects p cross join auth.users u
on conflict (project_id, user_id) do update set role = 'admin'
where public.project_members.role <> 'admin';

-- 2) สมัครใหม่ → admin ของทุก Project
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.project_members(project_id, user_id, role)
  select p.id, new.id, 'admin' from public.projects p
  on conflict (project_id, user_id) do update set role = 'admin';
  return new;
end; $$;

revoke all on function public.handle_new_user() from public, anon, authenticated;

-- 3) สร้าง Project → ผู้ใช้ทุกคนเป็น admin
create or replace function public.create_project_for_admin(p_name text, p_budget numeric default 0)
returns public.projects language plpgsql security definer set search_path = ''
as $$
declare v_project public.projects;
begin
  if auth.uid() is null then raise exception 'กรุณาเข้าสู่ระบบก่อน'; end if;
  if nullif(trim(p_name), '') is null then raise exception 'กรุณาระบุชื่อ Project'; end if;

  insert into public.projects(name, budget, created_by)
  values (trim(p_name), greatest(coalesce(p_budget, 0), 0), auth.uid())
  returning * into v_project;

  insert into public.project_members(project_id, user_id, role)
  select v_project.id, u.id, 'admin' from auth.users u
  on conflict (project_id, user_id) do update set role = 'admin';

  return v_project;
end; $$;

revoke all on function public.create_project_for_admin(text, numeric) from public, anon;
grant execute on function public.create_project_for_admin(text, numeric) to authenticated;

notify pgrst, 'reload schema';
