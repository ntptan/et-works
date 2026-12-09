// ยืนยันขั้นตอนเสร็จ (ต้องกรอกรายละเอียด) / ยกเลิกเสร็จ — ใช้ทั้งหน้า Project และรายละเอียดงาน
import { sb } from '../supabase.js';
import { esc, toast, openSheet, closeSheet, confirmDialog, errText } from '../ui.js';
import { percentOf } from '../progress.js';

const MISSING = 'ยังไม่ได้อัปเดตฐานข้อมูล (รัน migration 20261219100000 ก่อน)';
const missingCol = error => /done_note|task_id/.test(error?.message || '') && /exist|schema cache|column/i.test(error?.message || '');
export const saveErr = error => missingCol(error) ? MISSING : 'บันทึกไม่สำเร็จ: ' + errText(error);

// นับความคืบหน้าปัจจุบันของ Project (ใช้แสดง "40% → 60%")
async function progressOf(projectId, tasks) {
  if (tasks) return { total: tasks.length, done: tasks.filter(t => t.done).length };
  const { data, error } = await sb.from('project_tasks').select('id,done').eq('project_id', projectId);
  if (error) return null;
  return { total: data.length, done: data.filter(t => t.done).length };
}

// เปลี่ยนสถานะขั้นตอน: เสร็จ → ถามรายละเอียด, ยกเลิกเสร็จ → ยืนยันก่อน
// คืนแถวที่บันทึกแล้ว หรือ null ถ้าผู้ใช้ยกเลิก/บันทึกไม่สำเร็จ
export function setTaskDone(task, next, { tasks } = {}) {
  return next ? askDone(task, tasks) : askUndo(task);
}

async function askUndo(task) {
  const ok = await confirmDialog({
    title: 'ยกเลิกขั้นตอนเสร็จ',
    message: `ยกเลิกสถานะเสร็จของ "${task.title}" ใช่หรือไม่?\nความคืบหน้าจะลดลง และรายละเอียดงานที่บันทึกไว้จะถูกลบ`,
    okText: 'ยกเลิกเสร็จ', danger: true,
  });
  if (!ok) return null;
  const { data, error } = await sb.from('project_tasks').update({ done: false }).eq('id', task.id).select().single();
  if (error) { toast(saveErr(error), 'error'); return null; }
  toast('ยกเลิกสถานะเสร็จแล้ว', 'success');
  return data;
}

async function askDone(task, tasks) {
  const p = await progressOf(task.project_id, tasks);
  const before = p ? percentOf(p) ?? 0 : null;
  const after = p ? percentOf({ total: p.total, done: Math.min(p.total, p.done + 1) }) ?? 0 : null;
  return new Promise(resolve => {
    let result = null;
    const sheet = openSheet(`<form class="sheet-form task-done-form" novalidate>
        <div class="task-done-head">
          <b>${esc(task.title)}</b>
          ${p ? `<div class="task-done-progress" aria-label="ความคืบหน้าจาก ${before}% เป็น ${after}%">
              <span>${before}%</span><span class="task-done-arrow" aria-hidden="true">→</span><b>${after}%</b>
              <span class="progress-track is-small" aria-hidden="true"><i style="width:${after}%"></i></span>
            </div>` : ''}
        </div>
        <label class="sheet-field" for="taskDoneNote"><span>ทำอะไรไปแล้วบ้าง *</span>
          <textarea id="taskDoneNote" rows="4" maxlength="1000" required
            placeholder="เช่น ติดตั้งแผง 24 แผง เดินสาย DC ครบ ทดสอบแรงดันผ่าน"></textarea></label>
        <p class="muted small-note">รายละเอียดนี้จะแสดงในขั้นตอน และส่งแจ้งเตือนให้ Admin ของ Project</p>
        <div class="sheet-error error" role="alert"></div>
        <div class="sheet-actions">
          <button type="button" class="secondary" data-cancel>ยกเลิก</button>
          <button type="submit">ยืนยันเสร็จ</button>
        </div>
      </form>`, { title: 'ยืนยันขั้นตอนเสร็จ', onClose: () => resolve(result) });
    const form = sheet.querySelector('form');
    const note = form.querySelector('#taskDoneNote');
    const err = form.querySelector('.sheet-error');
    const submit = form.querySelector('[type=submit]');
    note.value = task.done_note || '';
    note.focus();
    note.oninput = () => { err.textContent = ''; };
    form.querySelector('[data-cancel]').onclick = () => closeSheet();
    form.onsubmit = async e => {
      e.preventDefault();
      const text = note.value.trim();
      if (text.length < 3) { err.textContent = 'กรุณาเขียนรายละเอียดสั้น ๆ ว่าทำอะไรไปแล้ว'; note.focus(); return; }
      submit.disabled = true;
      const { data, error } = await sb.from('project_tasks').update({ done: true, done_note: text }).eq('id', task.id).select().single();
      submit.disabled = false;
      if (error) { err.textContent = saveErr(error); return; }
      result = data;
      toast(after === null ? 'บันทึกแล้ว' : `บันทึกแล้ว · ความคืบหน้า ${after}%`, 'success');
      closeSheet();
    };
  });
}
