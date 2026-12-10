// UI กลางของแอป: format, bottom sheet, confirm dialog, toast
// ใช้แทน prompt() / alert() / confirm() ทั้งหมด

import { icon } from './icons.js';

export const $ = id => document.getElementById(id);

// ---------- format ----------
export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
export function money(n) {
  return new Intl.NumberFormat('th-TH', { style: 'currency', currency: 'THB', maximumFractionDigits: 2 }).format(n || 0);
}
export function signedMoney(n) {
  const v = Number(n) || 0;
  return (v > 0 ? '+' : v < 0 ? '-' : '') + money(Math.abs(v));
}
export function setMoneyColor(el, value) {
  el.classList.remove('money-positive', 'money-negative', 'money-neutral');
  el.classList.add(value > 0 ? 'money-positive' : value < 0 ? 'money-negative' : 'money-neutral');
}
export function toISODate(d) {
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
}
export function parseDate(s) {
  const [y, m, d] = s.split('-').map(Number);
  return new Date(y, m - 1, d);
}
export function thaiDate(s) {
  return parseDate(s).toLocaleDateString('th-TH', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
}
// วันที่แบบสั้น เช่น "จ. 8 ธ.ค. 69"
export function thaiDateShort(s) {
  return parseDate(s).toLocaleDateString('th-TH', { weekday: 'short', day: 'numeric', month: 'short', year: '2-digit' });
}
// แปลงข้อความ error จาก Supabase ให้อ่านง่ายขึ้น
export function errText(error) {
  const m = error?.message || String(error || '');
  if (/failed to fetch|network/i.test(m)) return 'เชื่อมต่ออินเทอร์เน็ตไม่ได้ กรุณาลองใหม่';
  // ฐานข้อมูลยังไม่ได้ติดตั้ง (ยังไม่ได้รัน supabase/setup_all.sql ใน Supabase)
  if (/could not find the (table|function)|relation .* does not exist/i.test(m)) return 'ฐานข้อมูลยังไม่พร้อม — ผู้ดูแลระบบต้องรันไฟล์ supabase/setup_all.sql ใน Supabase SQL Editor ก่อน';
  if (/row-level security|permission denied/i.test(m)) return 'คุณไม่มีสิทธิ์ทำรายการนี้';
  if (/invalid login credentials/i.test(m)) return 'Email หรือรหัสผ่านไม่ถูกต้อง';
  if (/email not confirmed/i.test(m)) return 'ยังไม่ได้ยืนยัน Email กรุณาตรวจสอบกล่องจดหมาย';
  if (/user already registered/i.test(m)) return 'Email นี้สมัครไว้แล้ว กรุณาเข้าสู่ระบบ';
  // ระบบอีเมลในตัวของ Supabase ส่งได้เฉพาะอีเมลทีมผู้ดูแล และไม่เกินชั่วโมงละไม่กี่ฉบับ
  if (/not authorized|sending (confirmation|recovery|magic link)? ?e?mail|error sending/i.test(m)) return 'ระบบส่งอีเมลยืนยันไปที่ Email นี้ไม่ได้ — แจ้งผู้ดูแลระบบให้ตั้งค่าการส่งอีเมล (SMTP) หรือเพิ่มบัญชีให้';
  if (/rate limit|too many requests|security purposes/i.test(m)) return 'ส่งอีเมลบ่อยเกินกำหนด กรุณารอสักครู่แล้วลองใหม่';
  if (/signups? not allowed|signup.*disabled/i.test(m)) return 'ระบบปิดรับสมัครสมาชิกใหม่ — ติดต่อผู้ดูแลระบบ';
  if (/password should be|weak password/i.test(m)) return 'Password ง่ายเกินไป ลองใช้อย่างน้อย 6 ตัวและผสมตัวอักษรกับตัวเลข';
  return m || 'เกิดข้อผิดพลาด';
}

// ---------- CSV ----------
// มี BOM ให้ Excel อ่านภาษาไทยได้ และกัน formula injection (ยกเว้นตัวเลขล้วน)
export function csvCell(v) {
  let s = String(v ?? '');
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s;
  return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
export function downloadCsv(filename, head, rows) {
  const text = [head, ...rows].map(r => r.map(csvCell).join(',')).join('\r\n');
  const blob = new Blob(['\uFEFF' + text], { type: 'text/csv;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---------- toast ----------
export function toast(text, type = 'info') {
  const host = $('toastHost');
  if (!host) return;
  const el = document.createElement('div');
  el.className = 'toast toast-' + type;
  el.setAttribute('role', type === 'error' ? 'alert' : 'status');
  el.textContent = text;
  host.appendChild(el);
  setTimeout(() => el.remove(), 2500);
}

// ---------- ถามก่อนทิ้งการแก้ไข ----------
// กล่องถามแยกจาก sheet (ไม่ทับฟอร์มที่กำลังแก้) → resolve(true) = ทิ้งการแก้ไข
let discardOpen = null;
export function askDiscard({ message = 'มีข้อมูลที่แก้ไขแล้วแต่ยังไม่ได้บันทึก ถ้าออกตอนนี้ข้อมูลที่แก้จะหายไป' } = {}) {
  if (discardOpen) return discardOpen;
  discardOpen = new Promise(resolve => {
    const box = document.createElement('div');
    box.className = 'discard-layer';
    box.innerHTML = `<div class="discard-dialog" role="alertdialog" aria-modal="true" aria-labelledby="discardTitle" aria-describedby="discardMsg">
      <h2 id="discardTitle">ยังไม่ได้บันทึก</h2>
      <p id="discardMsg">${esc(message)}</p>
      <div class="discard-actions">
        <button type="button" class="secondary" data-stay>แก้ต่อ</button>
        <button type="button" class="danger" data-leave>ไม่บันทึก</button>
      </div></div>`;
    const done = v => { box.remove(); document.removeEventListener('keydown', onKey, true); discardOpen = null; resolve(v); };
    const onKey = e => { if (e.key === 'Escape') { e.stopImmediatePropagation(); done(false); } };
    box.addEventListener('click', e => {
      if (e.target === box || e.target.closest('[data-stay]')) done(false);
      else if (e.target.closest('[data-leave]')) done(true);
    });
    document.addEventListener('keydown', onKey, true);
    document.body.appendChild(box);
    box.querySelector('[data-stay]').focus();
  });
  return discardOpen;
}

// ค่าในฟอร์ม (ช่องกรอก + ปุ่มเลือกแบบ chip/สวิตช์) เป็นข้อความเดียว ไว้เทียบว่าแก้ไขหรือยัง
// ข้ามช่องค้นหา และส่วนที่ใส่ data-no-guard
export function formSnapshot(root) {
  if (!root) return '';
  const parts = [];
  root.querySelectorAll('input, select, textarea, [aria-checked], [aria-pressed]').forEach(el => {
    if (el.closest('[data-no-guard]') || el.type === 'search' || el.type === 'file') return;
    if (el.matches('input[type=checkbox], input[type=radio]')) parts.push(el.checked ? 1 : 0);
    else if (el.matches('input, select, textarea')) parts.push(el.value);
    else parts.push(el.getAttribute('aria-checked') ?? el.getAttribute('aria-pressed'));
  });
  return JSON.stringify(parts);
}

// ---------- bottom sheet ----------
// ปุ่ม back ของมือถือจะปิด sheet ก่อน (ใช้ history.pushState)
let sheetOpen = false;
let onCloseCb = null;
let ignorePop = false;
let sheetBase = null;   // ค่าฟอร์มตอนผู้ใช้เริ่มแตะ/พิมพ์ครั้งแรก (null = ยังไม่ได้แตะ)
let sheetGuard = true;

const sheetForms = () => $('sheet').querySelectorAll('form');
const sheetSnap = () => [...sheetForms()].map(formSnapshot).join('|');
// ฟอร์มใน sheet ถูกแก้ไขแล้วหรือยัง
export function sheetDirty() {
  return sheetOpen && sheetGuard && sheetBase !== null && sheetForms().length > 0 && sheetSnap() !== sheetBase;
}
// จำค่าเริ่มต้นก่อนผู้ใช้แก้ครั้งแรก (ฟอร์มบางอันเติมค่าเองหลังเปิด จึงจำตอนแตะ/พิมพ์ครั้งแรก)
const takeBase = e => { if (sheetOpen && sheetBase === null && e.isTrusted) sheetBase = sheetSnap(); };

// ปิด sheet แบบผู้ใช้กด (X, พื้นหลัง, Esc, ยกเลิก): ถ้าแก้ไขแล้ว ถามก่อน
export async function requestCloseSheet() {
  if (sheetDirty() && !(await askDiscard())) return false;
  closeSheet();
  return true;
}

function hideSheet() {
  sheetOpen = false;
  $('sheet').classList.add('hidden');
  $('sheetBackdrop').classList.add('hidden');
  document.body.classList.remove('sheet-lock');
  const cb = onCloseCb;
  onCloseCb = null;
  cb?.();
}

export function openSheet(html, { title = '', onClose = null, guard = true } = {}) {
  const sheet = $('sheet');
  if (sheetOpen) { const old = onCloseCb; onCloseCb = null; old?.(); }
  else history.pushState({ etSheet: true }, '');
  sheetOpen = true;
  onCloseCb = onClose;
  sheetBase = null;
  sheetGuard = guard;
  sheet.innerHTML =
    '<div class="sheet-handle" aria-hidden="true"></div>' +
    '<div class="sheet-head"><h2 id="sheetTitle">' + esc(title) + '</h2>' +
    '<button type="button" class="sheet-close" data-sheet-close aria-label="ปิด">' + icon('close') + '</button></div>' +
    '<div class="sheet-body">' + html + '</div>';
  sheet.classList.remove('hidden');
  $('sheetBackdrop').classList.remove('hidden');
  document.body.classList.add('sheet-lock');
  sheet.querySelector('[data-sheet-close]').onclick = requestCloseSheet;
  addThaiDateHints(sheet);
  return sheet;
}

// ช่องวันที่แสดงตามภาษาเครื่อง (บางเครื่องเป็น 12/08/2026) → เขียนวันที่แบบไทยกำกับไว้ใต้ช่อง
export function addThaiDateHints(root, selector = 'input[type=date]', fmt = thaiDate) {
  root.querySelectorAll(selector).forEach(input => {
    const hint = document.createElement('small');
    hint.className = 'date-hint';
    hint.setAttribute('aria-hidden', 'true');
    const update = () => { hint.textContent = input.value ? fmt(input.value) : ''; };
    input.after(hint);
    input.addEventListener('input', update);
    input.addEventListener('change', update);
    update();
  });
}

export function closeSheet() {
  if (!sheetOpen) return;
  hideSheet();
  if (history.state?.etSheet) { ignorePop = true; history.back(); }
}

window.addEventListener('popstate', async () => {
  if (ignorePop) { ignorePop = false; return; }
  if (!sheetOpen) return;
  if (!sheetDirty()) { hideSheet(); return; }
  // ปุ่ม back ของมือถือ ตอนฟอร์มแก้ไขค้างอยู่ → ใส่ประวัติกลับคืน แล้วถามก่อน
  history.pushState({ etSheet: true }, '');
  if (await askDiscard()) closeSheet();
});
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !discardOpen) requestCloseSheet(); });
document.addEventListener('click', e => { if (e.target.id === 'sheetBackdrop') requestCloseSheet(); });
// ปุ่ม "ยกเลิก" ในฟอร์ม (data-cancel) → ถามก่อนถ้าแก้ไขแล้ว
document.addEventListener('click', e => {
  const b = e.target.closest('#sheet [data-cancel]');
  if (!b || !sheetDirty()) return;
  e.preventDefault(); e.stopImmediatePropagation();
  requestCloseSheet();
}, true);
document.addEventListener('pointerdown', takeBase, true);
document.addEventListener('keydown', takeBase, true);

// ---------- confirm dialog ----------
// requireText: ให้ผู้ใช้พิมพ์ข้อความนี้ให้ตรงก่อนกดยืนยัน (ใช้ตอนลบ project)
export function confirmDialog({ title = 'ยืนยัน', message = '', okText = 'ยืนยัน', danger = false, requireText = '' } = {}) {
  return new Promise(resolve => {
    let done = false;
    const finish = v => { if (!done) { done = true; resolve(v); } };
    const typeBox = requireText
      ? '<label class="sheet-field"><span>พิมพ์ <b>' + esc(requireText) + '</b> เพื่อยืนยัน</span>' +
        '<input id="confirmTypeInput" autocomplete="off"></label>'
      : '';
    const sheet = openSheet(
      '<p class="sheet-message">' + esc(message).replace(/\n/g, '<br>') + '</p>' + typeBox +
      '<div class="sheet-actions">' +
      '<button type="button" class="secondary" data-cancel>ยกเลิก</button>' +
      '<button type="button" class="' + (danger ? 'danger' : '') + '" data-ok' + (requireText ? ' disabled' : '') + '>' + esc(okText) + '</button>' +
      '</div>',
      { title, onClose: () => finish(false), guard: false }
    );
    const ok = sheet.querySelector('[data-ok]');
    const input = sheet.querySelector('#confirmTypeInput');
    if (input) {
      input.oninput = () => { ok.disabled = input.value.trim() !== requireText; };
      input.focus();
    }
    sheet.querySelector('[data-cancel]').onclick = () => closeSheet();
    ok.onclick = () => { finish(true); closeSheet(); };
  });
}

// ---------- form sheet ----------
// fields: [{ name, label, type: 'text'|'number'|'date'|'select'|'textarea', value, options:[{value,label}], required, placeholder }]
// validate(values) คืนข้อความ error หรือ '' ถ้าผ่าน
// onSubmit(values) คืน error message (string) ถ้าบันทึกไม่สำเร็จ หรือไม่คืนอะไรถ้าสำเร็จ
export function formSheet({ title, fields, submitText = 'บันทึก', validate, onSubmit }) {
  const html =
    '<form class="sheet-form" novalidate>' + fields.map(fieldHtml).join('') +
    '<div class="sheet-error error" role="alert"></div>' +
    '<div class="sheet-actions">' +
    '<button type="button" class="secondary" data-cancel>ยกเลิก</button>' +
    '<button type="submit">' + esc(submitText) + '</button></div></form>';
  const sheet = openSheet(html, { title });
  const form = sheet.querySelector('form');
  const errBox = sheet.querySelector('.sheet-error');
  sheet.querySelector('[data-cancel]').onclick = () => closeSheet();
  form.querySelector('input,select,textarea')?.focus();
  form.onsubmit = async e => {
    e.preventDefault();
    const values = Object.fromEntries(fields.map(f => [f.name, form.elements[f.name].value.trim()]));
    const msg = validate?.(values) || '';
    errBox.textContent = msg;
    if (msg) return;
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    btn.textContent = 'กำลังบันทึก...';
    try {
      const fail = await onSubmit(values);
      if (fail) { errBox.textContent = fail; return; }
      closeSheet();
    } catch (err) {
      errBox.textContent = errText(err);
    } finally {
      btn.disabled = false;
      btn.textContent = submitText;
    }
  };
}

function fieldHtml(f) {
  const id = 'f_' + f.name;
  const common = 'id="' + id + '" name="' + f.name + '"' + (f.required ? ' required' : '') +
    (f.placeholder ? ' placeholder="' + esc(f.placeholder) + '"' : '');
  let input;
  if (f.type === 'select') {
    input = '<select ' + common + '>' + f.options.map(o =>
      '<option value="' + esc(o.value) + '"' + (String(o.value) === String(f.value) ? ' selected' : '') + '>' + esc(o.label) + '</option>'
    ).join('') + '</select>';
  } else if (f.type === 'textarea') {
    input = '<textarea ' + common + ' rows="3">' + esc(f.value ?? '') + '</textarea>';
  } else if (f.type === 'number') {
    input = '<input ' + common + ' type="text" inputmode="decimal" value="' + esc(f.value ?? '') + '">';
  } else {
    input = '<input ' + common + ' type="' + (f.type || 'text') + '" value="' + esc(f.value ?? '') + '">';
  }
  return '<label class="sheet-field" for="' + id + '"><span>' + esc(f.label) + '</span>' + input + '</label>';
}

// ---------- โครงร่างระหว่างโหลด (กันหน้ากระโดดเมื่อข้อมูลมาถึง) ----------
export function skeletonRows(n = 4) {
  const row = '<div class="tx-row sk-row" aria-hidden="true"><span class="sk sk-dot"></span>' +
    '<span class="tx-main"><span class="sk sk-line"></span><span class="sk sk-line is-short"></span></span><span class="sk sk-amt"></span></div>';
  return '<section class="tx-group" aria-busy="true"><span class="sr-only">กำลังโหลด…</span>' + row.repeat(n) + '</section>';
}

// ---------- หน้าว่าง: บอกว่าเกิดอะไรขึ้น + ปุ่มทำขั้นต่อไป ----------
// action 'add' = ปุ่ม + ของหน้านั้น (จัดการใน app.js) ส่วน action อื่นให้หน้านั้นผูกเอง
export function emptyState(text, action = '', label = '') {
  const btn = action ? `<button type="button" class="secondary small" data-empty-action="${esc(action)}">${esc(label)}</button>` : '';
  return `<div class="empty"><p>${esc(text)}</p>${btn}</div>`;
}
