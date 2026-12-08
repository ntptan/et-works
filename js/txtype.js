// ประเภทรายการเงิน: รายรับ / รายจ่าย / เงินลงทุน
// เงินลงทุน = เงินที่ใส่เข้า Project → เป็นเงินเข้า (นับในคงเหลือ) แต่ไม่ใช่รายรับ ไม่นับเป็นกำไร ไม่คิดภาษี
export const TX_TYPES = ['income', 'expense', 'investment'];
const LABEL = { income: 'รายรับ', expense: 'รายจ่าย', investment: 'เงินลงทุน' };

export const typeLabel = t => LABEL[t] || LABEL.expense;
export const isInflow = t => t === 'income' || t === 'investment';
// +1 เงินเข้า, -1 เงินออก (ใช้กับยอดคงเหลือ)
export const cashSign = t => (isInflow(t) ? 1 : -1);
// class สีของจำนวนเงิน
export const amountClass = t => (t === 'investment' ? 'money-invest' : t === 'income' ? 'money-positive' : 'money-negative');
