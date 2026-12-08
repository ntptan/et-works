// ฟอร์มเพิ่ม/แก้รายการเงิน (bottom sheet) — ตาม UPGRADE_SPEC 4.4
// เป้าหมาย: กด + → ใส่ยอด → แตะหมวด → บันทึก (≤ 3 แตะ)
import { sb } from '../supabase.js';
import { icon } from '../icons.js';
import { store, remember, recall } from '../store.js';
import { esc, money, toISODate, toast, openSheet, closeSheet, confirmDialog, errText } from '../ui.js';
import { reloadMoney } from './money.js';
import { renderHome } from './home.js';
import { VAT_RATE, WHT_RATES, round2, vatFromGross, whtFromBase, isMissingTaxColumn, TAX_SETUP_MSG } from '../tax.js';
import { TX_TYPES, isInflow } from '../txtype.js';
import { RECEIPT_ACCEPT, isPdfPath, prepareReceipt, uploadReceipt, moveReceipt, removeReceipt, receiptUrl, receiptErrText } from '../receipt.js';

const BASE_CATS = {
  expense: ['วัสดุ/อุปกรณ์', 'ค่าแรง', 'เดินทาง', 'อาหาร', 'จ้างช่วง', 'เครื่องมือ'],
  income: ['มัดจำ', 'รับเงินงวด', 'รับเงินปิดงาน'],
  investment: ['เงินทุนเจ้าของ', 'หุ้นส่วนลงทุน', 'เงินกู้'],
};
const OTHER = 'อื่น ๆ';

// หมวด/รายละเอียดที่เคยใช้จริงใน DB (โหลดครั้งเดียวต่อการเปิดแอป)
let history = null;
async function loadHistory() {
  if (history) return history;
  const { data, error } = await sb.from('transactions').select('type,category,description')
    .order('created_at', { ascending: false }).limit(1000);
  history = { income: new Set(), expense: new Set(), investment: new Set(), desc: new Set() };
  if (error) return history; // ไม่มีประวัติก็ยังใช้ฟอร์มได้
  (data || []).forEach(t => {
    if (t.category) (history[t.type] || history.expense).add(t.category.trim());
    if (t.description) history.desc.add(t.description.trim());
  });
  return history;
}
export function forgetHistory() { history = null; }

function adminProjects() {
  return store.projects.filter(p => store.projectRoles.get(p.id) === 'admin');
}

function categoriesFor(type, extra) {
  const list = [...BASE_CATS[type]];
  history?.[type].forEach(c => { if (!list.includes(c) && c !== OTHER) list.push(c); });
  if (extra && !list.includes(extra) && extra !== OTHER) list.push(extra);
  return list;
}

