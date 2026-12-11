-- =====================================================================
-- ET Works — ติดตั้งฐานข้อมูลทั้งหมดในครั้งเดียว (สำหรับ Supabase project ใหม่)
-- วิธีใช้: Supabase Dashboard → SQL Editor → New query → วางทั้งไฟล์ → Run
-- รันซ้ำได้ ไม่ทำข้อมูลหาย
--
-- ไฟล์นี้สร้างจากการต่อไฟล์ต่อไปนี้ตามลำดับ (อย่าแก้ไฟล์นี้ตรง ๆ — แก้ที่ไฟล์ต้นทาง):
--   supabase/000_full_schema.sql
--   supabase/migrations/20261208100000_push_notifications.sql
--   supabase/migrations/20261209100000_receipts.sql
--   supabase/migrations/20261210100000_tax_fields.sql
--   supabase/migrations/20261211100000_audit_log.sql
--   supabase/migrations/20261212100000_backups.sql
--   supabase/migrations/20261213100000_everyone_admin.sql
--   supabase/migrations/20261214100000_grant_table_access.sql
-- ไม่รวมไฟล์เก่า 202611110001_* และ 20261208020*_* (รวมอยู่ใน 000_full_schema.sql แล้ว)
-- =====================================================================


-- #####################################################################
-- ##### supabase/000_full_schema.sql
-- #####################################################################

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


-- #####################################################################
-- ##### supabase/migrations/20261208100000_push_notifications.sql
-- #####################################################################

-- =====================================================================
-- Phase 3 Web Push — ตารางสมัครรับแจ้งเตือน + ตัวเลือก + trigger ส่งแจ้งเตือน
-- วิธีใช้: Supabase Dashboard → SQL Editor → วางทั้งไฟล์ → Run (รันหลัง 000_full_schema.sql)
-- รันซ้ำได้ ไม่ลบ/ไม่แก้ข้อมูลเดิม (เพิ่มตารางใหม่ + function + trigger เท่านั้น)
--
-- ก่อนแจ้งเตือนอัตโนมัติจะทำงาน ต้องเก็บค่า 2 อย่างใน Vault (ดูท้ายไฟล์):
--   push_function_url   = https://<project-ref>.supabase.co/functions/v1/send-push
--   push_webhook_secret = ค่าเดียวกับ Secret PUSH_WEBHOOK_SECRET ของ Edge Function
-- ถ้ายังไม่ตั้ง trigger จะข้ามการส่งเงียบ ๆ — การบันทึกเงิน/งานไม่สะดุด
-- =====================================================================

create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

-- ---------- ตาราง ----------
-- เครื่องที่สมัครรับแจ้งเตือน (1 user มีได้หลายเครื่อง)
create table if not exists public.push_subscriptions (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid not null references auth.users(id) on delete cascade default auth.uid(),
  endpoint    text not null unique,
  p256dh      text not null,
  auth        text not null,
  user_agent  text,
  created_at  timestamptz not null default now()
);
create index if not exists push_subscriptions_user_idx on public.push_subscriptions(user_id);

-- ประเภทแจ้งเตือนที่ผู้ใช้เลือก (ไม่มีแถว = เปิดทุกประเภท)
create table if not exists public.notification_prefs (
  user_id          uuid primary key references auth.users(id) on delete cascade default auth.uid(),
  new_transaction  boolean not null default true,
  assigned_work    boolean not null default true,
  daily_reminder   boolean not null default true,
  budget_alert     boolean not null default true,
  updated_at       timestamptz not null default now()
);

-- ---------- RLS: เห็น/แก้ได้เฉพาะของตัวเอง ----------
alter table public.push_subscriptions enable row level security;
alter table public.notification_prefs enable row level security;

drop policy if exists "Users view own push subscriptions"   on public.push_subscriptions;
drop policy if exists "Users insert own push subscriptions" on public.push_subscriptions;
drop policy if exists "Users update own push subscriptions" on public.push_subscriptions;
drop policy if exists "Users delete own push subscriptions" on public.push_subscriptions;
create policy "Users view own push subscriptions" on public.push_subscriptions
  for select to authenticated using (user_id = (select auth.uid()));
create policy "Users insert own push subscriptions" on public.push_subscriptions
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "Users update own push subscriptions" on public.push_subscriptions
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "Users delete own push subscriptions" on public.push_subscriptions
  for delete to authenticated using (user_id = (select auth.uid()));

drop policy if exists "Users view own notification prefs"   on public.notification_prefs;
drop policy if exists "Users insert own notification prefs" on public.notification_prefs;
drop policy if exists "Users update own notification prefs" on public.notification_prefs;
drop policy if exists "Users delete own notification prefs" on public.notification_prefs;
create policy "Users view own notification prefs" on public.notification_prefs
  for select to authenticated using (user_id = (select auth.uid()));
create policy "Users insert own notification prefs" on public.notification_prefs
  for insert to authenticated with check (user_id = (select auth.uid()));
create policy "Users update own notification prefs" on public.notification_prefs
  for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "Users delete own notification prefs" on public.notification_prefs
  for delete to authenticated using (user_id = (select auth.uid()));

-- ---------- RPC: ผูกเครื่องนี้กับบัญชีที่ login อยู่ ----------
-- เครื่องเดียวกันเปลี่ยนบัญชี → endpoint เดิมย้ายมาเป็นของบัญชีใหม่ (บัญชีเก่าจะไม่ได้แจ้งเตือนบนเครื่องนี้อีก)
create or replace function public.register_push_subscription(p_endpoint text, p_p256dh text, p_auth text, p_user_agent text default null)
returns void language plpgsql security definer set search_path = ''
as $$
begin
  if auth.uid() is null then raise exception 'กรุณาเข้าสู่ระบบก่อน'; end if;
  if coalesce(p_endpoint, '') !~ '^https://' or coalesce(p_p256dh, '') = '' or coalesce(p_auth, '') = '' then
    raise exception 'ข้อมูลการสมัครแจ้งเตือนไม่ถูกต้อง';
  end if;
  insert into public.push_subscriptions(user_id, endpoint, p256dh, auth, user_agent)
  values (auth.uid(), p_endpoint, p_p256dh, p_auth, left(p_user_agent, 300))
  on conflict (endpoint) do update
    set user_id = excluded.user_id, p256dh = excluded.p256dh, auth = excluded.auth,
        user_agent = excluded.user_agent, created_at = now();
end; $$;

revoke all on function public.register_push_subscription(text, text, text, text) from public, anon;
grant execute on function public.register_push_subscription(text, text, text, text) to authenticated;

-- ---------- ตัวส่ง: เรียก Edge Function send-push ผ่าน pg_net ----------
-- ใช้ภายในฐานข้อมูลเท่านั้น (trigger / pg_cron) — ผู้ใช้เรียกตรงไม่ได้
create or replace function public.send_push(p_user_ids uuid[], p_title text, p_body text, p_url text, p_type text)
returns void language plpgsql security definer set search_path = ''
as $$
declare v_url text; v_secret text; v_ids uuid[];
begin
  select array_agg(distinct x) into v_ids from unnest(p_user_ids) x where x is not null;
  if v_ids is null or cardinality(v_ids) = 0 then return; end if;
  begin
    select decrypted_secret into v_url    from vault.decrypted_secrets where name = 'push_function_url'   limit 1;
    select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'push_webhook_secret' limit 1;
  exception when others then
    raise warning 'send_push: อ่าน Vault ไม่ได้ (%)', sqlerrm;
    return;
  end;
  if v_url is null or v_secret is null then
    raise notice 'send_push: ยังไม่ได้ตั้ง push_function_url / push_webhook_secret ใน Vault — ข้ามการส่ง';
    return;
  end if;
  perform net.http_post(
    url := v_url,
    body := jsonb_build_object('user_ids', to_jsonb(v_ids), 'title', p_title, 'body', p_body, 'url', p_url, 'type', p_type),
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', v_secret),
    timeout_milliseconds := 8000
  );
exception when others then
  -- แจ้งเตือนส่งไม่ได้ต้องไม่ทำให้การบันทึกข้อมูลล้ม
  raise warning 'send_push ล้มเหลว: %', sqlerrm;
end; $$;

revoke all on function public.send_push(uuid[], text, text, text, text) from public, anon, authenticated;

-- จัดรูปเงินแบบ 1,234.50 ฿
create or replace function public.fmt_baht(n numeric)
returns text language sql immutable set search_path = ''
as $$ select trim(to_char(coalesce(n, 0), 'FM999,999,999,990.00')) || ' ฿' $$;

-- ---------- 1) รายการเงินใหม่ → แจ้ง Admin คนอื่นของ Project + เตือนงบ 80% / 100% ----------
-- (Member ไม่เห็นข้อมูลเงิน จึงแจ้งเฉพาะ Admin)
create or replace function public.notify_new_transaction()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_project text; v_budget numeric; v_admins uuid[]; v_others uuid[];
  v_total numeric; v_before numeric; v_who text; v_level int;
begin
  select p.name, p.budget into v_project, v_budget from public.projects p where p.id = new.project_id;
  select array_agg(pm.user_id) into v_admins from public.project_members pm
   where pm.project_id = new.project_id and pm.role = 'admin';
  if v_admins is null then return new; end if;

  if tg_op = 'INSERT' then
    select array_agg(x) into v_others from unnest(v_admins) x where x is distinct from new.user_id;
    v_who := coalesce(split_part(new.recorded_by, '@', 1), 'มีคน');
    perform public.send_push(
      v_others,
      (case when new.type = 'income' then 'รายรับใหม่ ' else 'รายจ่ายใหม่ ' end) || public.fmt_baht(new.amount),
      v_who || ' บันทึกใน ' || coalesce(v_project, 'Project') ||
        coalesce(' · ' || nullif(coalesce(nullif(new.description, ''), new.category), ''), ''),
      '#/money', 'new_transaction');
  end if;

  -- เตือนงบ: แจ้งเฉพาะตอน "ข้าม" 80% หรือ 100% เป็นครั้งแรก
  if new.type = 'expense' and coalesce(v_budget, 0) > 0 then
    select coalesce(sum(t.amount), 0) into v_total from public.transactions t
     where t.project_id = new.project_id and t.type = 'expense';
    v_before := v_total - new.amount + (case when tg_op = 'UPDATE' and old.type = 'expense' and old.project_id = new.project_id then old.amount else 0 end);
    v_level := case when v_total >= v_budget and v_before < v_budget then 100
                    when v_total >= v_budget * 0.8 and v_before < v_budget * 0.8 then 80 end;
    if v_level is not null then
      perform public.send_push(
        v_admins,
        case when v_level = 100 then '⛔ งบเกินแล้ว: ' else '⚠️ ใช้งบเกิน 80%: ' end || coalesce(v_project, 'Project'),
        'ใช้ไป ' || public.fmt_baht(v_total) || ' จากงบ ' || public.fmt_baht(v_budget) ||
          ' (' || round(v_total / v_budget * 100) || '%)',
        '#/report', 'budget_alert');
    end if;
  end if;
  return new;
exception when others then
  raise warning 'notify_new_transaction: %', sqlerrm;
  return new;
end; $$;

revoke all on function public.notify_new_transaction() from public, anon, authenticated;
drop trigger if exists transactions_notify on public.transactions;
create trigger transactions_notify
  after insert or update of amount, type, project_id on public.transactions
  for each row execute function public.notify_new_transaction();

