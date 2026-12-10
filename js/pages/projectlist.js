// รายชื่อ Project (#/projects) — ค้นหา · กำลังทำ / เสร็จแล้ว · การ์ดแสดง % ความคืบหน้า กำไร และเงินค้างรับ
// projectCard() ใช้ร่วมกับหน้าวันนี้
import { store } from '../store.js';
import { $, esc, money, signedMoney, errText, skeletonRows } from '../ui.js';
import { setPageTitle } from '../app.js';
import { loadProjectTotals } from './report.js';
import { loadCustomers } from './customers.js';
import { isDone, loadTaskStats, percentOf, openProject, loadOpenReceivables } from '../progress.js';

let status = 'active';
let query = '';
let data = [];      // [{ project, totals, stats, recv, customer }]
let bound = false;

// % แสดงท้ายแถบแล้ว → บรรทัดล่างบอกแค่ขั้นที่เหลือ
const cardSub = s => !s || !s.total ? 'ยังไม่มีขั้นตอนงาน' : s.total - s.done ? `เสร็จ ${s.done}/${s.total} · เหลือ ${s.total - s.done} ขั้น` : 'ครบทุกขั้นแล้ว';

// โหลดทุกอย่างที่การ์ดต้องใช้ (member ไม่โหลดข้อมูลเงิน)
export async function loadProjectCards() {
  const admin = store.isAdmin;
  const [totals, { stats }, recv, cust] = await Promise.all([
    admin ? loadProjectTotals() : Promise.resolve({ rows: [] }),
    loadTaskStats(),
    admin ? loadOpenReceivables() : Promise.resolve({ rows: [] }),
    loadCustomers(),
  ]);
  const byId = new Map((totals.rows || []).map(x => [x.project.id, x]));
  const recvBy = new Map();
  (recv.rows || []).forEach(r => recvBy.set(r.project_id, (recvBy.get(r.project_id) || 0) + Number(r.amount)));
  const custBy = new Map((cust.rows || []).map(c => [c.id, c.name]));
  const cards = store.projects.map(p => ({
    project: p,
    totals: byId.get(p.id) || null,
    stats: stats.get(p.id),
    recv: recvBy.get(p.id) || 0,
    customer: custBy.get(p.customer_id) || '',
    isAdmin: store.projectRoles.get(p.id) === 'admin',
  }));
  return { cards, error: totals.error };
}

export function projectCard(x) {
  const p = x.project;
  const pct = percentOf(x.stats);
  const t = x.totals;
  const money_ = x.isAdmin && t
    ? `<span class="pc-money">
        <span><small>กำไร</small><b class="${t.profit >= 0 ? 'profit-positive' : 'profit-negative'}">${signedMoney(t.profit)}</b></span>
        ${x.recv ? `<span><small>ค้างรับ</small><b>${money(x.recv)}</b></span>` : ''}
      </span>`
    : '';
  return `<button type="button" class="card project-card${isDone(p) ? ' is-done' : ''}" data-project-id="${esc(p.id)}">
    <span class="pc-head"><b class="pc-name">${esc(p.name || 'Project')}</b>${isDone(p) ? '<span class="status-pill is-done">เสร็จแล้ว</span>' : ''}</span>
    ${x.customer ? `<span class="pc-customer">${esc(x.customer)}</span>` : ''}
    <span class="pc-progress">
      <span class="progress-track is-small${pct === 100 ? ' is-complete' : ''}" aria-hidden="true"><i style="width:${pct || 0}%"></i></span>
      <span class="pc-pct">${pct === null ? '' : pct + '%'}</span>
    </span>
    <span class="pc-sub">${esc(cardSub(x.stats))}</span>
    ${money_}
  </button>`;
}

export function bindCards(host) {
  host.onclick = e => {
    const b = e.target.closest('[data-project-id]');
    if (b) openProject(b.dataset.projectId);
  };
}

export async function renderProjectList() {
  if (!bound) {
    bound = true;
    $('plSearch').oninput = e => { query = e.target.value.trim().toLowerCase(); render(); };
    $('plFilter').onclick = e => {
      const b = e.target.closest('[data-status]');
      if (!b) return;
      status = b.dataset.status;
      $('plFilter').querySelectorAll('[data-status]').forEach(x => x.setAttribute('aria-checked', String(x === b)));
      render();
    };
    bindCards($('plList'));
  }
  $('plCreate').classList.toggle('hidden', !store.isAdmin);
  if (!data.length) $('plList').innerHTML = skeletonRows(3);
  const { cards, error } = await loadProjectCards();
  if (error) $('plList').insertAdjacentHTML('afterbegin', `<p class="alert is-over">โหลดยอดเงินไม่สำเร็จ: ${esc(errText(error))}</p>`);
  data = cards;
  render();
}

function render() {
  const active = data.filter(x => !isDone(x.project)).length;
  const done = data.length - active;
  setPageTitle('งาน', `กำลังทำ ${active} · เสร็จแล้ว ${done}`);
  const shown = data
    .filter(x => (status === 'done') === isDone(x.project))
    .filter(x => !query || (x.project.name + ' ' + x.customer).toLowerCase().includes(query));
  $('plList').innerHTML = shown.length
    ? shown.map(projectCard).join('')
    : `<div class="empty"><p>${query ? 'ไม่พบ Project ที่ตรงกับคำค้น' : status === 'done' ? 'ยังไม่มี Project ที่เสร็จแล้ว' : 'ไม่มี Project ที่กำลังทำ'}</p></div>`;
}
