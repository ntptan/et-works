// สร้าง icon ET Works: monogram "ET" ใช้คานบนร่วมกัน (E + T) บนพื้นกรมท่า ลายกริด blueprint
// วิธีใช้: node tools/gen-icons.js icons   (ต้องมี playwright) — สร้าง icon ทุกขนาดลงโฟลเดอร์ที่ระบุ
const { chromium } = require('playwright');
const fs = require('fs');
const OUT = process.argv[2];

const NAVY = '#0F2742', NAVY2 = '#163A5F', AMBER = '#F5A524', WHITE = '#FFFFFF';

// glyph ในกรอบ 512 — คานบน (สีส้ม) เป็นทั้งหัว E และคานของ T
const DEF = { e: WHITE, bar: AMBER, t: WHITE };
function glyph({ e = DEF.e, bar = DEF.bar, t = DEF.t, scale = 1 } = {}) {
  const s = 50, r = 6;
  const x0 = 128, y0 = 150, H = 212, W = 256;
  const parts = [
    `<rect x="${x0}" y="${y0}" width="${s}" height="${H}" rx="${r}" fill="${e}"/>`,                   // ก้าน E
    `<rect x="${x0}" y="${y0 + (H - s) / 2}" width="${100}" height="${s}" rx="${r}" fill="${e}"/>`,   // ขากลาง E
    `<rect x="${x0}" y="${y0 + H - s}" width="${124}" height="${s}" rx="${r}" fill="${e}"/>`,         // ขาล่าง E
    `<rect x="${x0 + W - 82 - s / 2}" y="${y0}" width="${s}" height="${H}" rx="${r}" fill="${t}"/>`,  // ก้าน T (กลางช่วงขวา)
    `<rect x="${x0}" y="${y0}" width="${W}" height="${s}" rx="${r}" fill="${bar}"/>`,                // คานบนร่วม E+T
  ];
  const k = scale, c = 256;
  return `<g transform="translate(${c - c * k} ${c - c * k}) scale(${k})">${parts.join('')}</g>`;
}

function grid(op) {
  let l = '';
  for (let i = 32; i < 512; i += 32) l += `<path d="M${i} 0V512M0 ${i}H512"/>`;
  return `<g stroke="#FFFFFF" stroke-opacity="${op}" stroke-width="2">${l}</g>`;
}

function icon({ maskable = false, rounded = true, scale = 1 } = {}) {
  const rx = rounded && !maskable ? 112 : 0;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${NAVY2}"/><stop offset="1" stop-color="${NAVY}"/></linearGradient>
    <clipPath id="c"><rect width="512" height="512" rx="${rx}"/></clipPath>
  </defs>
  <g clip-path="url(#c)">
    <rect width="512" height="512" fill="url(#bg)"/>
    ${grid(0.06)}
  </g>
  ${glyph({ scale })}
</svg>`;
}

// badge แจ้งเตือน Android: ขาวล้วนบนพื้นใส
const badge = `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">${glyph({ e: WHITE, bar: WHITE, t: WHITE, scale: 1.45 })}</svg>`;

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const V = process.env.V || 'b';
  const COL = { a: {}, b: { bar: WHITE, t: AMBER }, c: { bar: AMBER, t: AMBER } }[V];
  Object.assign(DEF, COL);
  const any = icon();
  const mask = icon({ maskable: true, scale: 0.82 });
  const apple = icon({ rounded: false, scale: 0.9 }); // iOS ใส่มุมโค้งเอง
  fs.writeFileSync(OUT + '/icon.svg', any);
  const b = await chromium.launch();
  const p = await b.newPage();
  const shot = async (svg, size, file, transparent = false) => {
    await p.setViewportSize({ width: size, height: size });
    await p.setContent(`<html><body style="margin:0;background:transparent">${svg.replace('width="512" height="512"', `width="${size}" height="${size}"`)}</body></html>`);
    await p.screenshot({ path: OUT + '/' + file, omitBackground: true });
  };
  await shot(any, 512, '512.png');
  await shot(any, 192, '192.png');
  await shot(mask, 512, 'maskable-512.png');
  await shot(mask, 192, 'maskable-192.png');
  await shot(apple, 180, 'apple-touch-icon.png');
  await shot(icon({ scale: 1.12 }), 32, 'favicon-32.png');
  await shot(badge, 96, 'badge-96.png');
  // พรีวิวรวม (บนพื้นสว่าง/มืด + วงกลม maskable)
  const prev = `<div style="display:flex;gap:24px;padding:24px;background:#EEF2F6;align-items:center">
    <img src="data:image/svg+xml;base64,${Buffer.from(any).toString('base64')}" width="180">
    <div style="width:180px;height:180px;border-radius:50%;overflow:hidden"><img src="data:image/svg+xml;base64,${Buffer.from(mask).toString('base64')}" width="180"></div>
    <img src="data:image/svg+xml;base64,${Buffer.from(any).toString('base64')}" width="60">
    <img src="data:image/svg+xml;base64,${Buffer.from(any).toString('base64')}" width="32">
    <div style="background:#333;padding:8px"><img src="data:image/svg+xml;base64,${Buffer.from(badge).toString('base64')}" width="48"></div>
  </div>`;
  await p.setViewportSize({ width: 760, height: 230 });
  await p.setContent(`<html><body style="margin:0">${prev}</body></html>`);
  await p.screenshot({ path: OUT + '/preview.png' });
  await b.close();
})();