-- ---------- 2) ถูกมอบหมายงาน → แจ้งคนที่ถูกเพิ่มเข้า attendee_ids (ไม่แจ้งคนที่กดบันทึกเอง) ----------
create or replace function public.notify_assigned_work()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare v_new uuid[]; v_project text; v_when text;
begin
  select array_agg(x) into v_new from unnest(coalesce(new.attendee_ids, '{}')) x
   where x is distinct from auth.uid()
     and (tg_op = 'INSERT' or not (x = any (coalesce(old.attendee_ids, '{}'))));
  if v_new is null then return new; end if;
  select p.name into v_project from public.projects p where p.id = new.project_id;
  v_when := to_char(new.work_date, 'DD/MM/') || (extract(year from new.work_date)::int + 543)::text ||
            coalesce(' ' || to_char(new.start_time, 'HH24:MI'), '');
  perform public.send_push(
    v_new,
    'งานใหม่: ' || new.job_title,
    v_when || ' · ' || coalesce(v_project, 'Project') || coalesce(' · ' || nullif(new.work_site, ''), ''),
    '#/schedule?date=' || new.work_date::text, 'assigned_work');
  return new;
exception when others then
  raise warning 'notify_assigned_work: %', sqlerrm;
  return new;
end; $$;

revoke all on function public.notify_assigned_work() from public, anon, authenticated;
drop trigger if exists work_schedules_notify on public.work_schedules;
create trigger work_schedules_notify
  after insert or update of attendee_ids on public.work_schedules
  for each row execute function public.notify_assigned_work();

-- ---------- 3) ทุกเช้า 07:30 เวลาไทย → สรุปงานวันนี้ + พรุ่งนี้ ให้แต่ละคน ----------
create or replace function public.notify_daily_jobs()
returns int language plpgsql security definer set search_path = ''
as $$
declare
  v_today date := (now() at time zone 'Asia/Bangkok')::date;
  r record; v_count int := 0; v_list text;
begin
  for r in
    select u.user_id,
           count(*) filter (where w.work_date = v_today)     as today_n,
           count(*) filter (where w.work_date = v_today + 1) as tomorrow_n
      from public.work_schedules w
      cross join lateral unnest(w.attendee_ids) as u(user_id)
     where w.work_date in (v_today, v_today + 1)
     group by u.user_id
  loop
    select string_agg(coalesce(to_char(w.start_time, 'HH24:MI') || ' ', '') || w.job_title, ' · '
                      order by w.start_time nulls first)
      into v_list
      from (select * from public.work_schedules w2
             where w2.work_date = v_today and r.user_id = any (w2.attendee_ids)
             order by w2.start_time nulls first limit 3) w;
    perform public.send_push(
      array[r.user_id],
      case when r.today_n > 0 then 'วันนี้มี ' || r.today_n || ' งาน' else 'วันนี้ไม่มีงาน' end,
      coalesce(v_list || ' · ', '') || 'พรุ่งนี้ ' || r.tomorrow_n || ' งาน',
      '#/schedule?date=' || v_today::text, 'daily_reminder');
    v_count := v_count + 1;
  end loop;
  return v_count;
end; $$;

revoke all on function public.notify_daily_jobs() from public, anon, authenticated;

-- ตั้งเวลา 00:30 UTC = 07:30 เวลาไทย (ลบของเดิมก่อน ให้รันซ้ำได้)
do $$
begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'etworks-daily-reminder';
  perform cron.schedule('etworks-daily-reminder', '30 0 * * *', 'select public.notify_daily_jobs()');
exception when others then
  raise warning 'ตั้ง pg_cron ไม่สำเร็จ: % — เปิด extension pg_cron ใน Dashboard แล้วรันไฟล์นี้อีกครั้ง', sqlerrm;
end $$;

-- =====================================================================
-- ขั้นตอนหลังรันไฟล์นี้ (รันแยกใน SQL Editor ครั้งเดียว — ใส่ค่าจริงแทน <...>):
--
--   select vault.create_secret('https://<project-ref>.supabase.co/functions/v1/send-push', 'push_function_url');
--   select vault.create_secret('<ค่าเดียวกับ PUSH_WEBHOOK_SECRET>', 'push_webhook_secret');
--
-- ทดสอบ:
--   select public.notify_daily_jobs();   -- ส่งสรุปงานทันที (คืนจำนวนคนที่ส่ง)
--   select * from net._http_response order by created desc limit 5;  -- ดูผลการเรียก Edge Function
-- =====================================================================


-- #####################################################################
-- ##### supabase/migrations/20261209100000_receipts.sql
-- #####################################################################

-- =====================================================================
-- ET Works Phase 4: ใบเสร็จของรายการเงิน
-- - เพิ่มคอลัมน์ transactions.receipt_path (nullable) เก็บ path ของไฟล์ใน Storage
-- - bucket "receipts" แบบ private (ไม่มีลิงก์สาธารณะ) ไฟล์ละไม่เกิน 5 MB รับรูปภาพ/PDF
-- - ไฟล์เก็บที่ receipts/<project_id>/<uuid>.<ext>
-- - RLS: เห็น/อัปโหลด/แก้/ลบ ได้เฉพาะ Admin ของ Project ที่เป็นเจ้าของโฟลเดอร์ (เหมือนสิทธิ์ของ transactions)
-- รันซ้ำได้ ไม่แตะข้อมูลเดิม
-- =====================================================================

alter table public.transactions add column if not exists receipt_path text;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('receipts', 'receipts', false, 5242880, array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- project_id จากชื่อไฟล์ "<project_id>/..." (คืน null ถ้าไม่ใช่ uuid → ไม่ผ่าน policy)
create or replace function public.receipt_project_id(p_name text)
returns uuid language sql immutable set search_path = ''
as $$
  select case when split_part(p_name, '/', 1) ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              then split_part(p_name, '/', 1)::uuid end;
$$;

drop policy if exists "receipts: project admins can view"   on storage.objects;
drop policy if exists "receipts: project admins can upload" on storage.objects;
drop policy if exists "receipts: project admins can update" on storage.objects;
drop policy if exists "receipts: project admins can delete" on storage.objects;

create policy "receipts: project admins can view" on storage.objects
  for select to authenticated
  using (bucket_id = 'receipts' and public.is_project_admin(public.receipt_project_id(name)));

create policy "receipts: project admins can upload" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'receipts' and public.is_project_admin(public.receipt_project_id(name)));

-- update ใช้ตอนย้ายไฟล์เมื่อเปลี่ยน Project ของรายการ: ต้องเป็น Admin ทั้ง Project เดิมและ Project ใหม่
create policy "receipts: project admins can update" on storage.objects
  for update to authenticated
  using (bucket_id = 'receipts' and public.is_project_admin(public.receipt_project_id(name)))
  with check (bucket_id = 'receipts' and public.is_project_admin(public.receipt_project_id(name)));

create policy "receipts: project admins can delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'receipts' and public.is_project_admin(public.receipt_project_id(name)));


-- #####################################################################
-- ##### supabase/migrations/20261210100000_tax_fields.sql
-- #####################################################################

-- =====================================================================
-- ET Works Phase 5: VAT และภาษีหัก ณ ที่จ่ายของรายการเงิน
-- - amount ยังเป็น "ยอดตามบิล (รวม VAT)" เหมือนเดิม — กำไร/กราฟเดิมไม่เปลี่ยน
-- - vat = ภาษีมูลค่าเพิ่มที่รวมอยู่ใน amount (null = ไม่มี VAT)
-- - wht = ภาษีหัก ณ ที่จ่าย (null = ไม่มี)
--     รายจ่าย: เราหักไว้จากผู้รับเงิน และต้องนำส่งสรรพากร
--     รายรับ : ลูกค้าหักไว้จากเรา (ใช้เป็นเครดิตภาษี)
-- RLS เดิมของ transactions ครอบคลุมคอลัมน์ใหม่อยู่แล้ว (admin ของ Project เท่านั้น)
-- รันซ้ำได้ ไม่แตะข้อมูลเดิม
-- =====================================================================

alter table public.transactions add column if not exists vat numeric(14,2);
alter table public.transactions add column if not exists wht numeric(14,2);

do $$
begin
  alter table public.transactions add constraint transactions_tax_amounts_check check (
    (vat is null or (vat >= 0 and vat <= amount)) and
    (wht is null or (wht >= 0 and wht <= amount))
  );
exception when duplicate_object then null;
end $$;


-- #####################################################################
-- ##### supabase/migrations/20261211100000_audit_log.sql
-- #####################################################################

-- =====================================================================
-- ET Works Phase 6 (ส่วนที่ 1): ประวัติการแก้ไข (audit log)
-- - บันทึกทุกการ เพิ่ม/แก้/ลบ ใน projects, project_members, transactions, work_schedules
-- - แก้ไข: old_data = เฉพาะค่าเดิมของคอลัมน์ที่เปลี่ยน, new_data = ทั้งแถวหลังแก้ (ไว้แสดงว่าแก้รายการไหน)
-- - ถ้าบันทึก log ไม่สำเร็จ จะไม่ขัดขวางการบันทึกข้อมูลจริง
-- - ดูได้เฉพาะ Admin ของ Project นั้น; ไม่มีใครเพิ่ม/แก้/ลบ log ผ่าน API ได้ (เขียนได้จาก trigger เท่านั้น)
-- - เก็บ 1 ปี (pg_cron ลบของเก่าทุกวัน)
-- รันซ้ำได้ ไม่แตะข้อมูลเดิม
-- =====================================================================

create table if not exists public.audit_log (
  id          bigint generated always as identity primary key,
  at          timestamptz not null default now(),
  actor_id    uuid,          -- ไม่ผูก FK: เก็บประวัติไว้แม้ผู้ใช้/Project ถูกลบ
  actor_email text,
  project_id  uuid,
  table_name  text not null,
  record_id   text,
  action      text not null check (action in ('insert', 'update', 'delete')),
  old_data    jsonb,
  new_data    jsonb
);
create index if not exists audit_log_project_at_idx on public.audit_log(project_id, at desc);
create index if not exists audit_log_at_idx on public.audit_log(at);

-- ---------- trigger ----------
create or replace function public.write_audit_log()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_uid  uuid := auth.uid();
  v_row  jsonb := to_jsonb(coalesce(new, old));
  v_old  jsonb;
  v_new  jsonb;
  v_pid  uuid;
  v_rec  text;
begin
  begin
    if tg_op = 'UPDATE' then
      -- เก็บเฉพาะคอลัมน์ที่เปลี่ยนจริง (ไม่นับ updated_at)
      select jsonb_object_agg(o.key, o.value) into v_old
        from jsonb_each(to_jsonb(old)) o
       where o.key <> 'updated_at' and to_jsonb(new) -> o.key is distinct from o.value;
      if v_old is null then return null; end if;
      v_new := to_jsonb(new);
    elsif tg_op = 'INSERT' then
      v_new := to_jsonb(new);
    else
      v_old := to_jsonb(old);
    end if;

    v_pid := case when tg_table_name = 'projects' then (v_row ->> 'id')::uuid else (v_row ->> 'project_id')::uuid end;
    v_rec := case when tg_table_name = 'project_members' then v_row ->> 'user_id' else v_row ->> 'id' end;

    insert into public.audit_log (actor_id, actor_email, project_id, table_name, record_id, action, old_data, new_data)
    values (v_uid, (select u.email from auth.users u where u.id = v_uid), v_pid, tg_table_name, v_rec,
            lower(tg_op), v_old, v_new);
  exception when others then
    raise warning 'audit_log ล้มเหลว (%): %', tg_table_name, sqlerrm;
  end;
  return null;
