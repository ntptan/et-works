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