function formHtml(tx, projects, defaults) {
  const projectOptions = projects.map(p =>
    `<option value="${esc(p.id)}"${p.id === defaults.project ? ' selected' : ''}>${esc(p.name)}</option>`).join('');
  const descOptions = [...(history?.desc || [])].slice(0, 200).map(d => `<option value="${esc(d)}">`).join('');
  return `
  <form class="tx-form" novalidate${tx ? ' data-edit' : ''}>
    <div class="type-toggle" role="radiogroup" aria-label="ประเภท">
      <button type="button" role="radio" data-type="income" class="type-income">รายรับ</button>
      <button type="button" role="radio" data-type="expense" class="type-expense">รายจ่าย</button>
      <button type="button" role="radio" data-type="investment" class="type-investment">เงินลงทุน</button>
    </div>
    <label class="amount-field"><span class="sr-only">จำนวนเงิน</span><span class="amount-prefix" aria-hidden="true">฿</span>
      <input name="amount" inputmode="decimal" autocomplete="off" placeholder="0.00" value="${tx ? esc(tx.amount) : ''}"></label>
    <div class="sheet-field"><span>หมวดหมู่</span><div class="chips" data-chips></div>
      <input name="customCat" class="hidden" placeholder="พิมพ์หมวดหมู่" aria-label="หมวดหมู่อื่น"></div>
    <label class="sheet-field"><span>Project</span><select name="project">${projectOptions}</select></label>
    <label class="sheet-field"><span>รายละเอียด</span><input name="description" list="descList" placeholder="เช่น ซื้อสายไฟ" value="${esc(tx?.description || '')}"></label>
    <datalist id="descList">${descOptions}</datalist>
    <label class="sheet-field"><span>วันที่</span><input name="date" type="date" value="${esc(defaults.date)}"></label>
    <label class="sheet-field"><span>หมายเหตุ</span><input name="note" placeholder="ไม่บังคับ" value="${esc(tx?.note || '')}"></label>
    <details class="tax-box"${tx?.vat || tx?.wht ? ' open' : ''}>
      <summary><span>ภาษี (VAT / หัก ณ ที่จ่าย)</span><small data-tax-brief></small></summary>
      <label class="switch-row"><span><b>ยอดนี้รวม VAT ${VAT_RATE}%</b><small>คิด VAT จากยอดเงินให้อัตโนมัติ</small></span><input type="checkbox" role="switch" name="hasVat"></label>
      <label class="sheet-field" data-vat-field><span>VAT (บาท)</span><input name="vat" inputmode="decimal" autocomplete="off"></label>
      <div class="sheet-field"><span>หัก ณ ที่จ่าย</span><div class="chips" data-wht-chips></div></div>
      <label class="sheet-field" data-wht-field><span>ภาษีหัก ณ ที่จ่าย (บาท)</span><input name="wht" inputmode="decimal" autocomplete="off"></label>
      <p class="tax-summary" data-tax-summary aria-live="polite"></p>
    </details>
    <div class="sheet-field"><span>ใบเสร็จ</span><div class="receipt-box" data-receipt></div>
      <input type="file" class="hidden" accept="${RECEIPT_ACCEPT}" data-receipt-file tabindex="-1" aria-hidden="true"></div>
    ${tx ? '<button type="button" class="ghost-danger block" data-delete>ลบรายการนี้</button>' : ''}
    <div class="sheet-error error" role="alert"></div>
    <div class="sheet-actions">
      ${tx ? '' : '<button type="button" class="secondary" data-save-more>บันทึกและเพิ่มต่อ</button>'}
      <button type="submit">บันทึก</button>
    </div>
  </form>`;
}

