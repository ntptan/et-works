# Prompt สำหรับสั่ง Claude Code ทีละ Phase

> วิธีใช้: วาง CLAUDE.md ไว้ที่ root ของโปรเจกต์ก่อน แล้ว copy prompt ทีละอัน
> ทำเสร็จแต่ละ phase → ทดสอบบนมือถือ → git commit → ค่อยไป prompt ถัดไป

---

## Phase 0 — ต่อยอดจากระบบเดิม (ไม่ทำข้อมูลหาย)

### ก่อนสั่ง Claude Code (ทำเอง)
1. หา Supabase project ที่ใช้อยู่: เปิดเว็บเดิม → Settings จะเห็น URL ที่กรอกไว้
2. Backup: `supabase db dump --db-url "<connection string>" -f backup_full.sql --data-only` และ `... -f supabase/old_schema.sql` (schema)
   หรือใน Dashboard → Database → Backups (ถ้ามี)
3. เก็บ backup ไว้นอก repo (ห้าม commit ไฟล์ข้อมูลขึ้น GitHub เพราะ repo เป็น public)

### 0.1 สำรวจระบบเดิม
```
อ่าน CLAUDE.md, supabase/old_schema.sql, supabase/migrations/ และ index.html, schedule.html
สรุปให้ผมว่า: ตาราง/คอลัมน์/function/policy ที่มีจริง, หน้าเว็บทำอะไรได้บ้าง,
จุดที่ไม่ปลอดภัยหรือ RLS มีช่องโหว่, และสิ่งที่ schema จริงต่างจาก CLAUDE.md
ยังไม่ต้องแก้โค้ดอะไร
```

### 0.2 แยกไฟล์ให้เป็นโครงสร้างใหม่
```
ปรับโค้ดเดิมให้เป็นโครงสร้างโฟลเดอร์ตาม CLAUDE.md โดยฟังก์ชันการทำงานต้องเหมือนเดิมทุกอย่าง
- ย้าย Supabase URL/anon key ไปไว้ใน js/config.js (ยังรองรับค่าใน localStorage 'team_money_config' เป็น fallback)
- แยก CSS / JS / แต่ละหน้าออกเป็นไฟล์
- ใส่ bottom navigation สำหรับมือถือ
ห้ามแก้ฐานข้อมูลใน step นี้ ทำเสร็จแล้วบอกรายการที่ผมต้องทดสอบว่าข้อมูลเดิมยังแสดงครบ
```

### 0.3 เพิ่มตารางใหม่แบบไม่กระทบของเดิม
```
เขียน migration ใหม่เพิ่ม profiles, push_subscriptions, notification_prefs และคอลัมน์ใหม่ตาม CLAUDE.md
- แบบ additive เท่านั้น รันซ้ำได้ ไม่แตะข้อมูลเดิม
- RLS ครบทุกตารางใหม่
- backfill profiles จาก auth.users ที่มีอยู่
- เขียน verify.sql นับจำนวนแถวและยอดรวม transactions ต่อโปรเจกต์ ก่อน/หลัง ต้องเท่ากัน
แนะนำให้ผมทดสอบบน Supabase branch หรือ project ทดสอบก่อนรันกับของจริง
```

---

## Phase 1 — ฟีเจอร์หลักบนมือถือ

### 1.1 โปรเจกต์
```
ทำหน้าโปรเจกต์: รายการแบบ card, เพิ่ม/แก้ไขผ่าน bottom sheet
ฟิลด์: ชื่อ, ลูกค้า, งบประมาณ, สถานะ, วันเริ่ม-จบ
แต่ละ card แสดง progress bar งบที่ใช้ไป
```

### 1.2 บันทึกรายการเงินแบบเร็ว
```
ทำปุ่ม "+" ลอยมุมขวาล่าง (อยู่เหนือ bottom nav) กดแล้วเปิด bottom sheet บันทึกรายการ
- สลับ รายรับ/รายจ่าย ด้วยปุ่มใหญ่ 2 ปุ่ม
- จำนวนเงิน inputmode="decimal" และ focus อัตโนมัติ
- หมวดเป็นชิปให้แตะเลือก (ค่าแรง, วัสดุ, เดินทาง, จ้างช่วง, อื่น ๆ / รับเงินงวด)
- วันที่ default วันนี้, จำโปรเจกต์และหมวดล่าสุดไว้ใน localStorage
- เป้าหมาย: บันทึกเสร็จได้ใน 3 แตะ
หน้ารายการเงินให้กรองตามโปรเจกต์/เดือน และปัดซ้ายเพื่อแก้ไข
```

### 1.3 Dashboard
```
ทำหน้าหลักแสดง: รายรับ, รายจ่าย, กำไรสุทธิ เดือนนี้ (card ใหญ่ด้านบน)
ตามด้วยรายการโปรเจกต์ที่กำลังทำ พร้อมกำไรและงบคงเหลือ
และ 5 รายการเงินล่าสุด
ตัวเลขทั้งหมดคำนวณฝั่ง database ด้วย view หรือ rpc (เขียน migration ใหม่)
```

---

## Phase 2 — PWA

```
ทำให้เว็บเป็น PWA ที่ติดตั้งได้ทั้ง Android และ iPhone
- manifest.json (name ภาษาไทย, display standalone, theme_color, icons 192/512/maskable)
- สร้างไอคอนชั่วคราวเป็น SVG→PNG ให้ก่อน
- sw.js: cache app shell แบบ stale-while-revalidate, ไม่ cache request ไป Supabase
- meta tag สำหรับ iOS (apple-touch-icon, apple-mobile-web-app-capable, status-bar-style)
- หน้า "ติดตั้งแอป" ในตั้งค่า: Android ใช้ beforeinstallprompt, iPhone แสดงภาพขั้นตอน แชร์ → เพิ่มไปยังหน้าจอหลัก
- ตรวจว่า start_url และ scope ถูกต้องสำหรับ GitHub Pages ที่อยู่ใน sub-path /ชื่อ-repo/
```

