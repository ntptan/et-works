// ฟอร์มเพิ่ม/แก้รายการเงิน (bottom sheet) — ตาม UPGRADE_SPEC 4.4
// เป้าหมาย: กด + → ใส่ยอด → แตะหมวด → บันทึก (≤ 3 แตะ)
import { sb } from '../supabase.js';
import { store, remember, recall } from '../store.js';
import { esc, toISODate, toast, openSheet, closeSheet, confirmDialog, errText } from '../ui.js';
import { reloadMoney } from './money.js';
import { renderHome } from './home.js';

const BASE_CATS = {
  expense: ['วัสดุ/อุปกรณ์', 'ค่าแรง', 'เดินทาง', 'อาหาร', 'จ้างช่วง', 'เครื่องมือ'],
  income: ['มัดจำ', 'รับเงินงวด', 'รับเงินปิดงาน'],
};
const OTHER = 'อื่น ๆ';

// หมวด/รายละเอียดที่เคยใช้จริงใน DB (โหลดครั้งเดียวต่อการเปิดแอป)
let history = null;
async function loadHistory() {
  if (history) return history;
  const { data, error } = await sb.from('transactions').select('type,category,description')
    .order('created_at', { ascending: false }).limit(1000);
  history = { income: new Set(), expense: new Set(), desc: new Set() };
  if (error) return history; // ไม่มีประวัติก็ยังใช้ฟอร์มได้
  (data || []).forEach(t => {
    if (t.category) history[t.type === 'income' ? 'income' : 'expense'].add(t.category.trim());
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
    type: tx?.type || recall('tx_type') || 'expense',
    category: tx ? (tx.category || '') : null,
  };
  if (!tx) state.category = recall('tx_cat_' + state.type) || '';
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
  });
  form.querySelector('[data-chips]').onclick = e => {
    const chip = e.target.closest('[data-cat]');
    if (!chip) return;
    state.category = state.category === chip.dataset.cat ? '' : chip.dataset.cat;
    renderChips();
    if (state.category === OTHER) f.customCat.focus();
  };

  async function save(keepOpen) {
    errBox.textContent = '';
    const amount = Number(String(f.amount.value).replace(/,/g, ''));
    if (!Number.isFinite(amount) || amount <= 0) { errBox.textContent = 'กรุณากรอกจำนวนเงินมากกว่า 0'; f.amount.focus(); return; }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.date.value)) { errBox.textContent = 'กรุณาเลือกวันที่'; return; }
    const category = state.category === OTHER ? f.customCat.value.trim() : state.category;
    const payload = {
      project_id: f.project.value, type: state.type, amount, category,
      description: f.description.value.trim(), note: f.note.value.trim(),
      created_at: createdAtFor(f.date.value, tx),
    };
    const buttons = form.querySelectorAll('button');
    buttons.forEach(b => { b.disabled = true; });
    const { error } = tx
      ? await sb.from('transactions').update(payload).eq('id', tx.id)
      : await sb.from('transactions').insert({ ...payload, user_id: store.user.id, recorded_by: store.user.email });
    buttons.forEach(b => { b.disabled = false; });
    if (error) { errBox.textContent = 'บันทึกไม่สำเร็จ: ' + errText(error); return; }

    // จำค่าล่าสุดต่อ user
    remember('tx_project', payload.project_id);
    remember('tx_type', state.type);
    if (category) { remember('tx_cat_' + state.type, state.category === OTHER ? category : state.category); history?.[state.type].add(category); }
    if (payload.description) history?.desc.add(payload.description);

    toast(tx ? 'บันทึกการแก้ไขแล้ว' : 'บันทึกรายการแล้ว', 'success');
    afterChange();
    if (keepOpen) {
      // คง project / ประเภท / หมวด / วันที่ ล้างแค่ยอดและรายละเอียด
      f.amount.value = ''; f.description.value = ''; f.note.value = '';
      f.amount.focus();
    } else closeSheet();
  }

  form.onsubmit = e => { e.preventDefault(); save(false); };
  form.querySelector('[data-save-more]')?.addEventListener('click', () => save(true));
  form.querySelector('[data-delete]')?.addEventListener('click', () => deleteTx(tx));

  renderType();
  f.amount.focus();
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
  toast('ลบรายการแล้ว', 'success');
  afterChange();
}

function afterChange() {
  if (store.currentPage === 'money') reloadMoney();
  if (store.currentPage === 'home') renderHome();
}
