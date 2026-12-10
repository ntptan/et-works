// ขาย → เก็บเงิน (#/receivables?mode=open|received|invoice|receipt)
// ยอดค้างรับรวม · งวดที่ยังไม่ได้รับ / ได้รับแล้ว · ใบแจ้งหนี้ · ใบเสร็จ — ค้นหาได้ทุกโหมด
// แตะงวด = แก้ไข / ออกใบแจ้งหนี้ · ปุ่ม "ได้รับแล้ว" = บันทึกรายรับให้อัตโนมัติ
import { sb } from '../supabase.js';
import { icon } from '../icons.js';
import { $, esc, money, errText, emptyState, skeletonRows } from '../ui.js';
import { loadOpenReceivables, dueInfo, projectName } from '../progress.js';
import { openReceivableForm, receive, recvRow } from './receivables.js';
import { renderInvoiceList, drawInvoiceList, renderReceiptList, drawReceiptList, pickInvoice, pickReceipt, matchDoc } from './doclists.js';

const MODES = [['open', 'ค้างรับ'], ['received', 'รับแล้ว'], ['invoice', 'ใบแจ้งหนี้'], ['receipt', 'ใบเสร็จ']];
const TOOLS = {
  open: ['addRecv', 'เพิ่ม', 'เพิ่มงวดเงินค้างรับ'],
  received: null,
  invoice: ['newInvoice', 'ออกใบ', 'ออกใบแจ้งหนี้'],
  receipt: ['newReceipt', 'ออกใบ', 'ออกใบเสร็จ'],
};
const HINT = {
  open: 'งวดที่รอลูกค้าจ่าย แตะ "ได้รับแล้ว" เมื่อเงินเข้า',
  received: 'งวดที่ได้รับเงินแล้ว 50 รายการล่าสุด',
  invoice: 'ออกจากงวดที่ยังไม่ได้รับเงิน เลขที่ INV จะได้ตอนเปิดใบครั้งแรก',
  receipt: 'ออกจากงวดที่ได้รับเงินแล้ว',
};

let mode = 'open';
let rows = [];
let query = '';
let bound = false;

const rerender = () => renderReceivablesPage();

export async function renderReceivablesPage() {
  const area = $('receivablesArea');
  const want = (location.hash.match(/[?&]mode=(\w+)/) || [])[1];
  if (want && MODES.some(([k]) => k === want)) mode = want;
  if (!bound) { bound = true; area.innerHTML = shellHtml(); bindPage(); }
  $('rpMode').querySelectorAll('[data-mode]').forEach(x => x.setAttribute('aria-checked', String(x.dataset.mode === mode)));
  const t = TOOLS[mode];
  const add = $('rpAdd');
  add.hidden = !t;
  if (t) { add.dataset.tool = t[0]; add.setAttribute('aria-label', t[2]); add.innerHTML = `${icon('plus')} ${esc(t[1])}`; }
  $('rpHint').textContent = HINT[mode];
  const body = $('rpBody');
  const [open] = await Promise.all([loadOpenReceivables(), mode === 'invoice' ? renderInvoiceList(body, query) : mode === 'receipt' ? renderReceiptList(body, query) : null]);
  renderSummary(open);
  if (mode === 'open' || mode === 'received') await renderRecvRows(open);
}

function shellHtml() {
  return `
    <div class="card recv-summary-card">
      <div class="recv-total"><small>ค้างรับทั้งหมด</small><b id="rpTotal">–</b></div>
      <span id="rpNote" class="muted recv-note"></span>
    </div>
    <div class="card list-tools" id="rpTools">
      <div class="search-add">
        <label class="sr-only" for="rpSearch">ค้นหา</label>
        <input id="rpSearch" type="search" placeholder="ค้นหาเลขที่ ลูกค้า" autocomplete="off" enterkeyhint="search">
        <button type="button" id="rpAdd" class="add-btn" hidden></button>
      </div>
      <div id="rpMode" class="chip-row" role="radiogroup" aria-label="เก็บเงิน">${MODES.map(([k, l]) =>
        `<button type="button" class="chip" role="radio" data-mode="${k}" aria-checked="${k === mode}">${l}</button>`).join('')}</div>
      <p id="rpHint" class="muted small-note left"></p>
    </div>
    <div id="rpBody"></div>`;
}

