-- =====================================================================
-- ET Works — สร้างฐานข้อมูลทั้งหมดใน Supabase project ใหม่ (ของตัวเอง)
-- วิธีใช้: Supabase Dashboard → SQL Editor → New query → วางทั้งไฟล์ → Run
-- รันครั้งเดียวกับ project ใหม่ (รันซ้ำได้ ไม่ทำข้อมูลหาย)
-- ไม่ต้องรันไฟล์ใน supabase/migrations/ ของ repo เดิมอีก — ไฟล์นี้รวมไว้หมดแล้ว
-- =====================================================================

-- ---------- ตาราง ----------
create table if not exists public.projects (
  id          uuid primary key default gen_random_uuid(),
  name        text not null,
  budget      numeric(14,2) not null default 0 check (budget >= 0),
  created_by  uuid references auth.users(id) on delete set null default auth.uid(),
  created_at  timestamptz not null default now()
);

create table if not exists public.project_members (
  project_id  uuid not null references public.projects(id) on delete cascade,
  user_id     uuid not null references auth.users(id) on delete cascade,
  role        text not null default 'member' check (role in ('admin','member')),
  created_at  timestamptz not null default now(),
  primary key (project_id, user_id)
);
create index if not exists project_members_user_idx on public.project_members(user_id);

create table if not exists public.transactions (
  id          uuid primary key default gen_random_uuid(),
  project_id  uuid not null references public.projects(id) on delete cascade,
  type        text not null check (type in ('income','expense')),
  description text,
  amount      numeric(14,2) not null check (amount > 0),
  category    text,
  note        text,
  user_id     uuid references auth.users(id) on delete set null default auth.uid(),
  recorded_by text,
  created_at  timestamptz not null default now()
);
create index if not exists transactions_project_created_idx on public.transactions(project_id, created_at desc);

create table if not exists public.work_schedules (
  id           uuid primary key default gen_random_uuid(),
  project_id   uuid not null references public.projects(id) on delete cascade,
  work_date    date not null,
  job_title    text not null,
  work_type    text,
  work_site    text,
  start_time   time,
  end_time     time,
  attendees    text,
  attendee_ids uuid[] not null default '{}',
  note         text,
  created_by   uuid not null references auth.users(id) default auth.uid(),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);
create index if not exists work_schedules_project_date_idx on public.work_schedules(project_id, work_date);
create index if not exists work_schedules_date_idx on public.work_schedules(work_date);

-- ---------- helper functions (ใช้ใน RLS) ----------
create or replace function public.is_project_member(p_project_id uuid)
returns boolean language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.project_members pm
                     where pm.project_id = p_project_id and pm.user_id = (select auth.uid())); $$;

create or replace function public.is_project_admin(p_project_id uuid)
returns boolean language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.project_members pm
                     where pm.project_id = p_project_id and pm.user_id = (select auth.uid()) and pm.role = 'admin'); $$;

create or replace function public.is_any_project_admin()
returns boolean language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.project_members pm
                     where pm.user_id = (select auth.uid()) and pm.role = 'admin'); $$;

-- ---------- RPC ที่หน้าเว็บเรียก ----------
-- สร้าง project: ต้องเป็น admin อยู่แล้ว ยกเว้นยังไม่มี admin เลยในระบบ (คนแรกที่สร้าง = admin คนแรก)
create or replace function public.create_project_for_admin(p_name text, p_budget numeric default 0)
returns public.projects language plpgsql security definer set search_path = ''
as $$
declare v_project public.projects;
begin
  if auth.uid() is null then raise exception 'กรุณาเข้าสู่ระบบก่อน'; end if;
  if not public.is_any_project_admin()
     and exists (select 1 from public.project_members where role = 'admin') then
    raise exception 'เฉพาะ Admin เท่านั้นที่สร้าง Project ได้';
  end if;
  if nullif(trim(p_name), '') is null then raise exception 'กรุณาระบุชื่อ Project'; end if;

  insert into public.projects(name, budget, created_by)
  values (trim(p_name), greatest(coalesce(p_budget, 0), 0), auth.uid())
  returning * into v_project;

  insert into public.project_members(project_id, user_id, role)
  values (v_project.id, auth.uid(), 'admin');

  -- ผู้ใช้ทุกคนในระบบเห็นตารางงานของ project ใหม่ในฐานะ member (ตามพฤติกรรมเว็บเดิม)
  insert into public.project_members(project_id, user_id, role)
  select v_project.id, u.id, 'member' from auth.users u where u.id <> auth.uid()
  on conflict (project_id, user_id) do nothing;

  return v_project;
