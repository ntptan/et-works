// หน้าลูกค้า (#/customer?id=…) — รวมทุกอย่างของลูกค้าคนเดียว:
// ยอดค้างรับ/รับแล้ว · งวดที่ยังไม่ได้รับเงิน · Project · ใบเสนอราคา · ใบแจ้งหนี้ · ใบเสร็จ
import { sb, fetchAll } from '../supabase.js';
import { icon } from '../icons.js';
import { $, esc, money, thaiDateShort, errText, skeletonRows } from '../ui.js';
import { navigate } from '../router.js';
import { setPageTitle } from '../app.js';
import { openProject, dueInfo, projectName } from '../progress.js';
import { STATUS_LABEL } from './quotes.js';
import { RECEIPT_KIND } from './salesreceipt.js';
import { openCustomerForm, removeCustomer, custInitial } from './customers.js';

let cur = null;   // { c, projects, quotes, recv, receipts }

const custIdFromHash = () => decodeURIComponent((location.hash.match(/[?&]id=([^&]+)/) || [])[1] || '');
const docLink = (kind, id, cid) => `#/doc?${kind}=${encodeURIComponent(id)}&from=cust-${encodeURIComponent(cid)}`;
const sum = (rows, f = r => r.amount) => rows.reduce((s, r) => s + (Number(f(r)) || 0), 0);

export async function renderCustomerPage() {
  const area = $('customerArea');
  const id = custIdFromHash();
  if (!id) { navigate('customers'); return; }
  if (cur?.c?.id !== id) area.innerHTML = `<div class="card">${skeletonRows(4)}</div>`;
  const data = await loadAll(id);
  if (custIdFromHash() !== id) return;   // ผู้ใช้ไปหน้าอื่นแล้ว
  if (data.error) {
    area.innerHTML = `<div class="empty"><p>${esc(data.error)}</p><a class="button secondary" href="#/customers">กลับไปรายชื่อลูกค้า</a></div>`;
    return;
  }
  cur = data;
  setPageTitle('ลูกค้า');
  area.innerHTML = pageHtml(data);
  area.onclick = onClick;
}

async function loadAll(id) {
  const { data: c, error } = await sb.from('customers').select('*').eq('id', id).maybeSingle();
  if (error) return { error: 'โหลดข้อมูลลูกค้าไม่สำเร็จ: ' + errText(error) };
  if (!c) return { error: 'ไม่พบลูกค้านี้ (อาจถูกลบไปแล้ว)' };
  const [pr, qt] = await Promise.all([
    sb.from('projects').select('id,name,status,created_at').eq('customer_id', id).order('created_at', { ascending: false }),
    sb.from('quotations').select('id,doc_no,title,total,status,issue_date,valid_until,project_id').eq('customer_id', id).order('created_at', { ascending: false }),
  ]);
  if (pr.error || qt.error) return { error: 'โหลดข้อมูลลูกค้าไม่สำเร็จ: ' + errText(pr.error || qt.error) };
  const projects = pr.data || [];
  const pids = projects.map(p => p.id);
  let recv = [], receipts = [];
  if (pids.length) {
    const [rv, rc] = await Promise.all([
      fetchAll(() => sb.from('receivables').select('id,project_id,description,amount,due_date,status,received_at,invoice_no').in('project_id', pids).order('due_date')),
      fetchAll(() => sb.from('receipts').select('id,doc_no,kind,project_id,issue_date,total,status').in('project_id', pids).order('created_at', { ascending: false })),
    ]);
    if (rv.error) return { error: 'โหลดเงินค้างรับไม่สำเร็จ: ' + errText(rv.error) };
    recv = rv.data || [];
    receipts = rc.error ? [] : rc.data || [];   // ยังไม่ได้เปิดระบบใบเสร็จ → ไม่แสดงส่วนนี้
  }
  return { c, projects, quotes: qt.data || [], recv, receipts };
}

