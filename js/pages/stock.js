// งาน → สต็อก (#/stock): ของในคลัง รับเข้า / เบิกไปงาน / คืน / นับปรับยอด
// เบิก = ตัดสต็อก + ลงรายจ่าย "วัสดุ/อุปกรณ์" ใน Project ให้อัตโนมัติ (ทำใน function ของฐานข้อมูล)
// ช่างเห็นชื่อ/จำนวน เบิกและคืนของที่ตัวเองเบิกได้ · ทุน มูลค่า ประวัติ เห็นเฉพาะ Admin
import { store } from '../store.js';
import { icon } from '../icons.js';
import { $, esc, money, toast, openSheet, closeSheet, confirmDialog, emptyState, skeletonRows, thaiDateShort } from '../ui.js';
import { projectOptions, projectName, todayISO } from '../progress.js';
import { personName } from '../people.js';
import { openPriceHistoryFor } from '../pricebook.js';
import {
  loadStock, receiveStock, withdrawStock, returnStock, adjustStock, myOuts, itemMoves,
  updateStockItem, deleteStockItem, stockErrText, fmtQty, isLow, parseQty,
} from '../stock.js';

const changed = () => window.dispatchEvent(new CustomEvent('et:data-changed'));
const unitOf = x => (x?.unit ? ' ' + x.unit : '');
const qtyText = x => fmtQty(x.qty) + unitOf(x);
const isAdmin = () => store.isAdmin;

let items = [];
let outs = [];
let query = '';
let filter = 'all';
let bound = false;
let loadError = null;

// โหลดรายการ (ใช้ร่วมกับฟอร์มที่เปิดจากหน้าอื่น)
async function refreshData() {
  const [a, b] = await Promise.all([loadStock(), myOuts(30)]);
  loadError = a.error || null;
  if (!a.error) items = a.list;
  if (!b.error) outs = b.list;
  return a;
}

export async function renderStock() {
  const area = $('stockArea');
  if (!bound) {
    bound = true;
    area.innerHTML = `
      <div class="card list-tools">
        <div class="search-add">
          <label class="sr-only" for="stockSearch">ค้นหาของในสต็อก</label>
          <input id="stockSearch" type="search" placeholder="ค้นหาของ" autocomplete="off" enterkeyhint="search">
          <button type="button" id="stockAdd" class="add-btn"></button>
        </div>
        <div class="chip-row" id="stockFilter" role="radiogroup" aria-label="แสดง"></div>
      </div>
      <p class="st-total hidden" id="stockTotal"></p>
      <div id="stockList"></div>
      <section class="st-outs hidden" id="stockOuts" aria-labelledby="stockOutsTitle">
        <div class="section-head"><h2 id="stockOutsTitle"></h2></div>
        <div class="st-out-list" id="stockOutList"></div>
      </section>`;
    $('stockSearch').oninput = e => { query = e.target.value.trim(); drawStock(); };
    $('stockFilter').onclick = e => { const b = e.target.closest('[data-filter]'); if (b) { filter = b.dataset.filter; drawStock(); } };
    $('stockAdd').onclick = () => (isAdmin() ? openReceiveForm() : openWithdrawForm());
    $('stockList').onclick = e => {
      if (e.target.closest('[data-empty-action]')) return isAdmin() ? openReceiveForm() : null;
      const b = e.target.closest('[data-item]');
      const x = b && items.find(r => r.id === b.dataset.item);
      if (x) openStockItem(x);
    };
    $('stockOutList').onclick = e => {
      const b = e.target.closest('[data-return]');
      const o = b && outs.find(r => r.move_id === b.dataset.return);
      if (o) openReturnForm(o);
    };
  }
  if (/[?&]low=1/.test(location.hash)) filter = 'low';   // มาจากหน้าวันนี้ "ของใกล้หมด"
  $('stockAdd').innerHTML = isAdmin() ? `${icon('in')} รับเข้า` : `${icon('out')} เบิก`;
  $('stockAdd').setAttribute('aria-label', isAdmin() ? 'รับของเข้าสต็อก' : 'เบิกของไปงาน');
  if (!items.length) $('stockList').innerHTML = skeletonRows(4);
  await refreshData();
  if (store.currentPage !== 'stock') return;
  if (loadError) {
    $('stockList').innerHTML = `<div class="empty"><p>${esc('โหลดสต็อกไม่สำเร็จ: ' + stockErrText(loadError))}</p></div>`;
    return;
  }
  drawStock();
}

