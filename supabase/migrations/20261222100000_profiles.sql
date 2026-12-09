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