end; $$;

revoke all on function public.write_audit_log() from public, anon, authenticated;

drop trigger if exists projects_audit on public.projects;
create trigger projects_audit after insert or update or delete on public.projects
  for each row execute function public.write_audit_log();
drop trigger if exists project_members_audit on public.project_members;
create trigger project_members_audit after insert or update or delete on public.project_members
  for each row execute function public.write_audit_log();
drop trigger if exists transactions_audit on public.transactions;
create trigger transactions_audit after insert or update or delete on public.transactions
  for each row execute function public.write_audit_log();
drop trigger if exists work_schedules_audit on public.work_schedules;
create trigger work_schedules_audit after insert or update or delete on public.work_schedules
  for each row execute function public.write_audit_log();

-- ---------- RLS ----------
alter table public.audit_log enable row level security;
revoke insert, update, delete, truncate on public.audit_log from anon, authenticated;
grant select on public.audit_log to authenticated;

drop policy if exists "Project admins can view audit log" on public.audit_log;
drop policy if exists "Nobody can insert audit log via API" on public.audit_log;
drop policy if exists "Nobody can update audit log" on public.audit_log;
drop policy if exists "Nobody can delete audit log" on public.audit_log;
create policy "Project admins can view audit log" on public.audit_log
  for select to authenticated using (public.is_project_admin(project_id));
create policy "Nobody can insert audit log via API" on public.audit_log
  for insert to authenticated with check (false);
create policy "Nobody can update audit log" on public.audit_log
  for update to authenticated using (false) with check (false);
create policy "Nobody can delete audit log" on public.audit_log
  for delete to authenticated using (false);

-- ---------- เก็บ 1 ปี: ลบของเก่าทุกวัน 03:15 เวลาไทย ----------
do $$
begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'etworks-audit-retention';
  perform cron.schedule('etworks-audit-retention', '15 20 * * *',
    $job$delete from public.audit_log where at < now() - interval '1 year'$job$);
exception when others then
  raise warning 'ตั้ง pg_cron ไม่สำเร็จ: % — เปิด extension pg_cron ใน Dashboard แล้วรันไฟล์นี้อีกครั้ง', sqlerrm;
end $$;


-- #####################################################################
-- ##### supabase/migrations/20261212100000_backups.sql
-- #####################################################################

-- =====================================================================
-- ET Works Phase 6 (ส่วนที่ 2): สำรองข้อมูลอัตโนมัติทุกคืน
-- - bucket "backups" แบบ private: ผู้ใช้แอปเข้าไม่ได้เลย (มีแต่ Edge Function ที่ใช้ service role และ Dashboard)
-- - pg_cron 02:00 เวลาไทย → public.run_backup() → เรียก Edge Function "backup" ผ่าน pg_net
-- - Edge Function เก็บไฟล์ backups/YYYY-MM-DD.json, ลบไฟล์เก่ากว่า 30 วัน
--   และลบไฟล์ใบเสร็จของ Project ที่ถูกลบไปแล้ว
-- รันซ้ำได้ ไม่แตะข้อมูลเดิม
-- =====================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('backups', 'backups', false, 52428800, array['application/json'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

-- ปิดทุกสิทธิ์ของผู้ใช้แอป (service role ข้าม RLS อยู่แล้ว)
drop policy if exists "backups: nobody can view"   on storage.objects;
drop policy if exists "backups: nobody can upload" on storage.objects;
drop policy if exists "backups: nobody can update" on storage.objects;
drop policy if exists "backups: nobody can delete" on storage.objects;
create policy "backups: nobody can view" on storage.objects
  for select to authenticated using (bucket_id = 'backups' and false);
create policy "backups: nobody can upload" on storage.objects
  for insert to authenticated with check (bucket_id = 'backups' and false);
create policy "backups: nobody can update" on storage.objects
  for update to authenticated using (bucket_id = 'backups' and false) with check (bucket_id = 'backups' and false);
create policy "backups: nobody can delete" on storage.objects
  for delete to authenticated using (bucket_id = 'backups' and false);

-- เรียก Edge Function backup (URL + secret อยู่ใน Vault)
create or replace function public.run_backup()
returns void language plpgsql security definer set search_path = ''
as $$
declare
  v_url    text;
  v_secret text;
begin
  begin
    select decrypted_secret into v_url    from vault.decrypted_secrets where name = 'backup_function_url' limit 1;
    select decrypted_secret into v_secret from vault.decrypted_secrets where name = 'push_webhook_secret' limit 1;
  exception when others then
    raise warning 'run_backup: อ่าน Vault ไม่ได้ (%)', sqlerrm;
    return;
  end;
  if v_url is null or v_secret is null then
    raise warning 'run_backup: ยังไม่ได้ตั้ง backup_function_url / push_webhook_secret ใน Vault';
    return;
  end if;
  perform net.http_post(
    url := v_url,
    body := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-push-secret', v_secret),
    timeout_milliseconds := 120000
  );
exception when others then
  raise warning 'run_backup ล้มเหลว: %', sqlerrm;
end; $$;

revoke all on function public.run_backup() from public, anon, authenticated;

-- ทุกคืน 19:00 UTC = 02:00 เวลาไทย
do $$
begin
  perform cron.unschedule(jobid) from cron.job where jobname = 'etworks-nightly-backup';
  perform cron.schedule('etworks-nightly-backup', '0 19 * * *', 'select public.run_backup()');
exception when others then
  raise warning 'ตั้ง pg_cron ไม่สำเร็จ: % — เปิด extension pg_cron ใน Dashboard แล้วรันไฟล์นี้อีกครั้ง', sqlerrm;
end $$;

-- =====================================================================
-- ขั้นตอนหลังรันไฟล์นี้ (ครั้งเดียว — ใส่ project-ref จริง):
--   select vault.create_secret('https://<project-ref>.supabase.co/functions/v1/backup', 'backup_function_url');
-- (ใช้ push_webhook_secret ตัวเดียวกับ Phase 3 — ถ้ายังไม่มี ให้สร้างตามไฟล์ 20261208100000)
--
-- ทดสอบทันที:
--   select public.run_backup();
--   select status_code, content from net._http_response order by created desc limit 1;
-- ไฟล์อยู่ที่ Dashboard → Storage → backups
-- =====================================================================


-- #####################################################################
-- ##### supabase/migrations/20261213100000_everyone_admin.sql
-- #####################################################################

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

-- #####################################################################
-- ##### supabase/migrations/20261214100000_grant_table_access.sql
-- #####################################################################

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

-- #####################################################################
-- ##### supabase/migrations/20261215100000_grant_service_role.sql
-- #####################################################################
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

-- #####################################################################
-- ##### supabase/migrations/20261216100000_investment_type.sql
-- #####################################################################
-- =====================================================================
-- ET Works: ประเภทรายการ "เงินลงทุน" (investment)
-- เงินลงทุนที่ใส่เข้า Project ไม่นับเป็นรายรับ/กำไร แต่นับเป็นเงินเข้า (คงเหลือ)
-- 1) ขยาย check ของ transactions.type ให้รับ 'investment' (ไม่ลบ/ไม่เปลี่ยนข้อมูลเดิม)
-- 2) ข้อความแจ้งเตือนรายการใหม่รู้จัก "เงินลงทุนใหม่"
-- รันซ้ำได้
-- =====================================================================

alter table public.transactions drop constraint if exists transactions_type_check;
alter table public.transactions add constraint transactions_type_check
  check (type in ('income', 'expense', 'investment'));

-- 2) แจ้งเตือน (เหมือน migration 20261208100000 ต่างแค่ชื่อประเภท)
create or replace function public.notify_new_transaction()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_project text; v_budget numeric; v_admins uuid[]; v_others uuid[];
  v_total numeric; v_before numeric; v_who text; v_level int;
begin
  select p.name, p.budget into v_project, v_budget from public.projects p where p.id = new.project_id;
  select array_agg(pm.user_id) into v_admins from public.project_members pm
   where pm.project_id = new.project_id and pm.role = 'admin';
  if v_admins is null then return new; end if;

  if tg_op = 'INSERT' then
    select array_agg(x) into v_others from unnest(v_admins) x where x is distinct from new.user_id;
    v_who := coalesce(split_part(new.recorded_by, '@', 1), 'มีคน');
    perform public.send_push(
      v_others,
      (case new.type when 'income' then 'รายรับใหม่ ' when 'investment' then 'เงินลงทุนใหม่ ' else 'รายจ่ายใหม่ ' end) || public.fmt_baht(new.amount),
      v_who || ' บันทึกใน ' || coalesce(v_project, 'Project') ||
        coalesce(' · ' || nullif(coalesce(nullif(new.description, ''), new.category), ''), ''),
      '#/money', 'new_transaction');
  end if;

  -- เตือนงบ: แจ้งเฉพาะตอน "ข้าม" 80% หรือ 100% เป็นครั้งแรก
  if new.type = 'expense' and coalesce(v_budget, 0) > 0 then
    select coalesce(sum(t.amount), 0) into v_total from public.transactions t
     where t.project_id = new.project_id and t.type = 'expense';
    v_before := v_total - new.amount + (case when tg_op = 'UPDATE' and old.type = 'expense' and old.project_id = new.project_id then old.amount else 0 end);
    v_level := case when v_total >= v_budget and v_before < v_budget then 100
                    when v_total >= v_budget * 0.8 and v_before < v_budget * 0.8 then 80 end;
    if v_level is not null then
      perform public.send_push(
        v_admins,
        case when v_level = 100 then '⛔ งบเกินแล้ว: ' else '⚠️ ใช้งบเกิน 80%: ' end || coalesce(v_project, 'Project'),
        'ใช้ไป ' || public.fmt_baht(v_total) || ' จากงบ ' || public.fmt_baht(v_budget) ||
          ' (' || round(v_total / v_budget * 100) || '%)',
        '#/report', 'budget_alert');
    end if;
  end if;
  return new;
exception when others then
  raise warning 'notify_new_transaction: %', sqlerrm;
  return new;
end; $$;

revoke all on function public.notify_new_transaction() from public, anon, authenticated;

notify pgrst, 'reload schema';

-- #####################################################################
-- ##### migrations/20261217100000_project_progress_receivables.sql
-- #####################################################################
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

