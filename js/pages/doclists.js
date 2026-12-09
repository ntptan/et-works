// หน้าเอกสาร (#/quotes): รายการใบแจ้งหนี้ และใบเสร็จ (ใบเสนอราคาอยู่ใน quotes.js)
// ใบแจ้งหนี้ = เงินค้างรับที่ออกเลข INV แล้ว · ใบเสร็จ = ตาราง receipts
import { sb, fetchAll } from '../supabase.js';
import { icon } from '../icons.js';
import { $, esc, money, thaiDateShort, errText, emptyState, skeletonRows, openSheet, closeSheet, toast } from '../ui.js';
import { projectName } from '../progress.js';
import { store } from '../store.js';
import { RECEIPT_KIND, openIssueReceipt } from './salesreceipt.js';

// ---------- ค้นหา ----------
// ทุกคำที่พิมพ์ต้องเจอ ในเลขที่ / ชื่อลูกค้า / ชื่องาน / ยอดเงิน (พิมพ์ 472447 หรือ 472,447.80 ก็เจอ)
export function matchDoc(query, texts, amounts = []) {
  const words = String(query || '').toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return true;
  const hay = texts.filter(Boolean).join(' ').toLowerCase() + ' ' +
    amounts.filter(a => a != null).map(a => `${Number(a)} ${Number(a).toFixed(2)}`).join(' ');
  return words.every(w => hay.includes(w) || hay.includes(w.replace(/,/g, '')));
}

const noMatch = q => `<div class="empty"><p>ไม่พบเอกสารที่ตรงกับ "${esc(q)}"</p></div>`;
const custOfProject = (id, names) => names.get(store.projects.find(p => p.id === id)?.customer_id) || '';
let invRows = [], rcRows = [], custNames = new Map();

async function loadCustNames() {
  const { data } = await sb.from('customers').select('id,name');
  custNames = new Map((data || []).map(c => [c.id, c.name]));
}

const goto = hash => { closeSheet(); setTimeout(() => { location.hash = hash; }, 120); };
const notReady = e => /receipts|invoice_no/.test(e?.message || '') && /exist|schema cache/i.test(e?.message || '');

function row({ href, title, meta, amount, badge, badgeCls }) {
  return `<a class="q-row" href="${esc(href)}">
    <span class="q-main"><b>${esc(title)}</b><small>${esc(meta.filter(Boolean).join(' · '))}</small></span>
    <span class="q-side"><b>${money(amount)}</b><span class="q-status ${badgeCls}">${esc(badge)}</span></span>
  </a>`;
}

const failBox = (e, what) => `<div class="empty"><p>${esc(notReady(e)
  ? 'ยังไม่ได้เปิดระบบนี้ใน Supabase (รัน migration ล่าสุดก่อน)'
  : `โหลด${what}ไม่สำเร็จ: ` + errText(e))}</p></div>`;

// ---------- ใบแจ้งหนี้ ----------
export function invoiceTools() {
  return `<button type="button" class="block" data-new-invoice>${icon('plus')} ออกใบแจ้งหนี้</button>
    <p class="muted small-note left">ออกจากงวดเงินค้างรับที่ยังไม่ได้รับเงิน เลขที่ INV จะได้ตอนเปิดใบครั้งแรก</p>`;
}

export async function renderInvoiceList(host, query = '') {
  host.innerHTML = skeletonRows(3);
  const [{ data, error }] = await Promise.all([fetchAll(() => sb.from('receivables')
    .select('id,project_id,description,amount,due_date,status,received_at,invoice_no')
    .not('invoice_no', 'is', null).order('created_at', { ascending: false })), loadCustNames()]);
  if (error) { host.innerHTML = failBox(error, 'ใบแจ้งหนี้'); return false; }
  invRows = (data || []).sort((a, b) => String(b.invoice_no).localeCompare(String(a.invoice_no)));
  drawInvoiceList(host, query);
  return true;
}

export function drawInvoiceList(host, query = '') {
  const rows = invRows.filter(r => matchDoc(query, [r.invoice_no, r.description, projectName(r.project_id), custOfProject(r.project_id, custNames)], [r.amount]));
  if (invRows.length && !rows.length) { host.innerHTML = noMatch(query); return; }
  host.innerHTML = rows.length
    ? `<section class="tx-group">${rows.map(r => row({
        href: '#/doc?invoice=' + encodeURIComponent(r.id) + '&from=docs',
        title: r.description, meta: [r.invoice_no, custOfProject(r.project_id, custNames) || projectName(r.project_id), 'ครบกำหนด ' + thaiDateShort(r.due_date)],
        amount: r.amount,
        badge: r.status === 'received' ? 'ได้รับเงินแล้ว' : 'รอชำระ',
        badgeCls: r.status === 'received' ? 'is-accepted' : 'is-sent',
      })).join('')}</section>`
    : emptyState('ยังไม่มีใบแจ้งหนี้ กด "ออกใบแจ้งหนี้" แล้วเลือกงวดที่จะเก็บเงินลูกค้า');
}

