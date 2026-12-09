// สมุดราคา: รวมทุกรายการที่เคยเสนอราคา (จาก quotations.items) เป็นรายการละ 1 แถว พร้อมประวัติ
// ใช้ทั้งคำแนะนำตอนพิมพ์ชื่อรายการ (quotes.js) และหน้า ขาย → ราคา (pages/prices.js)
// ข้อมูลต้นทุน / ร้าน / ลิงก์ / ไฟล์ ใช้ภายในเท่านั้น
import { sb } from './supabase.js';
import { icon } from './icons.js';
import { esc, money, parseDate, toast, openSheet, closeSheet } from './ui.js';
import { openRef, safeUrl, urlHost, isPdfRef } from './quoteref.js';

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

// แถวใบเสนอราคา → สมุดราคา (เรียงรายการตามครั้งล่าสุดที่ใช้)
export function buildPriceBook(rows, custNames = new Map()) {
  const sorted = [...(rows || [])].sort((a, b) =>
    String(b.issue_date || '').localeCompare(String(a.issue_date || '')) || String(b.created_at || '').localeCompare(String(a.created_at || '')));
  const book = new Map();
  for (const row of sorted) {
    for (const it of row.items || []) {
      const desc = String(it.desc || '').trim();
      const key = itemKey(desc);
      if (!key) continue;
      let e = book.get(key);
      if (!e) {
        e = { key, desc, unit: it.unit || '', price: it.price ?? '', cost: '', shop: '', url: '', file: '', file_name: '',
          date: row.issue_date, costDate: null, refDate: null, min: Infinity, max: -Infinity, hist: [] };
        book.set(key, e);
      }
      const h = {
        qid: row.id, doc_no: row.doc_no || '', status: row.status || '', customer: custNames.get(row.customer_id) || '',
        date: row.issue_date, qty: num(it.qty), unit: it.unit || '', price: num(it.price),
        cost: hasVal(it.cost) ? num(it.cost) : null,
        shop: String(it.ref_shop || '').trim(), url: String(it.ref_url || '').trim(), file: it.ref_file || '', file_name: it.ref_file_name || '',
      };
      e.hist.push(h);
      e.min = Math.min(e.min, h.price);
      e.max = Math.max(e.max, h.price);
      // ต้นทุนล่าสุดที่มีจริง (ไม่จำเป็นต้องเป็นใบล่าสุด)
      if (h.cost !== null && e.costDate === null) { e.cost = h.cost; e.costDate = h.date || ''; }
      // แหล่งอ้างอิงล่าสุดที่มี
      if ((h.shop || h.url || h.file) && e.refDate === null) {
        Object.assign(e, { shop: h.shop, url: h.url, file: h.file, file_name: h.file_name, refDate: h.date || '' });
      }
    }
  }
  return [...book.values()];
}

// โหลดจาก Supabase · คืน { list, error }
export async function loadPriceBook({ withCustomers = false } = {}) {
  const [{ data, error }, cust] = await Promise.all([
    sb.from('quotations').select('id,doc_no,customer_id,status,issue_date,created_at,items').order('created_at', { ascending: false }).limit(LIMIT),
    withCustomers ? sb.from('customers').select('id,name') : Promise.resolve({ data: [] }),
  ]);
  if (error) return { list: [], error };
  const names = new Map((cust.data || []).map(c => [c.id, c.name]));
  return { list: buildPriceBook(data, names), error: null };
}

// ช่วงราคาขาย เช่น "฿1,200.00" หรือ "฿1,000.00–1,200.00"
export function rangeText(e) {
  if (!e.hist.length) return '';
  if (Math.abs(e.max - e.min) < 0.005) return money(e.max);
  return money(e.min) + '–' + money(e.max).replace(/^\s*฿\s*/, '');
}

const marginOf = (price, cost) => price > 0 && cost !== null ? Math.round((price - cost) / price * 100) : null;

// สรุปสั้น ๆ ใต้ชื่อรายการ (ใช้ในคำแนะนำและหน้าราคา)
export function refLineHtml(e) {
  const parts = [`ขาย ${esc(rangeText(e))}${e.hist.length > 1 ? ` (${e.hist.length} ครั้ง)` : ''}`];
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

function histRowHtml(h) {
  const m = marginOf(h.price, h.cost);
  const url = safeUrl(h.url);
  const links = [
    url ? `<a class="pb-link" href="${esc(url)}" target="_blank" rel="noopener">${icon('link')} ${esc(urlHost(h.url) || 'ลิงก์')}</a>` : '',
    h.file ? `<button type="button" class="pb-link" data-ref-file="${esc(h.file)}">${icon('clip')} ${esc(h.file_name || (isPdfRef(h.file) ? 'ไฟล์ PDF' : 'รูปใบเสนอราคา'))}</button>` : '',
  ].join('');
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
      <div><small>ราคาขาย</small><b>${esc(rangeText(e))}</b></div>
      <div><small>ทุนล่าสุด</small><b>${e.costDate !== null ? esc(money(e.cost)) : '-'}</b>${e.costDate ? `<small class="${stale ? 'pb-stale' : 'muted'}">${stale ? icon('alert') + ' ' : ''}${esc(dateShort(e.costDate))}</small>` : ''}</div>
    </div>
    ${stale ? `<p class="pb-warn">${icon('alert')} ต้นทุนนี้เก่ากว่า ${STALE_DAYS} วัน ควรเช็กราคากับร้านอีกครั้ง</p>` : ''}
    <ul class="pb-hist-list">${e.hist.map(histRowHtml).join('')}</ul>`, { title: e.desc, guard: false });
  sheet.querySelector('.pb-hist-list').addEventListener('click', ev => {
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
