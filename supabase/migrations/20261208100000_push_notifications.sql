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
