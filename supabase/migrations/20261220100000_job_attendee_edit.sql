-- 20261220100000 คนที่ไป (อยู่ใน attendee_ids) แก้ไขงานนั้นได้ แม้ไม่ได้เป็นคนสร้าง/Admin
-- - เพิ่ม policy update ใหม่ (policy แบบ permissive จะ OR กับของเดิม) · ไม่แตะ policy เดิม
-- - ลบงานยังเป็นของคนสร้างหรือ Admin เหมือนเดิม
-- - กันคนที่ไปย้ายงานไป Project อื่น หรือเปลี่ยนคนสร้าง
-- แบบเพิ่มเท่านั้น · รันซ้ำได้

drop policy if exists "Attendees can update their work schedules" on public.work_schedules;
create policy "Attendees can update their work schedules" on public.work_schedules
  for update to authenticated
  using (public.is_project_member(project_id) and (select auth.uid()) = any(attendee_ids))
  with check (public.is_project_member(project_id));

create or replace function public.work_schedules_attendee_guard()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is null
     or old.created_by = auth.uid()
     or public.is_project_admin(old.project_id) then
    return new;
  end if;
  -- เหลือแต่กรณี "คนที่ไป" แก้ผ่าน policy ใหม่
  if new.project_id is distinct from old.project_id then
    raise exception 'คนที่ไปงานย้ายงานไป Project อื่นไม่ได้ ให้คนสร้างงานหรือ Admin ทำ';
  end if;
  if new.created_by is distinct from old.created_by then
    raise exception 'เปลี่ยนคนสร้างงานไม่ได้';
  end if;
  return new;
end; $$;
revoke all on function public.work_schedules_attendee_guard() from public, anon, authenticated;
drop trigger if exists work_schedules_attendee_guard on public.work_schedules;
create trigger work_schedules_attendee_guard before update on public.work_schedules
  for each row execute function public.work_schedules_attendee_guard();

notify pgrst, 'reload schema';
