// เงินค้างรับ — ฟอร์มเพิ่ม/แก้/ลบ · กด "ได้รับแล้ว" (สร้างรายรับอัตโนมัติ) · รายการรวมทุก Project
import { sb } from '../supabase.js';
import { icon } from '../icons.js';
import { store } from '../store.js';
import { esc, money, thaiDateShort, toISODate, toast, openSheet, closeSheet, confirmDialog, errText } from '../ui.js';
import { projectOptions, projectName, loadOpenReceivables, todayISO, dueInfo } from '../progress.js';
import { openReceiptFor, offerReceipt } from './salesreceipt.js';

const shortDate = iso => thaiDateShort(toISODate(new Date(iso)));
const toNumber = v => Number(String(v || '').replace(/,/g, ''));
const adminProjects = () => store.projects.filter(p => store.projectRoles.get(p.id) === 'admin');

// ---------- เพิ่ม / แก้ ----------
export function openReceivableForm(r = null, { projectId, onSaved } = {}) {
  const mine = adminProjects();
  if (!mine.length) return toast('เฉพาะ Admin ของ Project เท่านั้น', 'error');
  const selected = r?.project_id || projectId || mine[0].id;
  const sheet = openSheet(`<form class="sheet-form" novalidate>
      <label class="sheet-field" for="rvAmount"><span>จำนวนเงินที่จะได้รับ (บาท)</span>
        <input id="rvAmount" class="amount-input" type="text" inputmode="decimal" autocomplete="off" placeholder="0.00" value="${r ? esc(String(r.amount)) : ''}"></label>
      <label class="sheet-field" for="rvDesc"><span>รายละเอียด</span>
        <input id="rvDesc" maxlength="200" placeholder="เช่น ค่างวดที่ 2, เก็บเงินส่วนที่เหลือ" value="${esc(r?.description || '')}"></label>
      <label class="sheet-field" for="rvProject"><span>Project</span><select id="rvProject">${projectOptions(mine, selected)}</select></label>
      <label class="sheet-field" for="rvDue"><span>วันครบกำหนด</span><input id="rvDue" type="date" value="${esc(r?.due_date || todayISO())}"></label>
      <label class="sheet-field" for="rvNote"><span>หมายเหตุ (ถ้ามี)</span><textarea id="rvNote" rows="2" maxlength="500">${esc(r?.note || '')}</textarea></label>
      <div class="sheet-error error" role="alert"></div>
      <div class="sheet-actions"><button type="button" class="secondary" data-cancel>ยกเลิก</button><button type="submit">บันทึก</button></div>
      ${r?.status === 'received' ? `<button type="button" class="block" data-receipt>${icon('doc')} ใบเสร็จรับเงิน (ออก / พิมพ์)</button>` : ''}
      ${r ? `<button type="button" class="secondary block" data-invoice>${icon('print')} ใบแจ้งหนี้${r.invoice_no ? ' ' + esc(r.invoice_no) : ''} (พิมพ์ / PDF)</button>
      <button type="button" class="ghost-danger block" data-delete>ลบรายการนี้</button>` : ''}
    </form>`, { title: r ? 'แก้ไขเงินค้างรับ' : 'เพิ่มเงินค้างรับ' });
  const form = sheet.querySelector('form');
  const err = sheet.querySelector('.sheet-error');
  sheet.querySelector('[data-cancel]').onclick = closeSheet;
  sheet.querySelector('[data-delete]')?.addEventListener('click', () => removeReceivable(r, onSaved));
  sheet.querySelector('[data-receipt]')?.addEventListener('click', () => openReceiptFor(r));
  sheet.querySelector('[data-invoice]')?.addEventListener('click', () => { closeSheet(); setTimeout(() => { location.hash = '#/doc?invoice=' + encodeURIComponent(r.id); }, 120); });
  if (!r) form.querySelector('#rvAmount').focus();
  form.onsubmit = async e => {
    e.preventDefault();
    const amount = toNumber(form.querySelector('#rvAmount').value);
    const payload = {
      project_id: form.querySelector('#rvProject').value,
      amount,
      description: form.querySelector('#rvDesc').value.trim(),
      due_date: form.querySelector('#rvDue').value,
      note: form.querySelector('#rvNote').value.trim() || null,
    };
    err.textContent = !(amount > 0) ? 'กรุณากรอกจำนวนเงินมากกว่า 0'
      : !payload.description ? 'กรุณาระบุรายละเอียด'
      : !payload.due_date ? 'กรุณาเลือกวันครบกำหนด' : '';
    if (err.textContent) return;
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    const { error } = r
      ? await sb.from('receivables').update(payload).eq('id', r.id)
      : await sb.from('receivables').insert(payload);
    btn.disabled = false;
    if (error) { err.textContent = 'บันทึกไม่สำเร็จ: ' + errText(error); return; }
    closeSheet();
    toast(r ? 'บันทึกการแก้ไขแล้ว' : 'เพิ่มเงินค้างรับแล้ว', 'success');
    onSaved?.();
  };
}

