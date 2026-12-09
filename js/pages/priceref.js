// บันทึก "ราคาจากซัพ" (ตาราง price_refs): ราคาทุน ร้าน ลิงก์ ไฟล์ใบเสนอราคาจากซัพ — ยังไม่ต้องออกใบเสนอราคา
// เปิดจากปุ่ม + → ราคา, หน้า ขาย → ราคา, และประวัติราคาของแต่ละรายการ · เฉพาะ Admin
import { sb } from '../supabase.js';
import { icon } from '../icons.js';
import { esc, toast, errText, openSheet, closeSheet, confirmDialog } from '../ui.js';
import { todayISO } from '../progress.js';
import { REF_ACCEPT, uploadRef, removeRef, openRef, safeUrl, isPdfRef } from '../quoteref.js';
import { loadPriceBook } from '../pricebook.js';

const toNumber = v => { const n = Number(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : NaN; };
const missing = error => /price_refs/.test(error?.message || '') && /exist|schema cache/i.test(error?.message || '');
const failText = (error, prefix) => missing(error) ? 'ยังไม่ได้เปิดระบบราคาจากซัพใน Supabase (รัน migration 20261226100000 ก่อน)' : prefix + errText(error);
const changed = () => window.dispatchEvent(new CustomEvent('et:data-changed'));

// row = แถวเดิมจาก price_refs (แก้ไข) หรือ null (ใหม่) · item/unit = ค่าเริ่มต้นตอนเปิดจากประวัติของรายการ
export function openPriceRefForm(row = null, { item = '', unit = '' } = {}) {
  const r = { ...(row || {}) }; // สำเนา (ค่าเดิมไม่เปลี่ยนตามการบันทึก)
  let file = null; // ไฟล์ใหม่ที่เลือก (อัปโหลดตอนกดบันทึก)
  let keepOld = !!r.file_path;
  const sheet = openSheet(`<form class="sheet-form" novalidate>
    <label class="sheet-field" for="pr_item"><span>รายการ</span>
      <input id="pr_item" list="prItems" maxlength="300" placeholder="เช่น แผงโซลาร์ 550W Mono" autocomplete="off" value="${esc(r.item || item)}"></label>
    <datalist id="prItems"></datalist>
    <div class="pr-row">
      <label class="sheet-field" for="pr_cost"><span>${icon('lock')} ทุน/หน่วย (บาท)</span>
        <input id="pr_cost" type="text" inputmode="decimal" placeholder="0.00" value="${esc(r.cost ?? '')}"></label>
      <label class="sheet-field" for="pr_unit"><span>หน่วย</span>
        <input id="pr_unit" maxlength="20" placeholder="ชิ้น" value="${esc(r.unit || unit)}"></label>
    </div>
    <label class="sheet-field" for="pr_shop"><span>ร้าน / ซัพพลายเออร์</span>
      <input id="pr_shop" maxlength="100" placeholder="เช่น ร้าน ABC ไฟฟ้า" value="${esc(r.shop || '')}"></label>
    <label class="sheet-field" for="pr_url"><span>ลิงก์สินค้า / ใบราคา</span>
      <input id="pr_url" type="url" inputmode="url" maxlength="500" placeholder="วางลิงก์ (ไม่ใส่ก็ได้)" value="${esc(r.url || '')}"></label>
    <div class="sheet-field"><span>ใบเสนอราคาจากซัพ (รูป / PDF)</span><div class="q-ref-body" data-filebox></div>
      <input type="file" class="hidden" accept="${REF_ACCEPT}" data-file tabindex="-1" aria-hidden="true"></div>
    <label class="sheet-field" for="pr_date"><span>วันที่ได้ราคา</span>
      <input id="pr_date" type="date" value="${esc(r.quoted_on || todayISO())}"></label>
    <label class="sheet-field" for="pr_note"><span>หมายเหตุ</span>
      <input id="pr_note" maxlength="300" placeholder="เช่น ราคานี้ถึงสิ้นเดือน, ขั้นต่ำ 10 ชิ้น" value="${esc(r.note || '')}"></label>
    <p class="pb-note">${icon('lock')} ใช้ภายในเท่านั้น ลูกค้าไม่เห็น · จะขึ้นในหน้า ขาย → ราคา และตอนพิมพ์รายการในใบเสนอราคา</p>
    ${row ? '<button type="button" class="ghost-danger block" data-delete>ลบราคานี้</button>' : ''}
    <div class="sheet-error error" role="alert"></div>
    <div class="sheet-actions"><button type="button" class="secondary" data-cancel>ยกเลิก</button><button type="submit">บันทึก</button></div>
  </form>`, { title: row ? 'แก้ไขราคาจากซัพ' : 'บันทึกราคาจากซัพ' });
  const form = sheet.querySelector('form');
  const err = sheet.querySelector('.sheet-error');
  const box = sheet.querySelector('[data-filebox]');
  const input = sheet.querySelector('[data-file]');
  sheet.querySelector('[data-cancel]').onclick = closeSheet;
  form.addEventListener('input', () => { err.textContent = ''; });
  if (!row && !item) form.querySelector('#pr_item').focus();

  // ชื่อรายการที่เคยใช้ (เลือกให้ตรงกัน จะได้รวมเป็นรายการเดียวในสมุดราคา)
  loadPriceBook().then(({ list }) => {
    const dl = sheet.querySelector('#prItems');
    if (dl) dl.innerHTML = list.slice(0, 300).map(x => `<option value="${esc(x.desc)}">`).join('');
  });

  function drawFile() {
    const name = file ? file.name : keepOld ? (r.file_name || 'ไฟล์อ้างอิง') : '';
    const pdf = file ? file.type === 'application/pdf' : isPdfRef(r.file_path);
    box.innerHTML = name
      ? `<div class="q-ref-file">
          <button type="button" class="q-ref-chip" data-open-file>${pdf ? '<span class="receipt-pdf" aria-hidden="true">PDF</span>' : icon('clip')}<span>${esc(name)}</span></button>
          <button type="button" class="icon-only ghost-danger" data-remove-file aria-label="เอาไฟล์ออก">${icon('trash')}</button>
        </div>`
      : `<button type="button" class="secondary block q-ref-attach" data-pick>${icon('clip')} แนบไฟล์ (ถ่ายรูป / เลือกไฟล์)</button>`;
  }
  drawFile();
  box.onclick = e => {
    if (e.target.closest('[data-pick]')) input.click();
    if (e.target.closest('[data-remove-file]')) { file = null; keepOld = false; drawFile(); }
    if (e.target.closest('[data-open-file]')) {
      if (file) window.open(URL.createObjectURL(file), '_blank');
      else if (keepOld) openRef(r.file_path).catch(x => toast('เปิดไฟล์ไม่ได้: ' + x.message, 'error'));
    }
  };
  input.onchange = () => { const f = input.files?.[0]; input.value = ''; if (f) { file = f; drawFile(); } };

  sheet.querySelector('[data-delete]')?.addEventListener('click', async () => {
    const ok = await confirmDialog({ title: 'ลบราคาจากซัพ', message: `ลบราคาของ "${r.item}" ใช่หรือไม่?`, okText: 'ลบ', danger: true });
    if (!ok) return;
    const { error } = await sb.from('price_refs').delete().eq('id', r.id);
    if (error) return toast(failText(error, 'ลบไม่สำเร็จ: '), 'error');
    removeRef(r.file_path);
    closeSheet(); toast('ลบราคาแล้ว', 'success'); changed();
  });

  form.onsubmit = async e => {
    e.preventDefault();
    const v = id => form.querySelector(id).value.trim();
    const costText = v('#pr_cost');
    const cost = costText === '' ? null : toNumber(costText);
    const urlText = v('#pr_url');
    const payload = {
      item: v('#pr_item'), unit: v('#pr_unit') || null, cost,
      shop: v('#pr_shop') || null, url: urlText || null,
      quoted_on: v('#pr_date') || todayISO(), note: v('#pr_note') || null,
    };
    err.textContent = !payload.item ? 'กรุณาใส่ชื่อรายการ'
      : cost !== null && (!Number.isFinite(cost) || cost < 0) ? 'ราคาทุนต้องเป็นตัวเลขและไม่ติดลบ'
      : urlText && !safeUrl(urlText) ? 'ลิงก์ไม่ถูกต้อง'
      : cost === null && !payload.shop && !urlText && !file && !keepOld ? 'ใส่ราคาทุน ร้าน ลิงก์ หรือแนบไฟล์อย่างน้อย 1 อย่าง'
      : '';
    if (err.textContent) return;
    const btn = form.querySelector('[type=submit]');
    btn.disabled = true;
    let newPath = null;
    try {
      if (file) { btn.textContent = 'กำลังอัปโหลด…'; newPath = await uploadRef(file); }
    } catch (x) {
      btn.disabled = false; btn.textContent = 'บันทึก';
      err.textContent = 'แนบไฟล์ไม่สำเร็จ: ' + x.message; return;
    }
    if (newPath) Object.assign(payload, { file_path: newPath, file_name: String(file.name || '').slice(0, 120) });
    else if (!keepOld) Object.assign(payload, { file_path: null, file_name: null });
    const { error } = row
      ? await sb.from('price_refs').update(payload).eq('id', r.id)
      : await sb.from('price_refs').insert(payload);
    btn.disabled = false; btn.textContent = 'บันทึก';
    if (error) {
      if (newPath) removeRef(newPath);
      err.textContent = failText(error, 'บันทึกไม่สำเร็จ: ');
      return;
    }
    // ไฟล์เดิมถูกแทน/เอาออก → ลบทิ้ง (ไฟล์ของราคาซัพใช้ที่เดียว)
    if (row && r.file_path && (newPath || !keepOld)) removeRef(r.file_path);
    closeSheet();
    toast(row ? 'บันทึกการแก้ไขแล้ว' : 'บันทึกราคาแล้ว', 'success');
    changed();
  };
}