// เปิดฟอร์ม: tx = รายการเดิม (แก้ไข) หรือ null (เพิ่มใหม่)
export async function openTxForm(tx = null, { projectId } = {}) {
  const projects = adminProjects();
  if (!projects.length) return toast('สร้าง Project ก่อน แล้วค่อยบันทึกรายการ', 'error');
  await loadHistory();

  const lastProject = recall('tx_project');
  const pick = id => projects.find(p => p.id === id)?.id;
  const state = {
    type: TX_TYPES.includes(tx?.type) ? tx.type : (TX_TYPES.includes(recall('tx_type')) ? recall('tx_type') : 'expense'),
    category: tx ? (tx.category || '') : null,
  };
  if (!tx) state.category = recall('tx_cat_' + state.type) || '';
  // ใบเสร็จ: path = ไฟล์เดิมใน Storage, file = ไฟล์ใหม่ที่เตรียมไว้ (ยังไม่อัปโหลด), removed = กดลบไฟล์เดิม
  const receipt = { path: tx?.receipt_path || null, file: null, preview: null, removed: false };
  const defaults = {
    project: tx?.project_id || pick(projectId) || pick(lastProject) || pick(store.currentProject?.id) || projects[0].id,
    date: tx ? toISODate(new Date(tx.created_at)) : toISODate(new Date()),
  };

  const sheet = openSheet(formHtml(tx, projects, defaults), { title: tx ? 'แก้ไขรายการ' : 'เพิ่มรายการเงิน' });
  const form = sheet.querySelector('form');
  const f = form.elements;
  const errBox = form.querySelector('.sheet-error');

  function renderType() {
    form.querySelectorAll('[data-type]').forEach(b => b.setAttribute('aria-checked', String(b.dataset.type === state.type)));
    // เงินลงทุนไม่มี VAT / หัก ณ ที่จ่าย
    form.querySelector('.tax-box').classList.toggle('hidden', state.type === 'investment');
    renderChips();
  }
  function renderChips() {
    const cats = categoriesFor(state.type, state.category);
    const isCustom = state.category === OTHER;
    form.querySelector('[data-chips]').innerHTML = [...cats, OTHER].map(c =>
      `<button type="button" class="chip" data-cat="${esc(c)}" aria-pressed="${c === state.category}">${esc(c)}</button>`).join('');
    f.customCat.classList.toggle('hidden', !isCustom);
  }

  form.querySelectorAll('[data-type]').forEach(b => b.onclick = () => {
    state.type = b.dataset.type;
    state.category = recall('tx_cat_' + state.type) || '';
    renderType();
    recalcTax();
  });
  form.querySelector('[data-chips]').onclick = e => {
    const chip = e.target.closest('[data-cat]');
    if (!chip) return;
    state.category = state.category === chip.dataset.cat ? '' : chip.dataset.cat;
    renderChips();
    if (state.category === OTHER) f.customCat.focus();
  };

  // ---------- ใบเสร็จ ----------
  const fileInput = form.querySelector('[data-receipt-file]');
  const receiptBox = form.querySelector('[data-receipt]');
  const hasReceipt = () => !!receipt.file || (!!receipt.path && !receipt.removed);

  function thumbHtml(url, pdf) {
    const inner = pdf ? '<span class="receipt-pdf" aria-hidden="true">PDF</span>' : `<img src="${esc(url)}" alt="">`;
    return `<a class="receipt-thumb" href="${esc(url)}" target="_blank" rel="noopener">${inner}<span>แตะเพื่อดูใบเสร็จ</span></a>`;
  }
  async function renderReceipt() {
    if (!hasReceipt()) {
      receiptBox.innerHTML = `<button type="button" class="secondary block" data-receipt-pick>${icon('clip')} แนบใบเสร็จ (ถ่ายรูป / เลือกไฟล์)</button>`;
      return;
    }
    const actions = '<div class="btn-row"><button type="button" class="secondary" data-receipt-pick>เปลี่ยน</button>' +
      '<button type="button" class="ghost-danger" data-receipt-remove>ลบใบเสร็จ</button></div>';
    if (receipt.file) {
      receiptBox.innerHTML = thumbHtml(receipt.preview, receipt.file.type === 'application/pdf') + actions;
      return;
    }
    receiptBox.innerHTML = '<div class="receipt-thumb is-loading"><span>กำลังโหลดใบเสร็จ…</span></div>' + actions;
    const path = receipt.path;
    try {
      const url = await receiptUrl(path);
      if (receipt.path !== path || receipt.file || receipt.removed) return;
      receiptBox.querySelector('.receipt-thumb').outerHTML = thumbHtml(url, isPdfPath(path));
    } catch (e) {
      const box = receiptBox.querySelector('.receipt-thumb');
      if (box) box.innerHTML = `<span>เปิดใบเสร็จไม่ได้: ${esc(receiptErrText(e))}</span>`;
    }
  }
  function clearNewFile() {
    if (receipt.preview) URL.revokeObjectURL(receipt.preview);
    receipt.file = null; receipt.preview = null;
  }
  receiptBox.onclick = e => {
    if (e.target.closest('[data-receipt-pick]')) fileInput.click();
    if (e.target.closest('[data-receipt-remove]')) {
      if (receipt.file) clearNewFile(); else receipt.removed = true;
      renderReceipt();
    }
  };
  fileInput.onchange = async () => {
    const file = fileInput.files[0];
    fileInput.value = '';
    if (!file) return;
    const pick = receiptBox.querySelector('[data-receipt-pick]');
    if (pick) { pick.disabled = true; pick.textContent = 'กำลังเตรียมรูป…'; }
    try {
      const prepared = await prepareReceipt(file);
      clearNewFile();
      receipt.file = prepared;
      receipt.preview = URL.createObjectURL(prepared.blob);
    } catch (e) { toast(e.message, 'error'); }
    renderReceipt();
  };

  // อัปโหลด/ย้าย/ลบ ตามที่ผู้ใช้เลือก — คืน { value, uploaded, moved } หรือ throw
  async function syncReceipt(projectId) {
    if (receipt.file) return { value: await uploadReceipt(projectId, receipt.file), uploaded: true };
    if (receipt.path && !receipt.removed && !receipt.path.startsWith(projectId + '/')) {
      return { value: await moveReceipt(receipt.path, projectId), moved: true };
    }
    return { value: receipt.removed ? null : receipt.path };
  }

  // ---------- ภาษี ----------
  // vatManual / whtManual = ผู้ใช้พิมพ์ตัวเลขเอง (ไม่คำนวณทับ)
  const tax = initTax(tx);
  f.vat.value = tax.initialVat ? tax.initialVat.toFixed(2) : '';
  f.wht.value = tax.initialWht ? tax.initialWht.toFixed(2) : '';
  const num = v => Number(String(v).replace(/,/g, '')) || 0;
  const amountNow = () => num(f.amount.value);
  function renderWhtChips() {
    const opts = [['0', 'ไม่มี'], ...WHT_RATES.map(r => [String(r), r + '%']), ['custom', 'กำหนดเอง']];
    form.querySelector('[data-wht-chips]').innerHTML = opts.map(([v, label]) =>
      `<button type="button" class="chip" data-wht="${v}" aria-pressed="${String(tax.rate) === v}">${label}</button>`).join('');
  }
  function recalcTax() {
    const amount = amountNow();
    f.hasVat.checked = tax.hasVat;
    form.querySelector('[data-vat-field]').classList.toggle('hidden', !tax.hasVat);
    if (tax.hasVat && !tax.vatManual) f.vat.value = amount ? vatFromGross(amount).toFixed(2) : '';
    const vat = tax.hasVat ? num(f.vat.value) : 0;
    const base = round2(amount - vat);
    form.querySelector('[data-wht-field]').classList.toggle('hidden', tax.rate === 0);
    if (typeof tax.rate === 'number' && tax.rate > 0) f.wht.value = amount ? whtFromBase(base, tax.rate).toFixed(2) : '';
    const wht = tax.rate === 0 ? 0 : num(f.wht.value);
    const parts = [];
    if (vat) parts.push(`ก่อน VAT ${money(base)}`, `VAT ${money(vat)}`);
    if (wht) parts.push(`หัก ณ ที่จ่าย ${money(wht)}`);
    const verb = isInflow(state.type) ? 'รับจริง' : 'จ่ายจริง';
    form.querySelector('[data-tax-summary]').innerHTML = parts.length && amount
      ? esc(parts.join(' · ')) + ` · <b>${verb} ${esc(money(round2(amount - wht)))}</b>` : '';
    form.querySelector('[data-tax-brief]').textContent = [vat ? 'VAT ' + money(vat) : '', wht ? 'หัก ' + money(wht) : ''].filter(Boolean).join(' · ');
  }
  f.hasVat.onchange = () => { tax.hasVat = f.hasVat.checked; tax.vatManual = false; recalcTax(); };
  f.vat.oninput = () => { tax.vatManual = true; recalcTax(); };
  f.wht.oninput = () => { tax.rate = 'custom'; renderWhtChips(); recalcTax(); };
  f.amount.addEventListener('input', recalcTax);
  form.querySelector('[data-wht-chips]').onclick = e => {
    const chip = e.target.closest('[data-wht]');
    if (!chip) return;
    const v = chip.dataset.wht;
    tax.rate = v === 'custom' ? 'custom' : Number(v);
    renderWhtChips(); recalcTax();
    if (v === 'custom') f.wht.focus();
  };
  // คืน { vat, wht } (null = ไม่มี) หรือข้อความ error
  function readTax(amount) {
    if (state.type === 'investment') return { vat: null, wht: null };
    const vat = tax.hasVat ? round2(num(f.vat.value)) : 0;
    const wht = tax.rate === 0 ? 0 : round2(num(f.wht.value));
    if (vat < 0 || vat >= amount) return 'VAT ต้องน้อยกว่ายอดเงิน';
    if (wht < 0 || wht > amount) return 'ภาษีหัก ณ ที่จ่ายต้องไม่เกินยอดเงิน';
    return { vat: vat || null, wht: wht || null };
  }

  async function save(keepOpen) {
    errBox.textContent = '';
    const amount = Number(String(f.amount.value).replace(/,/g, ''));
    if (!Number.isFinite(amount) || amount <= 0) { errBox.textContent = 'กรุณากรอกจำนวนเงินมากกว่า 0'; f.amount.focus(); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date.value)) { errBox.textContent = 'กรุณาเลือกวันที่'; return; }
    const category = state.category === OTHER ? f.customCat.value.trim() : state.category;
    const taxes = readTax(amount);
    if (typeof taxes === 'string') { errBox.textContent = taxes; form.querySelector('.tax-box').open = true; return; }
    const payload = {
      project_id: f.project.value, type: state.type, amount, category,
      description: f.description.value.trim(), note: f.note.value.trim(),
      created_at: createdAtFor(f.date.value, tx),
    };
    const buttons = form.querySelectorAll('button');
    buttons.forEach(b => { b.disabled = true; });
    const done = msg => { buttons.forEach(b => { b.disabled = false; }); if (msg) errBox.textContent = msg; };

    let rc = { value: receipt.path };
    try { rc = await syncReceipt(payload.project_id); }
    catch (e) { return done('แนบใบเสร็จไม่สำเร็จ: ' + receiptErrText(e)); }
    // ส่ง receipt_path เฉพาะเมื่อมีใบเสร็จหรือมีการเปลี่ยน (ฐานข้อมูลที่ยังไม่รัน migration ก็บันทึกได้ตามปกติ)
    if (rc.value || tx?.receipt_path) payload.receipt_path = rc.value;
    // เหมือนกัน: ส่ง vat/wht เฉพาะเมื่อมีค่าหรือรายการเดิมเคยมี
    if (taxes.vat || tx?.vat) payload.vat = taxes.vat;
    if (taxes.wht || tx?.wht) payload.wht = taxes.wht;

    const { error } = tx
      ? await sb.from('transactions').update(payload).eq('id', tx.id)
      : await sb.from('transactions').insert({ ...payload, user_id: store.user.id, recorded_by: store.user.email });
    if (error) {
      if (rc.uploaded) removeReceipt(rc.value);                       // ไม่ให้ไฟล์ค้าง
      if (rc.moved) moveReceipt(rc.value, tx.project_id).catch(() => {});
      return done('บันทึกไม่สำเร็จ: ' + (isMissingTaxColumn(error) ? TAX_SETUP_MSG : errText(error)));
    }
    done();
    // ไฟล์เดิมถูกแทนที่หรือถูกลบ → ลบออกจาก Storage
    if (receipt.path && (rc.uploaded || receipt.removed)) removeReceipt(receipt.path);
    if (tx) tx.receipt_path = rc.value;

    // จำค่าล่าสุดต่อ user
    remember('tx_project', payload.project_id);
    remember('tx_type', state.type);
    if (category) { remember('tx_cat_' + state.type, state.category === OTHER ? category : state.category); history?.[state.type]?.add(category); }
    if (payload.description) history?.desc.add(payload.description);

    toast(tx ? 'บันทึกการแก้ไขแล้ว' : 'บันทึกรายการแล้ว', 'success');
    afterChange();
    if (keepOpen) {
      // คง project / ประเภท / หมวด / วันที่ ล้างแค่ยอดและรายละเอียด
      f.amount.value = ''; f.description.value = ''; f.note.value = '';
      clearNewFile(); receipt.path = null; receipt.removed = false; renderReceipt();
      tax.vatManual = false; if (tax.rate === 'custom') f.wht.value = ''; recalcTax();
      f.amount.focus();
    } else closeSheet();
  }

  form.onsubmit = e => { e.preventDefault(); save(false); };
  form.querySelector('[data-save-more]')?.addEventListener('click', () => save(true));
  form.querySelector('[data-delete]')?.addEventListener('click', () => deleteTx(tx));

  renderType();
  renderWhtChips();
  recalcTax();
  renderReceipt();
  f.amount.focus();
}