async function removeReceivable(r, onSaved) {
  const note = r.status === 'received' ? '\nรายรับที่สร้างไว้ตอนรับเงินจะยังอยู่ ลบเองได้ในหน้ารายการเงิน' : '';
  const ok = await confirmDialog({ title: 'ลบเงินค้างรับ', message: `ลบ "${r.description}" ${money(r.amount)} ใช่หรือไม่?${note}`, okText: 'ลบ', danger: true });
  if (!ok) return;
  const { error } = await sb.from('receivables').delete().eq('id', r.id);
  if (error) return toast('ลบไม่สำเร็จ: ' + errText(error), 'error');
  toast('ลบแล้ว', 'success');
  onSaved?.();
}

// ---------- ได้รับเงินแล้ว ----------
export function receive(r, { onSaved } = {}) {
  const sheet = openSheet(`<form class="sheet-form" novalidate>
      <p><b>${esc(r.description)}</b> · ${esc(projectName(r.project_id))}</p>
      <p class="receive-amount money-positive">${money(r.amount)}</p>
      <label class="sheet-field" for="rcDate"><span>วันที่ได้รับเงิน</span><input id="rcDate" type="date" value="${todayISO()}" max="${todayISO()}"></label>
      <p class="muted small-note left">ระบบจะบันทึกเป็นรายรับของ Project นี้ (หมวด "รับชำระ") ให้อัตโนมัติ</p>
      <div class="sheet-error error" role="alert"></div>
      <div class="sheet-actions"><button type="button" class="secondary" data-cancel>ยกเลิก</button><button type="submit">ยืนยันได้รับเงิน</button></div>
    </form>`, { title: 'ได้รับเงินแล้ว' });
  const form = sheet.querySelector('form');
  const err = sheet.querySelector('.sheet-error');
  sheet.querySelector('[data-cancel]').onclick = closeSheet;
  form.onsubmit = async e => {
    e.preventDefault();
    const date = form.querySelector('#rcDate').value || todayISO();
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    btn.textContent = 'กำลังบันทึก...';
    const { error } = await sb.rpc('receive_receivable', { p_id: r.id, p_date: date });
    btn.disabled = false;
    btn.textContent = 'ยืนยันได้รับเงิน';
    if (error) { err.textContent = 'บันทึกไม่สำเร็จ: ' + errText(error); return; }
    // ถามต่อว่าจะออกใบเสร็จเลยไหม (sheet ใหม่แทนที่ sheet นี้)
    offerReceipt({ ...r, status: 'received', received_at: new Date(date + 'T12:00:00').toISOString() });
    onSaved?.();
  };
}

// ---------- รายการค้างรับทุก Project (แตะการ์ดในหน้าหลัก) ----------
export async function openAllReceivables({ onSaved } = {}) {
  const { rows, error } = await loadOpenReceivables();
  if (error) return toast('โหลดเงินค้างรับไม่สำเร็จ: ' + errText(error), 'error');
  const total = rows.reduce((s, r) => s + Number(r.amount), 0);
  const late = rows.filter(r => dueInfo(r).cls === 'is-late');
  const refresh = () => { onSaved?.(); };
  const sheet = openSheet(`
    <p class="recv-summary">รวม <b class="money-positive">${money(total)}</b> · ${rows.length} รายการ${late.length ? ` · <span class="recv-due">เลยกำหนด ${late.length}</span>` : ''}</p>
    ${rows.length ? `<ul class="recv-list">${rows.map(r => recvRow(r, { withProject: true, projectLabel: projectName(r.project_id) })).join('')}</ul>` : '<p class="muted">ไม่มีเงินค้างรับ</p>'}
    <div class="sheet-actions"><button type="button" data-add>+ เพิ่มเงินค้างรับ</button></div>`, { title: 'เงินค้างรับ' });
  sheet.querySelector('[data-add]').onclick = () => openReceivableForm(null, { onSaved: refresh });
  sheet.querySelector('.sheet-body').addEventListener('click', e => {
    const b = e.target.closest('[data-recv-edit],[data-recv-receive]');
    if (!b) return;
    const r = rows.find(x => x.id === (b.dataset.recvEdit || b.dataset.recvReceive));
    if (!r) return;
    if (b.dataset.recvReceive) receive(r, { onSaved: refresh });
    else openReceivableForm(r, { onSaved: refresh });
  });
}

// แถวเงินค้างรับ (ใช้ทั้งในหน้า Project และรายการรวม)
export function recvRow(r, { withProject = false, projectLabel = '' } = {}) {
  const due = dueInfo(r);
  const when = r.status === 'received'
    ? `รับเมื่อ ${r.received_at ? shortDate(r.received_at) : '–'}`
    : `ครบกำหนด ${thaiDateShort(r.due_date)}`;
  return `<li class="recv-row ${due.cls}">
    <button type="button" class="recv-body" data-recv-edit="${esc(r.id)}">
      <span class="recv-title">${esc(r.description)}</span>
      <span class="recv-meta">${withProject ? `<b>${esc(projectLabel)}</b> · ` : ''}${esc(when)}${due.text && r.status !== 'received' ? ` · <span class="${due.cls === 'is-late' ? 'recv-due' : 'recv-today'}">${esc(due.text)}</span>` : ''}</span>
    </button>
    <span class="recv-side"><b class="money-positive">${money(r.amount)}</b>
      ${r.status === 'open' ? `<button type="button" class="small secondary recv-ok" data-recv-receive="${esc(r.id)}">ได้รับแล้ว</button>` : ''}</span>
  </li>`;
}