function bindPage() {
  $('rpMode').onclick = e => {
    const b = e.target.closest('[data-mode]');
    if (!b || b.dataset.mode === mode) return;
    mode = b.dataset.mode;
    history.replaceState(history.state, '', '#/receivables' + (mode === 'open' ? '' : '?mode=' + mode));
    rerender();
  };
  $('rpSearch').oninput = e => {
    query = e.target.value.trim();
    if (mode === 'invoice') drawInvoiceList($('rpBody'), query);
    else if (mode === 'receipt') drawReceiptList($('rpBody'), query);
    else drawRecvRows();
  };
  $('rpTools').onclick = e => {
    const b = e.target.closest('[data-tool]');
    if (!b) return;
    if (b.dataset.tool === 'addRecv') openReceivableForm(null, { onSaved: rerender });
    if (b.dataset.tool === 'newInvoice') pickInvoice();
    if (b.dataset.tool === 'newReceipt') pickReceipt();
  };
  $('rpBody').onclick = e => {
    const b = e.target.closest('[data-recv-edit],[data-recv-receive]');
    const r = b && rows.find(x => x.id === (b.dataset.recvEdit || b.dataset.recvReceive));
    if (!r) { if (e.target.closest('[data-empty-action="addRecv"]')) openReceivableForm(null, { onSaved: rerender }); return; }
    if (b.dataset.recvReceive) receive(r, { onSaved: rerender });
    else openReceivableForm(r, { onSaved: rerender });
  };
}

function renderSummary(open) {
  if (open.error) return;
  const total = open.rows.reduce((s, r) => s + Number(r.amount), 0);
  const late = open.rows.filter(r => dueInfo(r).cls === 'is-late').length;
  const today = open.rows.filter(r => dueInfo(r).cls === 'is-today').length;
  $('rpTotal').textContent = money(total);
  $('rpNote').innerHTML = [
    `${open.rows.length} งวด`,
    today ? `<span class="recv-today">ครบกำหนดวันนี้ ${today}</span>` : '',
    late ? `<span class="recv-due">เลยกำหนด ${late}</span>` : '',
  ].filter(Boolean).join(' · ');
}

async function renderRecvRows(open) {
  const body = $('rpBody');
  if (!rows.length) body.innerHTML = skeletonRows(3);
  const received = mode === 'received'
    ? await sb.from('receivables').select('*').eq('status', 'received').order('received_at', { ascending: false }).limit(50)
    : { data: [] };
  const error = open.error || received.error;
  if (error) { body.innerHTML = `<div class="empty"><p>${esc('โหลดเงินค้างรับไม่สำเร็จ: ' + errText(error))}</p></div>`; return; }
  if (mode !== 'open' && mode !== 'received') return;   // สลับโหมดไประหว่างโหลด
  rows = mode === 'open' ? open.rows : (received.data || []);
  drawRecvRows();
}

function drawRecvRows() {
  const body = $('rpBody');
  const shown = rows.filter(r => matchDoc(query, [r.description, projectName(r.project_id), r.invoice_no], [r.amount]));
  if (!rows.length) {
    body.innerHTML = mode === 'open'
      ? emptyState('ไม่มีเงินค้างรับ เพิ่มงวดที่รอลูกค้าจ่ายไว้ แล้วระบบจะเตือนเมื่อครบกำหนด', 'addRecv', 'เพิ่มเงินค้างรับ')
      : emptyState('ยังไม่มีรายการที่ได้รับแล้ว');
    return;
  }
  body.innerHTML = shown.length
    ? `<ul class="recv-list">${shown.map(r => recvRow(r, { withProject: true, projectLabel: projectName(r.project_id) })).join('')}</ul>`
    : `<div class="empty"><p>ไม่พบงวดที่ตรงกับ "${esc(query)}"</p></div>`;
}