-- #####################################################################
-- ##### migrations/20261218100000_customers_quotations.sql
-- #####################################################################
-- =====================================================================
-- ET Works: ลูกค้า + ใบเสนอราคา + ใบแจ้งหนี้ (พิมพ์เป็น PDF จากหน้าเว็บ)
-- - customers: รายชื่อลูกค้า (ทั้งบริษัทใช้ร่วมกัน) — Admin จัดการ · สมาชิกเห็นลูกค้าของ Project ที่ตัวเองอยู่
-- - projects.customer_id: ผูก Project กับลูกค้า (nullable, เพิ่มอย่างเดียว)
-- - company_info: หัวเอกสาร (ชื่อบริษัท ที่อยู่ เลขผู้เสียภาษี บัญชีธนาคาร) แถวเดียว
-- - quotations: ใบเสนอราคา (รายการสินค้า/งาน, ส่วนลด, VAT, งวดชำระ, สถานะ)
-- - doc_counters + next_doc_no(): เลขที่เอกสาร QT-2569-0001 / INV-2569-0001 (เรียงต่อปี พ.ศ.)
-- - receivables: เพิ่ม quotation_id, invoice_no (nullable) → ออกใบแจ้งหนี้จากเงินค้างรับ
-- - accept_quotation(): ลูกค้าตกลง → สร้าง Project (ถ้ายังไม่มี) + เงินค้างรับตามงวด ในคราวเดียว
-- รันซ้ำได้ · ไม่ลบ/เปลี่ยนชื่อของเดิม
-- =====================================================================

-- ---------- 1) ลูกค้า ----------
create table if not exists public.customers (
  id            uuid primary key default gen_random_uuid(),
  name          text not null check (char_length(btrim(name)) between 1 and 200),
  contact_name  text check (contact_name is null or char_length(contact_name) <= 200),
  phone         text check (phone is null or char_length(phone) <= 50),
  email         text check (email is null or char_length(email) <= 200),
  address       text check (address is null or char_length(address) <= 500),
  tax_id        text check (tax_id is null or char_length(tax_id) <= 30),
  note          text check (note is null or char_length(note) <= 500),
  created_by    uuid references auth.users(id) on delete set null default auth.uid(),
  created_at    timestamptz not null default now()
);

alter table public.projects add column if not exists customer_id uuid references public.customers(id) on delete set null;
create index if not exists projects_customer_idx on public.projects(customer_id);

alter table public.customers enable row level security;
drop policy if exists "Admins and project members can view customers" on public.customers;
drop policy if exists "Admins can add customers" on public.customers;
drop policy if exists "Admins can update customers" on public.customers;
drop policy if exists "Admins can delete customers" on public.customers;
create policy "Admins and project members can view customers" on public.customers
  for select to authenticated using (
    public.is_any_project_admin()
    or exists (select 1 from public.projects p where p.customer_id = customers.id and public.is_project_member(p.id)));
create policy "Admins can add customers" on public.customers
  for insert to authenticated with check (public.is_any_project_admin());
create policy "Admins can update customers" on public.customers
  for update to authenticated using (public.is_any_project_admin()) with check (public.is_any_project_admin());
create policy "Admins can delete customers" on public.customers
  for delete to authenticated using (public.is_any_project_admin());

-- ---------- 2) ข้อมูลบริษัท (หัวเอกสาร) ----------
create table if not exists public.company_info (
  id          boolean primary key default true check (id),
  name        text,
  address     text,
  tax_id      text,
  phone       text,
  email       text,
  bank        text,       -- ข้อความบัญชีรับโอน เช่น "กสิกรไทย 123-4-56789-0 บจก. ..."
  updated_at  timestamptz not null default now()
);
insert into public.company_info (id, name) values (true, 'ET Engineering Solution') on conflict (id) do nothing;

alter table public.company_info enable row level security;
drop policy if exists "Admins can view company info" on public.company_info;
drop policy if exists "Admins can add company info" on public.company_info;
drop policy if exists "Admins can update company info" on public.company_info;
drop policy if exists "Nobody can delete company info" on public.company_info;
create policy "Admins can view company info" on public.company_info
  for select to authenticated using (public.is_any_project_admin());
create policy "Admins can add company info" on public.company_info
  for insert to authenticated with check (public.is_any_project_admin());
create policy "Admins can update company info" on public.company_info
  for update to authenticated using (public.is_any_project_admin()) with check (public.is_any_project_admin());
create policy "Nobody can delete company info" on public.company_info
  for delete to authenticated using (false);

-- ---------- 3) ใบเสนอราคา ----------
-- items:        [{ "desc": text, "qty": number, "unit": text, "price": number }]
-- installments: [{ "label": text, "percent": number, "due": "YYYY-MM-DD" | null }]
-- total = ยอดสุทธิรวม VAT (คำนวณจากหน้าเว็บ เก็บไว้ใช้แสดงในรายการ)
create table if not exists public.quotations (
  id            uuid primary key default gen_random_uuid(),
  doc_no        text unique,
  title         text check (title is null or char_length(title) <= 200),
  customer_id   uuid references public.customers(id) on delete set null,
  project_id    uuid references public.projects(id) on delete set null,
  issue_date    date not null default ((now() at time zone 'Asia/Bangkok')::date),
  valid_until   date,
  items         jsonb not null default '[]'::jsonb check (jsonb_typeof(items) = 'array'),
  discount      numeric(14,2) not null default 0 check (discount >= 0),
  vat_rate      numeric(5,2) not null default 7 check (vat_rate >= 0 and vat_rate <= 100),
  installments  jsonb not null default '[]'::jsonb check (jsonb_typeof(installments) = 'array'),
  total         numeric(14,2) not null default 0,
  status        text not null default 'draft' check (status in ('draft', 'sent', 'accepted', 'rejected')),
  note          text check (note is null or char_length(note) <= 2000),
  created_by    uuid references auth.users(id) on delete set null default auth.uid(),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);
create index if not exists quotations_customer_idx on public.quotations(customer_id);
create index if not exists quotations_project_idx on public.quotations(project_id);

-- ผูก Project ได้เฉพาะ Project ที่ตัวเองเป็น Admin
alter table public.quotations enable row level security;
drop policy if exists "Admins can view quotations" on public.quotations;
drop policy if exists "Admins can add quotations" on public.quotations;
drop policy if exists "Admins can update quotations" on public.quotations;
drop policy if exists "Admins can delete quotations" on public.quotations;
create policy "Admins can view quotations" on public.quotations
  for select to authenticated using (public.is_any_project_admin() and (project_id is null or public.is_project_admin(project_id)));
create policy "Admins can add quotations" on public.quotations
  for insert to authenticated with check (public.is_any_project_admin() and (project_id is null or public.is_project_admin(project_id)));
create policy "Admins can update quotations" on public.quotations
  for update to authenticated using (public.is_any_project_admin() and (project_id is null or public.is_project_admin(project_id)))
  with check (public.is_any_project_admin() and (project_id is null or public.is_project_admin(project_id)));
create policy "Admins can delete quotations" on public.quotations
  for delete to authenticated using (public.is_any_project_admin() and (project_id is null or public.is_project_admin(project_id)));

create or replace function public.touch_updated_at()
returns trigger language plpgsql set search_path = ''
as $$ begin new.updated_at := now(); return new; end; $$;
drop trigger if exists quotations_touch on public.quotations;
create trigger quotations_touch before update on public.quotations
  for each row execute function public.touch_updated_at();
drop trigger if exists company_info_touch on public.company_info;
create trigger company_info_touch before update on public.company_info
  for each row execute function public.touch_updated_at();

-- ---------- 4) เลขที่เอกสาร ----------
create table if not exists public.doc_counters (
  kind  text not null check (kind in ('QT', 'INV')),
  year  int  not null,
  last  int  not null default 0,
  primary key (kind, year)
);
alter table public.doc_counters enable row level security;
drop policy if exists "Admins can view doc counters" on public.doc_counters;
drop policy if exists "Nobody can add doc counters via API" on public.doc_counters;
drop policy if exists "Nobody can update doc counters via API" on public.doc_counters;
drop policy if exists "Nobody can delete doc counters via API" on public.doc_counters;
create policy "Admins can view doc counters" on public.doc_counters
  for select to authenticated using (public.is_any_project_admin());
create policy "Nobody can add doc counters via API" on public.doc_counters
  for insert to authenticated with check (false);
create policy "Nobody can update doc counters via API" on public.doc_counters
  for update to authenticated using (false) with check (false);
create policy "Nobody can delete doc counters via API" on public.doc_counters
  for delete to authenticated using (false);

-- QT-2569-0001 (ปี พ.ศ. ตามเวลาไทย) — นับต่อเนื่อง ไม่ซ้ำแม้กดพร้อมกัน
create or replace function public.next_doc_no(p_kind text)
returns text language plpgsql security definer set search_path = ''
as $$
declare v_year int := extract(year from (now() at time zone 'Asia/Bangkok'))::int + 543; v_n int;
begin
  if not public.is_any_project_admin() then raise exception 'เฉพาะ Admin เท่านั้นที่ออกเลขที่เอกสารได้'; end if;
  if p_kind not in ('QT', 'INV') then raise exception 'ชนิดเอกสารไม่ถูกต้อง'; end if;
  insert into public.doc_counters (kind, year, last) values (p_kind, v_year, 1)
  on conflict (kind, year) do update set last = public.doc_counters.last + 1
  returning last into v_n;
  return p_kind || '-' || v_year || '-' || lpad(v_n::text, 4, '0');
end; $$;
revoke all on function public.next_doc_no(text) from public, anon;
grant execute on function public.next_doc_no(text) to authenticated;

-- ---------- 5) เงินค้างรับ ↔ ใบเสนอราคา / ใบแจ้งหนี้ ----------
alter table public.receivables add column if not exists quotation_id uuid references public.quotations(id) on delete set null;
alter table public.receivables add column if not exists invoice_no text;
create unique index if not exists receivables_invoice_no_idx on public.receivables(invoice_no) where invoice_no is not null;

-- ---------- 6) ลูกค้าตกลง ----------
-- สร้าง Project (ถ้าใบเสนอราคายังไม่ผูก) + ผูกลูกค้า + เงินค้างรับตามงวด (ไม่มีงวด = 1 งวดเต็มจำนวน)
-- ทำงานด้วยสิทธิ์ผู้ใช้ (RLS ตรวจทุกขั้น) · กดซ้ำไม่สร้างซ้ำ
create or replace function public.accept_quotation(p_id uuid)
returns uuid language plpgsql security invoker set search_path = ''
as $$
declare
  q public.quotations;
  v_project uuid;
  v_name text;
  v_today date := (now() at time zone 'Asia/Bangkok')::date;
  v_inst jsonb;
  v_sum numeric := 0;
  v_amount numeric;
  v_count int;
  v_i int := 0;
