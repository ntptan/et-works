// สมุดราคา: รวมทุกรายการที่เคยเสนอราคา (จาก quotations.items) เป็นรายการละ 1 แถว พร้อมประวัติ
// ใช้ทั้งคำแนะนำตอนพิมพ์ชื่อรายการ (quotes.js) และหน้า ขาย → ราคา (pages/prices.js)
// ข้อมูลต้นทุน / ร้าน / ลิงก์ / ไฟล์ ใช้ภายในเท่านั้น
import { sb } from './supabase.js';
import { icon } from './icons.js';
import { esc, money, parseDate, toast, openSheet, closeSheet } from './ui.js';
import { openRef, safeUrl, urlHost, isPdfRef } from './quoteref.js';
import { stockInMoves, loadStock, fmtQty } from './stock.js';

export const STALE_DAYS = 90; // ต้นทุนเก่ากว่านี้ → เตือนให้เช็กราคาใหม่
const LIMIT = 500;            // ใบล่าสุดที่เอามารวม

const num = v => { const n = Number(String(v ?? '').replace(/,/g, '')); return Number.isFinite(n) ? n : 0; };
const hasVal = v => v !== undefined && v !== null && String(v).trim() !== '';
export const itemKey = desc => String(desc || '').trim().replace(/\s+/g, ' ').toLowerCase();

export function daysAgo(iso) {
  if (!iso) return Infinity;
  const d = new Date(String(iso).slice(0, 10) + 'T12:00:00');
  return Math.floor((Date.now() - d.getTime()) / 864e5);
}
export function ageText(iso) {
  const d = daysAgo(iso);
  if (!Number.isFinite(d)) return '';
  if (d < 1) return 'วันนี้';
  if (d < 31) return d + ' วันก่อน';
  if (d < 365) return Math.floor(d / 30) + ' เดือนก่อน';
  return Math.floor(d / 365) + ' ปีก่อน';
}
// วันที่สั้นไม่มีชื่อวัน เช่น "1 พ.ย. 69"
export const dateShort = iso => iso ? parseDate(String(iso).slice(0, 10)).toLocaleDateString('th-TH', { day: 'numeric', month: 'short', year: '2-digit' }) : '';
export const isStale = iso => daysAgo(iso) > STALE_DAYS;

// แถวใบเสนอราคา + ราคาจากซัพ (price_refs) → สมุดราคา (เรียงรายการตามครั้งล่าสุด)
// h = หนึ่งครั้งในประวัติ: จากใบเสนอราคา (qid, price) หรือจากซัพ (sup = id ของ price_refs, price = null)
// stockIns = การรับของเข้าสต็อก (stock_moves kind 'in' + stock_items) → เป็นประวัติทุนด้วย (h.stock)
export function buildPriceBook(rows, custNames = new Map(), sups = [], stockIns = []) {
  const events = [];
  for (const row of rows || []) {
    for (const it of row.items || []) {
      const desc = String(it.desc || '').trim();
      if (!desc) continue;
      events.push({ desc, at: row.created_at || '',
        qid: row.id, doc_no: row.doc_no || '', status: row.status || '', customer: custNames.get(row.customer_id) || '',
        date: row.issue_date, qty: num(it.qty), unit: it.unit || '', price: num(it.price),
        cost: hasVal(it.cost) ? num(it.cost) : null,
        shop: String(it.ref_shop || '').trim(), url: String(it.ref_url || '').trim(), file: it.ref_file || '', file_name: it.ref_file_name || '' });
    }
  }
  for (const r of sups || []) {
    const desc = String(r.item || '').trim();
    if (!desc) continue;
    events.push({ desc, at: r.created_at || '', sup: r.id, row: r,
      date: r.quoted_on, qty: null, unit: r.unit || '', price: null,
      cost: hasVal(r.cost) ? num(r.cost) : null, note: r.note || '',
      shop: String(r.shop || '').trim(), url: String(r.url || '').trim(), file: r.file_path || '', file_name: r.file_name || '' });
  }
  for (const m of stockIns || []) {
    const desc = String(m.stock_items?.name || '').trim();
    if (!desc) continue;
    events.push({ desc, at: m.created_at || '', stock: m.id,
      date: m.moved_on, qty: num(m.qty), unit: m.stock_items?.unit || '', price: null,
      cost: num(m.unit_cost) > 0 ? num(m.unit_cost) : null, note: m.note || '',
      shop: String(m.shop || '').trim(), url: '', file: '', file_name: '' });
  }
  events.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(b.at).localeCompare(String(a.at)));
  const book = new Map();
  for (const h of events) {
    const key = itemKey(h.desc);
    let e = book.get(key);
    if (!e) {
      e = { key, desc: h.desc, unit: h.unit, price: '', cost: '', shop: '', url: '', file: '', file_name: '',
        date: h.date, costDate: null, refDate: null, min: Infinity, max: -Infinity, sells: 0, sups: 0, hist: [] };
      book.set(key, e);
    }
    e.hist.push(h);
    if (!e.unit && h.unit) e.unit = h.unit;
    if (h.price !== null) {
      if (!e.sells) e.price = h.price; // ราคาขายล่าสุด
      e.sells++;
      e.min = Math.min(e.min, h.price);
      e.max = Math.max(e.max, h.price);
    } else e.sups++;
    // ต้นทุนล่าสุดที่มีจริง (ไม่จำเป็นต้องเป็นครั้งล่าสุด)
    if (h.cost !== null && e.costDate === null) { e.cost = h.cost; e.costDate = h.date || ''; }
    // แหล่งอ้างอิงล่าสุดที่มี
    if ((h.shop || h.url || h.file) && e.refDate === null) {
      Object.assign(e, { shop: h.shop, url: h.url, file: h.file, file_name: h.file_name, refDate: h.date || '' });
    }
  }
  return [...book.values()];
}