function matches(x) {
  if (filter === 'low' && !isLow(x)) return false;
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hay = (x.name + ' ' + (x.note || '')).toLowerCase();
  return words.every(w => hay.includes(w));
}

function drawStock() {
  const low = items.filter(isLow).length;
  $('stockFilter').innerHTML = [['all', `ทั้งหมด ${items.length}`], ['low', `ใกล้หมด ${low}`]].map(([k, t]) =>
    `<button type="button" class="chip${k === 'low' && low ? ' is-warn' : ''}" role="radio" data-filter="${k}" aria-checked="${filter === k}">${esc(t)}</button>`).join('');

  // มูลค่าสต็อกรวม (Admin)
  const total = $('stockTotal');
  const value = items.reduce((s, x) => s + x.qty * (Number(x.avg_cost) || 0), 0);
  total.classList.toggle('hidden', !isAdmin() || !items.length);
  total.innerHTML = isAdmin() ? `${icon('lock')} มูลค่าสต็อกตามทุน <b>${esc(money(value))}</b>` : '';

  const rows = items.filter(matches);
  $('stockList').innerHTML = !items.length
    ? emptyState(isAdmin() ? 'ยังไม่มีของในสต็อก — รับของเข้าครั้งแรกเพื่อเริ่มนับ' : 'ยังไม่มีของในสต็อก', isAdmin() ? 'receive' : '', 'รับของเข้าสต็อก')
    : !rows.length ? emptyState(filter === 'low' && !query ? 'ไม่มีของใกล้หมด' : 'ไม่พบของที่ค้นหา')
    : `<div class="st-list">${rows.map(rowHtml).join('')}</div>`;

  const sec = $('stockOuts');
  sec.classList.toggle('hidden', !outs.length);
  $('stockOutsTitle').textContent = isAdmin() ? 'เบิกไปล่าสุด (คืนได้)' : 'ของที่ฉันเบิกไป (คืนได้)';
  $('stockOutList').innerHTML = outs.map(outHtml).join('');
}

function statusBadge(x) {
  if (x.qty <= 0) return '<span class="st-badge is-out">หมด</span>';
  if (isLow(x)) return '<span class="st-badge is-low">ใกล้หมด</span>';
  return '';
}

function rowHtml(x) {
  const cost = Number(x.avg_cost) || 0;
  const meta = [
    x.min_qty !== null ? `ขั้นต่ำ ${fmtQty(x.min_qty)}${unitOf(x)}` : '',
    isAdmin() && cost > 0 ? `ทุนเฉลี่ย ${money(cost)}${x.unit ? ' / ' + x.unit : ''}` : '',
    isAdmin() && cost > 0 && x.qty > 0 ? `มูลค่า ${money(x.qty * cost)}` : '',
  ].filter(Boolean).map(esc).join(' · ');
  return `<button type="button" class="st-row${x.qty <= 0 ? ' is-empty' : ''}" data-item="${esc(x.id)}">
    <span class="st-main"><b>${esc(x.name)}</b>${statusBadge(x)}${meta ? `<small>${meta}</small>` : ''}</span>
    <span class="st-qty"><b>${esc(fmtQty(x.qty))}</b><small>${esc(x.unit || '')}</small></span>
  </button>`;
}

