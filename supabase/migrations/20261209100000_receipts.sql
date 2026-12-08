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
