// ขาย → ราคา (#/prices): ทุกรายการที่เคยเสนอราคา ราคาขาย ต้นทุน ร้าน — แตะดูประวัติแต่ละครั้ง
// ข้อมูลมาจาก quotations.items (ไม่มีตารางแยก) — ใบเสนอราคาที่บันทึกแล้วคือที่มาเดียว
import { icon } from '../icons.js';
import { $, esc, money, emptyState, skeletonRows, errText } from '../ui.js';
import { loadPriceBook, openPriceHistory, isStale, ageText, stockTagHtml } from '../pricebook.js';
import { matchDoc } from './doclists.js';
import { openPriceRefForm } from './priceref.js';

const SORTS = [['recent', 'ล่าสุด'], ['often', 'ใช้บ่อย'], ['stale', 'ทุนเก่า']];
const staleOf = x => x.costDate !== null && isStale(x.costDate);
let list = [];
let query = '';
let sort = 'recent';
let bound = false;

export async function renderPrices() {
  const area = $('pricesArea');
  if (!bound) {
    bound = true;
    area.innerHTML = `
      <div class="card pb-tools">
        <div class="search-add">
          <label class="sr-only" for="priceSearch">ค้นหารายการ</label>
          <input id="priceSearch" type="search" placeholder="ค้นหารายการ" autocomplete="off" enterkeyhint="search">
          <button type="button" id="priceAdd" class="add-btn">${icon('plus')} เพิ่ม</button>
        </div>
        <div class="segmented pb-sort" id="priceSort" role="group" aria-label="เรียงตาม">${SORTS.map(([k, t]) =>
          `<button type="button" data-sort="${k}">${esc(t)}<span data-sort-n></span></button>`).join('')}</div>
      </div>
      <div id="priceList"></div>
      <p class="pb-note">${icon('lock')} รวมจากใบเสนอราคาและรายการราคาที่เพิ่มเอง · ต้นทุนและร้านเห็นเฉพาะในแอป ลูกค้าไม่เห็น</p>`;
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
  if (sort === 'stale') return rows.filter(staleOf);
  return rows; // pricebook เรียงตามครั้งล่าสุดแล้ว
}

// % กำไรจากราคาขายล่าสุดกับทุนล่าสุด
function marginOf(x) {
  if (!x.sells || x.costDate === null || !(Number(x.price) > 0)) return null;
  return Math.round((Number(x.price) - x.cost) / Number(x.price) * 100);
}

// แถวรายการ: ชื่อ + % กำไร / ขายล่าสุด · ทุนล่าสุด / ร้าน จำนวนครั้ง เตือนทุนเก่า
function rowHtml(x) {
  const m = marginOf(x);
  const per = x.unit ? ' / ' + esc(x.unit) : '';
  const meta = [
    x.sells ? `เสนอ ${x.sells} ครั้ง` : '',
    x.sells > 1 && x.max - x.min >= 0.005 ? `ช่วง ${money(x.min)}–${money(x.max).replace(/^\s*฿\s*/, '')}` : '',
    x.shop,
  ].filter(Boolean).map(esc).join(' · ');
  return `<button type="button" class="pb-row" data-price="${esc(x.key)}">
    <span class="pb-name"><b>${esc(x.desc)}</b>${m === null ? '' : `<span class="pb-margin${m < 0 ? ' is-loss' : ''}">กำไร ${m}%</span>`}</span>
    <span class="pb-figs">
      <span><small>ขายล่าสุด${per}</small>${x.sells ? `<b>${esc(money(Number(x.price) || 0))}</b>` : '<b class="pb-none">ยังไม่เคยขาย</b>'}</span>
      <span><small>ทุนล่าสุด${per}</small>${x.costDate !== null ? `<b>${esc(money(x.cost))}</b>` : '<b class="pb-none">ยังไม่ใส่ทุน</b>'}</span>
    </span>
    ${meta ? `<small class="pb-meta">${meta}</small>` : ''}
    ${stockTagHtml(x)}
    ${staleOf(x) ? `<small class="pb-stale">${icon('alert')} ทุนเก่า ${esc(ageText(x.costDate))} — เช็กราคาใหม่</small>` : ''}
  </button>`;
}

function drawPrices() {
  document.querySelectorAll('#priceSort [data-sort]').forEach(b => b.setAttribute('aria-pressed', String(b.dataset.sort === sort)));
  const nStale = list.filter(staleOf).length;
  const n = document.querySelector('#priceSort [data-sort="stale"] [data-sort-n]');
  if (n) n.textContent = nStale ? ` ${nStale}` : '';
  const host = $('priceList');
  if (!list.length) { host.innerHTML = emptyState('ยังไม่มีรายการ — ราคาจะรวมมาที่นี่เองเมื่อบันทึกใบเสนอราคา หรือกด "เพิ่ม"'); return; }
  const shown = sorted(list).filter(x => matchDoc(query, [x.desc, x.shop, x.unit, ...x.hist.map(h => h.shop)], [x.sells ? x.min : null, x.sells ? x.max : null, x.costDate !== null ? x.cost : null]));
  if (!shown.length) {
    host.innerHTML = `<div class="empty"><p>${esc(query ? `ไม่พบรายการที่ตรงกับ "${query}"` : 'ไม่มีรายการที่ต้นทุนเก่ากว่า 90 วัน')}</p></div>`;
    return;
  }
  host.innerHTML = `<p class="pb-count">${shown.length} รายการ · แตะเพื่อดูประวัติราคา</p><div class="pb-list">${shown.map(rowHtml).join('')}</div>`;
}
