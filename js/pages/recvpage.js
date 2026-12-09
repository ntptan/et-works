// หน้าเงินค้างรับ (#/receivables) — ยอดรวม · รายการค้างรับทุก Project · ได้รับแล้วล่าสุด
// แตะรายการ = แก้ไข / ออกใบแจ้งหนี้ · ปุ่ม "ได้รับแล้ว" = บันทึกรายรับให้อัตโนมัติ
import { sb } from '../supabase.js';
import { $, esc, money, errText, emptyState, skeletonRows } from '../ui.js';
import { loadOpenReceivables, dueInfo, projectName } from '../progress.js';
import { openReceivableForm, receive, recvRow } from './receivables.js';

let mode = 'open';
let rows = [];
let bound = false;

export async function renderReceivablesPage() {
  const area = $('receivablesArea');
  if (!bound) {
    bound = true;
    area.innerHTML = `
      <div class="card recv-summary-card">
        <div class="recv-total"><small>ค้างรับทั้งหมด</small><b id="rpTotal">–</b></div>
        <button type="button" id="rpAdd" class="small">+ เพิ่ม</button>
        <span id="rpNote" class="muted recv-note"></span>
      </div>
      <div id="rpMode" class="segmented" role="radiogroup" aria-label="สถานะ">
        <button type="button" role="radio" data-mode="open" aria-checked="true">ยังไม่ได้รับ</button>
        <button type="button" role="radio" data-mode="received" aria-checked="false">ได้รับแล้ว</button>
      </div>
      <ul id="rpList" class="recv-list"></ul>`;
    $('rpAdd').onclick = () => openReceivableForm(null, { onSaved: renderReceivablesPage });
    $('rpMode').onclick = e => {
      const b = e.target.closest('[data-mode]');
      if (!b) return;
      mode = b.dataset.mode;
      $('rpMode').querySelectorAll('[data-mode]').forEach(x => x.setAttribute('aria-checked', String(x === b)));
      renderReceivablesPage();
    };
    $('rpList').onclick = e => {
      const b = e.target.closest('[data-recv-edit],[data-recv-receive]');
      const r = b && rows.find(x => x.id === (b.dataset.recvEdit || b.dataset.recvReceive));
      if (!r) { if (e.target.closest('[data-empty-action="addRecv"]')) $('rpAdd').click(); return; }
      if (b.dataset.recvReceive) receive(r, { onSaved: renderReceivablesPage });
      else openReceivableForm(r, { onSaved: renderReceivablesPage });
    };
  }
  if (!rows.length) $('rpList').innerHTML = `<li>${skeletonRows(3)}</li>`;
  const [open, received] = await Promise.all([
    loadOpenReceivables(),
    mode === 'received'
      ? sb.from('receivables').select('*').eq('status', 'received').order('received_at', { ascending: false }).limit(50)
      : Promise.resolve({ data: [] }),
  ]);
  const error = open.error || received.error;
  if (error) { $('rpList').innerHTML = `<li class="empty"><p>${esc('โหลดเงินค้างรับไม่สำเร็จ: ' + errText(error))}</p></li>`; return; }
  const total = open.rows.reduce((s, r) => s + Number(r.amount), 0);
  const late = open.rows.filter(r => dueInfo(r).cls === 'is-late').length;
  const today = open.rows.filter(r => dueInfo(r).cls === 'is-today').length;
  $('rpTotal').textContent = money(total);
  $('rpNote').innerHTML = [
    `${open.rows.length} รายการ`,
    today ? `<span class="recv-today">ครบกำหนดวันนี้ ${today}</span>` : '',
    late ? `<span class="recv-due">เลยกำหนด ${late}</span>` : '',
  ].filter(Boolean).join(' · ');
  rows = mode === 'open' ? open.rows : (received.data || []);
  $('rpList').innerHTML = rows.length
    ? rows.map(r => recvRow(r, { withProject: true, projectLabel: projectName(r.project_id) })).join('')
    : `<li>${mode === 'open' ? emptyState('ไม่มีเงินค้างรับ เพิ่มงวดที่รอลูกค้าจ่ายไว้ แล้วระบบจะเตือนเมื่อครบกำหนด', 'addRecv', 'เพิ่มเงินค้างรับ') : emptyState('ยังไม่มีรายการที่ได้รับแล้ว')}</li>`;
}