function outHtml(o) {
  const who = isAdmin() && o.created_by !== store.user?.id ? ' · ' + personName(o.created_by) : '';
  return `<div class="st-out">
    <span class="st-main"><b>${esc(o.name)}</b>
      <small>${esc(`${fmtQty(o.returnable)}${o.unit ? ' ' + o.unit : ''}${o.returnable < o.qty ? ` (จาก ${fmtQty(o.qty)})` : ''} · ${o.project_name || 'Project'} · ${thaiDateShort(o.moved_on)}${who}`)}</small></span>
    <button type="button" class="secondary small" data-return="${esc(o.move_id)}" aria-label="คืน ${esc(o.name)}">คืน</button>
  </div>`;
}

// ---------- รายละเอียดของ 1 รายการ ----------
export async function openStockItem(x) {
  const admin = isAdmin();
  const sheet = openSheet(`<div class="st-detail">
      <div class="st-big"><b>${esc(fmtQty(x.qty))}</b><span>${esc(x.unit || '')} ในสต็อก</span>${statusBadge(x)}</div>
      ${admin && Number(x.avg_cost) > 0 ? `<p class="st-cost">${icon('lock')} ทุนเฉลี่ย ${esc(money(x.avg_cost))}${esc(x.unit ? ' / ' + x.unit : '')} · มูลค่า ${esc(money(x.qty * x.avg_cost))}</p>` : ''}
      ${x.note ? `<p class="muted">${esc(x.note)}</p>` : ''}
      <div class="st-actions">
        <button type="button" data-act="out"${x.qty <= 0 ? ' disabled' : ''}>${icon('out')} เบิกไปงาน</button>
        ${admin ? `<button type="button" class="secondary" data-act="in">${icon('in')} รับเข้า</button>
        <button type="button" class="secondary" data-act="count">${icon('check')} นับ / ปรับยอด</button>
        <button type="button" class="secondary" data-act="edit">${icon('edit')} แก้ไข</button>
        <button type="button" class="secondary" data-act="price">${icon('tag')} ประวัติราคา</button>` : ''}
      </div>
      ${admin ? '<h3 class="st-hist-title">ประวัติ</h3><div class="st-hist" data-hist>' + skeletonRows(2) + '</div>' : ''}
    </div>`, { title: x.name, guard: false });
  sheet.querySelector('.st-actions').onclick = e => {
    const act = e.target.closest('[data-act]')?.dataset.act;
    if (act === 'out') openWithdrawForm({ itemId: x.id });
    if (act === 'in') openReceiveForm(x);
    if (act === 'count') openAdjustForm(x);
    if (act === 'edit') openEditForm(x);
    if (act === 'price') openPriceHistoryFor(x.name);
  };
  if (!admin) return;
  const { list, error } = await itemMoves(x.id);
  const box = sheet.querySelector('[data-hist]');
  if (!box || !box.isConnected) return;
  box.innerHTML = error ? `<p class="error">${esc('โหลดประวัติไม่สำเร็จ: ' + stockErrText(error))}</p>`
    : !list.length ? '<p class="muted">ยังไม่มีประวัติ</p>'
    : list.map(m => moveHtml(m, x)).join('');
}

const KIND = { in: ['รับเข้า', 'in'], out: ['เบิก', 'out'], return: ['คืน', 'ret'], adjust: ['ปรับยอด', 'adj'] };

function moveHtml(m, x) {
  const [label, cls] = KIND[m.kind] || [m.kind, ''];
  const q = Number(m.qty) || 0;
  const sign = m.kind === 'out' || (m.kind === 'adjust' && q < 0) ? '−' : '+';
  const cost = Number(m.unit_cost) || 0;
  const detail = [
    m.kind === 'out' || m.kind === 'return' ? projectName(m.project_id) : '',
    m.shop,
    m.kind !== 'adjust' && cost > 0 ? `${money(cost)} / ${x.unit || 'หน่วย'}` : '',
    m.kind === 'out' && !m.tx_id && cost > 0 ? 'รายจ่ายถูกลบแล้ว' : '',
    m.note,
    personName(m.created_by),
  ].filter(Boolean).map(esc).join(' · ');
  return `<div class="st-move">
    <span class="st-kind is-${cls}">${esc(label)}</span>
    <span class="st-main"><small>${esc(thaiDateShort(m.moved_on))}</small>${detail ? `<small>${detail}</small>` : ''}</span>
    <b class="st-move-q">${sign}${esc(fmtQty(Math.abs(q)))}</b>
  </div>`;
}