function pageHtml({ c, projects, quotes, recv, receipts }) {
  const open = recv.filter(r => r.status === 'open');
  const received = recv.filter(r => r.status === 'received');
  const late = open.filter(r => dueInfo(r).cls === 'is-late');
  const invoices = recv.filter(r => r.invoice_no).sort((a, b) => String(b.invoice_no).localeCompare(String(a.invoice_no)));
  const accepted = quotes.filter(q => q.status === 'accepted');
  return `
    <div class="card cust-head">
      <div class="cust-head-top">
        <span class="cust-avatar" aria-hidden="true">${esc(custInitial(c.name))}</span>
        <span class="cust-main"><b class="cust-name">${esc(c.name)}</b>${c.contact_name ? `<small>${esc(c.contact_name)}</small>` : ''}</span>
      </div>
      <div class="contact-actions">
        ${c.phone ? `<a class="button secondary" href="tel:${esc(c.phone.replace(/[^\d+]/g, ''))}">${icon('phone')} ${esc(c.phone)}</a>` : ''}
        ${c.email ? `<a class="button secondary" href="mailto:${esc(c.email)}">${icon('mail')} อีเมล</a>` : ''}
      </div>
      ${c.address || c.tax_id || c.note ? `<details class="cust-more"><summary>ที่อยู่ / เลขผู้เสียภาษี</summary><div class="cust-detail">
        ${c.address ? `<p><span class="muted">ที่อยู่</span><br>${esc(c.address).replace(/\n/g, '<br>')}</p>` : ''}
        ${c.tax_id ? `<p><span class="muted">เลขผู้เสียภาษี</span><br>${esc(c.tax_id)}${c.branch ? ' · ' + esc(c.branch) : ''}</p>` : ''}
        ${c.note ? `<p><span class="muted">หมายเหตุ</span><br>${esc(c.note)}</p>` : ''}
      </div></details>` : ''}
      <div class="btn-row two">
        <button type="button" class="secondary" data-edit>${icon('edit')} แก้ไข</button>
        <a class="button" href="#/quote?id=new&customer=${encodeURIComponent(c.id)}">${icon('plus')} เสนอราคา</a>
      </div>
    </div>

    <div class="cust-stats">
      <div class="cust-stat${late.length ? ' is-late' : ''}"><small>ค้างรับ</small><b>${money(sum(open))}</b><span>${open.length ? `${open.length} งวด${late.length ? ` · เลยกำหนด ${late.length}` : ''}` : 'ไม่มีค้าง'}</span></div>
      <div class="cust-stat"><small>รับแล้ว</small><b>${money(sum(received))}</b><span>${received.length} งวด</span></div>
      <div class="cust-stat"><small>งานที่ตกลงแล้ว</small><b>${money(sum(accepted, q => q.total))}</b><span>${accepted.length} ใบเสนอราคา</span></div>
    </div>

    ${open.length ? section('งวดที่ยังไม่ได้รับเงิน', open.length, open.map(r => {
      const d = dueInfo(r);
      return rowHtml({ attr: `data-open-project="${esc(r.project_id)}"`, title: r.description,
        meta: [projectName(r.project_id), 'ครบกำหนด ' + thaiDateShort(r.due_date)], amount: r.amount,
        badge: d.text, badgeCls: d.cls === 'is-late' ? 'is-expired' : 'is-sent' });
    })) : ''}

    ${section('Project', projects.length, projects.map(p => rowHtml({ attr: `data-open-project="${esc(p.id)}"`, title: p.name,
      meta: [thaiDateShort(String(p.created_at || '').slice(0, 10))], badge: p.status === 'done' ? 'เสร็จแล้ว' : 'กำลังทำ',
      badgeCls: p.status === 'done' ? 'is-accepted' : 'is-sent' })), 'ยังไม่มี Project')}

    ${section('ใบเสนอราคา', quotes.length, quotes.map(q => rowHtml({ href: '#/quote?id=' + encodeURIComponent(q.id),
      title: q.title || q.doc_no || 'ใบเสนอราคา', meta: [q.doc_no || 'ร่าง', thaiDateShort(q.issue_date)], amount: q.total,
      badge: STATUS_LABEL[q.status] || q.status, badgeCls: 'is-' + q.status })), 'ยังไม่มีใบเสนอราคา')}

    ${section('ใบแจ้งหนี้', invoices.length, invoices.map(r => rowHtml({ href: docLink('invoice', r.id, c.id),
      title: r.description, meta: [r.invoice_no, 'ครบกำหนด ' + thaiDateShort(r.due_date)], amount: r.amount,
      badge: r.status === 'received' ? 'ได้รับเงินแล้ว' : 'รอชำระ', badgeCls: r.status === 'received' ? 'is-accepted' : 'is-sent' })), 'ยังไม่มีใบแจ้งหนี้')}

    ${section('ใบเสร็จ', receipts.length, receipts.map(r => rowHtml({ href: docLink('receipt', r.id, c.id),
      title: r.doc_no, meta: [(RECEIPT_KIND[r.kind] || RECEIPT_KIND.RC).short, thaiDateShort(r.issue_date)], amount: r.total,
      badge: r.status === 'void' ? 'ยกเลิก' : 'ออกแล้ว', badgeCls: r.status === 'void' ? 'is-rejected' : 'is-accepted' })), 'ยังไม่มีใบเสร็จ')}

    <button type="button" class="ghost-danger block" data-delete>ลบลูกค้า</button>`;
}

function section(title, count, rows, empty = '') {
  return `<section class="cust-sec">
    <div class="section-head"><h2>${esc(title)}</h2><span class="muted">${count || ''}</span></div>
    ${rows.length ? `<div class="tx-group">${rows.join('')}</div>` : `<p class="muted cust-empty">${esc(empty)}</p>`}
  </section>`;
}

function rowHtml({ href, attr, title, meta, amount, badge, badgeCls }) {
  const inner = `<span class="q-main"><b>${esc(title)}</b><small>${esc(meta.filter(Boolean).join(' · '))}</small></span>
    <span class="q-side">${amount != null ? `<b>${money(amount)}</b>` : ''}<span class="q-status ${esc(badgeCls || '')}">${esc(badge)}</span></span>`;
  return href ? `<a class="q-row" href="${esc(href)}">${inner}</a>` : `<button type="button" class="q-row" ${attr}>${inner}</button>`;
}

function onClick(e) {
  const p = e.target.closest('[data-open-project]');
  if (p) return openProject(p.dataset.openProject);
  if (e.target.closest('[data-edit]')) return openCustomerForm(cur.c, { onSaved: renderCustomerPage });
  if (e.target.closest('[data-delete]')) {
    const linked = cur.projects.length + cur.quotes.length;
    return removeCustomer(cur.c, linked, () => { cur = null; navigate('customers'); });
  }
}