// สถานะภาษีเริ่มต้นของฟอร์ม (รายการเดิม → เดาอัตราหัก ณ ที่จ่ายจากตัวเลข)
function initTax(tx) {
  const amount = Number(tx?.amount) || 0, vat = Number(tx?.vat) || 0, wht = Number(tx?.wht) || 0;
  const base = round2(amount - vat);
  const rate = !wht ? 0 : (WHT_RATES.find(r => whtFromBase(base, r) === round2(wht)) ?? 'custom');
  return { hasVat: vat > 0, vatManual: vat > 0 && vat !== vatFromGross(amount), rate, initialVat: vat, initialWht: wht };
}

// วันนี้ = เวลาปัจจุบัน, วันอื่น = 12:00 ของวันนั้น, แก้ไขโดยไม่เปลี่ยนวัน = เวลาเดิม
function createdAtFor(date, tx) {
  if (tx && toISODate(new Date(tx.created_at)) === date) return tx.created_at;
  if (date === toISODate(new Date())) return new Date().toISOString();
  return new Date(date + 'T12:00:00').toISOString();
}

async function deleteTx(tx) {
  const ok = await confirmDialog({
    title: 'ลบรายการ',
    message: `ลบ "${tx.description || tx.category || 'รายการนี้'}" ใช่หรือไม่?\nเมื่อลบแล้วจะกู้คืนไม่ได้`,
    okText: 'ลบรายการ', danger: true,
  });
  if (!ok) return;
  const { error } = await sb.from('transactions').delete().eq('id', tx.id);
  if (error) return toast('ลบรายการไม่สำเร็จ: ' + errText(error), 'error');
  removeReceipt(tx.receipt_path);
  toast('ลบรายการแล้ว', 'success');
  afterChange();
}

function afterChange() {
  if (store.currentPage === 'money') reloadMoney();
  if (store.currentPage === 'home') renderHome();
}
