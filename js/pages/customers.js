// ลูกค้า — รายชื่อ (ขาย → ลูกค้า, #/customers) ฟอร์มเพิ่ม/แก้/ลบ · sheet รายละเอียดสำหรับ member
// ใช้ร่วมจากหน้า Project (เลือกลูกค้า) และฟอร์มใบเสนอราคา
import { sb } from '../supabase.js';
import { icon } from '../icons.js';
import { store } from '../store.js';
import { $, esc, money, toast, openSheet, closeSheet, confirmDialog, errText, emptyState, skeletonRows } from '../ui.js';
import { openProject } from '../progress.js';

// ตัวอักษรในวงกลมของลูกค้า: ข้ามคำนำหน้า (บจก. หจก. บริษัท ร้าน คุณ ...) และสระหน้า (เ แ โ ใ ไ)
const NAME_PREFIX = /^(บริษัท|บมจ\.?|บจก\.?|บจ\.?|ห้างหุ้นส่วนจำกัด|ห้างหุ้นส่วนสามัญ|ห้างหุ้นส่วน|หจก\.?|หสม\.?|ร้าน|คุณ|นางสาว|นาง|นาย|น\.ส\.)\s*/;
export function custInitial(name) {
  const n = String(name || '').trim().replace(NAME_PREFIX, '').trim() || String(name || '').trim();
  const m = n.match(/[^\sเแโใไ.()\-"']/);
  return (m ? m[0] : '?').toUpperCase();
}

let list = [];

export const customerName = c => c?.name || '';

const missing = error => /customers/.test(error?.message || '') && /exist|schema cache/i.test(error?.message || '');
const loadErr = error => (missing(error) ? 'ยังไม่ได้เปิดระบบลูกค้าใน Supabase (รัน migration 20261218100000 ก่อน)' : 'โหลดรายชื่อลูกค้าไม่สำเร็จ: ' + errText(error));

export async function loadCustomers() {
  const { data, error } = await sb.from('customers').select('*').order('name');
  return { rows: data || [], error };
}

// ---------- รายชื่อลูกค้าในหน้า เงิน → ขาย → ลูกค้า ----------
export async function renderCustomerListInto(host, q = '') {
  if (!list.length) host.innerHTML = skeletonRows(3);
  const [{ rows, error }, projects] = await Promise.all([loadCustomers(), sb.from('projects').select('id,customer_id')]);
  if (error) { host.innerHTML = `<div class="empty"><p>${esc(loadErr(error))}</p></div>`; return false; }
  const counts = new Map();
  (projects.data || []).forEach(p => p.customer_id && counts.set(p.customer_id, (counts.get(p.customer_id) || 0) + 1));
  list = rows.map(c => ({ ...c, projectCount: counts.get(c.id) || 0 }));
  drawCustomerList(host, q);
  return true;
}

export function drawCustomerList(host, q = '') {
  const words = String(q || '').toLowerCase().split(/\s+/).filter(Boolean);
  const shown = list.filter(c => { const hay = [c.name, c.contact_name, c.phone, c.email, c.tax_id].filter(Boolean).join(' ').toLowerCase(); return words.every(w => hay.includes(w)); });
  if (!list.length) { host.innerHTML = emptyState('ยังไม่มีลูกค้า กด "เพิ่มลูกค้า" แล้วใช้ออกใบเสนอราคาได้ทันที'); return; }
  if (!shown.length) { host.innerHTML = `<div class="empty"><p>ไม่พบลูกค้าที่ตรงกับ "${esc(q)}"</p></div>`; return; }
  host.innerHTML = `<section class="tx-group">${shown.map(c => `
    <a class="cust-row" href="#/customer?id=${esc(encodeURIComponent(c.id))}">
      <span class="cust-avatar" aria-hidden="true">${esc(custInitial(c.name))}</span>
      <span class="cust-main"><b>${esc(c.name)}</b><small>${esc([c.contact_name, c.phone].filter(Boolean).join(' · ') || 'ไม่มีข้อมูลติดต่อ')}</small></span>
      <span class="cust-count">${c.projectCount ? c.projectCount + ' Project' : ''}</span>
    </a>`).join('')}</section>`;
}

// เพิ่มลูกค้าใหม่ แล้วเปิดหน้าลูกค้าคนนั้น
export async function addCustomerAndOpen() {
  const c = await openCustomerForm(null);
  if (c) setTimeout(() => { location.hash = '#/customer?id=' + encodeURIComponent(c.id); }, 150);
}

// ---------- หน้า ขาย → ลูกค้า (#/customers) ----------
let custQuery = '';
let bound = false;
export async function renderCustomers() {
  const area = $('customersArea');
  if (!bound) {
    bound = true;
    area.innerHTML = `
      <div class="card list-tools">
        <div class="search-add">
          <label class="sr-only" for="custSearch">ค้นหาลูกค้า</label>
          <input id="custSearch" type="search" placeholder="ค้นหาชื่อ เบอร์โทร" autocomplete="off" enterkeyhint="search">
          <button type="button" id="custAdd" class="add-btn" aria-label="เพิ่มลูกค้า">${icon('plus')} เพิ่ม</button>
        </div>
      </div>
      <div id="custList"></div>`;
    $('custAdd').onclick = addCustomerAndOpen;
    $('custSearch').oninput = e => { custQuery = e.target.value.trim(); drawCustomerList($('custList'), custQuery); };
  }
  return renderCustomerListInto($('custList'), custQuery);
}

// ---------- ฟอร์มเพิ่ม/แก้ ----------
const FIELDS = [
  ['name', 'ชื่อลูกค้า / บริษัท', 'text', 'เช่น บจก. สยามฟู้ด'],
  ['contact_name', 'ผู้ติดต่อ', 'text', 'เช่น คุณสมชาย (ฝ่ายจัดซื้อ)'],
  ['phone', 'เบอร์โทร', 'tel', '08x-xxx-xxxx'],
  ['email', 'อีเมล', 'email', 'name@company.com'],
  ['tax_id', 'เลขประจำตัวผู้เสียภาษี', 'text', '13 หลัก (ถ้ามี)'],
  ['branch', 'สาขา (สำหรับใบกำกับภาษี)', 'text', 'ว่าง = สำนักงานใหญ่ หรือ เช่น สาขา 00001'],
  ['address', 'ที่อยู่ (ใช้ในใบเสนอราคา/ใบแจ้งหนี้)', 'textarea', ''],
  ['note', 'หมายเหตุ', 'textarea', ''],
];

// คืน Promise ของลูกค้าที่บันทึก (หรือ null ถ้ายกเลิก)
export function openCustomerForm(c = null, { onSaved } = {}) {
  return new Promise(resolve => {
    let result = null;
    const sheet = openSheet(`<form class="sheet-form" novalidate>
      ${FIELDS.map(([k, label, type, ph]) => `<label class="sheet-field" for="cu_${k}"><span>${esc(label)}</span>${type === 'textarea'
        ? `<textarea id="cu_${k}" rows="2" maxlength="500" placeholder="${esc(ph)}">${esc(c?.[k] || '')}</textarea>`
        : `<input id="cu_${k}" type="${type}"${type === 'tel' ? ' inputmode="tel"' : type === 'email' ? ' inputmode="email"' : k === 'tax_id' ? ' inputmode="numeric"' : ''} maxlength="200" placeholder="${esc(ph)}" value="${esc(c?.[k] || '')}">`}</label>`).join('')}
      <div class="sheet-error error" role="alert"></div>
      <div class="sheet-actions"><button type="button" class="secondary" data-cancel>ยกเลิก</button><button type="submit">บันทึก</button></div>
    </form>`, { title: c ? 'แก้ไขลูกค้า' : 'เพิ่มลูกค้า', onClose: () => resolve(result) });
    const form = sheet.querySelector('form');
    const err = sheet.querySelector('.sheet-error');
    sheet.querySelector('[data-cancel]').onclick = closeSheet;
    if (!c) form.querySelector('#cu_name').focus();
    form.onsubmit = async e => {
      e.preventDefault();
      const payload = Object.fromEntries(FIELDS.map(([k]) => [k, form.querySelector('#cu_' + k).value.trim() || null]));
      if (!payload.name) { err.textContent = 'กรุณาระบุชื่อลูกค้า'; return; }
      if (!payload.branch && !(c && 'branch' in c)) delete payload.branch; // เผื่อยังไม่ได้รัน migration ใบเสร็จ
      const btn = form.querySelector('[type=submit]');
      btn.disabled = true;
      const { data, error } = c
        ? await sb.from('customers').update(payload).eq('id', c.id).select().single()
        : await sb.from('customers').insert(payload).select().single();
      btn.disabled = false;
      if (error) { err.textContent = missing(error) ? loadErr(error) : 'บันทึกไม่สำเร็จ: ' + errText(error); return; }
      result = data;
      closeSheet();
      toast(c ? 'บันทึกข้อมูลลูกค้าแล้ว' : 'เพิ่มลูกค้าแล้ว', 'success');
      onSaved?.(data);
    };
  });
}

// ---------- รายละเอียดลูกค้า ----------
export async function openCustomerSheet(c, { onSaved } = {}) {
  if (!c) return;
  const admin = store.isAdmin;
  // admin มีหน้าลูกค้าเต็ม (เอกสาร + ยอดค้างรับ) · member ยังเห็นแค่ sheet ข้อมูลติดต่อ + Project
  if (admin) { closeSheet(); location.hash = '#/customer?id=' + encodeURIComponent(c.id); return; }
  const [projects, quotes] = await Promise.all([
    sb.from('projects').select('id,name,status').eq('customer_id', c.id).order('created_at', { ascending: false }),
    admin ? sb.from('quotations').select('id,doc_no,title,total,status').eq('customer_id', c.id).order('created_at', { ascending: false }).limit(10) : Promise.resolve({ data: [] }),
  ]);
  const plist = projects.data || [], qlist = quotes.data || [];
  const sheet = openSheet(`
    <div class="cust-detail">
      ${c.contact_name ? `<p><span class="muted">ผู้ติดต่อ</span><br>${esc(c.contact_name)}</p>` : ''}
      ${c.address ? `<p><span class="muted">ที่อยู่</span><br>${esc(c.address).replace(/\n/g, '<br>')}</p>` : ''}
      ${c.tax_id ? `<p><span class="muted">เลขผู้เสียภาษี</span><br>${esc(c.tax_id)}${c.branch ? ' · ' + esc(c.branch) : ''}</p>` : ''}
      ${c.note ? `<p><span class="muted">หมายเหตุ</span><br>${esc(c.note)}</p>` : ''}
    </div>
    <div class="contact-actions">
      ${c.phone ? `<a class="button secondary" href="tel:${esc(c.phone.replace(/[^\d+]/g, ''))}">${icon('phone')} โทร ${esc(c.phone)}</a>` : ''}
      ${c.email ? `<a class="button secondary" href="mailto:${esc(c.email)}">${icon('mail')} อีเมล</a>` : ''}
    </div>
    <div class="section-head"><h2>Project</h2><span class="muted">${plist.length}</span></div>
    ${plist.length ? `<div class="doc-mini">${plist.map(p => `<button type="button" class="doc-mini-row" data-open-project="${esc(p.id)}"><b>${esc(p.name)}</b><span class="q-status${p.status === 'done' ? ' is-accepted' : ''}">${p.status === 'done' ? 'เสร็จแล้ว' : 'กำลังทำ'}</span></button>`).join('')}</div>` : '<p class="muted">ยังไม่มี Project</p>'}
    ${admin ? `<div class="section-head"><h2>ใบเสนอราคา</h2><span class="muted">${qlist.length}</span></div>
    ${qlist.length ? `<div class="doc-mini">${qlist.map(q => `<a class="doc-mini-row" href="#/quote?id=${esc(q.id)}"><b>${esc(q.doc_no || 'ร่าง')}</b><span>${esc(q.title || '')}</span><span>${money(q.total)}</span></a>`).join('')}</div>` : '<p class="muted">ยังไม่มีใบเสนอราคา</p>'}
    <div class="sheet-actions">
      <button type="button" class="secondary" data-edit>แก้ไข</button>
      <button type="button" data-quote>สร้างใบเสนอราคา</button>
    </div>
    <button type="button" class="ghost-danger block" data-delete>ลบลูกค้า</button>` : ''}`, { title: c.name });
  sheet.querySelector('.sheet-body').addEventListener('click', e => {
    const p = e.target.closest('[data-open-project]');
    if (p) { closeSheet(); setTimeout(() => openProject(p.dataset.openProject), 120); return; }
    if (e.target.closest('a[href^="#/quote"]')) { closeSheet(); return; }
    if (e.target.closest('[data-edit]')) return openCustomerForm(c, { onSaved });
    if (e.target.closest('[data-quote]')) { closeSheet(); setTimeout(() => { location.hash = '#/quote?id=new&customer=' + encodeURIComponent(c.id); }, 120); return; }
    if (e.target.closest('[data-delete]')) removeCustomer(c, plist.length + qlist.length, onSaved);
  });
}

export async function removeCustomer(c, linked, onSaved) {
  const ok = await confirmDialog({
    title: 'ลบลูกค้า',
    message: `ลบ "${c.name}" ใช่หรือไม่?${linked ? '\nProject และใบเสนอราคาเดิมยังอยู่ แค่ไม่มีชื่อลูกค้าผูกไว้' : ''}`,
    okText: 'ลบ', danger: true,
  });
  if (!ok) return;
  const { error } = await sb.from('customers').delete().eq('id', c.id);
  if (error) return toast('ลบไม่สำเร็จ: ' + errText(error), 'error');
  toast('ลบลูกค้าแล้ว', 'success');
  onSaved?.();
}

// ---------- เลือกลูกค้า (ใช้จากหน้า Project) ----------
// คืน id ที่เลือก · null = เอาลูกค้าออก · undefined = ยกเลิก
export function pickCustomer(currentId = null) {
  return new Promise(async resolve => {
    const { rows, error } = await loadCustomers();
    if (error) { toast(loadErr(error), 'error'); return resolve(undefined); }
    let result, switching = false;
    const sheet = openSheet(`
      ${rows.length > 6 ? '<label class="sr-only" for="pickCustQ">ค้นหา</label><input id="pickCustQ" type="search" placeholder="ค้นหาลูกค้า" autocomplete="off">' : ''}
      <div class="action-list" id="pickCustList">${rows.map(c => `
        <button type="button" class="action-item${c.id === currentId ? ' is-current' : ''}" data-pick="${esc(c.id)}" data-q="${esc((c.name + ' ' + (c.contact_name || '')).toLowerCase())}">
          <span class="cust-avatar" aria-hidden="true">${esc(custInitial(c.name))}</span><span class="action-text"><b>${esc(c.name)}</b>${c.contact_name ? `<small>${esc(c.contact_name)}</small>` : ''}</span>
          ${c.id === currentId ? icon('check') : ''}</button>`).join('')}</div>
      <div class="sheet-actions">
        ${currentId ? '<button type="button" class="secondary" data-none>ไม่ระบุลูกค้า</button>' : ''}
        <button type="button" data-new>+ ลูกค้าใหม่</button>
      </div>`, { title: 'เลือกลูกค้า', onClose: () => { if (!switching) resolve(result); } });
    const done = v => { result = v; closeSheet(); };
    sheet.querySelector('#pickCustQ')?.addEventListener('input', e => {
      const q = e.target.value.trim().toLowerCase();
      sheet.querySelectorAll('[data-pick]').forEach(b => b.classList.toggle('hidden', !!q && !b.dataset.q.includes(q)));
    });
    sheet.querySelector('#pickCustList').onclick = e => { const b = e.target.closest('[data-pick]'); if (b) done(b.dataset.pick); };
    sheet.querySelector('[data-none]')?.addEventListener('click', () => done(null));
    sheet.querySelector('[data-new]').onclick = async () => {
      // ฟอร์มใหม่แทนที่ sheet นี้ → ได้ลูกค้าใหม่กลับมา
      switching = true;
      const created = await openCustomerForm(null);
      resolve(created ? created.id : undefined);
    };
  });
}