// ---------- ฟอร์ม ----------
function sheetForm(title, body, submitText) {
  const sheet = openSheet(`<form class="sheet-form" novalidate>${body}
    <div class="sheet-error error" role="alert"></div>
    <div class="sheet-actions"><button type="button" class="secondary" data-cancel>ยกเลิก</button><button type="submit">${esc(submitText)}</button></div>
  </form>`, { title });
  const form = sheet.querySelector('form');
  const err = sheet.querySelector('.sheet-error');
  sheet.querySelector('[data-cancel]').onclick = closeSheet;
  form.addEventListener('input', () => { err.textContent = ''; });
  // ส่งฟอร์ม: run() คืนข้อความ error หรือ '' ถ้าสำเร็จ
  const onSubmit = run => {
    form.onsubmit = async e => {
      e.preventDefault();
      const btn = form.querySelector('[type=submit]');
      btn.disabled = true;
      try {
        const msg = await run(form);
        if (msg) { err.textContent = msg; return; }
      } catch (x) {
        err.textContent = stockErrText(x);
        return;
      } finally {
        btn.disabled = false;
      }
    };
  };
  return { sheet, form, err, onSubmit };
}

const qtyField = (id, label, unit, value = '') => `
  <label class="sheet-field" for="${id}"><span>${esc(label)}</span>
    <span class="st-qty-input"><input id="${id}" type="text" inputmode="decimal" autocomplete="off" placeholder="0" value="${esc(value)}"><em data-unit>${esc(unit || '')}</em></span></label>`;

const done = text => { closeSheet(); toast(text, 'success'); changed(); };

