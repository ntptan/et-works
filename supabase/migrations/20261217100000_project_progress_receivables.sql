-- =====================================================================
-- ET Works: สถานะ Project + ความคืบหน้า (ขั้นตอนงาน) + เงินค้างรับ
-- - projects: เพิ่ม status ('active' | 'done') และ closed_at  (เพิ่มอย่างเดียว ไม่แตะข้อมูลเดิม)
-- - project_tasks: ขั้นตอนงานของ Project → % ความคืบหน้า = เสร็จ / ทั้งหมด
--     สมาชิก Project ดูและติ๊กเสร็จได้ · เพิ่ม/แก้ชื่อ/ลบ/เรียงลำดับ เฉพาะ Admin
-- - receivables: เงินค้างรับจากลูกค้า (เฉพาะ Admin เหมือนรายการเงิน)
--     receive_receivable() = กด "ได้รับแล้ว" → สร้างรายรับ + ปิดรายการในคราวเดียว
-- - แจ้งเตือน: ติ๊กขั้นตอนเสร็จ → Admin ของ Project (ประเภท assigned_work)
--              เงินครบกำหนดวันนี้ / สรุปเลยกำหนดทุกวันจันทร์ → Admin (ประเภท budget_alert)
-- รันซ้ำได้
-- =====================================================================

-- ---------- 1) สถานะ Project ----------
alter table public.projects add column if not exists status text default 'active';
alter table public.projects add column if not exists closed_at timestamptz;
alter table public.projects drop constraint if exists projects_status_check;
alter table public.projects add constraint projects_status_check check (status is null or status in ('active', 'done'));

-- ---------- 2) ขั้นตอนงาน ----------
create table if not exists public.project_tasks (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references public.projects(id) on delete cascade,
  title       text not null check (char_length(btrim(title)) between 1 and 200),
  sort        int  not null default 0,
  done        boolean not null default false,
  done_at     timestamptz,
  done_by     uuid references auth.users(id) on delete set null,
  note        text check (note is null or char_length(note) <= 500),
  created_by  uuid references auth.users(id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now()
);
create index if not exists project_tasks_project_idx on public.project_tasks(project_id, sort);

-- ติ๊กเสร็จ: ระบบใส่เวลา/คนให้เอง · Member แก้ได้เฉพาะ done และ note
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
  else
    new.done_at := old.done_at;
    new.done_by := old.done_by;
  end if;
  return new;
end; $$;
revoke all on function public.project_tasks_guard() from public, anon, authenticated;
drop trigger if exists project_tasks_guard on public.project_tasks;
create trigger project_tasks_guard before insert or update on public.project_tasks
  for each row execute function public.project_tasks_guard();

alter table public.project_tasks enable row level security;
drop policy if exists "Project members can view tasks" on public.project_tasks;
drop policy if exists "Project admins can add tasks" on public.project_tasks;
drop policy if exists "Project members can update tasks" on public.project_tasks;
drop policy if exists "Project admins can delete tasks" on public.project_tasks;
create policy "Project members can view tasks" on public.project_tasks
  for select to authenticated using (public.is_project_member(project_id));
create policy "Project admins can add tasks" on public.project_tasks
  for insert to authenticated with check (public.is_project_admin(project_id));
create policy "Project members can update tasks" on public.project_tasks
  for update to authenticated using (public.is_project_member(project_id))
  with check (public.is_project_member(project_id));
create policy "Project admins can delete tasks" on public.project_tasks
  for delete to authenticated using (public.is_project_admin(project_id));

-- ---------- 3) เงินค้างรับ ----------
create table if not exists public.receivables (
  id              uuid primary key default gen_random_uuid(),
  project_id      uuid not null references public.projects(id) on delete cascade,
  description     text not null check (char_length(btrim(description)) between 1 and 200),
  amount          numeric(14,2) not null check (amount > 0),
  due_date        date not null,
  note            text check (note is null or char_length(note) <= 500),
  status          text not null default 'open' check (status in ('open', 'received')),
  received_at     timestamptz,
  transaction_id  uuid references public.transactions(id) on delete set null,
  created_by      uuid references auth.users(id) on delete set null default auth.uid(),
  created_at      timestamptz not null default now()
);
create index if not exists receivables_open_idx on public.receivables(project_id, status, due_date);

alter table public.receivables enable row level security;
drop policy if exists "Project admins can view receivables" on public.receivables;
drop policy if exists "Project admins can add receivables" on public.receivables;
drop policy if exists "Project admins can update receivables" on public.receivables;
drop policy if exists "Project admins can delete receivables" on public.receivables;
create policy "Project admins can view receivables" on public.receivables
  for select to authenticated using (public.is_project_admin(project_id));
create policy "Project admins can add receivables" on public.receivables
  for insert to authenticated with check (public.is_project_admin(project_id));
create policy "Project admins can update receivables" on public.receivables
  for update to authenticated using (public.is_project_admin(project_id))
  with check (public.is_project_admin(project_id));
create policy "Project admins can delete receivables" on public.receivables
  for delete to authenticated using (public.is_project_admin(project_id));

