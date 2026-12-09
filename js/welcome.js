// ต้อนรับหลังเข้าระบบ: ตั้งชื่อเล่น (ถ้ายังไม่มี) + ชวนเปิดแจ้งเตือนบนเครื่องนี้ (ถ้ายังไม่เปิด)
// กด "ไว้ทีหลัง" หรือปิด → ไม่ถามอีก 3 วัน · เปิดแจ้งเตือนต้องมาจากการกดปุ่มของผู้ใช้เท่านั้น
import { $, esc, toast, openSheet, closeSheet, errText } from './ui.js';
import { store, remember, recall } from './store.js';
import { icon } from './icons.js';
import { pushState, enablePush } from './push.js';
import { hasMyName, namesReady, saveMyName, NAME_MAX } from './people.js';

const SNOOZE_DAYS = 3;
let shownThisSession = false;

const snoozed = () => Number(recall('welcome_snooze') || 0) > Date.now();
const snooze = () => remember('welcome_snooze', String(Date.now() + SNOOZE_DAYS * 864e5));

export async function maybeWelcome() {
  if (!store.user || shownThisSession || snoozed()) return;
  const needName = namesReady() && !hasMyName();
  const push = await pushState().catch(() => 'unsupported');
  const showPush = push === 'off' || push === 'ios-install';
  if (!needName && !showPush) return;
  if (!$('sheet').classList.contains('hidden')) return; // กำลังทำอย่างอื่นอยู่ ไว้รอบหน้า
  shownThisSession = true;
  openWelcome({ needName, push: showPush ? push : null });
}

function pushHtml(push) {
  if (push === 'off') {
    return `<label class="switch-row welcome-push">
      <span><b>${icon('bell')} เปิดแจ้งเตือนบนเครื่องนี้</b>
      <small>รู้ทันทีเมื่อมีคนใส่ชื่อคุณในงาน และสรุปงานทุกเช้า 07:30</small></span>
      <input type="checkbox" role="switch" name="push" checked></label>`;
  }
  // iPhone ที่ยังเปิดใน Safari: ต้องติดตั้งแอปก่อนจึงรับแจ้งเตือนได้
  return `<div class="welcome-ios">
    <b>อยากได้แจ้งเตือนบน iPhone?</b>
    <ol>
      <li>กดปุ่มแชร์ <span aria-hidden="true">⬆︎</span> ด้านล่างของ Safari</li>
      <li>เลือก "เพิ่มไปยังหน้าจอโฮม"</li>
      <li>เปิด ET Works จากไอคอนบนหน้าจอโฮม แล้วจะมีปุ่มเปิดแจ้งเตือนให้</li>
    </ol></div>`;
}

function openWelcome({ needName, push }) {
  const title = needName ? 'ยินดีต้อนรับสู่ ET Works' : 'เปิดแจ้งเตือน';
  const canSubmit = needName || push === 'off';
  let done = false;
  const sheet = openSheet(`<form class="tx-form welcome" novalidate>
    ${needName ? `<label class="sheet-field"><span>ชื่อเล่นที่ให้ทีมเห็น</span>
      <input name="name" autocomplete="nickname" maxlength="${NAME_MAX}" placeholder="เช่น ชานนท์" enterkeyhint="done">
      <small class="field-hint">แสดงในตารางงาน รายชื่อคนไป และแจ้งเตือน แทนอีเมล · เปลี่ยนได้ที่ ตั้งค่า</small></label>` : ''}
    ${push ? pushHtml(push) : ''}
    <div class="sheet-error error" role="alert"></div>
    <div class="sheet-actions">
      <button type="button" class="secondary" data-later>${canSubmit ? 'ไว้ทีหลัง' : 'เข้าใจแล้ว'}</button>
      ${canSubmit ? '<button type="submit">เริ่มใช้งาน</button>' : ''}
    </div>
  </form>`, { title, onClose: () => { if (!done) snooze(); } });

  const form = sheet.querySelector('form');
  const f = form.elements;
  const errBox = form.querySelector('.sheet-error');
  form.querySelector('[data-later]').onclick = () => closeSheet();

  form.onsubmit = async e => {
    e.preventDefault();
    errBox.textContent = '';
    const name = needName ? f.name.value.replace(/\s+/g, ' ').trim() : '';
    if (needName && !name) { errBox.textContent = 'กรอกชื่อเล่นก่อน หรือกด "ไว้ทีหลัง"'; f.name.focus(); return; }
    // ขอสิทธิ์แจ้งเตือนทันทีในจังหวะที่กดปุ่ม (Safari ไม่ยอมถ้ารอ await อย่างอื่นก่อน)
    const pushTask = f.push?.checked ? enablePush().then(() => null, err => err) : null;
    const submit = form.querySelector('[type=submit]');
    submit.disabled = true;
    try {
      if (needName) {
        try { await saveMyName(name); }
        catch (err) { errBox.textContent = 'บันทึกชื่อไม่สำเร็จ: ' + errText(err); await pushTask; return; }
      }
      const pushErr = pushTask ? await pushTask : null;
      done = true;
      closeSheet();
      if (pushErr) toast(/^(คุณ|ยัง)/.test(pushErr.message || '') ? pushErr.message : 'เปิดแจ้งเตือนไม่สำเร็จ: ' + errText(pushErr), 'error');
      else toast(pushTask ? 'พร้อมใช้งาน — เปิดแจ้งเตือนแล้ว' : 'บันทึกชื่อแล้ว', 'success');
    } finally {
      submit.disabled = false;
    }
  };
  if (needName) setTimeout(() => f.name?.focus(), 300);
}

// ตั้งค่า → ปุ่ม "ตั้งชื่อเล่น"
export function openNameEditor(current = '') {
  const sheet = openSheet(`<form class="tx-form" novalidate>
    <label class="sheet-field"><span>ชื่อเล่นที่ให้ทีมเห็น</span>
      <input name="name" autocomplete="nickname" maxlength="${NAME_MAX}" placeholder="เช่น ชานนท์" value="${esc(current)}" enterkeyhint="done">
      <small class="field-hint">เว้นว่างไว้ = ใช้ชื่อจากอีเมล</small></label>
    <div class="sheet-error error" role="alert"></div>
    <div class="sheet-actions"><button type="button" class="secondary" data-cancel>ยกเลิก</button><button type="submit">บันทึก</button></div>
  </form>`, { title: 'ตั้งชื่อเล่น' });
  const form = sheet.querySelector('form');
  form.querySelector('[data-cancel]').onclick = () => closeSheet();
  form.onsubmit = async e => {
    e.preventDefault();
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    try {
      await saveMyName(form.elements.name.value);
      closeSheet();
      toast('บันทึกชื่อแล้ว', 'success');
    } catch (err) {
      form.querySelector('.sheet-error').textContent = /profiles/.test(err?.message || '') && /exist|schema cache/i.test(err?.message || '')
        ? 'ยังไม่ได้เปิดระบบชื่อเล่นใน Supabase (รัน migration 20261222100000 ก่อน)'
        : 'บันทึกชื่อไม่สำเร็จ: ' + errText(err);
    } finally { btn.disabled = false; }
  };
  setTimeout(() => form.elements.name.focus(), 300);
}
