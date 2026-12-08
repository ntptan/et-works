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