// ตาราง price_refs ยังไม่มี (ยังไม่รัน migration) → ใช้เฉพาะใบเสนอราคา
const noPriceRefs = error => /price_refs/.test(error?.message || '') && /exist|schema cache/i.test(error?.message || '');

// โหลดจาก Supabase · คืน { list, error }
export async function loadPriceBook({ withCustomers = false } = {}) {
  const [{ data, error }, cust, sup, stock, items] = await Promise.all([
    sb.from('quotations').select('id,doc_no,customer_id,status,issue_date,created_at,items').order('created_at', { ascending: false }).limit(LIMIT),
    withCustomers ? sb.from('customers').select('id,name') : Promise.resolve({ data: [] }),
    sb.from('price_refs').select('*').order('quoted_on', { ascending: false }).limit(LIMIT),
    stockInMoves(LIMIT),   // ยังไม่มีตารางสต็อก / ไม่ใช่ Admin → ข้ามไป
    loadStock(),           // จำนวนคงเหลือ → ป้าย "มีในสต็อก"
  ]);
  if (error) return { list: [], error };
  if (sup.error && !noPriceRefs(sup.error)) return { list: [], error: sup.error };
  const names = new Map((cust.data || []).map(c => [c.id, c.name]));
  const list = buildPriceBook(data, names, sup.data || [], stock.error ? [] : stock.list);
  if (!items.error) {
    const byKey = new Map(items.list.map(x => [itemKey(x.name), x]));
    list.forEach(e => { e.inStock = byKey.get(e.key) || null; });
  }
  return { list, error: null };
}

// ช่วงราคาขาย เช่น "฿1,200.00" หรือ "฿1,000.00–1,200.00"
export function rangeText(e) {
  if (!e.sells) return '';
  if (Math.abs(e.max - e.min) < 0.005) return money(e.max);
  return money(e.min) + '–' + money(e.max).replace(/^\s*฿\s*/, '');
}

const marginOf = (price, cost) => price > 0 && cost !== null ? Math.round((price - cost) / price * 100) : null;

// สรุปสั้น ๆ ใต้ชื่อรายการ (ใช้ในคำแนะนำและหน้าราคา)
export function refLineHtml(e) {
  const parts = [e.sells ? `ขาย ${esc(rangeText(e))}${e.sells > 1 ? ` (${e.sells} ครั้ง)` : ''}` : 'ยังไม่เคยเสนอ'];
  if (e.costDate !== null) {
    parts.push(`ทุน ${esc(money(e.cost))}`);
  }
  if (e.shop) parts.push(esc(e.shop));
  const stale = e.costDate !== null && isStale(e.costDate)
    ? `<span class="pb-stale">${icon('alert')} ทุนเก่า ${esc(ageText(e.costDate))}</span>` : '';
  return parts.join(' · ') + stale;
}