// รับเข้า (Admin) · item = รายการเดิม หรือ null (พิมพ์ชื่อใหม่/เลือกจากที่มี)
export async function openReceiveForm(item = null) {
  if (!items.length && !item) await refreshData();
  const { sheet, form, onSubmit } = sheetForm('รับของเข้าสต็อก', `
    ${item ? `<p class="st-fixed"><b>${esc(item.name)}</b><span>มีอยู่ ${esc(qtyText(item))}</span></p>` : `
    <label class="sheet-field" for="st_name"><span>ชื่อของ</span>
      <input id="st_name" list="stNames" maxlength="200" autocomplete="off" placeholder="เช่น สายไฟ VCT 2x2.5"></label>
    <datalist id="stNames">${items.map(x => `<option value="${esc(x.name)}">`).join('')}</datalist>
    <p class="st-hint" data-exists hidden></p>`}
    <div class="pr-row">
      ${qtyField('st_qty', 'จำนวน', '')}
      <label class="sheet-field" for="st_unit"><span>หน่วย</span>
        <input id="st_unit" maxlength="20" placeholder="ชิ้น" value="${esc(item?.unit || '')}"${item?.unit ? ' readonly' : ''}></label>
    </div>
    <label class="sheet-field" for="st_cost"><span>${icon('lock')} ทุน/หน่วย (บาท)</span>
      <input id="st_cost" type="text" inputmode="decimal" placeholder="${item && Number(item.avg_cost) > 0 ? 'ไม่ใส่ = ' + esc(money(item.avg_cost)) : '0.00'}"></label>
    <p class="st-hint" data-sum hidden></p>
    <label class="sheet-field" for="st_shop"><span>ร้าน / ซัพพลายเออร์</span>
      <input id="st_shop" maxlength="100" placeholder="ไม่ใส่ก็ได้"></label>
    <label class="sheet-field" for="st_date"><span>วันที่รับ</span>
      <input id="st_date" type="date" value="${todayISO()}"></label>
    <label class="sheet-field" for="st_note"><span>หมายเหตุ</span>
      <input id="st_note" maxlength="300" placeholder="เช่น เลขที่บิล"></label>
    <p class="pb-note">${icon('lock')} ทุนเห็นเฉพาะ Admin · รับเข้าไม่ลงรายจ่าย — ต้นทุนจะลง Project ตอนเบิกไปใช้</p>`, 'รับเข้า');
  const $f = id => form.querySelector(id);
  const exist = () => item || items.find(x => x.name.trim().toLowerCase() === ($f('#st_name')?.value || '').trim().toLowerCase());
  const update = () => {
    const ex = exist();
    const box = form.querySelector('[data-exists]');
    if (box) {
      box.hidden = !ex;
      if (ex) {
        box.textContent = `มีในสต็อกแล้ว ${qtyText(ex)} — จะรวมเป็นรายการเดียวกัน`;
        if (ex.unit && !$f('#st_unit').value) $f('#st_unit').value = ex.unit;
      }
    }
    const q = parseQty($f('#st_qty').value);
    const c = parseQty($f('#st_cost').value);
    const sum = form.querySelector('[data-sum]');
    sum.hidden = !(q > 0 && c > 0);
    if (!sum.hidden) sum.textContent = `รวม ${money(q * c)}`;
  };
  form.addEventListener('input', update);
  $f(item ? '#st_qty' : '#st_name').focus();
  onSubmit(async () => {
    const name = item ? item.name : $f('#st_name').value.trim();
    const qty = parseQty($f('#st_qty').value);
    const costText = $f('#st_cost').value.trim();
    const cost = costText === '' ? null : parseQty(costText);
    if (!name) return 'กรุณาใส่ชื่อของ';
    if (!(qty > 0)) return 'จำนวนต้องเป็นตัวเลขมากกว่า 0';
    if (cost !== null && !(cost >= 0)) return 'ทุนต้องเป็นตัวเลขและไม่ติดลบ';
    const ex = exist();
    const { error } = await receiveStock({
      itemId: ex?.id, name, unit: $f('#st_unit').value.trim(), qty, unitCost: cost,
      shop: $f('#st_shop').value.trim(), note: $f('#st_note').value.trim(), date: $f('#st_date').value,
    });
    if (error) return 'รับเข้าไม่สำเร็จ: ' + stockErrText(error);
    done(`รับ ${name} ${fmtQty(qty)}${$f('#st_unit').value.trim() ? ' ' + $f('#st_unit').value.trim() : ''} เข้าสต็อกแล้ว`);
    return '';
  });
  return sheet;
}

