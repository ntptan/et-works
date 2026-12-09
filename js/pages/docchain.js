// ขั้นตอนเอกสารของแต่ละงวด: ใบแจ้งหนี้ → รับเงิน → ใบเสร็จ
// ใช้ในหน้า Project (แท็บเงิน) และในใบเสนอราคาที่ลูกค้าตกลงแล้ว
import { sb } from '../supabase.js';
import { icon } from '../icons.js';
import { esc, money, thaiDateShort, closeSheet } from '../ui.js';
import { dueInfo } from '../progress.js';
import { openReceivableForm, receive } from './receivables.js';
import { openReceiptFor } from './salesreceipt.js';

// โหลดงวดทั้งหมด (ยังไม่รับ + รับแล้ว) พร้อมใบเสร็จที่ยังใช้ได้
export async function loadChain({ projectId = null, quotationId = null } = {}) {
  let q = sb.from('receivables').select('*').order('due_date', { ascending: true }).order('created_at', { ascending: true });
  if (projectId) q = q.eq('project_id', projectId);
  if (quotationId) q = q.eq('quotation_id', quotationId);
  const { data, error } = await q;
  if (error) return { rows: [], error };
  const ids = (data || []).map(r => r.id);
  let receipts = [];
  if (ids.length) {
    const rc = await sb.from('receipts').select('id,doc_no,receivable_id,status').in('receivable_id', ids).eq('status', 'issued');
    receipts = rc.data || []; // ยังไม่รัน migration ใบเสร็จ → ถือว่ายังไม่มีใบเสร็จ
  }
  const byRecv = new Map(receipts.map(x => [x.receivable_id, x]));
  return { rows: (data || []).map(r => ({ r, receipt: byRecv.get(r.id) || null })), error: null };
}

// ขั้นต่อไปที่ควรทำของงวดนี้
function nextStep({ r, receipt }) {
  if (r.status !== 'received') return r.invoice_no ? 'receive' : 'invoice';
  return receipt ? null : 'receipt';
}

function step(kind, { done, label, sub, act, next, id, muted }) {
  const cls = ['chain-step', done ? 'is-done' : '', next ? 'is-next' : '', muted ? 'is-muted' : ''].filter(Boolean).join(' ');
  const inner = `<span class="chain-dot" aria-hidden="true">${done ? icon('check') : ''}</span>
    <span class="chain-txt"><b>${esc(label)}</b>${sub ? `<small>${esc(sub)}</small>` : ''}</span>`;
  return act
    ? `<button type="button" class="${cls}" data-chain-act="${act}" data-id="${esc(id)}" aria-label="${esc(kind + ': ' + label + (sub ? ' ' + sub : ''))}">${inner}</button>`
    : `<span class="${cls}">${inner}</span>`;
}

function rowHtml(item, i) {
  const { r, receipt } = item;
  const nx = nextStep(item);
  const recd = r.status === 'received';
  const due = dueInfo(r);
  const steps = [
    r.invoice_no
      ? step('ใบแจ้งหนี้', { done: true, label: 'แจ้งหนี้แล้ว', sub: r.invoice_no, act: 'invoice', id: r.id })
      : recd
        ? step('ใบแจ้งหนี้', { label: 'ไม่ได้แจ้งหนี้', muted: true })
        : step('ใบแจ้งหนี้', { label: 'ออกใบแจ้งหนี้', act: 'invoice', id: r.id, next: nx === 'invoice' }),
    recd
      ? step('รับเงิน', { done: true, label: 'รับเงินแล้ว', sub: r.received_at ? thaiDateShort(r.received_at.slice(0, 10)) : '' })
      : step('รับเงิน', { label: 'ได้รับเงิน', sub: due.text || 'ครบ ' + thaiDateShort(r.due_date), act: 'receive', id: r.id, next: nx === 'receive' }),
    receipt
      ? step('ใบเสร็จ', { done: true, label: 'ออกใบเสร็จแล้ว', sub: receipt.doc_no, act: 'receipt', id: r.id })
      : step('ใบเสร็จ', recd ? { label: 'ออกใบเสร็จ', act: 'receipt', id: r.id, next: true } : { label: 'ใบเสร็จ', sub: 'หลังรับเงิน', muted: true }),
  ];
  const state = !nx ? 'ครบแล้ว' : recd ? 'รอออกใบเสร็จ' : due.cls === 'is-late' ? due.text : 'รอรับเงิน';
  return `<li class="chain-row ${!nx ? 'is-complete' : ''} ${due.cls === 'is-late' && !recd ? 'is-late' : ''}">
    <button type="button" class="chain-head" data-chain-act="edit" data-id="${esc(r.id)}">
      <span class="chain-no">${i + 1}</span>
      <span class="chain-title"><b>${esc(r.description)}</b><small>${esc(state)}</small></span>
      <b class="chain-amt">${money(r.amount)}</b>
    </button>
    <div class="chain-steps">${steps.join('')}</div>
  </li>`;
}

// quote: { id, doc_no, status } (ถ้ามี) แสดงหัว "ใบเสนอราคา ✓"
export function chainHtml(chain, { quote = null, quoteLabel = '' } = {}) {
  const rows = chain.rows;
  const done = rows.filter(x => !nextStep(x)).length;
  const recd = rows.filter(x => x.r.status === 'received').length;
  const head = quote
    ? `<a class="chain-quote" href="#/quote?id=${esc(quote.id)}">${icon('doc')}<span><b>ใบเสนอราคา ${esc(quote.doc_no || '')}</b><small>${esc(quoteLabel)}</small></span></a>`
    : '';
  return `<div class="chain">
    ${head}
    ${rows.length
      ? `<p class="chain-sum">${rows.length} งวด · รับเงินแล้ว ${recd} · เอกสารครบ ${done}</p>
         <ol class="chain-list">${rows.map(rowHtml).join('')}</ol>`
      : '<p class="muted pd-note">ยังไม่มีงวดเงิน</p>'}
  </div>`;
}

// ปุ่มในแต่ละขั้น (เรียกจาก click handler ของหน้า) → true ถ้าจัดการแล้ว
export function handleChainClick(e, chain, { onChanged, from = '' } = {}) {
  const b = e.target.closest('[data-chain-act]');
  if (!b) return false;
  const item = chain?.rows.find(x => x.r.id === b.dataset.id);
  if (!item) return true;
  const { r } = item;
  const act = b.dataset.chainAct;
  if (act === 'edit') openReceivableForm(r, { onSaved: onChanged });
  else if (act === 'invoice') { closeSheet(); location.hash = '#/doc?invoice=' + encodeURIComponent(r.id) + (from ? '&from=' + from : ''); }
  else if (act === 'receive') receive(r, { onSaved: onChanged });
  else if (act === 'receipt') openReceiptFor(r);
  return true;
}