end; $$;

create or replace function public.add_project_member(p_project_id uuid, p_email text, p_role text default 'member')
returns table(user_id uuid, email text, role text) language plpgsql security definer set search_path = ''
as $$
declare v_user_id uuid; v_email text;
begin
  if auth.uid() is null or not public.is_project_admin(p_project_id) then
    raise exception 'เฉพาะ Admin ของ Project นี้เท่านั้นที่เพิ่มสมาชิกได้';
  end if;
  if lower(coalesce(p_role, '')) not in ('admin','member') then
    raise exception 'Role ต้องเป็น admin หรือ member';
  end if;
  select u.id, u.email::text into v_user_id, v_email
  from auth.users u where lower(u.email) = lower(trim(p_email)) limit 1;
  if v_user_id is null then raise exception 'ไม่พบ Email นี้ กรุณาให้สมาชิกสมัครบัญชีก่อน'; end if;

  insert into public.project_members(project_id, user_id, role)
  values (p_project_id, v_user_id, lower(p_role))
  on conflict on constraint project_members_pkey do update set role = excluded.role;

  return query select v_user_id, v_email, lower(p_role);
end; $$;

create or replace function public.get_project_members(p_project_id uuid)
returns table(user_id uuid, email text, role text) language plpgsql stable security definer set search_path = ''
as $$
begin
  if auth.uid() is null or not public.is_project_member(p_project_id) then
    raise exception 'ไม่มีสิทธิ์ดูสมาชิกของ Project นี้';
  end if;
  return query
    select pm.user_id, u.email::text, pm.role
    from public.project_members pm join auth.users u on u.id = pm.user_id
    where pm.project_id = p_project_id
    order by u.email;
end; $$;

create or replace function public.delete_project(p_project_id uuid)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is null or not public.is_project_admin(p_project_id) then
    raise exception 'เฉพาะ Admin ของ Project นี้เท่านั้นที่ลบได้';
  end if;
  delete from public.projects where id = p_project_id;  -- ลบ transactions / schedules / members ตาม cascade
end; $$;

-- สมาชิกใหม่ที่สมัคร → เป็น member ของทุก project อัตโนมัติ (ตามข้อความในหน้าสมัครของเว็บเดิม)
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  insert into public.project_members(project_id, user_id, role)
  select p.id, new.id, 'member' from public.projects p
  on conflict (project_id, user_id) do nothing;
  return new;
end; $$;

drop trigger if exists on_auth_user_created_add_member on auth.users;
create trigger on_auth_user_created_add_member
  after insert on auth.users for each row execute function public.handle_new_user();

-- อัปเดต updated_at ของตารางงานอัตโนมัติ
create or replace function public.touch_updated_at()
returns trigger language plpgsql set search_path = ''
as $$ begin new.updated_at = now(); return new; end; $$;

drop trigger if exists work_schedules_touch on public.work_schedules;
create trigger work_schedules_touch before update on public.work_schedules
  for each row execute function public.touch_updated_at();

