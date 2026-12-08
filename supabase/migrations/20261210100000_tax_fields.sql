-- =====================================================================
-- ET Works Phase 5: VAT และภาษีหัก ณ ที่จ่ายของรายการเงิน
-- - amount ยังเป็น "ยอดตามบิล (รวม VAT)" เหมือนเดิม — กำไร/กราฟเดิมไม่เปลี่ยน
-- - vat = ภาษีมูลค่าเพิ่มที่รวมอยู่ใน amount (null = ไม่มี VAT)
-- - wht = ภาษีหัก ณ ที่จ่าย (null = ไม่มี)
--     รายจ่าย: เราหักไว้จากผู้รับเงิน และต้องนำส่งสรรพากร
--     รายรับ : ลูกค้าหักไว้จากเรา (ใช้เป็นเครดิตภาษี)
-- RLS เดิมของ transactions ครอบคลุมคอลัมน์ใหม่อยู่แล้ว (admin ของ Project เท่านั้น)
-- รันซ้ำได้ ไม่แตะข้อมูลเดิม
-- =====================================================================

alter table public.transactions add column if not exists vat numeric(14,2);
alter table public.transactions add column if not exists wht numeric(14,2);

do $$
begin
  alter table public.transactions add constraint transactions_tax_amounts_check check (
    (vat is null or (vat >= 0 and vat <= amount)) and
    (wht is null or (wht >= 0 and wht <= amount))
  );
exception when duplicate_object then null;
end $$;