---

## Phase 3 — Web Push

### 3.1 Subscribe
```
ทำระบบ Web Push ฝั่งหน้าเว็บ
- บอกวิธีสร้าง VAPID key (npx web-push generate-vapid-keys) ใส่ public key ใน config.js
- migration ตาราง push_subscriptions และ notification_prefs พร้อม RLS (เห็นเฉพาะของตัวเอง)
- js/push.js: ขอ permission เฉพาะตอนผู้ใช้กดปุ่ม "เปิดแจ้งเตือน" เท่านั้น
- บน iPhone ถ้ายังไม่ได้ติดตั้ง PWA ให้แสดงคำแนะนำให้ติดตั้งก่อน
- หน้าตั้งค่ามี toggle เลือกประเภทแจ้งเตือน และปุ่ม "ทดสอบแจ้งเตือน"
- sw.js รับ event push แสดง notification และ notificationclick เปิดหน้าที่เกี่ยวข้อง
```

### 3.2 Edge Function ส่ง Push
```
สร้าง Supabase Edge Function ชื่อ send-push
- รับ { user_ids, title, body, url, type }
- เช็ค notification_prefs ก่อนส่ง
- ส่งไปทุกเครื่องของ user นั้น, ถ้าได้ 404/410 ให้ลบ subscription ทิ้ง
- VAPID private key อ่านจาก Supabase Secrets
- ป้องกันไม่ให้คนนอกเรียก function นี้ได้
บอกคำสั่ง supabase CLI สำหรับ secrets set และ deploy
```

### 3.3 Trigger แจ้งเตือน
```
ต่อการแจ้งเตือนเข้ากับเหตุการณ์
1. มีรายการเงินใหม่ → แจ้งสมาชิกทีมคนอื่น (ไม่แจ้งคนที่บันทึกเอง) ใช้ Database Webhook หรือ pg_net
2. ถูกมอบหมายงานใน schedules → แจ้งคนที่ถูกมอบหมาย
3. pg_cron ทุกวัน 07:30 เวลาไทย (00:30 UTC) → เตือนงานของวันนี้และพรุ่งนี้
เขียนเป็น migration และอธิบายวิธีทดสอบแต่ละอัน
```

---

## Phase 4 — ใบเสร็จ + ตารางงาน

```
1. แนบรูปใบเสร็จในรายการเงิน
   - <input type="file" accept="image/*" capture="environment">
   - ย่อรูปฝั่ง client ด้วย canvas ให้เหลือด้านยาว 1600px, JPEG ~0.7
   - เก็บใน bucket "receipts" path = team_id/transaction_id.jpg พร้อม RLS ของ storage
   - ดูรูปด้วย signed URL
2. หน้าตารางงาน
   - มุมมองรายสัปดาห์แบบเลื่อนแนวนอน + รายการของวันที่เลือก
   - เพิ่มงาน: ชื่อ, ประเภทงาน, โปรเจกต์, วันเวลา, สถานที่, เลือกคนรับผิดชอบหลายคน
```

---

## Phase 5 — การเงินและรายงาน

```
1. แจ้งเตือนงบ: เมื่อรายจ่ายของโปรเจกต์ข้าม 80% และ 100% ของงบ ส่ง push ไปหา admin (แจ้งครั้งเดียวต่อระดับ)
2. ฟิลด์ VAT 7% และหัก ณ ที่จ่าย 3% ในรายการเงิน คำนวณยอดสุทธิอัตโนมัติ
3. export Excel รายเดือน/รายโปรเจกต์ ด้วย SheetJS ฝั่ง client
4. หน้ารายงาน: กราฟกำไรรายเดือน และเปรียบเทียบโปรเจกต์
```

---

## Phase 6 — ดูแลระบบ

```
1. GitHub Actions workflow keep-alive: เรียก Supabase REST ทุกวันเพื่อกันโปรเจกต์ถูกพัก
2. GitHub Actions backup: pg_dump ทุกวันอาทิตย์ เก็บเป็น artifact หรือ push เข้า private repo
   ใช้ connection string จาก GitHub Secrets
3. ตาราง audit_log + trigger บันทึกทุกการ update/delete ของ transactions และ projects
4. หน้า admin ดู audit log ได้
```

---

## Prompt ใช้บ่อย

**ตรวจความปลอดภัย**
```
ตรวจทั้งโปรเจกต์ว่ามีตารางหรือ bucket ไหนไม่มี RLS, มี key ลับหลุดใน frontend, หรือ policy ที่ทำให้เห็นข้อมูลข้ามทีมได้ สรุปเป็นรายการพร้อมวิธีแก้
```

**ตรวจหน้าจอมือถือ**
```
ตรวจทุกหน้าที่ความกว้าง 375px: ปุ่มเล็กกว่า 44px, ตัวอักษร input เล็กกว่า 16px, เนื้อหาโดน bottom nav หรือ notch บัง แล้วแก้ให้หมด
```

**แก้บั๊ก**
```
[อธิบายอาการ + ข้อความ error จาก console]
หาสาเหตุก่อน อธิบายให้ผมเข้าใจ แล้วค่อยแก้ อย่าแก้หลายจุดเกินจำเป็น
```

**จบ phase**
```
Phase นี้เสร็จแล้ว อัปเดต checklist ใน CLAUDE.md, สรุปสิ่งที่ทำ, และเขียน git commit message ให้
```
