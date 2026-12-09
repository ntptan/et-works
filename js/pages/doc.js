// เอกสารสำหรับพิมพ์ / บันทึกเป็น PDF (#/doc?quote=<id> | #/doc?invoice=<receivable id>)
// แสดงเป็นกระดาษ A4 ย่อให้พอดีจอ → ปุ่ม "พิมพ์ / บันทึก PDF" ใช้หน้าพิมพ์ของเบราว์เซอร์ (เลือก "บันทึกเป็น PDF")
import { sb } from '../supabase.js';
import { icon } from '../icons.js';
import { $, esc, toast, errText } from '../ui.js';
import { setPageTitle } from '../app.js';
import { calcQuote } from './quotes.js';

const num = n => new Intl.NumberFormat('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(n) || 0);
const qtyText = n => new Intl.NumberFormat('th-TH', { maximumFractionDigits: 2 }).format(Number(n) || 0);
const longDate = iso => (iso ? new Date(iso + 'T12:00:00').toLocaleDateString('th-TH', { day: 'numeric', month: 'long', year: 'numeric' }) : '–');
const lines = s => esc(s || '').replace(/\n/g, '<br>');

// ---------- จำนวนเงินเป็นตัวอักษร (บาทถ้วน) ----------
const DIGITS = ['', 'หนึ่ง', 'สอง', 'สาม', 'สี่', 'ห้า', 'หก', 'เจ็ด', 'แปด', 'เก้า'];
const PLACES = ['', 'สิบ', 'ร้อย', 'พัน', 'หมื่น', 'แสน'];
function readInt(n, afterMillion = false) {
  if (n === 0) return '';
  if (n >= 1e6) return readInt(Math.floor(n / 1e6)) + 'ล้าน' + readInt(n % 1e6, true);
  const s = String(n);
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const d = Number(s[i]), pos = s.length - i - 1;
    if (!d) continue;
    if (pos === 1 && d === 1) out += 'สิบ';
    else if (pos === 1 && d === 2) out += 'ยี่สิบ';
    else if (pos === 0 && d === 1 && (s.length > 1 || afterMillion)) out += 'เอ็ด';
    else out += DIGITS[d] + PLACES[pos];
  }
  return out;
}
export function bahtText(amount) {
  const satang = Math.round(Math.abs(Number(amount) || 0) * 100);
  const baht = Math.floor(satang / 100), st = satang % 100;
  if (!baht && !st) return 'ศูนย์บาทถ้วน';
  return (baht ? readInt(baht) + 'บาท' : '') + (st ? readInt(st) + 'สตางค์' : 'ถ้วน');
}

// ---------- เข้าหน้า ----------
export async function renderDoc() {
  const area = $('docArea');
  const hash = location.hash;
  const quoteId = (hash.match(/[?&]quote=([^&]+)/) || [])[1];
  const invoiceId = (hash.match(/[?&]invoice=([^&]+)/) || [])[1];
  area.innerHTML = '<div class="card"><p class="muted">กำลังเตรียมเอกสาร…</p></div>';
  const company = await sb.from('company_info').select('*').maybeSingle();
  try {
    const doc = quoteId ? await quoteDoc(decodeURIComponent(quoteId)) : invoiceId ? await invoiceDoc(decodeURIComponent(invoiceId)) : null;
    if (!doc) throw new Error('ไม่พบเอกสาร');
    setPageTitle(doc.no, doc.kindTh);
    area.innerHTML = `
      <div class="card doc-tools">
        <button type="button" id="docPrint" class="block">${icon('print')} พิมพ์ / บันทึก PDF</button>
        <p class="muted small-note left">ในหน้าพิมพ์ เลือกเครื่องพิมพ์เป็น "บันทึกเป็น PDF" (Android) หรือกดแชร์ → พิมพ์ → ถ่างนิ้วที่ภาพตัวอย่าง (iPhone)</p>
        ${company.data?.name && company.data?.address ? '' : '<p class="alert is-warn">ยังไม่ได้ใส่ที่อยู่บริษัท — ตั้งค่า → ข้อมูลบริษัท</p>'}
        <a class="link" href="${esc(doc.back)}">${esc(doc.backText)}</a>
      </div>
      <div class="doc-stage"><div class="doc-scale">${paper(doc, company.data || {})}</div></div>`;
    $('docPrint').onclick = () => window.print();
    fitPaper();
  } catch (e) {
    area.innerHTML = `<div class="card"><p>${esc('เปิดเอกสารไม่สำเร็จ: ' + errText(e))}</p><a class="button secondary" href="#/quotes">กลับ</a></div>`;
  }
}

