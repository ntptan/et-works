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
