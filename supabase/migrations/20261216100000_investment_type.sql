-- =====================================================================
-- ET Works: ประเภทรายการ "เงินลงทุน" (investment)
-- เงินลงทุนที่ใส่เข้า Project ไม่นับเป็นรายรับ/กำไร แต่นับเป็นเงินเข้า (คงเหลือ)
-- 1) ขยาย check ของ transactions.type ให้รับ 'investment' (ไม่ลบ/ไม่เปลี่ยนข้อมูลเดิม)
-- 2) ข้อความแจ้งเตือนรายการใหม่รู้จัก "เงินลงทุนใหม่"
-- รันซ้ำได้
-- =====================================================================

alter table public.transactions drop constraint if exists transactions_type_check;
alter table public.transactions add constraint transactions_type_check
  check (type in ('income', 'expense', 'investment'));

-- 2) แจ้งเตือน (เหมือน migration 20261208100000 ต่างแค่ชื่อประเภท)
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
