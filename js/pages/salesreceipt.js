// ใบเสร็จรับเงิน / ใบกำกับภาษี — ออกจากเงินค้างรับที่ "ได้รับแล้ว"
// บริษัทจด VAT (ตั้งค่า → ข้อมูลบริษัท) → TAX-2569-0001 "ใบเสร็จรับเงิน/ใบกำกับภาษี" · ไม่จด → RC-2569-0001 "ใบเสร็จรับเงิน"
// ออกแล้วแก้ไม่ได้ — ผิดให้ยกเลิกแล้วออกใหม่ (issue_receipt / void_receipt ในฐานข้อมูล)
import { sb } from '../supabase.js';
import { icon } from '../icons.js';
import { esc, money, toast, openSheet, closeSheet, errText, thaiDate, toISODate } from '../ui.js';
import { projectName, todayISO } from '../progress.js';
import { round2, WHT_RATES } from '../tax.js';

export const RECEIPT_KIND = {
  TAX: { th: 'ใบเสร็จรับเงิน/ใบกำกับภาษี', en: 'RECEIPT / TAX INVOICE', short: 'ใบเสร็จ/ใบกำกับภาษี' },
  RC: { th: 'ใบเสร็จรับเงิน', en: 'RECEIPT', short: 'ใบเสร็จ' },
};
export const PAY_METHODS = { transfer: 'โอนเงิน', cash: 'เงินสด', cheque: 'เช็ค', other: 'อื่น ๆ' };

const isMissing = e => /receipts|issue_receipt|vat_registered/.test(e?.message || '') && /exist|schema cache|could not find/i.test(e?.message || '');
const SETUP_MSG = 'ยังไม่ได้เปิดระบบใบเสร็จใน Supabase (รัน migration 20261223100000 ก่อน)';
const goDoc = (id, from) => { closeSheet(); setTimeout(() => { location.hash = '#/doc?receipt=' + encodeURIComponent(id) + (from ? '&from=' + from : ''); }, 120); };

// ใบเสร็จที่ยังใช้ได้ของเงินงวดนี้ (ถ้ามี)
export async function activeReceipt(receivableId) {
  const { data, error } = await sb.from('receipts').select('id,doc_no,kind').eq('receivable_id', receivableId).eq('status', 'issued').maybeSingle();
  return { data, error };
}

// ปุ่ม "ใบเสร็จ": มีแล้ว → เปิดดู · ยังไม่มี → ฟอร์มออกใบเสร็จ
export async function openReceiptFor(r) {
  if (r.status !== 'received') return toast('กด "ได้รับแล้ว" ก่อน จึงออกใบเสร็จได้', 'error');
  const { data, error } = await activeReceipt(r.id);
  if (error) return toast(isMissing(error) ? SETUP_MSG : 'โหลดใบเสร็จไม่สำเร็จ: ' + errText(error), 'error');
  if (data) return goDoc(data.id);
  openIssueReceipt(r);
}

// ข้อมูลประกอบ: บริษัทจด VAT ไหม, อัตรา VAT จากใบเสนอราคา, ลูกค้า
async function loadContext(r) {
  const [co, proj, quote] = await Promise.all([
    sb.from('company_info').select('name,address,tax_id,vat_registered').maybeSingle(),
    sb.from('projects').select('customer_id').eq('id', r.project_id).maybeSingle(),
    r.quotation_id ? sb.from('quotations').select('vat_rate,customer_id').eq('id', r.quotation_id).maybeSingle() : Promise.resolve({ data: null }),
  ]);
  if (co.error) throw co.error;
  const custId = proj.data?.customer_id || quote.data?.customer_id;
  const cust = custId ? (await sb.from('customers').select('name,address,tax_id,branch').eq('id', custId).maybeSingle()).data : null;
  return { co: co.data || {}, cust, quoteVat: quote.data ? Number(quote.data.vat_rate) : null };
}

// ตัวเลขก่อนออก (สูตรเดียวกับฐานข้อมูล)
export function receiptNumbers(total, vatRate, whtRate) {
  const base = round2(total / (1 + vatRate / 100));
  const vat = round2(total - base);
  const wht = round2(base * whtRate / 100);
  return { base, vat, wht, net: round2(total - wht) };
}

// ใบกำกับภาษีขาดข้อมูลที่กฎหมายบังคับ → บอกให้ไปเติมก่อน
function taxProblems(co, cust) {
  const p = [];
  if (!co.name || !co.address || !co.tax_id) p.push('ชื่อ ที่อยู่ และเลขผู้เสียภาษีของบริษัท (ตั้งค่า → ข้อมูลบริษัท)');
  if (!cust) p.push('ลูกค้าของ Project นี้ (ผูกลูกค้าที่หน้า Project)');
  else if (!cust.address) p.push(`ที่อยู่ลูกค้า "${cust.name}" (ตั้งค่า → ลูกค้า)`);
  return p;
}