// ย่อกระดาษ A4 (794px) ให้พอดีความกว้างจอ — ตอนพิมพ์ใช้ขนาดจริง
function fitPaper() {
  const stage = document.querySelector('.doc-stage');
  const scale = stage?.querySelector('.doc-scale');
  const page = scale?.firstElementChild;
  if (!page) return;
  const s = Math.min(1, stage.clientWidth / page.offsetWidth);
  scale.style.transform = `scale(${s})`;
  stage.style.height = Math.ceil(page.offsetHeight * s) + 'px';
}
addEventListener('resize', () => { if (!$('docArea').classList.contains('hidden')) fitPaper(); });

async function quoteDoc(id) {
  const { data: q, error } = await sb.from('quotations').select('*').eq('id', id).single();
  if (error) throw error;
  const cust = q.customer_id ? (await sb.from('customers').select('*').eq('id', q.customer_id).maybeSingle()).data : null;
  const c = calcQuote(q);
  return {
    kindTh: 'ใบเสนอราคา', kindEn: 'QUOTATION', no: q.doc_no || 'ร่าง', date: q.issue_date,
    extra: [['ยืนราคาถึง', longDate(q.valid_until)]], title: q.title,
    customer: cust, items: q.items || [], calc: c, vatRate: Number(q.vat_rate) || 0,
    installments: (q.installments || []).map(x => ({ ...x, amount: c.total * (Number(x.percent) || 0) / 100 })),
    note: q.note, sign: ['ผู้เสนอราคา', 'ผู้อนุมัติสั่งซื้อ (ลูกค้า)'],
    back: '#/quote?id=' + q.id, backText: 'กลับไปแก้ใบเสนอราคา',
  };
}

// ใบแจ้งหนี้จากเงินค้างรับ 1 งวด — ออกเลขที่ INV-2569-xxxx ครั้งแรกที่เปิด
async function invoiceDoc(id) {
  let { data: r, error } = await sb.from('receivables').select('*').eq('id', id).single();
  if (error) throw error;
  if (!r.invoice_no) {
    const no = await sb.rpc('next_doc_no', { p_kind: 'INV' });
    if (no.error) throw no.error;
    const up = await sb.from('receivables').update({ invoice_no: no.data }).eq('id', r.id).select().single();
    if (up.error) throw up.error;
    r = up.data;
  }
  const { data: p } = await sb.from('projects').select('id,name,customer_id').eq('id', r.project_id).single();
  const quote = r.quotation_id ? (await sb.from('quotations').select('vat_rate,doc_no,customer_id').eq('id', r.quotation_id).maybeSingle()).data : null;
  const custId = p?.customer_id || quote?.customer_id;
  const cust = custId ? (await sb.from('customers').select('*').eq('id', custId).maybeSingle()).data : null;
  // ยอดงวดรวม VAT แล้ว → แยกฐานภาษีออกมาแสดง (ถ้าใบเสนอราคาคิด VAT)
  const vatRate = Number(quote?.vat_rate) || 0;
  const total = Number(r.amount);
  const base = vatRate ? Math.round(total / (1 + vatRate / 100) * 100) / 100 : total;
  return {
    kindTh: 'ใบแจ้งหนี้', kindEn: 'INVOICE', no: r.invoice_no, date: new Date().toISOString().slice(0, 10),
    extra: [['ครบกำหนดชำระ', longDate(r.due_date)], ...(quote?.doc_no ? [['อ้างอิง', quote.doc_no]] : [])],
    title: p?.name, customer: cust,
    items: [{ desc: r.description, qty: 1, unit: 'งวด', price: base }],
    calc: { subtotal: base, discount: 0, afterDiscount: base, vat: Math.round((total - base) * 100) / 100, total },
    vatRate, installments: [], note: r.note, showBank: true, sign: ['ผู้ออกใบแจ้งหนี้', 'ผู้รับใบแจ้งหนี้'],
    back: '#/receivables', backText: 'กลับไปเงินค้างรับ',
  };
}

