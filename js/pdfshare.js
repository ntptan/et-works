// สร้างไฟล์ PDF จากกระดาษเอกสาร (.doc-paper) แล้วเปิดเมนูแชร์ของมือถือ (LINE / อีเมล / บันทึกไฟล์)
// ใช้ html2canvas (CDN, โหลดเฉพาะตอนเปิดเอกสาร) วาดกระดาษเป็นภาพ แล้วเขียนไฟล์ PDF เองแบบง่าย (ภาพ JPEG หน้าละภาพ, A4)

const H2C = {
  src: 'https://cdn.jsdelivr.net/npm/html2canvas@1.4.1/dist/html2canvas.min.js',
  sri: 'sha384-ZZ1pncU3bQe8y31yfZdMFdSpttDoPmOZg2wguVK9almUodir1PghgT0eY7Mrty8H',
};
const PAPER_W = 794;                         // A4 กว้าง 210mm ที่ 96dpi
const PAPER_H = Math.round(PAPER_W * 297 / 210);
const PT_W = 595.28, PT_H = 841.89;          // A4 หน่วย point ของ PDF

let h2cPromise = null;
function loadHtml2Canvas() {
  if (window.html2canvas) return Promise.resolve(window.html2canvas);
  if (h2cPromise) return h2cPromise;
  h2cPromise = new Promise((resolve, reject) => {
    const s = document.createElement('script');
    Object.assign(s, { src: H2C.src, integrity: H2C.sri, crossOrigin: 'anonymous', async: true });
    s.onload = () => (window.html2canvas ? resolve(window.html2canvas) : reject(new Error('โหลดตัวสร้าง PDF ไม่สำเร็จ')));
    s.onerror = () => { h2cPromise = null; s.remove(); reject(new Error('โหลดตัวสร้าง PDF ไม่สำเร็จ (ต้องต่ออินเทอร์เน็ตครั้งแรก)')); };
    document.head.appendChild(s);
  });
  return h2cPromise;
}

// จุดตัดหน้าที่ดี: ใต้แถวตาราง / ใต้แต่ละส่วน (กันตัดกลางบรรทัด)
function breakPoints(paper) {
  const top = paper.getBoundingClientRect().top;
  const ys = [...paper.querySelectorAll('.doc-table tr, .doc-head, .doc-meta, .doc-subject, .doc-sum, .doc-block')]
    .map(el => el.getBoundingClientRect().bottom - top);
  return [...new Set(ys.map(Math.round))].sort((a, b) => a - b);
}

// แบ่งความสูงเป็นหน้า A4 (หน่วย px ของกระดาษ) → [[เริ่ม, จบ], ...]
// หน้าต่อ ๆ ไปเว้นขอบบน `top` · ทุกหน้า (ยกเว้นหน้าสุดท้าย) เว้นขอบล่าง `bottom`
export const PAGE_TOP = 48, PAGE_BOTTOM = 40;
export function pageSlices(totalH, points, pageH = PAPER_H, top = PAGE_TOP, bottom = PAGE_BOTTOM) {
  if (totalH <= pageH + 1) return [[0, totalH]];
  const slices = [];
  let y = 0;
  for (let first = true; ; first = false) {
    const room = first ? pageH : pageH - top;          // หน้าสุดท้ายใช้ถึงขอบล่างได้
    if (totalH - y <= room + 1) { slices.push([y, totalH]); break; }
    const avail = room - bottom;
    const limit = y + avail;
    const good = points.filter(p => p > y + avail * 0.5 && p <= limit).pop();
    const end = good || limit;
    slices.push([y, end]);
    y = end;
  }
  return slices;
}

