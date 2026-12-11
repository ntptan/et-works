// ใบเสนอราคา — รายการ (#/quotes) และหน้าแก้ไข (#/quote?id=… | ?id=new&project=…&customer=…)
// ลูกค้าตกลง → accept_quotation(): สร้าง Project + เงินค้างรับตามงวด · พิมพ์/บันทึก PDF ที่ #/doc?quote=…
import { sb } from '../supabase.js';
import { icon } from '../icons.js';
import { store } from '../store.js';
import { $, esc, money, thaiDateShort, toast, confirmDialog, errText, emptyState, skeletonRows, openSheet, closeSheet, addThaiDateHints } from '../ui.js';
import { navigate, setLeaveGuard } from '../router.js';
import { setPageTitle, refreshProjects } from '../app.js';
import { projectOptions, todayISO, openProject } from '../progress.js';
import { loadCustomers, openCustomerForm } from './customers.js';
import { loadChain, chainHtml, handleChainClick } from './docchain.js';
import { matchDoc } from './doclists.js';
import { loadPriceBook, itemKey, refLineHtml, openPriceHistory, isStale, ageText, rangeText, dateShort, stockTagHtml, stockTagText } from '../pricebook.js';
import { REF_ACCEPT, uploadRef, removeRef, openRef, safeUrl, urlHost, isPdfRef } from '../quoteref.js';

export const STATUS_LABEL = { draft: 'ร่าง', sent: 'ส่งแล้ว', accepted: 'ลูกค้าตกลง', rejected: 'ไม่ผ่าน' };
const FILTERS = [['all', 'ทั้งหมด'], ['draft', 'ร่าง'], ['sent', 'ส่งแล้ว'], ['accepted', 'ตกลง'], ['rejected', 'ไม่ผ่าน']];

