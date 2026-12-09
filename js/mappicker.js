// เลือกสถานที่จากแผนที่ (OpenStreetMap + Leaflet) สำหรับฟอร์มงาน
// - ค้นหาชื่อสถานที่/ที่อยู่ (Nominatim), วางพิกัดหรือลิงก์ Google Maps, หรือใช้ตำแหน่งตอนนี้
// - เลื่อนแผนที่ให้หมุดกลางจอตรงจุดที่ต้องการ → ได้พิกัดไปเก็บใน work_schedules.site_lat/site_lng
// - โหลด Leaflet จาก CDN เฉพาะตอนเปิดแผนที่ครั้งแรก (มี SRI กันไฟล์ถูกแก้)
import { esc } from './ui.js';
import { icon } from './icons.js';

const LEAFLET = {
  js: 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.js',
  jsSri: 'sha256-20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=',
  css: 'https://cdn.jsdelivr.net/npm/leaflet@1.9.4/dist/leaflet.css',
  cssSri: 'sha256-p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=',
};
const TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
const SEARCH_URL = 'https://nominatim.openstreetmap.org/search';
const PHOTON_URL = 'https://photon.komoot.io/api/';
const THAILAND = { lat: 13.7563, lng: 100.5018, zoom: 6 };

// ---------- ลิงก์เปิดแผนที่ ----------
// มีพิกัด → เปิดตรงหมุด · ไม่มี → ค้นจากชื่อสถานที่ (แบบเดิม)
export function mapsUrl(j) {
  if (j?.site_lat != null && j?.site_lng != null) {
    return `https://www.google.com/maps/search/?api=1&query=${j.site_lat},${j.site_lng}`;
  }
  return j?.work_site ? `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(j.work_site)}` : '';
}

// ---------- อ่านพิกัดจากข้อความ ----------
// รับได้: "13.7563, 100.5018" · ลิงก์ Google Maps ที่มี @lat,lng / q=lat,lng / !3dlat!4dlng
export function parseCoords(text) {
  const s = decodeURIComponent(String(text || '')).trim();
  const num = '(-?\\d{1,3}(?:\\.\\d+)?)';
  const patterns = [
    new RegExp(`!3d${num}!4d${num}`),
    new RegExp(`@${num},${num}`),
    new RegExp(`[?&](?:q|query|ll|destination)=${num},\\s*${num}`),
    new RegExp(`^${num}\\s*,\\s*${num}$`),
  ];
  for (const re of patterns) {
    const m = s.match(re);
    if (!m) continue;
    const lat = Number(m[1]), lng = Number(m[2]);
    if (Math.abs(lat) <= 90 && Math.abs(lng) <= 180) return { lat, lng };
  }
  return null;
}

export function coordText(loc) {
  return loc ? `${loc.lat.toFixed(5)}, ${loc.lng.toFixed(5)}` : '';
}