// ---------- ประวัติของรายการ (sheet) ----------
const STATUS = { draft: 'ร่าง', sent: 'ส่งแล้ว', accepted: 'ตกลง', rejected: 'ไม่ผ่าน' };

function linksHtml(h) {
  const url = safeUrl(h.url);
  return [
    url ? `<a class="pb-link" href="${esc(url)}" target="_blank" rel="noopener">${icon('link')} ${esc(urlHost(h.url) || 'ลิงก์')}</a>` : '',
    h.file ? `<button type="button" class="pb-link" data-ref-file="${esc(h.file)}">${icon('clip')} ${esc(h.file_name || (isPdfRef(h.file) ? 'ไฟล์ PDF' : 'รูปใบเสนอราคา'))}</button>` : '',
  ].join('');
}

// ครั้งที่บันทึกเป็น "ราคาจากซัพ" (ยังไม่ได้เสนอลูกค้า) — แก้/ลบได้
function supRowHtml(h) {
  const links = linksHtml(h);
  return `<li class="pb-hist is-sup">
    <div class="pb-hist-top">
      <b>เพิ่มเอง</b><small>${esc(dateShort(h.date))}</small>
      <button type="button" class="small secondary pb-edit" data-edit-sup="${esc(h.sup)}">${icon('edit')} แก้ไข</button>
    </div>
    <dl class="pb-nums">
      <div><dt>ทุน/หน่วย</dt><dd>${h.cost === null ? '<span class="muted">-</span>' : esc(money(h.cost))}</dd></div>
      <div><dt>หน่วย</dt><dd>${esc(h.unit || '-')}</dd></div>
    </dl>
    ${h.shop || h.note ? `<small class="muted">${esc([h.shop ? 'ซื้อจาก ' + h.shop : '', h.note].filter(Boolean).join(' · '))}</small>` : ''}
    ${links ? `<div class="pb-links">${links}</div>` : ''}
  </li>`;
}

// ป้ายจำนวนในสต็อก (ไม่มีในสต็อก = '')
export function stockTagText(e) {
  const x = e?.inStock;
  if (!x) return '';
  return Number(x.qty) > 0 ? `มีในสต็อก ${fmtQty(x.qty)}${x.unit ? ' ' + x.unit : ''}` : 'สต็อกหมด';
}
export function stockTagHtml(e) {
  const t = stockTagText(e);
  return t ? `<span class="pb-stock${Number(e.inStock.qty) > 0 ? '' : ' is-out'}">${icon('box')} ${esc(t)}</span>` : '';
}

// เปิดประวัติราคาจากชื่อของ (ใช้จากหน้าสต็อก)
export async function openPriceHistoryFor(name) {
  const { list, error } = await loadPriceBook({ withCustomers: true });
  if (error) return toast('โหลดประวัติราคาไม่สำเร็จ', 'error');
  const e = list.find(x => x.key === itemKey(name));
  if (!e) return toast(`ยังไม่มีประวัติราคาของ "${name}"`, 'info');
  openPriceHistory(e);
}

// ครั้งที่รับของเข้าสต็อก (แก้ที่หน้า งาน → สต็อก)
function stockRowHtml(h) {
  return `<li class="pb-hist is-sup">
    <div class="pb-hist-top"><b>รับเข้าสต็อก</b><small>${esc(dateShort(h.date))}</small></div>
    <dl class="pb-nums">
      <div><dt>ทุน/หน่วย</dt><dd>${h.cost === null ? '<span class="muted">-</span>' : esc(money(h.cost))}</dd></div>
      <div><dt>จำนวน</dt><dd>${esc(String(h.qty))} ${esc(h.unit || '')}</dd></div>
    </dl>
    ${h.shop || h.note ? `<small class="muted">${esc([h.shop ? 'ซื้อจาก ' + h.shop : '', h.note].filter(Boolean).join(' · '))}</small>` : ''}
  </li>`;
}