const toNumber = v => { const n = Number(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : 0; };
const round2 = n => Math.round(n * 100) / 100;
const plusDays = (iso, d) => { const x = new Date(iso + 'T12:00:00'); x.setDate(x.getDate() + d); return x.toISOString().slice(0, 10); };
const adminProjects = () => store.projects.filter(p => store.projectRoles.get(p.id) === 'admin');
const missing = error => /quotations|next_doc_no|accept_quotation/.test(error?.message || '') && /exist|schema cache|function/i.test(error?.message || '');
const failText = (error, prefix) => (missing(error) ? 'ยังไม่ได้เปิดระบบใบเสนอราคาใน Supabase (รัน migration 20261218100000 ก่อน)' : prefix + errText(error));

// ยอดรวมของใบเสนอราคา (ใช้ทั้งหน้าแก้ไขและหน้าพิมพ์)
export function calcQuote(q) {
  const subtotal = round2((q.items || []).reduce((s, it) => s + toNumber(it.qty) * toNumber(it.price), 0));
  const discount = Math.min(round2(toNumber(q.discount)), subtotal);
  const afterDiscount = round2(subtotal - discount);
  const vat = round2(afterDiscount * toNumber(q.vat_rate) / 100);
  return { subtotal, discount, afterDiscount, vat, total: round2(afterDiscount + vat) };
}

// ต้นทุน (ช่อง cost ต่อหน่วยในรายการ) — ใช้ภายในเท่านั้น ไม่แสดงใน PDF
// กำไรโดยประมาณ = ยอดหลังหักส่วนลด (ก่อน VAT) − ต้นทุนรวม
export function calcCost(q) {
  const items = q.items || [];
  const withCost = items.filter(it => String(it.cost ?? '').trim() !== '');
  const cost = round2(withCost.reduce((s, it) => s + toNumber(it.qty) * toNumber(it.cost), 0));
  const { afterDiscount } = calcQuote(q);
  const profit = round2(afterDiscount - cost);
  return { has: withCost.length > 0, missing: items.filter(it => String(it.desc || '').trim() && String(it.cost ?? '').trim() === '').length,
    cost, profit, margin: afterDiscount > 0 ? Math.round(profit / afterDiscount * 1000) / 10 : 0 };
}

// ---------- รายการใบเสนอราคา ----------
let filter = 'all';
let quotes = [];
let listBound = false;

let docQuery = '';   // คำค้นใบเสนอราคา

// ลิงก์เก่า #/quotes?kind=… (ก่อนแยกแท็บ ขาย → เก็บเงิน / ลูกค้า)
const OLD_KIND = { invoice: '#/receivables?mode=invoice', receipt: '#/receivables?mode=receipt', customer: '#/customers' };

export async function renderQuotes() {
  const area = $('quotesArea');
  const old = OLD_KIND[(location.hash.match(/[?&]kind=(\w+)/) || [])[1]];
  if (old) { location.replace(old); return; }
  if (!listBound) {
    listBound = true;
    area.innerHTML = `
      <div class="card list-tools">
        <div class="search-add">
          <label class="sr-only" for="docSearch">ค้นหาใบเสนอราคา</label>
          <input id="docSearch" type="search" placeholder="ค้นหาเลขที่ ลูกค้า" autocomplete="off" enterkeyhint="search">
          <a class="button add-btn" href="#/quote?id=new" aria-label="สร้างใบเสนอราคา">${icon('plus')} สร้าง</a>
        </div>
        <div id="docTools" class="chip-row" role="radiogroup" aria-label="สถานะ">${FILTERS.map(([k, l]) =>
          `<button type="button" class="chip" role="radio" data-qf="${k}" aria-checked="${k === filter}">${l}</button>`).join('')}</div>
      </div>
      <div id="qList"></div>`;
    $('docSearch').oninput = e => { docQuery = e.target.value.trim(); renderList(); };
    $('docTools').onclick = e => {
      const b = e.target.closest('[data-qf]');
      if (!b) return;
      filter = b.dataset.qf;
      $('docTools').querySelectorAll('[data-qf]').forEach(x => x.setAttribute('aria-checked', String(x === b)));
      renderList();
    };
  }
  const host = $('qList');
  if (!quotes.length) host.innerHTML = skeletonRows(3);
  const [{ data, error }, cust] = await Promise.all([
    sb.from('quotations').select('id,doc_no,title,customer_id,project_id,issue_date,valid_until,total,status').order('created_at', { ascending: false }),
    loadCustomers(),
  ]);
  if (error) { host.innerHTML = `<div class="empty"><p>${esc(failText(error, 'โหลดใบเสนอราคาไม่สำเร็จ: '))}</p></div>`; return; }
  const names = new Map(cust.rows.map(c => [c.id, c.name]));
  quotes = (data || []).map(q => ({ ...q, customer: names.get(q.customer_id) || '' }));
  renderList();
}

function renderList() {
  const shown = quotes.filter(q => (filter === 'all' || q.status === filter) && matchDoc(docQuery, [q.doc_no, q.title, q.customer], [q.total]));
  const host = $('qList');
  if (!quotes.length) { host.innerHTML = emptyState('ยังไม่มีใบเสนอราคา สร้างใบแรกแล้วพิมพ์เป็น PDF ส่งลูกค้าได้เลย'); return; }
  if (!shown.length) { host.innerHTML = `<div class="empty"><p>${docQuery ? `ไม่พบใบเสนอราคาที่ตรงกับ "${esc(docQuery)}"` : 'ไม่มีใบเสนอราคาในสถานะนี้'}</p></div>`; return; }
  const today = todayISO();
  host.innerHTML = `<section class="tx-group">${shown.map(q => {
    const expired = q.status === 'sent' && q.valid_until && q.valid_until < today;
    return `<a class="q-row" href="#/quote?id=${esc(q.id)}">
      <span class="q-main"><b>${esc(q.title || q.customer || 'ใบเสนอราคา')}</b>
        <small>${esc([q.doc_no || 'ยังไม่มีเลขที่', q.customer && q.title ? q.customer : '', thaiDateShort(q.issue_date)].filter(Boolean).join(' · '))}</small></span>
      <span class="q-side"><b>${money(q.total)}</b><span class="q-status is-${esc(q.status)}${expired ? ' is-expired' : ''}">${expired ? 'เลยกำหนดยืนราคา' : esc(STATUS_LABEL[q.status])}</span></span>
    </a>`;
  }).join('')}</section>`;
}

// ---------- หน้าแก้ไข ----------
let q = null;          // ใบเสนอราคาที่กำลังแก้ (state ของฟอร์ม)
let customers = [];
let dirty = false;
let openItem = -1;     // รายการที่กำลังแก้ (เปิดได้ทีละรายการ ที่เหลือย่อเหลือบรรทัดเดียว)

const blankItem = () => ({ desc: '', qty: 1, unit: 'งาน', price: '' });

export async function renderQuoteEditor() {
  const area = $('quoteArea');
  const hash = location.hash;
  const id = decodeURIComponent((hash.match(/[?&]id=([^&]+)/) || [])[1] || 'new');
  const param = k => decodeURIComponent((hash.match(new RegExp('[?&]' + k + '=([^&]+)')) || [])[1] || '');
  area.innerHTML = '<div class="card"><p class="muted">กำลังโหลด…</p></div>';
  const fromId = param('from');
  const [cust, src] = await Promise.all([
    loadCustomers(),
    id === 'new' && fromId ? sb.from('quotations').select('*').eq('id', fromId).maybeSingle() : Promise.resolve({ data: null }),
    loadPastItems(),
  ]);
  customers = cust.rows;
  let copied = null;
  if (id === 'new') {
    const today = todayISO();
    const project = adminProjects().find(p => p.id === param('project'));
    q = {
      id: null, doc_no: null, title: project?.name || '', customer_id: param('customer') || project?.customer_id || null,
      project_id: project?.id || null, issue_date: today, valid_until: plusDays(today, 30),
      items: [blankItem()], discount: 0, vat_rate: 7, installments: [], status: 'draft', note: '',
    };
    if (src.data) { copied = src.data; Object.assign(q, copyFrom(src.data, q)); }
    else if (fromId) toast('ไม่พบใบเสนอราคาที่จะคัดลอก', 'error');
  } else {
    const { data, error } = await sb.from('quotations').select('*').eq('id', id).maybeSingle();
    if (error || !data) {
      area.innerHTML = `<div class="card"><p>${esc(error ? failText(error, 'โหลดใบเสนอราคาไม่สำเร็จ: ') : 'ไม่พบใบเสนอราคานี้')}</p><a class="button secondary" href="#/quotes">กลับไปรายการ</a></div>`;
      return;
    }
    q = { ...data, items: data.items?.length ? data.items : [blankItem()], installments: data.installments || [] };
  }
  dirty = !!copied; // ใบที่คัดลอกมายังไม่ได้บันทึก → ออกจากหน้าแล้วถามก่อน
  openItem = -1; openInst = -1; itemTab = 'cust';
  setLeaveGuard(() => dirty); // แก้แล้วยังไม่บันทึก → ถามก่อนออกจากหน้า
  setPageTitle(q.doc_no || 'ใบเสนอราคาใหม่', STATUS_LABEL[q.status]);
  renderEditor();
  if (copied) toast(`คัดลอกจาก ${copied.doc_no || 'ใบเดิม'} แล้ว — แก้ไขแล้วกดบันทึก`, 'success');
}

// ---------- คัดลอกใบเก่า ----------
// เอารายการ ส่วนลด VAT งวด (ไม่เอาวันครบกำหนด) และหมายเหตุ · ลูกค้าใช้ที่เลือกไว้แล้ว ถ้ายังไม่เลือกใช้ของใบเดิม
function copyFrom(src, cur) {
  return {
    title: src.title || cur.title,
    customer_id: cur.customer_id || src.customer_id || null,
    items: (src.items || []).length ? src.items.map(it => ({ desc: it.desc || '', qty: it.qty ?? 1, unit: it.unit || '', price: it.price ?? '', cost: it.cost ?? '', ...pickRefs(it) })) : [blankItem()],
    discount: src.discount || 0,
    vat_rate: src.vat_rate ?? 7,
    installments: (src.installments || []).map(x => ({ label: x.label || '', percent: x.percent ?? '', due: '' })),
    note: src.note || '',
  };
}

// เลือกใบเก่าที่จะคัดลอก
async function pickQuoteToCopy() {
  const [{ data, error }, cust] = await Promise.all([
    sb.from('quotations').select('id,doc_no,title,customer_id,issue_date,total,items').order('created_at', { ascending: false }).limit(100),
    loadCustomers(),
  ]);
  if (error) return toast(failText(error, 'โหลดใบเสนอราคาไม่สำเร็จ: '), 'error');
  const names = new Map(cust.rows.map(c => [c.id, c.name]));
  const rows = (data || []).filter(x => x.id !== q.id);
  const sheet = openSheet(rows.length
    ? `<div class="pick-list">${rows.map(x => `<button type="button" class="pick-row" data-copy-from="${esc(x.id)}">
        <span class="q-main"><b>${esc(x.title || names.get(x.customer_id) || 'ใบเสนอราคา')}</b>
          <small>${esc([x.doc_no, names.get(x.customer_id), (x.items || []).length + ' รายการ', thaiDateShort(x.issue_date)].filter(Boolean).join(' · '))}</small></span>
        <b class="pick-amt">${money(x.total)}</b></button>`).join('')}</div>`
    : '<p class="muted">ยังไม่มีใบเสนอราคาเก่าให้คัดลอก</p>', { title: 'คัดลอกจากใบเสนอราคาเก่า' });
  sheet.querySelector('.pick-list')?.addEventListener('click', e => {
    const b = e.target.closest('[data-copy-from]');
    if (!b) return;
    const cust = q.id ? '' : (q.customer_id || '');
    closeSheet();
    setTimeout(() => {
      location.hash = '#/quote?id=new&from=' + encodeURIComponent(b.dataset.copyFrom) + (cust ? '&customer=' + encodeURIComponent(cust) : '');
    }, 150);
  });
}

// ---------- จำรายการที่เคยใช้ (สมุดราคา: ช่วงราคาขาย ต้นทุนล่าสุด ร้าน ลิงก์) ----------
let pastItems = [];
async function loadPastItems() {
  const { list } = await loadPriceBook({ withCustomers: true });
  pastItems = list; // โหลดไม่ได้ก็ยังใช้ฟอร์มได้ (ไม่มีคำแนะนำ)
}
const pastOf = it => { const k = itemKey(it?.desc); return k ? pastItems.find(x => x.key === k) : null; };
// เพิ่ม/แก้ราคาจากซัพ (จากประวัติ) ระหว่างแก้ใบ → โหลดสมุดราคาใหม่ แล้ววาดรายการใหม่ (ค่าที่พิมพ์อยู่เก็บใน q แล้ว)
window.addEventListener('et:data-changed', async () => {
  if (store.currentPage !== 'quote' || !q) return;
  await loadPastItems();
  if (store.currentPage === 'quote' && q && $('qItems')) renderItems();
});

// แหล่งอ้างอิงของรายการ (ภายใน ลูกค้าไม่เห็น)
const REF_KEYS = ['ref_shop', 'ref_url', 'ref_file', 'ref_file_name'];
const pickRefs = it => Object.fromEntries(REF_KEYS.filter(k => String(it?.[k] ?? '').trim() !== '').map(k => [k, String(it[k]).trim()]));
const hasRef = it => REF_KEYS.some(k => String(it?.[k] ?? '').trim() !== '');
const freshRefs = new Set(); // ไฟล์ที่เพิ่งอัปโหลดในหน้านี้ (ลบทิ้งได้ถ้าเอาออกก่อนบันทึก)

export function suggestItems(text, list = pastItems, max = 5) {
  const t = String(text || '').trim().toLowerCase();
  if (!t) return [];
  const words = t.split(/\s+/);
  return list
    .filter(x => x.key !== t && words.every(w => x.key.includes(w)))
    .sort((a, b) => Number(b.key.startsWith(t)) - Number(a.key.startsWith(t)))
    .slice(0, max);
}

function renderSuggest(itemEl, text) {
  const box = itemEl?.querySelector('.q-suggest');
  if (!box) return;
  const list = suggestItems(text);
  box._list = list;
  const wasHidden = box.hidden;
  box.hidden = !list.length;
  box.innerHTML = list.length ? `<small class="q-suggest-head">เคยใช้ — แตะเพื่อใส่ชื่อ หน่วย ราคา</small>${list.map((x, i) => `<button type="button" data-suggest="${i}">
    <span>${esc(x.desc)}</span><small>${x.sells ? `${esc(x.unit || '-')} · ${money(Number(x.price) || 0)}` : `ทุน ${x.costDate !== null ? money(x.cost) : '-'}`}</small>
    <small class="pb-line">${refLineHtml(x)}</small>${stockTagHtml(x)}</button>`).join('')}` : '';
  // เพิ่งโผล่ → เลื่อนให้เห็น (ไม่ให้แถบบันทึกด้านล่างบัง)
  if (wasHidden && list.length) box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
}

function renderEditor() {
  const area = $('quoteArea');
  if (openItem >= q.items.length) openItem = -1;
  if (q.items.length === 1 && isBlankItem(q.items[0])) openItem = 0;
  const locked = q.status === 'accepted';
  const projects = adminProjects();
  area.innerHTML = `
    <form id="qForm" class="q-form" novalidate>
      ${locked ? `<p class="alert is-ok">ลูกค้าตกลงแล้ว — สร้าง Project และเงินค้างรับให้แล้ว${q.project_id ? ' <button type="button" class="link-btn" data-open-project>เปิด Project</button>' : ''}</p>
        <div class="card q-card"><div class="section-head"><h2>งวดเงินและเอกสาร</h2></div><div id="qChain"><p class="muted">กำลังโหลด…</p></div></div>` : ''}
      <div class="card q-card">
        <div class="sheet-field">
          <label for="qCustomer">ลูกค้า</label>
          <div class="select-add">
            <select id="qCustomer"><option value="">— เลือกลูกค้า —</option>${customers.map(c => `<option value="${esc(c.id)}"${c.id === q.customer_id ? ' selected' : ''}>${esc(c.name)}</option>`).join('')}</select>
            <button type="button" class="secondary icon-only" data-new-customer aria-label="เพิ่มลูกค้าใหม่">${icon('plus')}</button>
          </div>
        </div>
        <label class="sheet-field" for="qTitle"><span>ชื่องาน</span><input id="qTitle" maxlength="200" placeholder="เช่น ติดตั้ง Solar Rooftop 50 kW" value="${esc(q.title || '')}"></label>
        <label class="sheet-field" for="qProject"><span>Project</span>
          <select id="qProject"><option value="">สร้าง Project ใหม่ตอนลูกค้าตกลง</option>${projectOptions(projects, q.project_id)}</select></label>
        <div class="field-pair q-dates">
          <label class="sheet-field grow" for="qDate"><span>วันที่</span><input id="qDate" type="date" value="${esc(q.issue_date)}"></label>
          <label class="sheet-field grow" for="qValid"><span>ยืนราคาถึง</span><input id="qValid" type="date" value="${esc(q.valid_until || '')}"></label>
        </div>
      </div>

      <div class="card q-card">
        <div class="section-head"><h2>รายการ</h2><span class="muted" id="qItemCount"></span></div>
        <div id="qItems" class="q-items"></div>
        <button type="button" class="secondary block" data-add-item>+ เพิ่มรายการ</button>
        ${q.id ? '' : `<button type="button" class="link-btn q-copy-btn" data-copy-quote>${icon('copy')} คัดลอกรายการจากใบเสนอราคาเก่า</button>`}
      </div>

      <div class="q-aside">
      <div class="card q-card q-total-card">
        <div class="field-pair">
          <label class="sheet-field grow" for="qDiscount"><span>ส่วนลด (บาท)</span><input id="qDiscount" type="text" inputmode="decimal" placeholder="0" value="${q.discount ? esc(String(q.discount)) : ''}"></label>
          <label class="switch-row q-vat"><span><b>VAT 7%</b></span><input id="qVat" type="checkbox" role="switch"${toNumber(q.vat_rate) > 0 ? ' checked' : ''}></label>
        </div>
        <dl id="qTotals" class="q-totals"></dl>
        <div id="qProfit" class="q-profit" hidden></div>
      </div>

      <div id="qError" class="error" role="alert"></div>
      <div class="q-savebar">
        <span><small>รวมทั้งสิ้น</small><b id="qBarTotal"></b></span>
        <button type="submit">บันทึก</button>
      </div>
      <div class="q-actions">
        <button type="button" class="secondary block" data-print>${icon('print')} ดู / แชร์ PDF</button>
        ${q.id ? `<a class="button secondary block" href="#/quote?id=new&from=${esc(q.id)}">${icon('copy')} คัดลอกเป็นใบใหม่</a>` : ''}
        ${q.id && !locked ? `<div class="btn-row two">
          ${q.status === 'draft' ? '<button type="button" class="secondary" data-status="sent">ส่งให้ลูกค้าแล้ว</button>' : '<button type="button" class="secondary" data-status="rejected">ลูกค้าไม่ตกลง</button>'}
          <button type="button" class="accept-btn" data-accept>ลูกค้าตกลง</button>
        </div>` : ''}
        ${q.id && q.status === 'rejected' ? '<button type="button" class="secondary block" data-status="draft">กลับเป็นร่าง</button>' : ''}
        ${q.id ? '<button type="button" class="ghost-danger block" data-delete>ลบใบเสนอราคา</button>' : ''}
      </div>
      </div>
      <div class="card q-card">
        <div class="section-head"><h2>งวดชำระ</h2><span class="muted" id="qInstSum"></span></div>
        <p class="muted small-note left">ตอนลูกค้าตกลง ระบบสร้างเงินค้างรับตามงวดให้ (ไม่ใส่ = งวดเดียวเต็มจำนวน) · พิมพ์เป็น % หรือเป็นบาทก็ได้</p>
        <div id="qInst" class="q-inst"></div>
        <div class="chip-row">
          <button type="button" class="chip" data-preset="50,50">50 / 50</button>
          <button type="button" class="chip" data-preset="30,40,30">30 / 40 / 30</button>
          <button type="button" class="chip" data-preset="40,50,10">40 / 50 / 10</button>
          <button type="button" class="chip" data-add-inst>+ งวด</button>
        </div>
      </div>

      <div class="card q-card">
        <label class="sheet-field" for="qNote"><span>หมายเหตุ / เงื่อนไข</span>
          <textarea id="qNote" rows="3" maxlength="2000" placeholder="เช่น ราคารวมค่าแรงติดตั้ง รับประกันงาน 1 ปี">${esc(q.note || '')}</textarea></label>
      </div>

    </form>`;
  renderItems();
  renderInstallments();
  renderTotals();
  addThaiDateHints(area, '#qDate, #qValid', thaiDateShort); // ช่องครึ่งจอ → วันที่แบบสั้น
  bindEditor();
  if (locked) renderQuoteChain();
}

// ลูกค้าตกลงแล้ว: แต่ละงวดถึงขั้นไหน (แจ้งหนี้ → รับเงิน → ใบเสร็จ)
let qChain = null;
async function renderQuoteChain() {
  const id = q.id;
  const res = await loadChain({ quotationId: id });
  const host = $('qChain');
  if (!host || q?.id !== id) return;
  qChain = res;
  host.innerHTML = res.error ? `<p class="muted">${esc('โหลดงวดเงินไม่สำเร็จ: ' + errText(res.error))}</p>` : chainHtml(res);
}

const isBlankItem = it => !String(it.desc || '').trim() && !toNumber(it.price);
const fmtNum = n => Number(n).toLocaleString('th-TH', { maximumFractionDigits: 2 });

// ต้นทุน/กำไรของรายการเดียว
const hasCost = it => String(it.cost ?? '').trim() !== '';
const itemProfit = it => toNumber(it.qty) * (toNumber(it.price) - toNumber(it.cost));
const itemMarginText = it => {
  const sale = toNumber(it.qty) * toNumber(it.price);
  return sale > 0 ? `${Math.round(itemProfit(it) / sale * 1000) / 10}%` : money(itemProfit(it));
};
const itemProfitHtml = it => hasCost(it) && !(toNumber(it.price) > 0) ? '<span>ใส่ราคาขายเพื่อดูกำไร</span>'
  : hasCost(it) ? `<span>${itemProfit(it) < 0 ? 'ขาดทุน' : 'กำไร'} (${esc(itemMarginText(it))})</span><b>${money(itemProfit(it))}</b>` : '<span>ใส่ต้นทุนเพื่อดูกำไร</span>';

// บรรทัดเล็กในรายการที่ย่อ: มีแหล่งอ้างอิง
function refBrief(it) {
  if (!hasRef(it)) return '';
  const bits = [it.ref_shop, urlHost(it.ref_url), it.ref_file ? 'มีไฟล์' : ''].filter(Boolean);
  return `<small class="q-ref-brief">${icon('lock')} ${esc(bits.join(' · '))}</small>`;
}

// เคยเสนอรายการชื่อนี้ → บอกช่วงราคา ทุนล่าสุด ร้าน + ปุ่มดูประวัติ
function pastHintHtml(it) {
  const x = pastOf(it);
  if (!x) return '';
  const stale = x.costDate !== null && isStale(x.costDate);
  return `<button type="button" class="q-past${stale ? ' is-stale' : ''}" data-past-history>
    <span class="q-past-main"><small>${icon('tag')} ${x.sells ? `เคยเสนอ ${x.sells} ครั้ง` : ''}${x.sells && x.sups ? ' · ' : ''}${x.sups ? `ราคาซัพ ${x.sups} ครั้ง` : ''} · ล่าสุด ${esc(dateShort(x.date))}</small>
      <b>${x.sells ? `ขาย ${esc(rangeText(x))}` : 'ยังไม่เคยเสนอ'}${x.costDate !== null ? ` · ทุน ${esc(money(x.cost))}` : ''}</b>
      ${stale ? `<small class="pb-stale">${icon('alert')} ทุนเก่า ${esc(ageText(x.costDate))} — เช็กราคาใหม่</small>` : ''}
      ${x.shop ? `<small>ซื้อจาก ${esc(x.shop)}</small>` : ''}</span>
    <span class="q-past-go">ประวัติ ${icon('chev')}</span>
  </button>`;
}

// รายการที่ย่อ: บรรทัดเดียว แตะเพื่อแก้
function itemSummary(it, i) {
  const line = toNumber(it.qty) * toNumber(it.price);
  const desc = String(it.desc || '').trim();
  return `<div class="q-item is-folded" data-i="${i}">
    <button type="button" class="q-fold" data-open-item="${i}" aria-label="แก้รายการที่ ${i + 1}">
      <span class="q-no">${i + 1}</span>
      <span class="q-fold-main"><b class="${desc ? '' : 'muted'}">${esc(desc || 'ยังไม่ใส่ชื่อรายการ')}</b>
        <small>${esc(fmtNum(toNumber(it.qty)))} ${esc(it.unit || '')} × ${money(toNumber(it.price))}</small>${refBrief(it)}</span>
      <span class="q-fold-side"><b class="q-fold-amt">${money(line)}</b>${hasCost(it) ? `<small class="q-margin${itemProfit(it) < 0 ? ' is-loss' : ''}">กำไร ${esc(itemMarginText(it))}</small>` : ''}</span>
    </button>
  </div>`;
}

// แท็บในรายการที่เปิดอยู่: ส่วนที่ลูกค้าเห็น (ชื่อ จำนวน ราคา) / ส่วนที่ดูเอง (ต้นทุน กำไร ร้าน ลิงก์ ไฟล์)
let itemTab = 'cust';

// ป้ายเล็กบนแท็บ "ดูเอง" บอกกำไรโดยไม่ต้องเปิดแท็บ
function ownTabSub(it) {
  if (!hasCost(it)) return hasRef(it) ? 'มีร้าน/ลิงก์' : '';
  if (!(toNumber(it.price) > 0)) return 'ทุน ' + money(toNumber(it.cost));
  return (itemProfit(it) < 0 ? 'ขาดทุน ' : 'กำไร ') + itemMarginText(it);
}

// แถบสั้นในแท็บลูกค้า: เคยขายเท่าไหร่ (ช่วยตั้งราคา) แตะดูประวัติ
function pastMiniHtml(it) {
  const x = pastOf(it);
  const stock = stockTagText(x);
  if (!x || (!x.sells && !stock)) return '';
  const text = [x.sells ? `เคยขาย ${rangeText(x)}${x.sells > 1 ? ` (${x.sells} ครั้ง)` : ''}` : '', stock].filter(Boolean).join(' · ');
  return `<button type="button" class="q-past-mini" data-past-history>${icon(x.sells ? 'tag' : 'box')}<span>${esc(text)}</span><b>ประวัติ ${icon('chev')}</b></button>`;
}

function custPaneHtml(it, i) {
  return `<div class="q-item-top">
      <span class="q-no">${i + 1}</span>
      <label class="sr-only" for="qi_desc_${i}">รายการที่ ${i + 1}</label>
      <textarea id="qi_desc_${i}" data-f="desc" rows="1" maxlength="300" placeholder="ชื่อรายการ เช่น แผงโซลาร์ 550W" autocomplete="off">${esc(it.desc)}</textarea>
    </div>
    <div class="q-suggest" role="listbox" aria-label="รายการที่เคยใช้" hidden></div>
    <div class="q-item-nums">
      <label><span>จำนวน</span><input data-f="qty" type="text" inputmode="decimal" value="${esc(String(it.qty ?? ''))}"></label>
      <label><span>หน่วย</span><input data-f="unit" maxlength="20" value="${esc(it.unit || '')}"></label>
      <label class="q-price"><span>ราคา/หน่วย</span><input data-f="price" type="text" inputmode="decimal" placeholder="0" value="${esc(String(it.price ?? ''))}"></label>
    </div>
    <div data-past-mini>${pastMiniHtml(it)}</div>`;
}

function ownPaneHtml(it) {
  const url = safeUrl(it.ref_url);
  const file = it.ref_file
    ? `<div class="q-ref-file">
        <button type="button" class="q-ref-chip" data-ref-open>${isPdfRef(it.ref_file) ? '<span class="receipt-pdf" aria-hidden="true">PDF</span>' : icon('clip')}<span>${esc(it.ref_file_name || 'ไฟล์อ้างอิง')}</span></button>
        <button type="button" class="icon-only ghost-danger" data-ref-remove aria-label="เอาไฟล์อ้างอิงออก">${icon('trash')}</button>
      </div>`
    : `<button type="button" class="secondary block q-ref-attach" data-ref-attach>${icon('clip')} แนบใบราคาจากซัพ (รูป / PDF)</button>`;
  return `<p class="q-own-note">${icon('lock')} ต้นทุน ร้าน ลิงก์ ไฟล์ — ไม่ออกใน PDF ลูกค้าไม่เห็น</p>
    <b class="q-own-name">${esc(String(it.desc || '').trim() || 'ยังไม่ใส่ชื่อรายการ')}</b>
    <div data-past>${pastHintHtml(it)}</div>
    <div class="q-item-cost">
      <label><span>ต้นทุน/หน่วย</span><input data-f="cost" type="text" inputmode="decimal" placeholder="ไม่ใส่ก็ได้" value="${esc(String(it.cost ?? ''))}"></label>
      <small class="q-item-profit${hasCost(it) && itemProfit(it) < 0 ? ' is-loss' : ''}" data-profit>${itemProfitHtml(it)}</small>
    </div>
    <div class="q-ref-body">
      <label><span>ร้าน / ซัพพลายเออร์</span><input data-f="ref_shop" maxlength="100" placeholder="เช่น ร้าน ABC ไฟฟ้า" value="${esc(it.ref_shop || '')}"></label>
      <label><span>ลิงก์สินค้า / ใบราคา</span>
        <span class="q-ref-url"><input data-f="ref_url" type="url" inputmode="url" maxlength="500" placeholder="วางลิงก์" value="${esc(it.ref_url || '')}">
        <a class="button secondary icon-only" data-ref-link href="${esc(url || '#')}" target="_blank" rel="noopener" aria-label="เปิดลิงก์"${url ? '' : ' hidden'}>${icon('link')}</a></span></label>
      <div data-ref-filebox>${file}</div>
      <input type="file" class="hidden" accept="${REF_ACCEPT}" data-ref-input tabindex="-1" aria-hidden="true">
    </div>`;
}

// รายการที่กำลังแก้
function itemHtml(it, i) {
  if (i !== openItem) return itemSummary(it, i);
  const line = toNumber(it.qty) * toNumber(it.price);
  const own = itemTab === 'own';
  const sub = ownTabSub(it);
  return `<div class="q-item is-open${own ? ' is-own' : ''}" data-i="${i}">
    <div class="q-item-tabs" role="tablist">
      <button type="button" role="tab" data-item-tab="cust" aria-selected="${!own}">ลูกค้าเห็น</button>
      <button type="button" role="tab" data-item-tab="own" aria-selected="${own}">${icon('lock')}<span>ดูเอง</span><small data-own-sub${sub ? '' : ' hidden'}>${esc(sub)}</small></button>
    </div>
    <div class="q-item-pane">${own ? ownPaneHtml(it) : custPaneHtml(it, i)}</div>
    <div class="q-item-foot">
      <button type="button" class="small ghost-danger" data-remove-item="${i}">${icon('trash')} ลบ</button>
      <b class="q-line" data-line>${money(line)}</b>
      <button type="button" class="small secondary" data-close-item>เสร็จ</button>
    </div>
  </div>`;
}

function renderItems() {
  $('qItems').innerHTML = q.items.map(itemHtml).join('');
  $('qItemCount').textContent = q.items.length + ' รายการ';
}

// งวดชำระ: กรอกเป็น % หรือเป็นบาทก็ได้ (สองช่องคำนวณให้กัน) · วันครบกำหนดไม่บังคับ
const pctText = v => (v === '' || v == null) ? '' : String(round2(toNumber(v)));
const bahtOf = x => calcQuote(q).total * toNumber(x.percent) / 100;
const bahtText = x => (x.percent === '' || x.percent == null) ? '' : bahtOf(x).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

let openInst = -1; // งวดที่กำลังแก้ (-1 = ย่อทุกงวด เหมือนรายการ)

function instSummary(x, i) {
  const label = String(x.label || '').trim();
  const pct = pctText(x.percent);
  return `<div class="q-item is-folded" data-k="${i}">
    <button type="button" class="q-fold" data-open-inst="${i}" aria-label="แก้งวดที่ ${i + 1}">
      <span class="q-no">${i + 1}</span>
      <span class="q-fold-main"><b class="${label ? '' : 'muted'}">${esc(label || 'ยังไม่ใส่ชื่องวด')}</b>
        <small data-inst-sub>${pct ? pct + '%' : 'ยังไม่ใส่ %'}${x.due ? ' · ครบ ' + esc(thaiDateShort(x.due)) : ''}</small></span>
      <b class="q-fold-amt" data-inst-amt>${money(bahtOf(x))}</b>
    </button>
  </div>`;
}

function instHtml(x, i) {
  if (i !== openInst) return instSummary(x, i);
  return `<div class="q-item is-open" data-k="${i}">
    <div class="q-item-top">
      <span class="q-no">${i + 1}</span>
      <label class="sr-only" for="qk_label_${i}">ชื่องวดที่ ${i + 1}</label>
      <input id="qk_label_${i}" data-g="label" maxlength="100" placeholder="ชื่องวด เช่น มัดจำ" value="${esc(x.label || '')}">
    </div>
    <div class="q-item-nums q-inst-nums">
      <label><span>%</span><input data-g="percent" type="text" inputmode="decimal" placeholder="0" value="${esc(pctText(x.percent))}"></label>
      <label><span>หรือเป็นบาท</span><input data-g="baht" type="text" inputmode="decimal" placeholder="0.00" value="${esc(bahtText(x))}"></label>
      <label class="q-inst-due"><span>ครบกำหนด (ไม่ใส่ก็ได้)</span><input data-g="due" type="date" value="${esc(x.due || '')}">
        <small class="q-inst-date" data-due-text>${x.due ? esc(thaiDateShort(x.due)) : ''}</small></label>
    </div>
    <div class="q-item-foot">
      <button type="button" class="small ghost-danger" data-remove-inst="${i}">${icon('trash')} ลบ</button>
      <span></span>
      <button type="button" class="small secondary" data-close-inst>เสร็จ</button>
    </div>
  </div>`;
}

function renderInstallments() {
  $('qInst').innerHTML = q.installments.map(instHtml).join('');
  renderInstSum();
}

// อัปเดตช่องที่ไม่ได้พิมพ์อยู่ (ไม่ render ใหม่ทั้งแถว จะได้ไม่เสียโฟกัส)
function syncInstRow(row, x, typed) {
  const pct = row.querySelector('[data-g="percent"]');
  const baht = row.querySelector('[data-g="baht"]');
  if (typed !== 'percent') pct.value = pctText(x.percent);
  if (typed !== 'baht') baht.value = bahtText(x);
}

function onInstInput(row, el) {
  const x = q.installments[Number(row.dataset.k)];
  const g = el.dataset.g;
  if (g === 'baht') {
    const total = calcQuote(q).total;
    x.percent = el.value.trim() === '' ? '' : total > 0 ? toNumber(el.value) / total * 100 : '';
  } else if (g === 'percent') {
    x.percent = el.value;
  } else {
    x[g] = el.value;
    if (g === 'due') row.querySelector('[data-due-text]').textContent = el.value ? thaiDateShort(el.value) : '';
    return;
  }
  syncInstRow(row, x, g);
  renderInstSum();
}

function renderInstSum() {
  const n = q.installments.length;
  const sum = round2(q.installments.reduce((s, x) => s + toNumber(x.percent), 0));
  const left = round2(100 - sum);
  const el = $('qInstSum');
  el.textContent = !n ? '' : Math.abs(left) < 0.01 ? 'ครบ 100%' : left > 0 ? `ขาดอีก ${left}%` : `เกิน ${-left}%`;
  el.classList.toggle('is-over', n > 0 && Math.abs(left) >= 0.01);
  el.classList.toggle('is-ok', n > 0 && Math.abs(left) < 0.01);
}

// ยอดรวมเปลี่ยน → ช่องบาทของทุกงวดเปลี่ยนตาม (% คงเดิม)
function refreshInstBaht() {
  $('qInst').querySelectorAll('[data-k]').forEach(row => {
    const x = q.installments[Number(row.dataset.k)];
    if (!x) return;
    const amt = row.querySelector('[data-inst-amt]');
    if (amt) amt.textContent = money(bahtOf(x));
    const baht = row.querySelector('[data-g="baht"]');
    if (baht && document.activeElement !== baht) baht.value = bahtText(x);
  });
}

// กำไรโดยประมาณ (เห็นเฉพาะในแอป)
function renderProfit() {
  const k = calcCost(q);
  const box = $('qProfit');
  box.hidden = !k.has;
  if (!k.has) return;
  box.innerHTML = `
    <div class="q-profit-head"><b>กำไรโดยประมาณ</b><small>${icon('lock')} ลูกค้าไม่เห็น ไม่แสดงใน PDF</small></div>
    <dl class="q-totals">
      <div><dt>ยอดก่อน VAT</dt><dd>${money(calcQuote(q).afterDiscount)}</dd></div>
      <div><dt>ต้นทุนรวม</dt><dd>-${money(k.cost)}</dd></div>
      <div class="q-grand${k.profit < 0 ? ' is-loss' : ''}"><dt>กำไร</dt><dd>${money(k.profit)} <small>(${k.margin}%)</small></dd></div>
    </dl>
    ${k.missing ? `<p class="q-profit-note">ยังไม่ใส่ต้นทุน ${k.missing} รายการ — กำไรจริงจะน้อยกว่านี้</p>` : ''}`;
}

function renderTotals() {
  const c = calcQuote(q);
  $('qTotals').innerHTML = `
    <div><dt>รวมเป็นเงิน</dt><dd>${money(c.subtotal)}</dd></div>
    ${c.discount ? `<div><dt>ส่วนลด</dt><dd>-${money(c.discount)}</dd></div><div><dt>หลังหักส่วนลด</dt><dd>${money(c.afterDiscount)}</dd></div>` : ''}
    ${toNumber(q.vat_rate) ? `<div><dt>VAT ${toNumber(q.vat_rate)}%</dt><dd>${money(c.vat)}</dd></div>` : ''}
    <div class="q-grand"><dt>รวมทั้งสิ้น</dt><dd>${money(c.total)}</dd></div>`;
  renderProfit();
  $('qBarTotal').textContent = money(c.total);
  refreshInstBaht();
  renderInstSum();
}

function bindEditor() {
  const form = $('qForm');
  form.addEventListener('input', e => {
    dirty = true;
    const el = e.target;
    const item = el.closest('[data-i]');
    if (item && el.dataset.f) {
      const it = q.items[Number(item.dataset.i)];
      it[el.dataset.f] = el.value;
      if (el.dataset.f === 'desc') { autoGrow(el); renderSuggest(item, el.value); const pm = item.querySelector('[data-past-mini]'); if (pm) pm.innerHTML = pastMiniHtml(it); }
      if (el.dataset.f === 'ref_url') {
        const a = item.querySelector('[data-ref-link]');
        const url = safeUrl(el.value);
        a.hidden = !url; a.href = url || '#';
      }
      if (el.dataset.f === 'qty' || el.dataset.f === 'price' || el.dataset.f === 'cost') {
        item.querySelector('[data-line]').textContent = money(toNumber(it.qty) * toNumber(it.price));
        const pf = item.querySelector('[data-profit]');
        if (pf) { pf.innerHTML = itemProfitHtml(it); pf.classList.toggle('is-loss', hasCost(it) && itemProfit(it) < 0); }
        const os = item.querySelector('[data-own-sub]');
        if (os) { const t = ownTabSub(it); os.textContent = t; os.hidden = !t; }
        renderTotals();
      }
      return;
    }
    const inst = el.closest('[data-k]');
    if (inst && el.dataset.g) { onInstInput(inst, el); return; }
    if (el.id === 'qDiscount') { q.discount = el.value; renderTotals(); }
  });
  form.addEventListener('change', e => {
    dirty = true;
    const el = e.target;
    if (el.id === 'qVat') { q.vat_rate = el.checked ? 7 : 0; renderTotals(); }
    if (el.id === 'qCustomer') q.customer_id = el.value || null;
    if (el.id === 'qProject') q.project_id = el.value || null;
    if ('refInput' in el.dataset) attachRef(el);
  });
  form.addEventListener('click', onEditorClick);
  form.onsubmit = e => { e.preventDefault(); save(); };
  form.querySelectorAll('[data-f="desc"]').forEach(autoGrow);
}

// เปิดรายการแล้วเลื่อนให้เห็น + โฟกัสช่องชื่อ
function focusItem() {
  const box = $('qItems').querySelector('.q-item.is-open');
  if (!box) return;
  box.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
  const ta = box.querySelector('textarea');
  if (!ta) return;
  autoGrow(ta);
  if (!ta.value) ta.focus({ preventScroll: true });
}

// ลบรายการ: มีข้อมูลแล้วต้องกดยืนยันก่อน
async function removeItem(i) {
  const it = q.items[i];
  if (!it) return;
  if (!isBlankItem(it)) {
    const ok = await confirmDialog({
      title: 'ลบรายการ',
      message: `ลบรายการที่ ${i + 1} "${String(it.desc || '').trim() || 'ไม่มีชื่อ'}" (${money(toNumber(it.qty) * toNumber(it.price))}) ใช่หรือไม่?`,
      okText: 'ลบรายการ', danger: true,
    });
    if (!ok) return;
  }
  q.items.splice(i, 1);
  if (!q.items.length) q.items.push(blankItem());
  openItem = q.items.length === 1 && isBlankItem(q.items[0]) ? 0 : -1;
  dirty = true; renderItems(); renderTotals();
  toast('ลบรายการแล้ว — กดบันทึกเพื่อยืนยัน', 'success');
}

// ลบงวด: มีข้อมูลแล้วต้องกดยืนยันก่อน
async function removeInst(i) {
  const x = q.installments[i];
  if (!x) return;
  if (String(x.label || '').trim() || toNumber(x.percent) || x.due) {
    const ok = await confirmDialog({
      title: 'ลบงวดชำระ',
      message: `ลบ "${String(x.label || '').trim() || 'งวดที่ ' + (i + 1)}" ${toNumber(x.percent) ? round2(toNumber(x.percent)) + '% ' : ''}ใช่หรือไม่?`,
      okText: 'ลบงวด', danger: true,
    });
    if (!ok) return;
  }
  q.installments.splice(i, 1);
  openInst = -1;
  dirty = true; renderInstallments();
}

// แนบไฟล์อ้างอิง: อัปโหลดทันที แล้วเก็บ path ไว้ในรายการ (บันทึกพร้อมใบ)
async function attachRef(input) {
  const file = input.files?.[0];
  input.value = '';
  const it = q.items[openItem];
  if (!file || !it) return;
  const box = input.closest('.q-item')?.querySelector('[data-ref-filebox]');
  if (box) box.innerHTML = '<p class="muted q-ref-busy">กำลังอัปโหลด…</p>';
  try {
    const path = await uploadRef(file);
    if (it.ref_file && freshRefs.has(it.ref_file)) removeRef(it.ref_file);
    freshRefs.add(path);
    it.ref_file = path;
    it.ref_file_name = String(file.name || '').slice(0, 120);
    dirty = true;
    toast('แนบไฟล์แล้ว — กดบันทึกเพื่อเก็บไว้กับใบนี้', 'success');
  } catch (e) {
    toast('แนบไฟล์ไม่สำเร็จ: ' + e.message, 'error');
  }
  renderItems();
}

async function removeRefFile() {
  const it = q.items[openItem];
  if (!it?.ref_file) return;
  const ok = await confirmDialog({ title: 'เอาไฟล์อ้างอิงออก', message: `เอา "${it.ref_file_name || 'ไฟล์อ้างอิง'}" ออกจากรายการนี้ใช่หรือไม่?`, okText: 'เอาออก', danger: true });
  if (!ok) return;
  // ไฟล์ที่บันทึกไปแล้วไม่ลบ (ใบเก่าหรือใบที่คัดลอกอาจใช้อยู่)
  if (freshRefs.has(it.ref_file)) { removeRef(it.ref_file); freshRefs.delete(it.ref_file); }
  delete it.ref_file; delete it.ref_file_name;
  dirty = true; renderItems();
}

const autoGrow = el => { el.style.height = 'auto'; el.style.height = el.scrollHeight + 'px'; };

async function onEditorClick(e) {
  if (handleChainClick(e, qChain, { onChanged: renderQuoteChain })) return;
  const b = e.target.closest('button');
  if (!b || b.type === 'submit') return;
  const d = b.dataset;
  if (d.suggest !== undefined) {
    const box = b.closest('.q-suggest');
    const x = box?._list?.[Number(d.suggest)];
    const it = q.items[openItem];
    if (!x || !it) return;
    Object.assign(it, { desc: x.desc, unit: x.unit, price: x.price, cost: x.costDate !== null ? x.cost : (it.cost ?? '') });
    // แหล่งอ้างอิงล่าสุดมาด้วย ถ้ารายการนี้ยังไม่มี
    if (!hasRef(it) && x.refDate !== null) Object.assign(it, pickRefs({ ref_shop: x.shop, ref_url: x.url, ref_file: x.file, ref_file_name: x.file_name }));
    dirty = true; renderItems(); renderTotals();
    $('qItems').querySelector('.q-item.is-open [data-f="qty"]')?.focus();
    return;
  }
  if ('pastHistory' in d) { const x = pastOf(q.items[openItem]); if (x) openPriceHistory(x); return; }
  if ('refAttach' in d) { b.closest('.q-item').querySelector('[data-ref-input]').click(); return; }
  if ('refOpen' in d) { const it = q.items[openItem]; if (it?.ref_file) openRef(it.ref_file).catch(err => toast('เปิดไฟล์ไม่ได้: ' + err.message, 'error')); return; }
  if ('refRemove' in d) return removeRefFile();
  if ('copyQuote' in d) return pickQuoteToCopy();
  if (d.itemTab) {
    itemTab = d.itemTab;
    renderItems();
    if (itemTab === 'cust') focusItem(); else $('qItems').querySelector('.q-item.is-open')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    return;
  }
  if ('addItem' in d) { q.items.push(blankItem()); openItem = q.items.length - 1; itemTab = 'cust'; dirty = true; renderItems(); renderTotals(); focusItem(); return; }
  if (d.openItem !== undefined) { openItem = Number(d.openItem); itemTab = 'cust'; renderItems(); focusItem(); return; }
  if ('closeItem' in d) { openItem = -1; renderItems(); return; }
  if (d.removeItem !== undefined) return removeItem(Number(d.removeItem));
  if ('addInst' in d) {
    // งวดใหม่ได้ % ที่ยังขาดให้เลย
    const left = 100 - q.installments.reduce((s, x) => s + toNumber(x.percent), 0);
    q.installments.push({ label: '', percent: left > 0.004 ? left : '', due: '' });
    openInst = q.installments.length - 1;
    dirty = true; renderInstallments();
    $('qInst').querySelector('.is-open [data-g="label"]')?.focus();
    return;
  }
  if (d.removeInst !== undefined) return removeInst(Number(d.removeInst));
  if (d.openInst !== undefined) { openInst = Number(d.openInst); renderInstallments(); $('qInst').querySelector('.is-open [data-g="label"]')?.focus(); return; }
  if ('closeInst' in d) { openInst = -1; renderInstallments(); return; }
  if (d.preset) {
    const labels = { 2: ['มัดจำ', 'ส่งมอบงาน'], 3: ['มัดจำ', 'ติดตั้งแล้วเสร็จ', 'ส่งมอบงาน'] };
    const parts = d.preset.split(',').map(Number);
    openInst = -1;
    q.installments = parts.map((percent, i) => ({ label: (labels[parts.length] || [])[i] || `งวดที่ ${i + 1}`, percent, due: '' }));
    dirty = true; renderInstallments(); return;
  }
  if ('newCustomer' in d) {
    const c = await openCustomerForm(null);
    if (!c) return;
    customers = (await loadCustomers()).rows;
    q.customer_id = c.id;
    const sel = $('qCustomer');
    sel.innerHTML = '<option value="">— เลือกลูกค้า —</option>' + customers.map(x => `<option value="${esc(x.id)}"${x.id === c.id ? ' selected' : ''}>${esc(x.name)}</option>`).join('');
    dirty = true;
    return;
  }
  if ('print' in d) {
    if (!q.id || dirty) { const ok = await save({ quiet: true }); if (!ok) return; }
    location.hash = '#/doc?quote=' + encodeURIComponent(q.id);
    return;
  }
  if (d.status) return setStatus(d.status);
  if ('accept' in d) return accept();
  if ('delete' in d) return remove();
  if ('openProject' in d) return openProject(q.project_id);
}

// อ่านค่าจากฟอร์ม → ตรวจ → บันทึก (ใบใหม่ได้เลขที่ QT-2569-xxxx ตอนบันทึกครั้งแรก)
async function save({ quiet = false } = {}) {
  const err = $('qError');
  q.title = $('qTitle').value.trim();
  q.issue_date = $('qDate').value || todayISO();
  q.valid_until = $('qValid').value || null;
  q.note = $('qNote').value.trim();
  const items = q.items
    .map(it => ({ desc: String(it.desc || '').trim(), qty: toNumber(it.qty), unit: String(it.unit || '').trim(), price: toNumber(it.price),
      ...(String(it.cost ?? '').trim() !== '' ? { cost: toNumber(it.cost) } : {}), ...pickRefs(it) }))
    .filter(it => it.desc || it.price);
  const inst = q.installments
    .map(x => ({ label: String(x.label || '').trim(), percent: toNumber(x.percent), due: x.due || null }))
    .filter(x => x.label || x.percent);
  const instSum = inst.reduce((s, x) => s + x.percent, 0);
  err.textContent = !q.customer_id ? 'กรุณาเลือกลูกค้า'
    : !items.length ? 'กรุณาใส่รายการอย่างน้อย 1 รายการ'
    : items.some(it => !it.desc) ? 'มีรายการที่ยังไม่ได้ใส่รายละเอียด'
    : items.some(it => it.qty <= 0 || it.price < 0) ? 'จำนวนต้องมากกว่า 0 และราคาต้องไม่ติดลบ'
    : items.some(it => it.cost < 0) ? 'ต้นทุนต้องไม่ติดลบ'
    : inst.length && Math.abs(instSum - 100) >= 0.01 ? `งวดชำระรวมกันต้องได้ 100% (ตอนนี้ ${round2(instSum)}%)`
    : '';
  if (err.textContent) {
    // รายการที่ผิดอาจถูกย่ออยู่ → เปิดให้เห็นเลย
    const bad = q.items.findIndex(it => (String(it.desc || '').trim() || toNumber(it.price)) && (!String(it.desc || '').trim() || toNumber(it.qty) <= 0 || toNumber(it.price) < 0));
    if (bad >= 0 && /รายการ|จำนวน/.test(err.textContent)) { openItem = bad; itemTab = 'cust'; renderItems(); focusItem(); }
    else err.scrollIntoView({ block: 'center', behavior: 'smooth' });
    return false;
  }
  const c = calcQuote({ ...q, items });
  const payload = {
    title: q.title || null, customer_id: q.customer_id, project_id: q.project_id || null,
    issue_date: q.issue_date, valid_until: q.valid_until, items, discount: c.discount,
    vat_rate: toNumber(q.vat_rate), installments: inst, total: c.total, note: q.note || null,
  };
  const btn = $('qForm').querySelector('[type=submit]');
  btn.disabled = true;
  try {
    let res;
    if (q.id) res = await sb.from('quotations').update(payload).eq('id', q.id).select().single();
    else {
      const no = await sb.rpc('next_doc_no', { p_kind: 'QT' });
      if (no.error) { err.textContent = failText(no.error, 'ออกเลขที่เอกสารไม่สำเร็จ: '); return false; }
      res = await sb.from('quotations').insert({ ...payload, doc_no: no.data }).select().single();
    }
    if (res.error) { err.textContent = failText(res.error, 'บันทึกไม่สำเร็จ: '); return false; }
    const isNew = !q.id;
    q = { ...res.data, items: res.data.items.length ? res.data.items : [blankItem()], installments: res.data.installments || [] };
    dirty = false;
    if (!quiet) toast(isNew ? `บันทึกแล้ว เลขที่ ${q.doc_no}` : 'บันทึกแล้ว', 'success');
    if (isNew) history.replaceState(history.state, '', '#/quote?id=' + q.id);
    setPageTitle(q.doc_no || 'ใบเสนอราคา', STATUS_LABEL[q.status]);
    if (!quiet) renderEditor();
    return true;
  } finally {
    btn.disabled = false;
  }
}

async function setStatus(status) {
  if (dirty && !(await save({ quiet: true }))) return;
  const { error } = await sb.from('quotations').update({ status }).eq('id', q.id);
  if (error) return toast(failText(error, 'เปลี่ยนสถานะไม่สำเร็จ: '), 'error');
  q.status = status;
  toast('เปลี่ยนเป็น "' + STATUS_LABEL[status] + '" แล้ว', 'success');
  setPageTitle(q.doc_no, STATUS_LABEL[status]);
  renderEditor();
}

async function accept() {
  if (dirty && !(await save({ quiet: true }))) return;
  const c = calcQuote(q);
  const n = q.installments.length || 1;
  const ok = await confirmDialog({
    title: 'ลูกค้าตกลง',
    message: `${q.project_id ? 'ผูกกับ Project ที่เลือกไว้' : 'สร้าง Project ใหม่ชื่อ "' + (q.title || 'ตามชื่อลูกค้า') + '"'}\nและเพิ่มเงินค้างรับ ${n} งวด รวม ${money(c.total)}`,
    okText: 'ยืนยัน',
  });
  if (!ok) return;
  const { data, error } = await sb.rpc('accept_quotation', { p_id: q.id });
  if (error) return toast(failText(error, 'บันทึกไม่สำเร็จ: '), 'error');
  toast('เยี่ยม! สร้าง Project และเงินค้างรับแล้ว', 'success');
  await refreshProjects();
  // รอให้ปิดหน้ายืนยัน (history.back) เสร็จก่อน ไม่งั้นจะเด้งกลับมาหน้าใบเสนอราคา
  setTimeout(() => openProject(data), 200);
}

async function remove() {
  const ok = await confirmDialog({
    title: 'ลบใบเสนอราคา',
    message: `ลบ ${q.doc_no || 'ใบเสนอราคานี้'} ใช่หรือไม่?${q.status === 'accepted' ? '\nProject และเงินค้างรับที่สร้างไว้แล้วจะยังอยู่' : ''}`,
    okText: 'ลบ', danger: true,
  });
  if (!ok) return;
  const { error } = await sb.from('quotations').delete().eq('id', q.id);
  if (error) return toast(failText(error, 'ลบไม่สำเร็จ: '), 'error');
  dirty = false;
  toast('ลบใบเสนอราคาแล้ว', 'success');
  quotes = [];
  navigate('quotes', { replace: true });
}
