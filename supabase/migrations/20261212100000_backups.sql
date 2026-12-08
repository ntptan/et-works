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