function paper(d, co) {
  const cust = d.customer || {};
  return `<article class="doc-paper" aria-label="${esc(d.kindTh)} ${esc(d.no)}">
    <header class="doc-head">
      <div class="doc-co">
        <b class="doc-co-name">${esc(co.name || 'ชื่อบริษัท')}</b>
        <p>${lines(co.address)}</p>
        <p>${[co.tax_id ? 'เลขประจำตัวผู้เสียภาษี ' + esc(co.tax_id) : '', co.phone ? 'โทร ' + esc(co.phone) : '', esc(co.email || '')].filter(Boolean).join(' · ')}</p>
      </div>
      <div class="doc-kind"><b>${esc(d.kindTh)}</b><span>${d.kindEn}</span></div>
    </header>

    <section class="doc-meta">
      <div class="doc-to">
        <span class="doc-label">ลูกค้า</span>
        <b>${esc(cust.name || '–')}</b>
        ${cust.address ? `<p>${lines(cust.address)}</p>` : ''}
        ${cust.tax_id ? `<p>เลขประจำตัวผู้เสียภาษี ${esc(cust.tax_id)}</p>` : ''}
        ${cust.contact_name || cust.phone ? `<p>${esc([cust.contact_name, cust.phone].filter(Boolean).join(' · '))}</p>` : ''}
      </div>
      <dl class="doc-facts">
        <div><dt>เลขที่</dt><dd>${esc(d.no)}</dd></div>
        <div><dt>วันที่</dt><dd>${longDate(d.date)}</dd></div>
        ${d.extra.map(([k, v]) => `<div><dt>${esc(k)}</dt><dd>${esc(v)}</dd></div>`).join('')}
      </dl>
    </section>
    ${d.title ? `<p class="doc-subject"><span class="doc-label">เรื่อง</span> ${esc(d.title)}</p>` : ''}

    <table class="doc-table">
      <thead><tr><th class="c-no">ลำดับ</th><th>รายการ</th><th class="c-num">จำนวน</th><th class="c-unit">หน่วย</th><th class="c-num">ราคา/หน่วย</th><th class="c-num">จำนวนเงิน</th></tr></thead>
      <tbody>${d.items.map((it, i) => `<tr>
        <td class="c-no">${i + 1}</td><td>${lines(it.desc)}</td><td class="c-num">${qtyText(it.qty)}</td><td class="c-unit">${esc(it.unit || '')}</td>
        <td class="c-num">${num(it.price)}</td><td class="c-num">${num((Number(it.qty) || 0) * (Number(it.price) || 0))}</td></tr>`).join('')}</tbody>
    </table>

    <section class="doc-sum">
      <p class="doc-words">(${bahtText(d.calc.total)})</p>
      <dl>
        <div><dt>รวมเป็นเงิน</dt><dd>${num(d.calc.subtotal)}</dd></div>
        ${d.calc.discount ? `<div><dt>ส่วนลด</dt><dd>-${num(d.calc.discount)}</dd></div><div><dt>หลังหักส่วนลด</dt><dd>${num(d.calc.afterDiscount)}</dd></div>` : ''}
        ${d.vatRate ? `<div><dt>ภาษีมูลค่าเพิ่ม ${d.vatRate}%</dt><dd>${num(d.calc.vat)}</dd></div>` : ''}
        <div class="doc-grand"><dt>รวมทั้งสิ้น (บาท)</dt><dd>${num(d.calc.total)}</dd></div>
      </dl>
    </section>

    ${d.installments.length ? `<section class="doc-block"><span class="doc-label">เงื่อนไขการชำระเงิน</span>
      <ol class="doc-inst">${d.installments.map(x => `<li><span>${esc(x.label || 'งวด')} ${Number(x.percent) || 0}%${x.due ? ' · ภายใน ' + longDate(x.due) : ''}</span><b>${num(x.amount)}</b></li>`).join('')}</ol></section>` : ''}
    ${d.showBank && co.bank ? `<section class="doc-block"><span class="doc-label">ชำระเงินโดยโอนเข้าบัญชี</span><p>${lines(co.bank)}</p></section>` : ''}
    ${d.note ? `<section class="doc-block"><span class="doc-label">หมายเหตุ</span><p>${lines(d.note)}</p></section>` : ''}

    <footer class="doc-sign">${d.sign.map(s => `<div><span class="doc-line"></span><p>${esc(s)}</p><p>วันที่ ........./........./.........</p></div>`).join('')}</footer>
  </article>`;
}

// ปุ่มพิมพ์ใบแจ้งหนี้จากที่อื่น (เช่นหน้าเงินค้างรับ)
export function openInvoice(receivableId) {
  if (!receivableId) return toast('ไม่พบรายการ', 'error');
  location.hash = '#/doc?invoice=' + encodeURIComponent(receivableId);
}