// ---------- ค้นหาสถานที่ ----------
// 1) Photon (komoot) — ค้นชื่อไม่ครบ/ภาษาอังกฤษได้ดี เช่น "Aisin" · 2) ไม่เจอค่อยลอง Nominatim
// ทั้งคู่ใช้ข้อมูล OpenStreetMap ฟรี (ห้ามยิงถี่ — ค้นเมื่อกดปุ่มเท่านั้น)
const TH_BBOX = '97.3,5.6,105.7,20.5';
let lastSearchAt = 0;
async function politeFetch(url) {
  const wait = lastSearchAt + 1100 - Date.now();
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  lastSearchAt = Date.now();
  const res = await fetch(url, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error('search ' + res.status);
  return res.json();
}
const okRow = r => Number.isFinite(r.lat) && Number.isFinite(r.lng);

async function searchPhoton(q) {
  const data = await politeFetch(`${PHOTON_URL}?limit=8&bbox=${TH_BBOX}&q=${encodeURIComponent(q)}`);
  return (data.features || [])
    .filter(f => !f.properties?.countrycode || f.properties.countrycode === 'TH')
    .map(f => {
      const pr = f.properties || {};
      const area = [pr.street, pr.district, pr.city || pr.county, pr.state].filter(Boolean);
      return { name: pr.name || area[0] || q, address: [...new Set(area)].join(', '), lat: f.geometry?.coordinates?.[1], lng: f.geometry?.coordinates?.[0] };
    }).filter(okRow).slice(0, 6);
}

async function searchNominatim(q) {
  const rows = await politeFetch(`${SEARCH_URL}?format=jsonv2&limit=6&countrycodes=th&accept-language=th&q=${encodeURIComponent(q)}`);
  return rows.map(r => ({
    name: r.name || String(r.display_name || '').split(',')[0],
    address: r.display_name || '',
    lat: Number(r.lat), lng: Number(r.lon),
  })).filter(okRow);
}

export async function searchPlaces(q) {
  let rows = [], failed = 0;
  try { rows = await searchPhoton(q); } catch { failed++; }
  if (!rows.length) { try { rows = await searchNominatim(q); } catch { failed++; } }
  if (!rows.length && failed === 2) throw new Error('search failed');
  return rows;
}

export function googleSearchUrl(q) {
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(q)}`;
}

// ---------- โหลด Leaflet ----------
let leafletPromise = null;
export function loadLeaflet() {
  if (window.L) return Promise.resolve(window.L);
  if (leafletPromise) return leafletPromise;
  leafletPromise = new Promise((resolve, reject) => {
    const css = document.createElement('link');
    Object.assign(css, { rel: 'stylesheet', href: LEAFLET.css, integrity: LEAFLET.cssSri, crossOrigin: 'anonymous' });
    document.head.appendChild(css);
    const js = document.createElement('script');
    Object.assign(js, { src: LEAFLET.js, integrity: LEAFLET.jsSri, crossOrigin: 'anonymous' });
    js.onload = () => window.L ? resolve(window.L) : reject(new Error('leaflet missing'));
    js.onerror = () => { leafletPromise = null; js.remove(); reject(new Error('leaflet load failed')); };
    document.head.appendChild(js);
  });
  return leafletPromise;
}

// ---------- ตัวเลือกแผนที่ ----------
// mountMapPicker(box, { initial, query, onChange(loc), onName(name) }) → { destroy }
export function mountMapPicker(box, { initial = null, query = '', onChange, onName, onDone } = {}) {
  box.innerHTML = `<div class="map-picker">
    <div class="map-search" role="search">
      <input type="search" name="q" enterkeyhint="search" autocomplete="off"
        placeholder="ค้นหาชื่อสถานที่ หรือวางลิงก์ Google Maps" aria-label="ค้นหาสถานที่" value="${esc(query)}">
      <button type="button" class="secondary" data-search>ค้นหา</button>
    </div>
    <p class="map-msg muted" role="status"></p>
    <ul class="map-results" hidden></ul>
    <div class="map-canvas">
      <div class="map-el" aria-label="แผนที่ เลื่อนให้หมุดตรงสถานที่"></div>
      <span class="map-crosshair">${icon('pin')}</span>
    </div>
    <p class="field-hint">แตะหรือเลื่อนแผนที่ให้หมุดแดงตรงหน้างาน</p>
    <div class="map-tools">
      <button type="button" class="secondary" data-locate>${icon('pin')} ตำแหน่งตอนนี้</button>
      <button type="button" class="secondary" data-done>เสร็จ</button>
    </div>
  </div>`;
  const $ = sel => box.querySelector(sel);
  const msg = (text, bad = false) => { $('.map-msg').textContent = text; $('.map-msg').classList.toggle('error', bad); };
  let map = null, alive = true;
  $('[data-done]').onclick = () => onDone?.();

  // ย้ายแผนที่ไปจุดใหม่ แล้วถือว่าเลือกจุดนั้น
  function goTo(loc, zoom = 17) {
    if (map) map.setView([loc.lat, loc.lng], zoom);
    choose(loc);
  }
  function choose(loc) {
    onChange?.(loc);
  }

  // ค้นหา: พิกัด/ลิงก์ → ไปเลย · ข้อความ → Nominatim
  // ค้นไม่เจอ: แนะนำให้หาใน Google Maps แล้วคัดลอกพิกัดกลับมาวาง
  function notFound(q) {
    const el = $('.map-msg');
    el.classList.add('error');
    el.innerHTML = `ไม่พบ "${esc(q)}" ในแผนที่นี้ ลองได้ 2 ทาง:
      <span class="map-help">1. ค้นชื่อตำบล/อำเภอ แล้วเลื่อนแผนที่ให้หมุดตรงหน้างาน</span>
      <span class="map-help">2. <a href="${googleSearchUrl(q)}" target="_blank" rel="noopener">ค้นใน Google Maps ↗</a> → กดค้างที่หน้างาน → คัดลอกตัวเลขพิกัด (เช่น 13.65, 100.68) → กลับมาวางในช่องค้นหา</span>`;
  }

  // (อยู่ในฟอร์มงาน จึงใช้ div + Enter แทน <form> ซ้อน)
  const input = $('.map-search input');
  input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); search(); } });
  $('[data-search]').onclick = search;
  async function search() {
    const q = $('.map-search input').value.trim();
    const list = $('.map-results');
    list.hidden = true;
    if (!q) return msg('พิมพ์ชื่อสถานที่ก่อน');
    const coords = parseCoords(q);
    if (coords) { msg('ปักหมุดตามพิกัดแล้ว'); return goTo(coords); }
    if (/^https?:\/\/(maps\.app\.goo\.gl|goo\.gl)\//i.test(q)) {
      return msg('ลิงก์แบบย่ออ่านพิกัดไม่ได้ — ในแอป Google Maps กดค้างที่จุดนั้น แล้วคัดลอกตัวเลขพิกัดมาวางแทน', true);
    }
    msg('กำลังค้นหา…');
    try {
      const rows = await searchPlaces(q);
      if (!alive) return;
      if (!rows.length) return notFound(q);
      msg(`พบ ${rows.length} แห่ง แตะเพื่อเลือก`);
      list.innerHTML = rows.map((r, i) => `<li><button type="button" data-i="${i}">
        <b>${esc(r.name)}</b><small>${esc(r.address)}</small></button></li>`).join('');
      list.hidden = false;
      list.onclick = ev => {
        const r = rows[ev.target.closest('[data-i]')?.dataset.i];
        if (!r) return;
        list.hidden = true;
        msg('เลือกแล้ว — เลื่อนแผนที่ปรับหมุดให้ตรงได้');
        goTo(r);
        onName?.(r.name);
      };
    } catch {
      if (alive) msg('ค้นหาไม่สำเร็จ ตรวจสอบอินเทอร์เน็ตแล้วลองใหม่', true);
    }
  }

  $('[data-locate]').onclick = () => {
    if (!navigator.geolocation) return msg('เครื่องนี้หาตำแหน่งไม่ได้', true);
    msg('กำลังหาตำแหน่ง…');
    navigator.geolocation.getCurrentPosition(
      pos => { if (!alive) return; msg('ใช้ตำแหน่งตอนนี้แล้ว'); goTo({ lat: pos.coords.latitude, lng: pos.coords.longitude }); },
      err => { if (alive) msg(err.code === 1 ? 'ไม่ได้อนุญาตให้ใช้ตำแหน่ง — เปิดสิทธิ์ตำแหน่งให้เบราว์เซอร์ในการตั้งค่ามือถือ' : 'หาตำแหน่งไม่ได้ ลองใหม่อีกครั้ง', true); },
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 });
  };

  loadLeaflet().then(L => {
    if (!alive) return;
    const start = initial || THAILAND;
    map = L.map($('.map-el'), { zoomControl: true, attributionControl: true })
      .setView([start.lat, start.lng], initial ? 17 : THAILAND.zoom);
    L.tileLayer(TILES, { maxZoom: 19, attribution: '&copy; OpenStreetMap' }).addTo(map);
    // ผู้ใช้เลื่อน/ซูมเอง → หมุดกลางจอคือจุดที่เลือก (ไม่นับการเลื่อนจากโค้ด)
    map.on('dragend', () => { const c = map.getCenter(); choose({ lat: c.lat, lng: c.lng }); });
    map.on('click', e => goTo({ lat: e.latlng.lat, lng: e.latlng.lng }, map.getZoom()));
    setTimeout(() => map?.invalidateSize(), 250); // รอ sheet เลื่อนขึ้นเสร็จ
    if (!initial && query) search();
  }).catch(() => {
    if (alive) msg('โหลดแผนที่ไม่ได้ ตรวจสอบอินเทอร์เน็ต · ยังวางพิกัดหรือใช้ตำแหน่งตอนนี้ได้', true);
  });

  return { destroy() { alive = false; map?.remove(); map = null; box.innerHTML = ''; } };
}