// เบิกไปงาน (ทุกคน) · itemId = เลือกไว้แล้ว · projectId/jobId = เปิดจากงาน
export async function openWithdrawForm({ itemId = null, projectId = null, jobId = null } = {}) {
  if (!store.projects.length) return toast('ยังไม่มี Project ให้เบิกของไปใช้', 'error');
  if (!items.length) {
    const { error } = await refreshData();
    if (error) return toast('โหลดสต็อกไม่สำเร็จ: ' + stockErrText(error), 'error');
  }
  const avail = items.filter(x => x.qty > 0);
  if (!avail.length) return toast('ยังไม่มีของในสต็อกให้เบิก', 'error');
  const picked = avail.find(x => x.id === itemId) || null;
  const project = store.projects.find(p => p.id === projectId)?.id || store.currentProject?.id || null;
  const { sheet, form, onSubmit } = sheetForm('เบิกของไปงาน', `
    <label class="sheet-field" for="st_item"><span>ของ</span>
      <select id="st_item">${picked ? '' : '<option value="">— เลือกของ —</option>'}${avail.map(x =>
        `<option value="${esc(x.id)}"${x.id === picked?.id ? ' selected' : ''}>${esc(x.name)} (เหลือ ${esc(qtyText(x))})</option>`).join('')}</select></label>
    <label class="sheet-field" for="st_project"><span>ไปใช้ที่ Project</span>
      <select id="st_project">${projectOptions(store.projects, project)}</select></label>
    ${qtyField('st_qty', 'จำนวนที่เบิก', picked?.unit || '')}
    <p class="st-hint" data-left></p>
    <label class="sheet-field" for="st_note"><span>หมายเหตุ</span>
      <input id="st_note" maxlength="300" placeholder="เช่น ใช้เดินสายชั้น 2"></label>
    <p class="pb-note">${icon('coin')} ต้นทุนของที่เบิกจะลงเป็นรายจ่าย "วัสดุ/อุปกรณ์" ใน Project ให้อัตโนมัติ</p>`, 'เบิก');
  const $f = id => form.querySelector(id);
  const cur = () => items.find(x => x.id === $f('#st_item').value);
  const update = () => {
    const x = cur();
    form.querySelector('[data-unit]').textContent = x?.unit || '';
    const q = parseQty($f('#st_qty').value);
    const hint = form.querySelector('[data-left]');
    hint.classList.toggle('error', !!x && q > x.qty);
    hint.textContent = !x ? '' : q > x.qty ? `เกินที่มี — เหลือแค่ ${qtyText(x)}`
      : `เหลือ ${qtyText(x)}${isAdmin() && q > 0 && Number(x.avg_cost) > 0 ? ` · ต้นทุนเข้า Project ≈ ${money(q * x.avg_cost)}` : ''}`;
  };
  form.addEventListener('input', update);
  form.addEventListener('change', update);
  update();
  $f(picked ? '#st_qty' : '#st_item').focus();
  onSubmit(async () => {
    const x = cur();
    const pid = $f('#st_project').value;
    const qty = parseQty($f('#st_qty').value);
    if (!x) return 'กรุณาเลือกของ';
    if (!(qty > 0)) return 'จำนวนต้องเป็นตัวเลขมากกว่า 0';
    if (qty > x.qty) return `ของไม่พอ — เหลือ ${qtyText(x)}`;
    const { error } = await withdrawStock({ itemId: x.id, projectId: pid, qty, note: $f('#st_note').value.trim(), jobId: pid === projectId ? jobId : null });
    if (error) return 'เบิกไม่สำเร็จ: ' + stockErrText(error);
    done(`เบิก ${x.name} ${fmtQty(qty)}${unitOf(x)} ไป ${projectName(pid)} แล้ว`);
    return '';
  });
  return sheet;
}

// คืนของ (คนที่เบิก / Admin)
export function openReturnForm(o) {
  const { form, onSubmit } = sheetForm('คืนของเข้าสต็อก', `
    <p class="st-fixed"><b>${esc(o.name)}</b><span>เบิกไป ${esc(o.project_name || 'Project')} · คืนได้อีก ${esc(fmtQty(o.returnable) + (o.unit ? ' ' + o.unit : ''))}</span></p>
    ${qtyField('st_qty', 'จำนวนที่คืน', o.unit, fmtQty(o.returnable).replace(/,/g, ''))}
    <p class="pb-note">${icon('coin')} รายจ่ายของ Project จะลดลงตามจำนวนที่คืน</p>`, 'คืนของ');
  form.querySelector('#st_qty').focus();
  onSubmit(async () => {
    const qty = parseQty(form.querySelector('#st_qty').value);
    if (!(qty > 0)) return 'จำนวนต้องเป็นตัวเลขมากกว่า 0';
    if (qty > o.returnable) return `คืนได้ไม่เกิน ${fmtQty(o.returnable)}${o.unit ? ' ' + o.unit : ''}`;
    const { error } = await returnStock(o.move_id, qty);
    if (error) return 'คืนไม่สำเร็จ: ' + stockErrText(error);
    done(`คืน ${o.name} ${fmtQty(qty)}${o.unit ? ' ' + o.unit : ''} เข้าสต็อกแล้ว`);
    return '';
  });
}