begin
  select * into q from public.quotations where id = p_id for update;
  if not found then raise exception 'ไม่พบใบเสนอราคา หรือไม่มีสิทธิ์'; end if;
  if q.status = 'accepted' and q.project_id is not null then return q.project_id; end if;
  if not (q.total > 0) then raise exception 'ใบเสนอราคายังไม่มียอดเงิน'; end if;

  v_project := q.project_id;
  if v_project is null then
    select coalesce(nullif(btrim(q.title), ''), (select c.name from public.customers c where c.id = q.customer_id), q.doc_no, 'Project ใหม่')
      into v_name;
    select p.id into v_project from public.create_project_for_admin(v_name, 0) p;
  end if;
  if q.customer_id is not null then
    update public.projects set customer_id = q.customer_id where id = v_project and customer_id is null;
  end if;

  -- งวดชำระ → เงินค้างรับ (งวดสุดท้ายรับเศษสตางค์ ให้รวมตรงกับยอดเต็ม)
  if not exists (select 1 from public.receivables r where r.quotation_id = q.id) then
    v_count := jsonb_array_length(q.installments);
    if v_count = 0 then
      insert into public.receivables (project_id, description, amount, due_date, quotation_id)
      values (v_project, 'ค่างาน ' || coalesce(q.doc_no, ''), q.total, coalesce(q.valid_until, v_today), q.id);
    else
      for v_inst in select * from jsonb_array_elements(q.installments) loop
        v_i := v_i + 1;
        v_amount := case when v_i = v_count then q.total - v_sum
                         else round(q.total * coalesce((v_inst ->> 'percent')::numeric, 0) / 100, 2) end;
        v_sum := v_sum + v_amount;
        if v_amount > 0 then
          insert into public.receivables (project_id, description, amount, due_date, quotation_id)
          values (v_project,
                  left(coalesce(nullif(btrim(v_inst ->> 'label'), ''), 'งวดที่ ' || v_i) || ' (' || coalesce(q.doc_no, 'ใบเสนอราคา') || ')', 200),
                  v_amount,
                  coalesce(nullif(v_inst ->> 'due', '')::date, v_today),
                  q.id);
        end if;
      end loop;
    end if;
  end if;

  update public.quotations set status = 'accepted', project_id = v_project where id = q.id;
  return v_project;
end; $$;
revoke all on function public.accept_quotation(uuid) from public, anon;
grant execute on function public.accept_quotation(uuid) to authenticated;

-- ---------- 7) สิทธิ์ระดับตาราง (API + backup) ----------
grant select, insert, update, delete on public.customers, public.quotations, public.company_info to authenticated;
grant select on public.doc_counters to authenticated;
grant select, insert, update, delete on public.customers, public.quotations, public.company_info, public.doc_counters to service_role;

-- ---------- 8) ประวัติการแก้ไข ----------
drop trigger if exists quotations_audit on public.quotations;
create trigger quotations_audit after insert or update or delete on public.quotations
  for each row execute function public.write_audit_log();

-- #####################################################################
-- ##### migrations/20261219100000_task_job_link.sql
-- #####################################################################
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

-- #####################################################################
-- ##### migrations/20261220100000_job_attendee_edit.sql
-- #####################################################################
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

-- #####################################################################
-- ##### migrations/20261221100000_job_site_location.sql
-- #####################################################################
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

-- #####################################################################
-- ##### migrations/20261222100000_profiles.sql
-- #####################################################################
-- 20261222100000 ชื่อเล่นผู้ใช้ (profiles) — แสดง "ชานนท์" แทน chanon.prommai ทั้งแอปและในแจ้งเตือน
-- - ตาราง profiles (id = auth.users.id, display_name, avatar_url) ตามแผนใน CLAUDE.md
-- - เห็นชื่อของตัวเอง และของคนที่อยู่ Project เดียวกัน · แก้ได้เฉพาะของตัวเอง
-- - display_name_of(): ชื่อเล่น ถ้าไม่มีใช้ส่วนหน้า @ ของอีเมล
-- - แจ้งเตือนรายการเงินใหม่ใช้ชื่อเล่น (คัดฟังก์ชันจาก 20261216100000 แก้แค่บรรทัด v_who)
-- แบบเพิ่มเท่านั้น · รันซ้ำได้

create table if not exists public.profiles (
  id           uuid primary key references auth.users(id) on delete cascade,
  display_name text check (display_name is null or char_length(display_name) between 1 and 40),
  avatar_url   text check (avatar_url is null or char_length(avatar_url) <= 500),
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

alter table public.profiles enable row level security;

-- อยู่ Project เดียวกับผู้ใช้คนนี้ไหม (security definer: อ่าน project_members ข้าม RLS ได้)
create or replace function public.shares_project_with(p_user uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.project_members a
    join public.project_members b on b.project_id = a.project_id
    where a.user_id = auth.uid() and b.user_id = p_user
  );
$$;
revoke all on function public.shares_project_with(uuid) from public, anon;
grant execute on function public.shares_project_with(uuid) to authenticated;

drop policy if exists "Profiles visible to self and teammates" on public.profiles;
create policy "Profiles visible to self and teammates" on public.profiles
  for select to authenticated
  using (id = (select auth.uid()) or public.shares_project_with(id));

drop policy if exists "Users create own profile" on public.profiles;
create policy "Users create own profile" on public.profiles
  for insert to authenticated with check (id = (select auth.uid()));

drop policy if exists "Users update own profile" on public.profiles;
create policy "Users update own profile" on public.profiles
  for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

drop policy if exists "Users delete own profile" on public.profiles;
create policy "Users delete own profile" on public.profiles
  for delete to authenticated using (id = (select auth.uid()));

grant select, insert, update, delete on public.profiles to authenticated;

-- ตัดช่องว่างหัวท้าย · ชื่อว่าง = ไม่มีชื่อ · อัปเดตเวลา
create or replace function public.profiles_guard()
returns trigger language plpgsql set search_path = ''
as $$
begin
  new.display_name := nullif(btrim(regexp_replace(coalesce(new.display_name, ''), '\s+', ' ', 'g')), '');
  new.updated_at := now();
  return new;
end; $$;

drop trigger if exists profiles_guard on public.profiles;
create trigger profiles_guard before insert or update on public.profiles
  for each row execute function public.profiles_guard();

-- ชื่อที่ใช้แสดง: ชื่อเล่น → ส่วนหน้า @ ของอีเมล
create or replace function public.display_name_of(p_user uuid, p_email text default null)
returns text language sql stable security definer set search_path = ''
as $$
  select coalesce(
    (select p.display_name from public.profiles p where p.id = p_user),
    nullif(split_part(coalesce(p_email, (select u.email from auth.users u where u.id = p_user)), '@', 1), '')
  );
$$;
revoke all on function public.display_name_of(uuid, text) from public, anon, authenticated;

-- แจ้งเตือนรายการเงินใหม่: ใช้ชื่อเล่น
create or replace function public.notify_new_transaction()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_project text; v_budget numeric; v_admins uuid[]; v_others uuid[];
  v_total numeric; v_before numeric; v_who text; v_level int;
begin
  select p.name, p.budget into v_project, v_budget from public.projects p where p.id = new.project_id;
  select array_agg(pm.user_id) into v_admins from public.project_members pm
   where pm.project_id = new.project_id and pm.role = 'admin';
  if v_admins is null then return new; end if;

  if tg_op = 'INSERT' then
    select array_agg(x) into v_others from unnest(v_admins) x where x is distinct from new.user_id;
    v_who := coalesce(public.display_name_of(new.user_id, new.recorded_by), 'มีคน');
    perform public.send_push(
      v_others,
      (case new.type when 'income' then 'รายรับใหม่ ' when 'investment' then 'เงินลงทุนใหม่ ' else 'รายจ่ายใหม่ ' end) || public.fmt_baht(new.amount),
      v_who || ' บันทึกใน ' || coalesce(v_project, 'Project') ||
        coalesce(' · ' || nullif(coalesce(nullif(new.description, ''), new.category), ''), ''),
      '#/money', 'new_transaction');
  end if;

  -- เตือนงบ: แจ้งเฉพาะตอน "ข้าม" 80% หรือ 100% เป็นครั้งแรก
  if new.type = 'expense' and coalesce(v_budget, 0) > 0 then
    select coalesce(sum(t.amount), 0) into v_total from public.transactions t
     where t.project_id = new.project_id and t.type = 'expense';
    v_before := v_total - new.amount + (case when tg_op = 'UPDATE' and old.type = 'expense' and old.project_id = new.project_id then old.amount else 0 end);
    v_level := case when v_total >= v_budget and v_before < v_budget then 100
                    when v_total >= v_budget * 0.8 and v_before < v_budget * 0.8 then 80 end;
    if v_level is not null then
      perform public.send_push(
        v_admins,
        case when v_level = 100 then '⛔ งบเกินแล้ว: ' else '⚠️ ใช้งบเกิน 80%: ' end || coalesce(v_project, 'Project'),
        'ใช้ไป ' || public.fmt_baht(v_total) || ' จากงบ ' || public.fmt_baht(v_budget) ||
          ' (' || round(v_total / v_budget * 100) || '%)',
        '#/report', 'budget_alert');
    end if;
  end if;
  return new;
exception when others then
  raise warning 'notify_new_transaction: %', sqlerrm;
  return new;
end; $$;

revoke all on function public.notify_new_transaction() from public, anon, authenticated;

notify pgrst, 'reload schema';

-- #####################################################################
-- ##### migrations/20261223100000_receipts_tax_invoice.sql
-- #####################################################################
-- =====================================================================
-- 20261223100000 ใบเสร็จรับเงิน / ใบกำกับภาษี (ออกจากเงินค้างรับที่ได้รับเงินแล้ว)
-- - company_info.vat_registered: จด VAT แล้ว → ออก "ใบเสร็จรับเงิน/ใบกำกับภาษี" (TAX-2569-0001)
--                                 ยังไม่จด  → ออก "ใบเสร็จรับเงิน" (RC-2569-0001) ไม่มี VAT
-- - company_info.branch / customers.branch: สำนักงานใหญ่ / สาขาที่ … (ใบกำกับภาษีต้องระบุ)
-- - receipts: เก็บข้อมูลผู้ขาย/ผู้ซื้อ "ณ วันที่ออก" ไว้ในตัวเอกสาร (แก้ข้อมูลลูกค้าภายหลังไม่กระทบใบเดิม)
--   ออกแล้วแก้ไม่ได้ ลบไม่ได้ — ผิดให้ "ยกเลิก" (void) แล้วออกใบใหม่ (เลขที่ไม่ซ้ำ ไม่ข้าม)
-- - issue_receipt() / void_receipt(): ทำผ่านฟังก์ชันเท่านั้น (ตรวจสิทธิ์ Admin ของ Project)
-- - เติม vat / wht ให้รายรับที่สร้างตอน "ได้รับแล้ว" (ถ้ายังว่าง) → รายงานภาษีถูกต้อง
-- แบบเพิ่มเท่านั้น (ขยายชนิดเลขที่เอกสารใน doc_counters) · รันซ้ำได้
-- =====================================================================

-- ---------- 1) คอลัมน์ใหม่ ----------
alter table public.company_info add column if not exists vat_registered boolean not null default false;
alter table public.company_info add column if not exists branch text;
alter table public.company_info drop constraint if exists company_info_branch_check;
alter table public.company_info add constraint company_info_branch_check check (branch is null or char_length(branch) <= 60);

alter table public.customers add column if not exists branch text;
alter table public.customers drop constraint if exists customers_branch_check;
alter table public.customers add constraint customers_branch_check check (branch is null or char_length(branch) <= 60);

-- เลขที่เอกสารชนิดใหม่: RC (ใบเสร็จ) และ TAX (ใบเสร็จ/ใบกำกับภาษี)
alter table public.doc_counters drop constraint if exists doc_counters_kind_check;
alter table public.doc_counters add constraint doc_counters_kind_check check (kind in ('QT', 'INV', 'RC', 'TAX'));

