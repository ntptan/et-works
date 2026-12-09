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