export async function openIssueReceipt(r, { from = '' } = {}) {
  let ctx;
  try { ctx = await loadContext(r); }
  catch (e) { return toast(isMissing(e) ? SETUP_MSG : 'โหลดข้อมูลไม่สำเร็จ: ' + errText(e), 'error'); }
  const { co, cust, quoteVat } = ctx;
  const isTax = !!co.vat_registered;
  const kind = RECEIPT_KIND[isTax ? 'TAX' : 'RC'];
  const problems = isTax ? taxProblems(co, cust) : [];
  const recvDate = r.received_at ? toISODate(new Date(r.received_at)) : todayISO();
  const state = { vat: isTax ? (quoteVat ?? 7) : 0, wht: 0, method: 'transfer' };
  const total = Number(r.amount);

  const chips = (name, list, cur, label) => `<div class="chips" role="radiogroup" data-chips="${name}">${list.map(([v, t]) =>
    `<button type="button" class="chip" role="radio" data-v="${esc(String(v))}" aria-checked="${String(v) === String(cur)}">${esc(t)}</button>`).join('')}</div>`;

  const sheet = openSheet(`<form class="tx-form receipt-form" novalidate>
    <p class="receipt-head"><b>${esc(r.description)}</b><span class="muted">${esc(projectName(r.project_id))} · ได้รับเมื่อ ${esc(thaiDate(recvDate))}</span></p>
    <p class="receipt-kind">${icon('doc')} จะออก <b>${esc(kind.th)}</b>${isTax ? '' : ' <small class="muted">(บริษัทยังไม่จด VAT — เปลี่ยนได้ที่ ตั้งค่า → ข้อมูลบริษัท)</small>'}</p>
    ${problems.length ? `<div class="alert is-warn">ใบกำกับภาษีต้องมีข้อมูลนี้ก่อน:<ul>${problems.map(x => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
    ${isTax && cust && !cust.tax_id ? '<p class="alert is-warn">ลูกค้ายังไม่มีเลขผู้เสียภาษี — ถ้าลูกค้าเป็นบริษัท ควรใส่ก่อน (ตั้งค่า → ลูกค้า)</p>' : ''}
    <label class="sheet-field" for="rcIssue"><span>วันที่ออกใบเสร็จ</span><input id="rcIssue" type="date" value="${esc(recvDate)}" max="${todayISO()}"></label>
    <div class="sheet-field"><span>ชำระโดย</span>${chips('method', Object.entries(PAY_METHODS), state.method)}</div>
    <label class="sheet-field" for="rcPayNote"><span>รายละเอียดการชำระ (ถ้ามี)</span><input id="rcPayNote" maxlength="200" placeholder="เช่น โอนเข้ากสิกรไทย, เช็คเลขที่ 123456"></label>
    ${isTax ? `<div class="sheet-field"><span>ภาษีมูลค่าเพิ่ม</span>${chips('vat', [[7, 'VAT 7%'], [0, 'ไม่มี VAT (0%)']], state.vat)}</div>` : ''}
    <div class="sheet-field"><span>ลูกค้าหัก ณ ที่จ่าย</span>${chips('wht', [[0, 'ไม่หัก'], ...WHT_RATES.map(x => [x, x + '%'])], state.wht)}
      <small class="field-hint">งานบริการ/ติดตั้ง บริษัทลูกค้ามักหัก 3% แล้วส่งหนังสือรับรอง (50 ทวิ) ให้</small></div>
    <dl class="receipt-sum" data-sum></dl>
    <p class="field-hint">ออกแล้วแก้ไขไม่ได้ ถ้าผิดต้องยกเลิกแล้วออกใบใหม่ (เลขที่จะไม่ซ้ำ)</p>
    <div class="sheet-error error" role="alert"></div>
    <div class="sheet-actions"><button type="button" class="secondary" data-cancel>ยกเลิก</button>
      <button type="submit"${problems.length ? ' disabled' : ''}>ออก${esc(kind.short)}</button></div>
  </form>`, { title: 'ออก' + kind.th });

  const form = sheet.querySelector('form');
  const err = form.querySelector('.sheet-error');
  const renderSum = () => {
    const n = receiptNumbers(total, state.vat, state.wht);
    form.querySelector('[data-sum]').innerHTML = `
      ${state.vat ? `<div><dt>มูลค่าก่อน VAT</dt><dd>${money(n.base)}</dd></div><div><dt>VAT ${state.vat}%</dt><dd>${money(n.vat)}</dd></div>` : ''}
      <div><dt>รวมทั้งสิ้น</dt><dd><b>${money(total)}</b></dd></div>
      ${state.wht ? `<div><dt>หัก ณ ที่จ่าย ${state.wht}%</dt><dd>−${money(n.wht)}</dd></div><div class="is-net"><dt>ได้รับจริง</dt><dd><b>${money(n.net)}</b></dd></div>` : ''}`;
  };
  renderSum();
  form.addEventListener('click', e => {
    const chip = e.target.closest('[data-chips] [data-v]');
    if (!chip) return;
    const group = chip.closest('[data-chips]');
    const key = group.dataset.chips;
    state[key] = key === 'method' ? chip.dataset.v : Number(chip.dataset.v);
    group.querySelectorAll('[data-v]').forEach(b => b.setAttribute('aria-checked', String(b === chip)));
    renderSum();
  });
  form.querySelector('[data-cancel]').onclick = closeSheet;
  form.onsubmit = async e => {
    e.preventDefault();
    err.textContent = '';
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    const { data, error } = await sb.rpc('issue_receipt', {
      p_receivable_id: r.id,
      p_issue_date: form.querySelector('#rcIssue').value || null,
      p_vat_rate: isTax ? state.vat : 0,
      p_wht_rate: state.wht,
      p_pay_method: state.method,
      p_pay_note: form.querySelector('#rcPayNote').value.trim() || null,
      p_note: null,
    });
    btn.disabled = false;
    if (error) { err.textContent = isMissing(error) ? SETUP_MSG : 'ออกใบเสร็จไม่สำเร็จ: ' + errText(error); return; }
    toast(`ออก${kind.short}แล้ว`, 'success');
    window.dispatchEvent(new CustomEvent('et:data-changed'));
    goDoc(data, from);
  };
}

// หลังกด "ยืนยันได้รับเงิน": ถามต่อว่าจะออกใบเสร็จเลยไหม
export function offerReceipt(r) {
  const sheet = openSheet(`<p class="receipt-offer">${icon('check')} บันทึกรายรับ <b>${money(r.amount)}</b> แล้ว</p>
    <p class="muted">ออกใบเสร็จให้ลูกค้าเลยไหม? ทำทีหลังได้ โดยแตะรายการนี้ในเงินค้างรับ</p>
    <div class="sheet-actions"><button type="button" class="secondary" data-later>ไว้ทีหลัง</button><button type="button" data-issue>ออกใบเสร็จ</button></div>`,
  { title: 'ได้รับเงินแล้ว' });
  sheet.querySelector('[data-later]').onclick = closeSheet;
  sheet.querySelector('[data-issue]').onclick = () => openIssueReceipt({ ...r, status: 'received', received_at: r.received_at || new Date().toISOString() });
}

// ยกเลิกใบเสร็จ (ต้องมีเหตุผล) — ใบเดิมยังเก็บไว้ ขึ้นคำว่า "ยกเลิก"
export function openVoidReceipt(rc, { onDone } = {}) {
  const sheet = openSheet(`<form class="tx-form" novalidate>
    <p>ยกเลิก <b>${esc(rc.doc_no)}</b> ยอด ${money(rc.total)}</p>
    <p class="muted small-note left">ใบนี้จะยังเก็บไว้และขึ้นคำว่า "ยกเลิก" (ห้ามทิ้งต้นฉบับที่ให้ลูกค้าไปแล้ว ให้เรียกคืนมาเก็บไว้) จากนั้นออกใบใหม่ได้</p>
    <label class="sheet-field" for="voidReason"><span>เหตุผลที่ยกเลิก *</span><input id="voidReason" maxlength="300" placeholder="เช่น ชื่อลูกค้าผิด, ยอดไม่ตรง"></label>
    <div class="sheet-error error" role="alert"></div>
    <div class="sheet-actions"><button type="button" class="secondary" data-cancel>ไม่ยกเลิก</button><button type="submit" class="danger">ยกเลิกใบนี้</button></div>
  </form>`, { title: 'ยกเลิกใบเสร็จ' });
  const form = sheet.querySelector('form');
  form.querySelector('[data-cancel]').onclick = closeSheet;
  form.onsubmit = async e => {
    e.preventDefault();
    const reason = form.querySelector('#voidReason').value.trim();
    const err = form.querySelector('.sheet-error');
    if (reason.length < 3) { err.textContent = 'กรุณาระบุเหตุผลที่ยกเลิก'; return; }
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    const { error } = await sb.rpc('void_receipt', { p_id: rc.id, p_reason: reason });
    btn.disabled = false;
    if (error) { err.textContent = 'ยกเลิกไม่สำเร็จ: ' + errText(error); return; }
    closeSheet();
    toast(`ยกเลิก ${rc.doc_no} แล้ว`, 'success');
    onDone?.();
  };
}