-- ---------- 2) ตารางใบเสร็จ ----------
-- seller / buyer: { name, address, tax_id, branch, phone }  ·  items: [{ desc, qty, unit, price }]
create table if not exists public.receipts (
  id             uuid primary key default gen_random_uuid(),
  doc_no         text not null unique,
  kind           text not null check (kind in ('RC', 'TAX')),
  project_id     uuid references public.projects(id) on delete set null,
  receivable_id  uuid references public.receivables(id) on delete set null,
  issue_date     date not null,
  seller         jsonb not null default '{}'::jsonb,
  buyer          jsonb not null default '{}'::jsonb,
  items          jsonb not null default '[]'::jsonb check (jsonb_typeof(items) = 'array'),
  subtotal       numeric(14,2) not null,
  vat_rate       numeric(5,2) not null default 0 check (vat_rate >= 0 and vat_rate <= 100),
  vat            numeric(14,2) not null default 0,
  total          numeric(14,2) not null check (total > 0),
  wht_rate       numeric(5,2) not null default 0 check (wht_rate >= 0 and wht_rate <= 15),
  wht            numeric(14,2) not null default 0,
  pay_method     text not null default 'transfer' check (pay_method in ('transfer', 'cash', 'cheque', 'other')),
  pay_note       text check (pay_note is null or char_length(pay_note) <= 200),
  ref_no         text,      -- อ้างอิงใบเสนอราคา / ใบแจ้งหนี้
  note           text check (note is null or char_length(note) <= 500),
  status         text not null default 'issued' check (status in ('issued', 'void')),
  void_reason    text check (void_reason is null or char_length(void_reason) <= 300),
  voided_at      timestamptz,
  voided_by      uuid references auth.users(id) on delete set null,
  created_by     uuid references auth.users(id) on delete set null default auth.uid(),
  created_at     timestamptz not null default now()
);
create index if not exists receipts_project_idx on public.receipts(project_id, issue_date);
-- เงินงวดหนึ่งมีใบเสร็จที่ใช้งานได้ใบเดียว (ใบที่ยกเลิกแล้วไม่นับ)
create unique index if not exists receipts_one_active_idx on public.receipts(receivable_id)
  where status = 'issued' and receivable_id is not null;

alter table public.receipts enable row level security;
drop policy if exists "Project admins can view receipts" on public.receipts;
drop policy if exists "Nobody can add receipts via API" on public.receipts;
drop policy if exists "Nobody can update receipts via API" on public.receipts;
drop policy if exists "Nobody can delete receipts" on public.receipts;
create policy "Project admins can view receipts" on public.receipts
  for select to authenticated using (
    (project_id is not null and public.is_project_admin(project_id))
    or (project_id is null and public.is_any_project_admin()));
create policy "Nobody can add receipts via API" on public.receipts
  for insert to authenticated with check (false);
create policy "Nobody can update receipts via API" on public.receipts
  for update to authenticated using (false) with check (false);
create policy "Nobody can delete receipts" on public.receipts
  for delete to authenticated using (false);

grant select on public.receipts to authenticated;
grant select, insert, update, delete on public.receipts to service_role;
-- ให้ Edge Function backup อ่านตาราง profiles (ชื่อเล่น) ได้ด้วย
grant select, insert, update, delete on public.profiles to service_role;

drop trigger if exists receipts_audit on public.receipts;
create trigger receipts_audit after insert or update or delete on public.receipts
  for each row execute function public.write_audit_log();

-- ---------- 3) ออกใบเสร็จ ----------
-- p_vat_rate: null = ใช้อัตราจากใบเสนอราคา (ไม่มีใบเสนอราคา = 7%) · ไม่ได้จด VAT = 0 เสมอ
-- p_wht_rate: ลูกค้าหัก ณ ที่จ่ายไว้กี่ % (คิดจากยอดก่อน VAT)
create or replace function public.issue_receipt(
  p_receivable_id uuid,
  p_issue_date    date    default null,
  p_vat_rate      numeric default null,
  p_wht_rate      numeric default 0,
  p_pay_method    text    default 'transfer',
  p_pay_note      text    default null,
  p_note          text    default null
) returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  r public.receivables; co public.company_info; q public.quotations; c public.customers;
  v_kind text; v_rate numeric; v_wht_rate numeric := coalesce(p_wht_rate, 0);
  v_total numeric; v_base numeric; v_vat numeric; v_wht numeric;
  v_date date; v_year int; v_n int; v_no text; v_id uuid; v_cust uuid;
begin
  select * into r from public.receivables where id = p_receivable_id for update;
  if not found or not public.is_project_admin(r.project_id) then
    raise exception 'ไม่พบรายการ หรือคุณไม่ใช่ Admin ของ Project นี้';
  end if;
  if r.status <> 'received' then raise exception 'ยังไม่ได้รับเงินงวดนี้ — กด "ได้รับแล้ว" ก่อนออกใบเสร็จ'; end if;

  -- ออกไปแล้ว → คืนใบเดิม (กดซ้ำไม่ได้เลขใหม่)
  select id into v_id from public.receipts where receivable_id = r.id and status = 'issued';
  if v_id is not null then return v_id; end if;

  select * into co from public.company_info where id;
  if r.quotation_id is not null then select * into q from public.quotations where id = r.quotation_id; end if;
  select coalesce(p.customer_id, q.customer_id) into v_cust from public.projects p where p.id = r.project_id;
  if v_cust is null then v_cust := q.customer_id; end if;
  if v_cust is not null then select * into c from public.customers where id = v_cust; end if;

  v_kind := case when coalesce(co.vat_registered, false) then 'TAX' else 'RC' end;
  if v_kind = 'TAX' then
    if coalesce(btrim(co.name), '') = '' or coalesce(btrim(co.address), '') = '' or coalesce(btrim(co.tax_id), '') = '' then
      raise exception 'ใบกำกับภาษีต้องมีชื่อ ที่อยู่ และเลขผู้เสียภาษีของบริษัท — ใส่ที่ ตั้งค่า → ข้อมูลบริษัท';
    end if;
    if c.id is null or coalesce(btrim(c.address), '') = '' then
      raise exception 'ใบกำกับภาษีต้องมีชื่อและที่อยู่ลูกค้า — ผูกลูกค้ากับ Project และใส่ที่อยู่ลูกค้าก่อน';
    end if;
  end if;

  v_rate := case when v_kind = 'RC' then 0 else coalesce(p_vat_rate, q.vat_rate, 7) end;
  if v_rate < 0 or v_rate > 100 then raise exception 'อัตรา VAT ไม่ถูกต้อง'; end if;
  if v_wht_rate < 0 or v_wht_rate > 15 then raise exception 'อัตราหัก ณ ที่จ่ายไม่ถูกต้อง'; end if;
  if p_pay_method not in ('transfer', 'cash', 'cheque', 'other') then raise exception 'วิธีชำระเงินไม่ถูกต้อง'; end if;

  -- ยอดงวด = รวม VAT แล้ว → แยกฐานภาษี
  v_total := r.amount;
  v_base  := round(v_total / (1 + v_rate / 100), 2);
  v_vat   := v_total - v_base;
  v_wht   := round(v_base * v_wht_rate / 100, 2);

  v_date := coalesce(p_issue_date, (coalesce(r.received_at, now()) at time zone 'Asia/Bangkok')::date);
  if v_date > (now() at time zone 'Asia/Bangkok')::date then raise exception 'วันที่ออกใบเสร็จต้องไม่เกินวันนี้'; end if;

  -- เลขที่ต่อเนื่องตามปี พ.ศ. ของวันที่ออก
  v_year := extract(year from v_date)::int + 543;
  insert into public.doc_counters (kind, year, last) values (v_kind, v_year, 1)
  on conflict (kind, year) do update set last = public.doc_counters.last + 1
  returning last into v_n;
  v_no := v_kind || '-' || v_year || '-' || lpad(v_n::text, 4, '0');

  insert into public.receipts (doc_no, kind, project_id, receivable_id, issue_date, seller, buyer, items,
    subtotal, vat_rate, vat, total, wht_rate, wht, pay_method, pay_note, ref_no, note)
  values (
    v_no, v_kind, r.project_id, r.id, v_date,
    jsonb_build_object('name', co.name, 'address', co.address, 'tax_id', co.tax_id,
      'branch', coalesce(nullif(btrim(co.branch), ''), 'สำนักงานใหญ่'), 'phone', co.phone, 'email', co.email),
    case when c.id is null then '{}'::jsonb else jsonb_build_object('name', c.name, 'address', c.address,
      'tax_id', c.tax_id, 'branch', c.branch, 'phone', c.phone, 'contact', c.contact_name) end,
    jsonb_build_array(jsonb_build_object('desc', r.description, 'qty', 1, 'unit', 'งวด', 'price', v_base)),
    v_base, v_rate, v_vat, v_total, v_wht_rate, v_wht, p_pay_method,
    nullif(btrim(coalesce(p_pay_note, '')), ''),
    concat_ws(' · ', q.doc_no, r.invoice_no),
    nullif(btrim(coalesce(p_note, '')), ''))
  returning id into v_id;

  -- รายรับที่สร้างตอน "ได้รับแล้ว": เติม VAT / หัก ณ ที่จ่าย ถ้ายังไม่ได้ใส่ (รายงานภาษีจะนับถูก)
  if r.transaction_id is not null then
    update public.transactions
       set vat = coalesce(vat, nullif(v_vat, 0)), wht = coalesce(wht, nullif(v_wht, 0))
     where id = r.transaction_id;
  end if;
  return v_id;
end; $$;
revoke all on function public.issue_receipt(uuid, date, numeric, numeric, text, text, text) from public, anon;
grant execute on function public.issue_receipt(uuid, date, numeric, numeric, text, text, text) to authenticated;