// เลือกงวดที่ยังไม่ได้รับเงิน → เปิดใบแจ้งหนี้ (ระบบออกเลขให้)
export async function pickInvoice() {
  const { data, error } = await fetchAll(() => sb.from('receivables')
    .select('id,project_id,description,amount,due_date,invoice_no').eq('status', 'open').order('due_date'));
  if (error) return toast('โหลดเงินค้างรับไม่สำเร็จ: ' + errText(error), 'error');
  openPicker({
    title: 'ออกใบแจ้งหนี้ — เลือกงวด',
    empty: 'ไม่มีงวดที่รอรับเงิน เพิ่มที่ เงิน → ค้างรับ ก่อน',
    rows: (data || []).map(r => ({
      id: r.id, title: r.description, amount: r.amount,
      meta: [projectName(r.project_id), 'ครบกำหนด ' + thaiDateShort(r.due_date), r.invoice_no ? 'มีแล้ว ' + r.invoice_no : ''],
    })),
    onPick: id => goto('#/doc?invoice=' + encodeURIComponent(id) + '&from=docs'),
  });
}

// ---------- ใบเสร็จ ----------
export function receiptTools() {
  return `<button type="button" class="block" data-new-receipt>${icon('plus')} ออกใบเสร็จ</button>
    <p class="muted small-note left">ออกจากงวดที่ได้รับเงินแล้ว (เงิน → ค้างรับ → ได้รับแล้ว)</p>`;
}

export async function renderReceiptList(host, query = '') {
  host.innerHTML = skeletonRows(3);
  const { data, error } = await fetchAll(() => sb.from('receipts')
    .select('id,doc_no,kind,project_id,issue_date,buyer,total,wht,status').order('created_at', { ascending: false }));
  if (error) { host.innerHTML = failBox(error, 'ใบเสร็จ'); return false; }
  rcRows = data || [];
  drawReceiptList(host, query);
  return true;
}

export function drawReceiptList(host, query = '') {
  const rows = rcRows.filter(r => matchDoc(query, [r.doc_no, r.buyer?.name, projectName(r.project_id)], [r.total]));
  if (rcRows.length && !rows.length) { host.innerHTML = noMatch(query); return; }
  host.innerHTML = rows.length
    ? `<section class="tx-group">${rows.map(r => row({
        href: '#/doc?receipt=' + encodeURIComponent(r.id) + '&from=docs',
        title: r.buyer?.name || projectName(r.project_id),
        meta: [r.doc_no, (RECEIPT_KIND[r.kind] || RECEIPT_KIND.RC).short, thaiDateShort(r.issue_date)],
        amount: r.total,
        badge: r.status === 'void' ? 'ยกเลิก' : 'ออกแล้ว',
        badgeCls: r.status === 'void' ? 'is-rejected' : 'is-accepted',
      })).join('')}</section>`
    : emptyState('ยังไม่มีใบเสร็จ กด "ออกใบเสร็จ" แล้วเลือกงวดที่ได้รับเงินแล้ว');
}

// เลือกงวดที่ได้รับเงินแล้วแต่ยังไม่มีใบเสร็จ
export async function pickReceipt() {
  const [recv, rc] = await Promise.all([
    fetchAll(() => sb.from('receivables').select('*').eq('status', 'received').order('received_at', { ascending: false })),
    fetchAll(() => sb.from('receipts').select('receivable_id').eq('status', 'issued')),
  ]);
  const error = recv.error || rc.error;
  if (error) return toast(notReady(error) ? 'ยังไม่ได้เปิดระบบใบเสร็จใน Supabase' : 'โหลดข้อมูลไม่สำเร็จ: ' + errText(error), 'error');
  const done = new Set((rc.data || []).map(x => x.receivable_id));
  const list = (recv.data || []).filter(r => !done.has(r.id));
  openPicker({
    title: 'ออกใบเสร็จ — เลือกงวดที่ได้รับเงิน',
    empty: 'ทุกงวดที่ได้รับเงินแล้วมีใบเสร็จครบแล้ว',
    rows: list.map(r => ({
      id: r.id, title: r.description, amount: r.amount,
      meta: [projectName(r.project_id), r.received_at ? 'รับเมื่อ ' + thaiDateShort(r.received_at.slice(0, 10)) : ''],
    })),
    onPick: id => { const r = list.find(x => x.id === id); closeSheet(); setTimeout(() => openIssueReceipt(r, { from: 'docs' }), 150); },
  });
}

// sheet เลือกงวด
function openPicker({ title, empty, rows, onPick }) {
  const sheet = openSheet(rows.length
    ? `<div class="pick-list">${rows.map(r => `<button type="button" class="pick-row" data-pick="${esc(r.id)}">
        <span class="q-main"><b>${esc(r.title)}</b><small>${esc(r.meta.filter(Boolean).join(' · '))}</small></span>
        <b class="pick-amt">${money(r.amount)}</b></button>`).join('')}</div>`
    : `<p class="muted">${esc(empty)}</p>`, { title });
  sheet.querySelector('.pick-list')?.addEventListener('click', e => {
    const b = e.target.closest('[data-pick]');
    if (b) onPick(b.dataset.pick);
  });
}