-- ---------- สิทธิ์เรียก function ----------
revoke all on function public.create_project_for_admin(text, numeric) from public, anon;
revoke all on function public.add_project_member(uuid, text, text)    from public, anon;
revoke all on function public.get_project_members(uuid)               from public, anon;
revoke all on function public.delete_project(uuid)                    from public, anon;
revoke all on function public.handle_new_user()                       from public, anon, authenticated;
grant execute on function public.create_project_for_admin(text, numeric) to authenticated;
grant execute on function public.add_project_member(uuid, text, text)    to authenticated;
grant execute on function public.get_project_members(uuid)               to authenticated;
grant execute on function public.delete_project(uuid)                    to authenticated;

-- ---------- RLS ----------
alter table public.projects        enable row level security;
alter table public.project_members enable row level security;
alter table public.transactions    enable row level security;
alter table public.work_schedules  enable row level security;

-- projects: สมาชิกดูได้, admin แก้/ลบ, สร้างผ่าน RPC เท่านั้น
drop policy if exists "Project members can view assigned projects" on public.projects;
drop policy if exists "Project admins can update assigned projects" on public.projects;
drop policy if exists "Project admins can delete assigned projects" on public.projects;
create policy "Project members can view assigned projects" on public.projects
  for select to authenticated using (public.is_project_member(id));
create policy "Project admins can update assigned projects" on public.projects
  for update to authenticated using (public.is_project_admin(id)) with check (public.is_project_admin(id));
create policy "Project admins can delete assigned projects" on public.projects
  for delete to authenticated using (public.is_project_admin(id));

-- project_members
drop policy if exists "Project admins can view assigned members" on public.project_members;
drop policy if exists "Project admins can manage memberships" on public.project_members;
create policy "Project admins can view assigned members" on public.project_members
  for select to authenticated using (public.is_project_member(project_id));
create policy "Project admins can manage memberships" on public.project_members
  for all to authenticated using (public.is_project_admin(project_id)) with check (public.is_project_admin(project_id));

-- transactions: admin ของ project เท่านั้น
drop policy if exists "Only project admins can view transactions" on public.transactions;
drop policy if exists "Only project admins can insert transactions" on public.transactions;
drop policy if exists "Only project admins can update transactions" on public.transactions;
drop policy if exists "Only project admins can delete transactions" on public.transactions;
create policy "Only project admins can view transactions" on public.transactions
  for select to authenticated using (public.is_project_admin(project_id));
create policy "Only project admins can insert transactions" on public.transactions
  for insert to authenticated with check (public.is_project_admin(project_id) and user_id = (select auth.uid()));
create policy "Only project admins can update transactions" on public.transactions
  for update to authenticated using (public.is_project_admin(project_id)) with check (public.is_project_admin(project_id));
create policy "Only project admins can delete transactions" on public.transactions
  for delete to authenticated using (public.is_project_admin(project_id));

-- work_schedules: สมาชิก project ดู/สร้าง, ผู้สร้างหรือ admin แก้/ลบ
drop policy if exists "Assigned members can view work schedules" on public.work_schedules;
drop policy if exists "Assigned members can create work schedules" on public.work_schedules;
drop policy if exists "Creators or admins can update work schedules" on public.work_schedules;
drop policy if exists "Creators or admins can delete work schedules" on public.work_schedules;
create policy "Assigned members can view work schedules" on public.work_schedules
  for select to authenticated using (public.is_project_member(project_id));
create policy "Assigned members can create work schedules" on public.work_schedules
  for insert to authenticated with check (created_by = (select auth.uid()) and public.is_project_member(project_id));
create policy "Creators or admins can update work schedules" on public.work_schedules
  for update to authenticated
  using (created_by = (select auth.uid()) or public.is_project_admin(project_id))
  with check (public.is_project_member(project_id) and (created_by = (select auth.uid()) or public.is_project_admin(project_id)));
create policy "Creators or admins can delete work schedules" on public.work_schedules
  for delete to authenticated using (created_by = (select auth.uid()) or public.is_project_admin(project_id));