-- ---------- 4) ยกเลิกใบเสร็จ (เก็บไว้ ไม่ลบ) ----------
create or replace function public.void_receipt(p_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = ''
as $$
declare x public.receipts;
begin
  select * into x from public.receipts where id = p_id for update;
  if not found or not ((x.project_id is not null and public.is_project_admin(x.project_id))
                       or (x.project_id is null and public.is_any_project_admin())) then
    raise exception 'ไม่พบใบเสร็จ หรือคุณไม่มีสิทธิ์';
  end if;
  if x.status = 'void' then return; end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'กรุณาระบุเหตุผลที่ยกเลิก'; end if;
  update public.receipts
     set status = 'void', void_reason = btrim(p_reason), voided_at = now(), voided_by = auth.uid()
   where id = p_id;
end; $$;
revoke all on function public.void_receipt(uuid, text) from public, anon;
grant execute on function public.void_receipt(uuid, text) to authenticated;

notify pgrst, 'reload schema';

-- #####################################################################
-- ##### migrations/20261224100000_void_receipt_clear_tax.sql
-- #####################################################################
-- ET Works: ยกเลิกใบเสร็จแล้ว ล้าง VAT / หัก ณ ที่จ่าย ที่ใบเสร็จเติมไว้ในรายการรายรับ
-- (issue_receipt เติมให้เฉพาะตอนที่ยังว่าง → ตอนยกเลิกล้างเฉพาะค่าที่ยังตรงกับใบที่ยกเลิก
--  ถ้าผู้ใช้แก้ตัวเลขเองไปแล้ว จะไม่ไปทับ) · ออกใบใหม่จะเติมค่าใหม่ให้เอง
-- รันซ้ำได้ (create or replace)

create or replace function public.void_receipt(p_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  x public.receipts;
  v_tx uuid;
begin
  select * into x from public.receipts where id = p_id for update;
  if not found or not ((x.project_id is not null and public.is_project_admin(x.project_id))
                       or (x.project_id is null and public.is_any_project_admin())) then
    raise exception 'ไม่พบใบเสร็จ หรือคุณไม่มีสิทธิ์';
  end if;
  if x.status = 'void' then return; end if;
  if char_length(btrim(coalesce(p_reason, ''))) < 3 then raise exception 'กรุณาระบุเหตุผลที่ยกเลิก'; end if;
  update public.receipts
     set status = 'void', void_reason = btrim(p_reason), voided_at = now(), voided_by = auth.uid()
   where id = p_id;

  -- รายการรายรับของงวดนี้: ล้างค่าที่มาจากใบที่ยกเลิก
  select transaction_id into v_tx from public.receivables where id = x.receivable_id;
  if v_tx is not null then
    update public.transactions
       set vat = case when vat is not distinct from nullif(x.vat, 0) then null else vat end,
           wht = case when wht is not distinct from nullif(x.wht, 0) then null else wht end
     where id = v_tx;
  end if;
end; $$;
revoke all on function public.void_receipt(uuid, text) from public, anon;
grant execute on function public.void_receipt(uuid, text) to authenticated;

notify pgrst, 'reload schema';

-- #####################################################################
-- ##### ท้ายไฟล์: ให้ API ของ Supabase โหลดรายชื่อตาราง/ฟังก์ชันใหม่ทันที
-- #####################################################################
notify pgrst, 'reload schema';
select 'ET Works: ติดตั้งฐานข้อมูลเสร็จแล้ว' as result;

-- ===== 20261225100000_quote_refs_bucket.sql =====
-- =====================================================================
-- ET Works: ไฟล์อ้างอิงของรายการในใบเสนอราคา (ใบเสนอราคาจากซัพ / รูปสินค้า)
-- - bucket "quote-refs" แบบ private ไฟล์ละไม่เกิน 10 MB รับรูปภาพ/PDF
-- - ไฟล์เก็บที่ quote-refs/<uuid>.<ext> · path เก็บใน quotations.items[].ref_file (jsonb เดิม ไม่เพิ่มคอลัมน์)
-- - RLS: เฉพาะ Admin (ข้อมูลต้นทุน — เหมือนสิทธิ์ของ quotations)
-- รันซ้ำได้ ไม่แตะข้อมูลเดิม
-- =====================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('quote-refs', 'quote-refs', false, 10485760, array['image/jpeg', 'image/png', 'image/webp', 'application/pdf'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "quote-refs: admins can view"   on storage.objects;
drop policy if exists "quote-refs: admins can upload" on storage.objects;
drop policy if exists "quote-refs: admins can update" on storage.objects;
drop policy if exists "quote-refs: admins can delete" on storage.objects;

create policy "quote-refs: admins can view" on storage.objects
  for select to authenticated
  using (bucket_id = 'quote-refs' and public.is_any_project_admin());

create policy "quote-refs: admins can upload" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'quote-refs' and public.is_any_project_admin());

create policy "quote-refs: admins can update" on storage.objects
  for update to authenticated
  using (bucket_id = 'quote-refs' and public.is_any_project_admin())
  with check (bucket_id = 'quote-refs' and public.is_any_project_admin());

create policy "quote-refs: admins can delete" on storage.objects
  for delete to authenticated
  using (bucket_id = 'quote-refs' and public.is_any_project_admin());

-- =====================================================================
-- ET Works: ราคาจากซัพ (บันทึกราคาทุน/ร้าน/ลิงก์/ไฟล์ โดยยังไม่ต้องออกใบเสนอราคา)
-- - รวมกับรายการในใบเสนอราคาเป็น "สมุดราคา" (ขาย → ราคา)
-- - ไฟล์อยู่ bucket quote-refs เดิม (migration 20261225100000)
-- - RLS: เฉพาะ Admin (ข้อมูลต้นทุน — เหมือน quotations)
-- รันซ้ำได้ ไม่แตะข้อมูลเดิม
-- =====================================================================

create table if not exists public.price_refs (
  id uuid primary key default gen_random_uuid(),
  item text not null check (length(trim(item)) between 1 and 300),
  unit text,
  cost numeric(14,2) check (cost is null or cost >= 0),
  shop text,
  url text,
  file_path text,
  file_name text,
  note text,
  quoted_on date not null default current_date,
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists price_refs_item_idx on public.price_refs (lower(item));
create index if not exists price_refs_quoted_idx on public.price_refs (quoted_on desc);

alter table public.price_refs enable row level security;
drop policy if exists "Admins can view price_refs"   on public.price_refs;
drop policy if exists "Admins can add price_refs"    on public.price_refs;
drop policy if exists "Admins can update price_refs" on public.price_refs;
drop policy if exists "Admins can delete price_refs" on public.price_refs;
create policy "Admins can view price_refs" on public.price_refs
  for select to authenticated using (public.is_any_project_admin());
create policy "Admins can add price_refs" on public.price_refs
  for insert to authenticated with check (public.is_any_project_admin());
create policy "Admins can update price_refs" on public.price_refs
  for update to authenticated using (public.is_any_project_admin()) with check (public.is_any_project_admin());
create policy "Admins can delete price_refs" on public.price_refs
  for delete to authenticated using (public.is_any_project_admin());

drop trigger if exists price_refs_touch on public.price_refs;
create trigger price_refs_touch before update on public.price_refs
  for each row execute function public.touch_updated_at();

grant select, insert, update, delete on public.price_refs to authenticated;
grant select, insert, update, delete on public.price_refs to service_role;


-- =====================================================================
-- ET Works: สต็อกของ (รับเข้า / เบิกไปงาน / คืน / ปรับยอด)
-- - เบิกไปงาน = ตัดสต็อก + สร้างรายจ่าย 'วัสดุ/อุปกรณ์' ใน Project ตามทุนเฉลี่ย
-- - คืนของ = กลับเข้าสต็อกที่ทุนเดิม + ลดรายจ่าย (เหลือ 0 = ลบรายการ)
-- - ปรับยอด (นับจริง) = ไม่สร้างรายจ่าย
-- - ช่าง (member) เห็นชื่อ/จำนวนผ่าน stock_list() เท่านั้น ไม่เห็นทุน
--   เบิก/คืนผ่าน function (security definer) ที่ตรวจสิทธิ์เอง
-- - ตารางอ่านตรงได้เฉพาะ Admin · แก้ยอด/ทุน ได้ผ่าน function เท่านั้น
-- รันซ้ำได้ ไม่แตะตาราง/คอลัมน์เดิม
-- =====================================================================

create table if not exists public.stock_items (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 200),
  unit text,
  qty numeric(14,3) not null default 0 check (qty >= 0),
  avg_cost numeric(14,4) not null default 0 check (avg_cost >= 0),
  min_qty numeric(14,3) check (min_qty is null or min_qty >= 0),
  note text,
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index if not exists stock_items_name_uq on public.stock_items (lower(trim(name)));

create table if not exists public.stock_moves (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.stock_items(id) on delete restrict,
  kind text not null check (kind in ('in','out','return','adjust')),
  qty numeric(14,3) not null check (qty <> 0 and (kind = 'adjust' or qty > 0)),
  unit_cost numeric(14,4) check (unit_cost is null or unit_cost >= 0),
  project_id uuid references public.projects(id) on delete set null,
  tx_id uuid references public.transactions(id) on delete set null,
  job_id uuid references public.work_schedules(id) on delete set null,
  ref_move_id uuid references public.stock_moves(id) on delete set null,
  shop text,
  note text,
  moved_on date not null default current_date,
  created_by uuid default auth.uid() references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists stock_moves_item_idx on public.stock_moves (item_id, created_at desc);
create index if not exists stock_moves_ref_idx on public.stock_moves (ref_move_id);
create index if not exists stock_moves_by_idx on public.stock_moves (created_by, created_at desc);

-- ---------- RLS ----------
alter table public.stock_items enable row level security;
alter table public.stock_moves enable row level security;

drop policy if exists "Admins can view stock_items"   on public.stock_items;
drop policy if exists "Admins can add stock_items"    on public.stock_items;
drop policy if exists "Admins can update stock_items" on public.stock_items;
drop policy if exists "Admins can delete stock_items" on public.stock_items;
create policy "Admins can view stock_items" on public.stock_items
  for select to authenticated using (public.is_any_project_admin());
create policy "Admins can add stock_items" on public.stock_items
  for insert to authenticated with check (public.is_any_project_admin() and qty = 0 and avg_cost = 0);
create policy "Admins can update stock_items" on public.stock_items
  for update to authenticated using (public.is_any_project_admin()) with check (public.is_any_project_admin());
-- ลบได้เฉพาะของที่ยังไม่มีความเคลื่อนไหว (FK on delete restrict กันไว้)
create policy "Admins can delete stock_items" on public.stock_items
  for delete to authenticated using (public.is_any_project_admin());

drop policy if exists "Admins can view stock_moves" on public.stock_moves;
drop policy if exists "No direct insert stock_moves" on public.stock_moves;
drop policy if exists "No direct update stock_moves" on public.stock_moves;
drop policy if exists "No direct delete stock_moves" on public.stock_moves;
create policy "Admins can view stock_moves" on public.stock_moves
  for select to authenticated using (public.is_any_project_admin());
create policy "No direct insert stock_moves" on public.stock_moves
  for insert to authenticated with check (false);
create policy "No direct update stock_moves" on public.stock_moves
  for update to authenticated using (false) with check (false);
create policy "No direct delete stock_moves" on public.stock_moves
  for delete to authenticated using (false);

drop trigger if exists stock_items_touch on public.stock_items;
create trigger stock_items_touch before update on public.stock_items
  for each row execute function public.touch_updated_at();

-- สิทธิ์ระดับคอลัมน์: Admin แก้ได้แค่ชื่อ/หน่วย/ขั้นต่ำ/หมายเหตุ — ยอดและทุนผ่าน function เท่านั้น
revoke all on public.stock_items from authenticated;
revoke all on public.stock_moves from authenticated;
grant select, delete on public.stock_items to authenticated;
grant insert (name, unit, min_qty, note) on public.stock_items to authenticated;
grant update (name, unit, min_qty, note) on public.stock_items to authenticated;
grant select on public.stock_moves to authenticated;
grant select, insert, update, delete on public.stock_items to service_role;
grant select, insert, update, delete on public.stock_moves to service_role;

-- ---------- functions ----------

-- ผู้ใช้ที่อยู่ในอย่างน้อย 1 Project
create or replace function public.stock_can_view()
returns boolean language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.project_members m where m.user_id = auth.uid()) $$;

-- รายการของในสต็อก (ช่างเห็นจำนวน ไม่เห็นทุน)
create or replace function public.stock_list()
returns table (id uuid, name text, unit text, qty numeric, min_qty numeric, avg_cost numeric, note text, updated_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
declare v_admin boolean := public.is_any_project_admin();
begin
  if not public.stock_can_view() then
    raise exception 'ไม่มีสิทธิ์ดูสต็อก' using errcode = '42501';
  end if;
  return query
    select s.id, s.name, s.unit, s.qty, s.min_qty,
           case when v_admin then s.avg_cost end,
           s.note, s.updated_at
      from public.stock_items s
     order by lower(s.name);
end $$;

-- รับเข้า (Admin) · p_item_id null = หา/สร้างตามชื่อ
create or replace function public.stock_receive(
  p_item_id uuid, p_name text, p_unit text, p_qty numeric, p_unit_cost numeric,
  p_shop text default null, p_note text default null, p_date date default null)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  v_item public.stock_items;
  v_cost numeric;
  v_id uuid;
begin
  if not public.is_any_project_admin() then
    raise exception 'เฉพาะ Admin รับของเข้าสต็อกได้' using errcode = '42501';
  end if;
  if p_qty is null or p_qty <= 0 then
    raise exception 'จำนวนต้องมากกว่า 0' using errcode = '22023';
  end if;
  if p_unit_cost is not null and p_unit_cost < 0 then
    raise exception 'ราคาทุนติดลบไม่ได้' using errcode = '22023';
  end if;

  if p_item_id is null then
    if coalesce(trim(p_name), '') = '' then
      raise exception 'กรุณาใส่ชื่อของ' using errcode = '22023';
    end if;
    select * into v_item from public.stock_items s
     where lower(trim(s.name)) = lower(trim(p_name)) for update;
    if not found then
      insert into public.stock_items (name, unit, created_by)
      values (trim(p_name), nullif(trim(coalesce(p_unit, '')), ''), auth.uid())
      returning * into v_item;
    end if;
  else
    select * into v_item from public.stock_items s where s.id = p_item_id for update;
    if not found then raise exception 'ไม่พบของในสต็อก' using errcode = 'P0002'; end if;
  end if;

  -- ไม่ใส่ราคา = คิดตามทุนเฉลี่ยเดิม
  v_cost := coalesce(p_unit_cost, v_item.avg_cost);
  update public.stock_items s
     set avg_cost = round((s.qty * s.avg_cost + p_qty * v_cost) / (s.qty + p_qty), 4),
         qty = s.qty + p_qty,
         unit = coalesce(s.unit, nullif(trim(coalesce(p_unit, '')), ''))
   where s.id = v_item.id;

  insert into public.stock_moves (item_id, kind, qty, unit_cost, shop, note, moved_on, created_by)
  values (v_item.id, 'in', p_qty, v_cost, nullif(trim(coalesce(p_shop, '')), ''),
          nullif(trim(coalesce(p_note, '')), ''), coalesce(p_date, current_date), auth.uid())
  returning id into v_id;
  return v_id;
end $$;

-- ข้อความรายจ่ายของการเบิก
create or replace function public.stock_out_text(p_name text, p_qty numeric, p_unit text)
returns text language sql immutable set search_path = ''
as $$ select 'เบิกจากสต็อก: ' || p_name || ' ' || trim_scale(p_qty)::text || coalesce(' ' || nullif(p_unit, ''), '') $$;

-- เบิกไปงาน (สมาชิก Project) → ตัดสต็อก + รายจ่ายใน Project
create or replace function public.stock_withdraw(
  p_item_id uuid, p_project_id uuid, p_qty numeric, p_note text default null, p_job_id uuid default null)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  v_item public.stock_items;
  v_amount numeric;
  v_tx uuid;
  v_job uuid;
  v_id uuid;
  v_email text;
begin
  if p_project_id is null or not public.is_project_member(p_project_id) then
    raise exception 'คุณไม่ได้อยู่ใน Project นี้' using errcode = '42501';
  end if;
  if p_qty is null or p_qty <= 0 then
    raise exception 'จำนวนต้องมากกว่า 0' using errcode = '22023';
  end if;
  select * into v_item from public.stock_items s where s.id = p_item_id for update;
  if not found then raise exception 'ไม่พบของในสต็อก' using errcode = 'P0002'; end if;
  if v_item.qty < p_qty then
    raise exception 'สต็อกไม่พอ (เหลือ % %)', trim_scale(v_item.qty), coalesce(v_item.unit, '') using errcode = 'P0001';
  end if;

  select w.id into v_job from public.work_schedules w
   where w.id = p_job_id and w.project_id = p_project_id;

  v_amount := round(p_qty * v_item.avg_cost, 2);
  if v_amount > 0 then
    select u.email into v_email from auth.users u where u.id = auth.uid();
    insert into public.transactions (project_id, type, description, amount, category, note, user_id, recorded_by)
    values (p_project_id, 'expense', public.stock_out_text(v_item.name, p_qty, v_item.unit), v_amount,
            'วัสดุ/อุปกรณ์', nullif(trim(coalesce(p_note, '')), ''), auth.uid(), v_email)
    returning id into v_tx;
  end if;

  update public.stock_items s set qty = s.qty - p_qty where s.id = v_item.id;

  insert into public.stock_moves (item_id, kind, qty, unit_cost, project_id, tx_id, job_id, note, created_by)
  values (v_item.id, 'out', p_qty, v_item.avg_cost, p_project_id, v_tx, v_job,
          nullif(trim(coalesce(p_note, '')), ''), auth.uid())
  returning id into v_id;
  return v_id;
end $$;

-- คืนของ (Admin หรือคนที่เบิก) → กลับเข้าสต็อกที่ทุนเดิม + ลดรายจ่าย
create or replace function public.stock_return(p_move_id uuid, p_qty numeric)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  v_out public.stock_moves;
  v_item public.stock_items;
  v_back numeric;
  v_left numeric;
  v_amount numeric;
  v_id uuid;
begin
  select * into v_out from public.stock_moves m where m.id = p_move_id and m.kind = 'out' for update;
  if not found then raise exception 'ไม่พบรายการเบิกนี้' using errcode = 'P0002'; end if;
  if not (public.is_any_project_admin() or v_out.created_by = auth.uid()) then
    raise exception 'คืนได้เฉพาะของที่คุณเบิกเอง' using errcode = '42501';
  end if;
  if p_qty is null or p_qty <= 0 then
    raise exception 'จำนวนต้องมากกว่า 0' using errcode = '22023';
  end if;
  select coalesce(sum(r.qty), 0) into v_back from public.stock_moves r
   where r.ref_move_id = v_out.id and r.kind = 'return';
  v_left := v_out.qty - v_back;
  if p_qty > v_left then
    raise exception 'คืนเกินจำนวนที่เบิก (คืนได้อีก %)', trim_scale(v_left) using errcode = 'P0001';
  end if;

  select * into v_item from public.stock_items s where s.id = v_out.item_id for update;
  update public.stock_items s
     set avg_cost = round((s.qty * s.avg_cost + p_qty * coalesce(v_out.unit_cost, 0)) / (s.qty + p_qty), 4),
         qty = s.qty + p_qty
   where s.id = v_item.id;

  -- ลดรายจ่ายที่ผูกไว้ (ถ้ายังอยู่)
  if v_out.tx_id is not null then
    select t.amount - round(p_qty * coalesce(v_out.unit_cost, 0), 2) into v_amount
      from public.transactions t where t.id = v_out.tx_id;
    if found then
      if v_amount is null or v_amount <= 0 or v_left - p_qty <= 0 then
        delete from public.transactions t where t.id = v_out.tx_id;
      else
        update public.transactions t
           set amount = v_amount,
               description = public.stock_out_text(v_item.name, v_left - p_qty, v_item.unit)
         where t.id = v_out.tx_id;
      end if;
    end if;
  end if;

  insert into public.stock_moves (item_id, kind, qty, unit_cost, project_id, job_id, ref_move_id, created_by)
  values (v_out.item_id, 'return', p_qty, v_out.unit_cost, v_out.project_id, v_out.job_id, v_out.id, auth.uid())
  returning id into v_id;
  return v_id;
end $$;

-- ปรับยอดตามที่นับได้จริง (Admin) · ไม่สร้างรายจ่าย
create or replace function public.stock_adjust(p_item_id uuid, p_qty numeric, p_note text default null)
returns uuid language plpgsql security definer set search_path = ''
as $$
declare
  v_item public.stock_items;
  v_id uuid;
begin
  if not public.is_any_project_admin() then
    raise exception 'เฉพาะ Admin ปรับยอดสต็อกได้' using errcode = '42501';
  end if;
  if p_qty is null or p_qty < 0 then
    raise exception 'จำนวนที่นับได้ต้องไม่ติดลบ' using errcode = '22023';
  end if;
  select * into v_item from public.stock_items s where s.id = p_item_id for update;
  if not found then raise exception 'ไม่พบของในสต็อก' using errcode = 'P0002'; end if;
  if p_qty = v_item.qty then return null; end if;

  update public.stock_items s set qty = p_qty where s.id = v_item.id;
  insert into public.stock_moves (item_id, kind, qty, unit_cost, note, created_by)
  values (v_item.id, 'adjust', p_qty - v_item.qty, v_item.avg_cost,
          nullif(trim(coalesce(p_note, '')), ''), auth.uid())
  returning id into v_id;
  return v_id;
end $$;

-- รายการเบิกที่ยังคืนได้ (ช่างเห็นของตัวเอง · Admin เห็นทั้งหมด)
create or replace function public.stock_my_outs(p_limit int default 50)
returns table (move_id uuid, item_id uuid, name text, unit text, project_id uuid, project_name text,
               job_id uuid, qty numeric, returnable numeric, moved_on date, created_by uuid)
language plpgsql stable security definer set search_path = ''
as $$
declare v_admin boolean := public.is_any_project_admin();
begin
  if not public.stock_can_view() then
    raise exception 'ไม่มีสิทธิ์ดูสต็อก' using errcode = '42501';
  end if;
  return query
    select m.id, m.item_id, s.name, s.unit, m.project_id, p.name, m.job_id, m.qty,
           m.qty - coalesce((select sum(r.qty) from public.stock_moves r
                              where r.ref_move_id = m.id and r.kind = 'return'), 0),
           m.moved_on, m.created_by
      from public.stock_moves m
      join public.stock_items s on s.id = m.item_id
      left join public.projects p on p.id = m.project_id
     where m.kind = 'out' and (v_admin or m.created_by = auth.uid())
       and m.qty > coalesce((select sum(r.qty) from public.stock_moves r
                              where r.ref_move_id = m.id and r.kind = 'return'), 0)
     order by m.created_at desc
     limit greatest(1, least(coalesce(p_limit, 50), 200));
end $$;

revoke all on function public.stock_can_view() from public, anon;
revoke all on function public.stock_list() from public, anon;
revoke all on function public.stock_receive(uuid, text, text, numeric, numeric, text, text, date) from public, anon;
revoke all on function public.stock_out_text(text, numeric, text) from public, anon;
revoke all on function public.stock_withdraw(uuid, uuid, numeric, text, uuid) from public, anon;
revoke all on function public.stock_return(uuid, numeric) from public, anon;
revoke all on function public.stock_adjust(uuid, numeric, text) from public, anon;
revoke all on function public.stock_my_outs(int) from public, anon;
grant execute on function public.stock_can_view() to authenticated;
grant execute on function public.stock_list() to authenticated;
grant execute on function public.stock_receive(uuid, text, text, numeric, numeric, text, text, date) to authenticated;
grant execute on function public.stock_out_text(text, numeric, text) to authenticated;
grant execute on function public.stock_withdraw(uuid, uuid, numeric, text, uuid) to authenticated;
grant execute on function public.stock_return(uuid, numeric) to authenticated;
grant execute on function public.stock_adjust(uuid, numeric, text) to authenticated;
grant execute on function public.stock_my_outs(int) to authenticated;
