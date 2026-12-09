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
