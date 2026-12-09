// ขาย → ราคา (#/prices): ทุกรายการที่เคยเสนอราคา ราคาขาย ต้นทุน ร้าน — แตะดูประวัติแต่ละครั้ง
// ข้อมูลมาจาก quotations.items (ไม่มีตารางแยก) — ใบเสนอราคาที่บันทึกแล้วคือที่มาเดียว
import { icon } from '../icons.js';
import { $, esc, money, emptyState, skeletonRows, errText } from '../ui.js';
import { loadPriceBook, refLineHtml, openPriceHistory, isStale, dateShort } from '../pricebook.js';
import { matchDoc } from './doclists.js';
import { openPriceRefForm } from './priceref.js';

const SORTS = [['recent', 'ล่าสุด'], ['often', 'ใช้บ่อย'], ['stale', 'ทุนเก่า']];
let list = [];
let query = '';
let sort = 'recent';
let bound = false;

export async function renderPrices() {
  const area = $('pricesArea');
  if (!bound) {
    bound = true;
    area.innerHTML = `
      <div class="card list-tools">
        <button type="button" id="priceAdd" class="block">${icon('plus')} เพิ่มรายการราคา</button>
        <label class="sr-only" for="priceSearch">ค้นหารายการ</label>
        <input id="priceSearch" type="search" placeholder="ค้นหารายการ ร้าน ราคา" autocomplete="off" enterkeyhint="search">
        <div class="chips" id="priceSort" role="group" aria-label="เรียงตาม">${SORTS.map(([k, t]) =>
          `<button type="button" class="chip" data-sort="${k}">${esc(t)}</button>`).join('')}</div>
      </div>
      <p class="pb-note">${icon('lock')} รวมจากใบเสนอราคาและรายการราคาที่เพิ่มเอง · ต้นทุนและร้านเห็นเฉพาะในแอป</p>
      <div id="priceList"></div>`;
    $('priceAdd').onclick = () => openPriceRefForm();
    $('priceSearch').oninput = e => { query = e.target.value.trim(); drawPrices(); };
    $('priceSort').onclick = e => { const b = e.target.closest('[data-sort]'); if (b) { sort = b.dataset.sort; drawPrices(); } };
    $('priceList').onclick = e => {
      const b = e.target.closest('[data-price]');
      const x = b && list.find(r => r.key === b.dataset.price);
      if (x) openPriceHistory(x);
    };
  }
  if (!list.length) $('priceList').innerHTML = skeletonRows(4);
  const { list: rows, error } = await loadPriceBook({ withCustomers: true });
  if (error) { $('priceList').innerHTML = `<div class="empty"><p>${esc('โหลดรายการราคาไม่สำเร็จ: ' + errText(error))}</p></div>`; return; }
  list = rows;
  drawPrices();
}

function sorted(rows) {
  if (sort === 'often') return [...rows].sort((a, b) => b.hist.length - a.hist.length);
  if (sort === 'stale') return rows.filter(x => x.costDate !== null && isStale(x.costDate));
  return rows; // pricebook เรียงตามครั้งล่าสุดแล้ว
}

function drawPrices() {
  document.querySelectorAll('#priceSort [data-sort]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.sort === sort)));
  const host = $('priceList');
  if (!list.length) { host.innerHTML = emptyState('ยังไม่มีรายการ — ราคาจะรวมมาที่นี่เองเมื่อบันทึกใบเสนอราคา หรือกด "เพิ่มรายการราคา"'); return; }
  const shown = sorted(list).filter(x => matchDoc(query, [x.desc, x.shop, x.unit, ...x.hist.map(h => h.shop)], [x.min, x.max, x.costDate !== null ? x.cost : null]));
  if (!shown.length) {
    host.innerHTML = `<div class="empty"><p>${esc(query ? `ไม่พบรายการที่ตรงกับ "${query}"` : 'ไม่มีรายการที่ต้นทุนเก่ากว่า 90 วัน')}</p></div>`;
    return;
  }
  host.innerHTML = `<p class="pb-count">${shown.length} รายการ</p><section class="tx-group">${shown.map(x => `
    <button type="button" class="pb-row" data-price="${esc(x.key)}">
      <span class="pb-main"><b>${esc(x.desc)}</b><small class="pb-line">${refLineHtml(x)}</small></span>
      <span class="pb-side">${x.sells ? `<b>${esc(money(Number(x.price) || 0))}</b>` : `<b class="pb-cost">ทุน ${esc(x.costDate !== null ? money(x.cost) : '-')}</b>`}<small>${esc(x.unit || '')}${x.unit ? ' · ' : ''}${esc(dateShort(x.date))}</small></span>
    </button>`).join('')}</section>`;
}