// วาดกระดาษเป็นภาพ JPEG ทีละหน้า
async function renderPages(source, scale) {
  const html2canvas = await loadHtml2Canvas();
  if (document.fonts?.ready) await document.fonts.ready;
  // สำเนากระดาษขนาดจริง (บนจอถูกย่อด้วย transform)
  const host = document.createElement('div');
  host.className = 'pdf-host';
  host.setAttribute('aria-hidden', 'true');
  const paper = source.cloneNode(true);
  host.appendChild(paper);
  document.body.appendChild(host);
  try {
    const points = breakPoints(paper);
    const fullH = Math.ceil(paper.getBoundingClientRect().height);
    // จบที่เนื้อหาสุดท้าย (ไม่ให้มีหน้าว่างจากขอบล่างของกระดาษ)
    const top0 = paper.getBoundingClientRect().top;
    const contentEnd = Math.max(...[...paper.children].map(el => el.getBoundingClientRect().bottom - top0), 0);
    const totalH = fullH <= PAPER_H + 1 ? fullH : Math.min(fullH, Math.ceil(contentEnd + 24));
    // iPhone จำกัดขนาดภาพ canvas (~16 ล้านพิกเซล) → เอกสารยาวมากลดความละเอียดลง
    const s = Math.min(scale, Math.sqrt(16e6 / (PAPER_W * fullH)));
    const canvas = await html2canvas(paper, { scale: s, backgroundColor: '#ffffff', logging: false, useCORS: true, width: PAPER_W, windowWidth: PAPER_W });
    const k = canvas.width / PAPER_W;
    return pageSlices(totalH, points).map(([a, b], i) => {
      const c = document.createElement('canvas');
      c.width = canvas.width;
      c.height = Math.round(PAPER_H * k);
      const g = c.getContext('2d');
      g.fillStyle = '#fff';
      g.fillRect(0, 0, c.width, c.height);
      const h = Math.min(Math.round((b - a) * k), canvas.height - Math.round(a * k));
      const dy = i ? Math.round(PAGE_TOP * k) : 0;   // หน้าต่อไปเว้นขอบบน
      g.drawImage(canvas, 0, Math.round(a * k), canvas.width, h, 0, dy, canvas.width, h);
      return c;
    });
  } finally {
    host.remove();
  }
}

const dataUrlBytes = url => Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), ch => ch.charCodeAt(0));

// เขียนไฟล์ PDF: หน้าละ 1 ภาพ JPEG เต็มหน้า A4
export function jpegPdf(pages) {
  const enc = new TextEncoder();
  const chunks = [];
  const offsets = [];
  let pos = 0;
  const push = part => { const b = typeof part === 'string' ? enc.encode(part) : part; chunks.push(b); pos += b.length; };
  const obj = (n, body) => { offsets[n] = pos; push(`${n} 0 obj\n`); body(); push('\nendobj\n'); };
  push('%PDF-1.4\n');
  const n = pages.length;
  const kids = pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ');
  obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => push(`<< /Type /Pages /Kids [${kids}] /Count ${n} >>`));
  pages.forEach((p, i) => {
    const page = 3 + i * 3, content = page + 1, img = page + 2;
    const draw = `q ${PT_W} 0 0 ${PT_H} 0 0 cm /Im0 Do Q`;
    obj(page, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PT_W} ${PT_H}] /Resources << /XObject << /Im0 ${img} 0 R >> >> /Contents ${content} 0 R >>`));
    obj(content, () => { push(`<< /Length ${draw.length} >>\nstream\n`); push(draw); push('\nendstream'); });
    obj(img, () => {
      push(`<< /Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.bytes.length} >>\nstream\n`);
      push(p.bytes);
      push('\nendstream');
    });
  });
  const total = 3 + n * 3;
  const xref = pos;
  push(`xref\n0 ${total}\n0000000000 65535 f \n`);
  for (let i = 1; i < total; i++) push(String(offsets[i]).padStart(10, '0') + ' 00000 n \n');
  push(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(chunks, { type: 'application/pdf' });
}

// กระดาษ → ไฟล์ PDF
export async function paperToPdf(paperEl, fileName) {
  const scale = Math.min(2, Math.max(1.5, window.devicePixelRatio || 1));
  const canvases = await renderPages(paperEl, scale);
  const pages = canvases.map(c => ({ width: c.width, height: c.height, bytes: dataUrlBytes(c.toDataURL('image/jpeg', 0.9)) }));
  return new File([jpegPdf(pages)], fileName, { type: 'application/pdf' });
}

// แชร์ไฟล์ (มือถือ) หรือดาวน์โหลด (คอมพิวเตอร์ / เบราว์เซอร์ที่แชร์ไฟล์ไม่ได้)
// คืน 'shared' | 'downloaded' | 'cancelled'
export async function shareOrDownload(file, title) {
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file], title });
      return 'shared';
    } catch (e) {
      if (e?.name === 'AbortError') return 'cancelled';
      if (e?.name !== 'NotAllowedError') throw e;
      throw Object.assign(new Error('แตะปุ่มแชร์อีกครั้ง'), { retry: true });
    }
  }
  const url = URL.createObjectURL(file);
  const a = Object.assign(document.createElement('a'), { href: url, download: file.name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);
  return 'downloaded';
}
