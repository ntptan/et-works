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