function histRowHtml(h) {
  if (h.sup) return supRowHtml(h);
  if (h.stock) return stockRowHtml(h);
  const m = marginOf(h.price, h.cost);
  const links = linksHtml(h);
  return `<li class="pb-hist">
    <div class="pb-hist-top">
      <a href="#/quote?id=${encodeURIComponent(h.qid)}" data-go-quote><b>${esc(h.doc_no || 'ฉบับร่าง')}</b></a>
      <small>${esc([dateShort(h.date), h.customer].filter(Boolean).join(' · '))}</small>
      ${h.status ? `<span class="chip pb-st pb-st-${esc(h.status)}">${esc(STATUS[h.status] || h.status)}</span>` : ''}
    </div>
    <dl class="pb-nums">
      <div><dt>ขาย/หน่วย</dt><dd>${esc(money(h.price))}</dd></div>
      <div><dt>ทุน/หน่วย</dt><dd>${h.cost === null ? '<span class="muted">-</span>' : esc(money(h.cost))}</dd></div>
      <div><dt>กำไร</dt><dd class="${m !== null && m < 0 ? 'is-loss' : 'is-gain'}">${m === null ? '<span class="muted">-</span>' : m + '%'}</dd></div>
    </dl>
    <small class="muted">${esc(String(h.qty))} ${esc(h.unit || '')}${h.shop ? ' · ซื้อจาก ' + esc(h.shop) : ''}</small>
    ${links ? `<div class="pb-links">${links}</div>` : ''}
  </li>`;
}

export function openPriceHistory(e) {
  const stale = e.costDate !== null && isStale(e.costDate);
  const sheet = openSheet(`
    <div class="pb-sum">
      <div><small>ราคาขาย</small><b>${e.sells ? esc(rangeText(e)) : '-'}</b></div>
      <div><small>ทุนล่าสุด</small><b>${e.costDate !== null ? esc(money(e.cost)) : '-'}</b>${e.costDate ? `<small class="${stale ? 'pb-stale' : 'muted'}">${stale ? icon('alert') + ' ' : ''}${esc(dateShort(e.costDate))}</small>` : ''}</div>
    </div>
    ${e.inStock ? `<button type="button" class="secondary block pb-stock-btn" data-open-stock>${icon('box')} ${esc(stockTagText(e))}<span>ดูในสต็อก ${icon('chev')}</span></button>` : ''}
    ${stale ? `<p class="pb-warn">${icon('alert')} ต้นทุนนี้เก่ากว่า ${STALE_DAYS} วัน ควรเช็กราคากับร้านอีกครั้ง</p>` : ''}
    <ul class="pb-hist-list">${e.hist.map(histRowHtml).join('')}</ul>
    <button type="button" class="secondary block pb-add" data-add-sup>${icon('plus')} เพิ่มราคาของรายการนี้</button>`, { title: e.desc, guard: false });
  // ฟอร์มราคาซัพโหลดตอนใช้ (กัน import วนกัน)
  const form = fn => import('./pages/priceref.js').then(fn).catch(err => toast('เปิดฟอร์มไม่ได้: ' + err.message, 'error'));
  sheet.querySelector('[data-open-stock]')?.addEventListener('click', () =>
    import('./pages/stock.js').then(m => m.openStockItem(e.inStock)).catch(err => toast('เปิดสต็อกไม่ได้: ' + err.message, 'error')));
  sheet.querySelector('[data-add-sup]').onclick = () => form(m => m.openPriceRefForm(null, { item: e.desc, unit: e.unit }));
  sheet.querySelector('.pb-hist-list').addEventListener('click', ev => {
    const ed = ev.target.closest('[data-edit-sup]');
    if (ed) { const h = e.hist.find(x => x.sup === ed.dataset.editSup); if (h) form(m => m.openPriceRefForm(h.row)); return; }
    const f = ev.target.closest('[data-ref-file]');
    if (f) { openRef(f.dataset.refFile).catch(err => toast('เปิดไฟล์ไม่ได้: ' + err.message, 'error')); return; }
    const a = ev.target.closest('[data-go-quote]');
    if (!a) return;
    // ปิด sheet ก่อน (sheet ใช้ history) แล้วค่อยไปหน้าใบเสนอราคา
    ev.preventDefault();
    const href = a.getAttribute('href');
    closeSheet();
    setTimeout(() => { location.hash = href; }, 150);
  });
}