-- "ได้รับแล้ว": สร้างรายรับ + ปิดรายการค้างรับ (ทำงานด้วยสิทธิ์ผู้ใช้ → RLS ตรวจเหมือนบันทึกเอง)
create or replace function public.receive_receivable(p_id uuid, p_date date default null)
returns uuid language plpgsql security invoker set search_path = ''
as $$
declare r public.receivables; v_tx uuid; v_at timestamptz;
begin
  select * into r from public.receivables where id = p_id for update;
  if not found then raise exception 'ไม่พบรายการค้างรับ หรือไม่มีสิทธิ์'; end if;
  if r.status = 'received' then return r.transaction_id; end if;
  -- วันที่รับเงิน: เที่ยงวันเวลาไทย (ตรงกับฟอร์มบันทึกเงินที่เลือกวันย้อนหลัง)
  v_at := case when p_date is null or p_date = (now() at time zone 'Asia/Bangkok')::date then now()
               else (p_date + time '12:00') at time zone 'Asia/Bangkok' end;
  insert into public.transactions (project_id, type, description, amount, category, note, user_id, recorded_by, created_at)
  values (r.project_id, 'income', r.description, r.amount, 'รับชำระ', r.note, auth.uid(),
          coalesce(auth.jwt() ->> 'email', ''), v_at)
  returning id into v_tx;
  update public.receivables set status = 'received', received_at = now(), transaction_id = v_tx where id = p_id;
  return v_tx;
end; $$;
revoke all on function public.receive_receivable(uuid, date) from public, anon;
grant execute on function public.receive_receivable(uuid, date) to authenticated;

-- ---------- 4) สิทธิ์ระดับตาราง (API + backup) ----------
grant select, insert, update, delete on public.project_tasks, public.receivables to authenticated;
grant select, insert, update, delete on public.project_tasks, public.receivables to service_role;

-- ---------- 5) ประวัติการแก้ไข ----------
drop trigger if exists project_tasks_audit on public.project_tasks;
create trigger project_tasks_audit after insert or update or delete on public.project_tasks
  for each row execute function public.write_audit_log();
drop trigger if exists receivables_audit on public.receivables;
create trigger receivables_audit after insert or update or delete on public.receivables
  for each row execute function public.write_audit_log();

-- ---------- 6) แจ้งเตือน: ติ๊กขั้นตอนเสร็จ → Admin ของ Project ----------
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
      || coalesce(' · ' || nullif(new.note, ''), ''),
    '#/project?id=' || new.project_id::text, 'assigned_work');
  return new;
exception when others then
  raise warning 'notify_task_done: %', sqlerrm;
  return new;
end; $$;
revoke all on function public.notify_task_done() from public, anon, authenticated;
drop trigger if exists project_tasks_notify on public.project_tasks;
create trigger project_tasks_notify after insert or update of done on public.project_tasks
  for each row execute function public.notify_task_done();

-- ---------- 7) แจ้งเตือนเงินค้างรับทุกเช้า 07:35 ----------
-- ครบกำหนดวันนี้ทุกวัน · วันจันทร์สรุปรายการที่เลยกำหนด
create or replace function public.notify_receivables()
returns int language plpgsql security definer set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Bangkok')::date;
  v_monday boolean := extract(isodow from v_today) = 1;
  r record; v_count int := 0;
begin
  for r in
    select x.project_id, p.name,
           count(*) filter (where x.due_date = v_today) as due_n,
           coalesce(sum(x.amount) filter (where x.due_date = v_today), 0) as due_sum,
           count(*) filter (where x.due_date < v_today) as late_n,
           coalesce(sum(x.amount) filter (where x.due_date < v_today), 0) as late_sum
      from public.receivables x join public.projects p on p.id = x.project_id
     where x.status = 'open' and x.due_date <= v_today
     group by x.project_id, p.name
  loop
    if r.due_n > 0 or (v_monday and r.late_n > 0) then
      perform public.send_push(
        (select array_agg(pm.user_id) from public.project_members pm where pm.project_id = r.project_id and pm.role = 'admin'),
        'เงินค้างรับ: ' || r.name,
        concat_ws(' · ',
          case when r.due_n > 0 then 'ครบกำหนดวันนี้ ' || public.fmt_baht(r.due_sum) end,
          case when r.late_n > 0 then 'เลยกำหนด ' || r.late_n || ' รายการ ' || public.fmt_baht(r.late_sum) end),
        '#/project?id=' || r.project_id::text, 'budget_alert');
      v_count := v_count + 1;
    end if;
  end loop;
  return v_count;
end; $$;
revoke all on function public.notify_receivables() from public, anon, authenticated;

do $$
begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'etworks-receivables';
  perform cron.schedule('etworks-receivables', '35 0 * * *', 'select public.notify_receivables()');
exception when others then
  raise warning 'ตั้ง pg_cron ไม่สำเร็จ: % — เปิด extension pg_cron ใน Dashboard แล้วรันไฟล์นี้อีกครั้ง', sqlerrm;
end $$;

notify pgrst, 'reload schema';