// นับของจริงแล้วปรับยอด (Admin) — ไม่ลงรายจ่าย
export function openAdjustForm(x) {
  const { form, onSubmit } = sheetForm('นับ / ปรับยอด', `
    <p class="st-fixed"><b>${esc(x.name)}</b><span>ในระบบ ${esc(qtyText(x))}</span></p>
    ${qtyField('st_qty', 'นับได้จริง', x.unit, fmtQty(x.qty).replace(/,/g, ''))}
    <p class="st-hint" data-diff></p>
    <label class="sheet-field" for="st_note"><span>เหตุผล</span>
      <input id="st_note" maxlength="300" placeholder="เช่น นับสิ้นเดือน, ของเสีย"></label>
    <p class="pb-note">ปรับยอดไม่ลงรายจ่ายใน Project</p>`, 'บันทึกยอด');
  const update = () => {
    const q = parseQty(form.querySelector('#st_qty').value);
    const d = Number.isFinite(q) ? Math.round((q - x.qty) * 1000) / 1000 : 0;
    form.querySelector('[data-diff]').textContent = d ? `${d > 0 ? 'เพิ่ม' : 'ลด'} ${fmtQty(Math.abs(d))}${unitOf(x)}` : '';
  };
  form.addEventListener('input', update);
  form.querySelector('#st_qty').select();
  onSubmit(async () => {
    const qty = parseQty(form.querySelector('#st_qty').value);
    if (!(qty >= 0)) return 'จำนวนต้องเป็นตัวเลขและไม่ติดลบ';
    if (qty === x.qty) { closeSheet(); return ''; }
    const { error } = await adjustStock(x.id, qty, form.querySelector('#st_note').value.trim());
    if (error) return 'ปรับยอดไม่สำเร็จ: ' + stockErrText(error);
    done(`ปรับยอด ${x.name} เป็น ${fmtQty(qty)}${unitOf(x)} แล้ว`);
    return '';
  });
}

// แก้ชื่อ / หน่วย / ขั้นต่ำ (Admin)
function openEditForm(x) {
  const { sheet, form, onSubmit } = sheetForm('แก้ไขของในสต็อก', `
    <label class="sheet-field" for="st_name"><span>ชื่อของ</span>
      <input id="st_name" maxlength="200" value="${esc(x.name)}"></label>
    <div class="pr-row">
      ${qtyField('st_min', 'เตือนเมื่อเหลือ', x.unit, x.min_qty === null ? '' : fmtQty(x.min_qty).replace(/,/g, ''))}
      <label class="sheet-field" for="st_unit"><span>หน่วย</span>
        <input id="st_unit" maxlength="20" value="${esc(x.unit || '')}"></label>
    </div>
    <label class="sheet-field" for="st_note"><span>หมายเหตุ</span>
      <input id="st_note" maxlength="300" placeholder="เช่น ที่เก็บ ชั้น A2" value="${esc(x.note || '')}"></label>
    <button type="button" class="ghost-danger block" data-delete>ลบของนี้</button>`, 'บันทึก');
  const $f = id => form.querySelector(id);
  sheet.querySelector('[data-delete]').onclick = async () => {
    const ok = await confirmDialog({ title: 'ลบของในสต็อก', message: `ลบ "${x.name}" ใช่หรือไม่? (ลบได้เฉพาะของที่ยังไม่มีประวัติรับ/เบิก)`, okText: 'ลบ', danger: true });
    if (!ok) return;
    const { error } = await deleteStockItem(x.id);
    if (error) return toast(stockErrText(error), 'error');
    done('ลบแล้ว');
  };
  onSubmit(async () => {
    const name = $f('#st_name').value.trim();
    const minText = $f('#st_min').value.trim();
    const min = minText === '' ? null : parseQty(minText);
    if (!name) return 'กรุณาใส่ชื่อของ';
    if (min !== null && !(min >= 0)) return 'จำนวนเตือนต้องเป็นตัวเลขและไม่ติดลบ';
    const { error } = await updateStockItem(x.id, { name, unit: $f('#st_unit').value.trim() || null, min_qty: min, note: $f('#st_note').value.trim() || null });
    if (error) return 'บันทึกไม่สำเร็จ: ' + stockErrText(error);
    done('บันทึกแล้ว');
    return '';
  });
}

