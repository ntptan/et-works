// VAT / ภาษีหัก ณ ที่จ่าย — สูตรที่ใช้ร่วมกันในฟอร์ม, CSV และรายงาน
// amount = ยอดตามบิล (รวม VAT แล้ว), vat = VAT ที่อยู่ในยอดนั้น, wht = ภาษีหัก ณ ที่จ่าย (คิดจากยอดก่อน VAT)

export const VAT_RATE = 7;
export const WHT_RATES = [1, 2, 3, 5];

export const round2 = n => Math.round((Number(n) || 0) * 100) / 100;
export const vatFromGross = amount => round2(amount * VAT_RATE / (100 + VAT_RATE));
export const whtFromBase = (base, rate) => round2(base * rate / 100);

// ตัวเลขของรายการ 1 รายการ (รายการเดิมที่ไม่มีภาษี → vat/wht = 0)
export function taxOf(t) {
  const amount = Number(t.amount) || 0;
  const vat = Number(t.vat) || 0;
  const wht = Number(t.wht) || 0;
  return { amount, vat, wht, base: round2(amount - vat), net: round2(amount - wht) };
}

// error จากฐานข้อมูลที่ยังไม่ได้รัน migration ภาษี
export const isMissingTaxColumn = e => /\b(vat|wht)\b/i.test(String(e?.message || '')) && /column|schema cache/i.test(String(e?.message || ''));
export const TAX_SETUP_MSG = 'ยังไม่ได้เปิดระบบภาษีใน Supabase (รัน migration tax_fields ก่อน)';
