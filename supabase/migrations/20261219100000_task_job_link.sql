-- 20261219100000 เชื่อม "ขั้นตอน" (project_tasks) กับ "งาน" (work_schedules) + รายละเอียดตอนติ๊กเสร็จ
-- - work_schedules.task_id: งานนัดนี้ทำเพื่อขั้นตอนไหน (ไม่บังคับ, ลบขั้นตอน → งานยังอยู่)
-- - project_tasks.done_note: รายละเอียดสิ่งที่ทำตอนยืนยันว่าขั้นตอนเสร็จ (ล้างอัตโนมัติเมื่อยกเลิกเสร็จ)
-- แบบเพิ่มเท่านั้น · รันซ้ำได้

-- ---------- 1) คอลัมน์ใหม่ ----------
alter table public.work_schedules
  add column if not exists task_id uuid references public.project_tasks(id) on delete set null;
create index if not exists work_schedules_task_idx on public.work_schedules(task_id) where task_id is not null;

alter table public.project_tasks add column if not exists done_note text;
alter table public.project_tasks drop constraint if exists project_tasks_done_note_len;
alter table public.project_tasks add constraint project_tasks_done_note_len
  check (done_note is null or char_length(done_note) <= 1000);

-- ---------- 2) guard ขั้นตอน: เหมือนเดิม + ล้าง done_note เมื่อไม่เสร็จ ----------
create or replace function public.project_tasks_guard()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and auth.uid() is not null and not public.is_project_admin(old.project_id)
     and (new.title is distinct from old.title or new.sort is distinct from old.sort
          or new.project_id is distinct from old.project_id or new.created_by is distinct from old.created_by) then
    raise exception 'เฉพาะ Admin ของ Project แก้ชื่อหรือลำดับขั้นตอนได้';
  end if;
  if new.done and (tg_op = 'INSERT' or not old.done) then
    new.done_at := now();
    new.done_by := auth.uid();
  elsif not new.done then
    new.done_at := null;
    new.done_by := null;
    new.done_note := null;
  else
    new.done_at := old.done_at;
    new.done_by := old.done_by;
  end if;
  new.done_note := nullif(btrim(new.done_note), '');
  return new;
end; $$;
revoke all on function public.project_tasks_guard() from public, anon, authenticated;

-- ---------- 3) งานต้องผูกกับขั้นตอนของ Project เดียวกัน ----------
create or replace function public.work_schedules_task_guard()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.task_id is not null and not exists (
       select 1 from public.project_tasks t where t.id = new.task_id and t.project_id = new.project_id) then
    raise exception 'ขั้นตอนที่เลือกไม่ได้อยู่ใน Project นี้';
  end if;
  return new;
end; $$;
revoke all on function public.work_schedules_task_guard() from public, anon, authenticated;
drop trigger if exists work_schedules_task_guard on public.work_schedules;
create trigger work_schedules_task_guard before insert or update of task_id, project_id on public.work_schedules
  for each row execute function public.work_schedules_task_guard();

-- ---------- 4) แจ้งเตือนติ๊กเสร็จ: ใส่รายละเอียดที่กรอกด้วย ----------
create or replace function public.notify_task_done()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare v_admins uuid[]; v_project text; v_total int; v_done int;
begin
  if not new.done or (tg_op = 'UPDATE' and old.done) then return new; end if;
  select array_agg(pm.user_id) into v_admins from public.project_members pm
   where pm.project_id = new.project_id and pm.role = 'admin' and pm.user_id is distinct from auth.uid();
  if v_admins is null then return new; end if;
  select p.name into v_project from public.projects p where p.id = new.project_id;
  select count(*), count(*) filter (where t.done) into v_total, v_done
    from public.project_tasks t where t.project_id = new.project_id;
  perform public.send_push(
    v_admins,
    coalesce(v_project, 'Project') || ': ' || new.title || ' เสร็จแล้ว',
    'ความคืบหน้า ' || round(v_done::numeric / greatest(v_total, 1) * 100) || '% (' || v_done || '/' || v_total || ' ขั้น)'
      || coalesce(' · ' || left(nullif(coalesce(new.done_note, new.note), ''), 120), ''),
    '#/project?id=' || new.project_id::text, 'assigned_work');
  return new;
exception when others then
  raise warning 'notify_task_done: %', sqlerrm;
  return new;
end; $$;
revoke all on function public.notify_task_done() from public, anon, authenticated;

notify pgrst, 'reload schema';
