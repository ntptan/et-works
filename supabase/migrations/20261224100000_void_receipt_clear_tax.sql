-- ET Works: ยกเลิกใบเสร็จแล้ว ล้าง VAT / หัก ณ ที่จ่าย ที่ใบเสร็จเติมไว้ในรายการรายรับ
-- (issue_receipt เติมให้เฉพาะตอนที่ยังว่าง → ตอนยกเลิกล้างเฉพาะค่าที่ยังตรงกับใบที่ยกเลิก
--  ถ้าผู้ใช้แก้ตัวเลขเองไปแล้ว จะไม่ไปทับ) · ออกใบใหม่จะเติมค่าใหม่ให้เอง
-- รันซ้ำได้ (create or replace)

create or replace function public.void_receipt(p_id uuid, p_reason text)
returns void language plpgsql security definer set search_path = ''
as $$
declare
  x public.receipts;
  v_tx uuid;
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

  -- รายการรายรับของงวดนี้: ล้างค่าที่มาจากใบที่ยกเลิก
  select transaction_id into v_tx from public.receivables where id = x.receivable_id;
  if v_tx is not null then
    update public.transactions
       set vat = case when vat is not distinct from nullif(x.vat, 0) then null else vat end,
           wht = case when wht is not distinct from nullif(x.wht, 0) then null else wht end
     where id = v_tx;
  end if;
end; $$;
revoke all on function public.void_receipt(uuid, text) from public, anon;
grant execute on function public.void_receipt(uuid, text) to authenticated;

notify pgrst, 'reload schema';
