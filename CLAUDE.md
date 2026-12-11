# ET Works — ระบบบัญชีโปรเจกต์และตารางงานทีม

## ภาพรวม
เว็บแอปสำหรับทีม ET Engineering Solution ใช้บันทึกรายรับ-รายจ่ายแยกตามโปรเจกต์ ดูกำไร และจัดตารางงานทีม
ผู้ใช้เกือบทั้งหมดใช้งานบน **มือถือ** (Android + iPhone) และติดตั้งเป็น PWA

## Tech stack (ห้ามเปลี่ยนโดยไม่ถาม)
- Frontend: HTML + CSS + JavaScript ล้วน (ES modules) ไม่มี build step — deploy บน GitHub Pages
- Backend: Supabase (Postgres, Auth, Storage, Edge Functions, pg_cron)
- ใช้ `@supabase/supabase-js` v2 ผ่าน CDN (esm.sh หรือ jsdelivr)
- แจ้งเตือน: Web Push (VAPID) ส่งจาก Supabase Edge Function
- ภาษา UI: ภาษาไทย, วันที่แสดงแบบไทย (พ.ศ.), เงินบาทแบบ 1,234.50 ฿

## โครงสร้างโฟลเดอร์ (เป้าหมาย — ตอนนี้โค้ดเดิมรวมอยู่ใน index.html, schedule.html)
```
/index.html
/manifest.json
/sw.js                  service worker (cache + push)
/css/style.css
/js/config.js           SUPABASE_URL, SUPABASE_ANON_KEY, VAPID_PUBLIC_KEY (แทนการให้ผู้ใช้กรอกเองใน Settings)
/js/supabase.js         สร้าง client
/js/auth.js
/js/router.js           hash router (#/dashboard, #/transactions, ...)
/js/pages/*.js          แต่ละหน้า
/js/push.js             subscribe / unsubscribe Web Push
/icons/                 192.png, 512.png, maskable
/supabase/migrations/   ไฟล์ SQL เรียงตามลำดับ
/supabase/functions/    Edge Functions
```

## กฎที่ต้องทำตามเสมอ
1. **ความปลอดภัย**
   - ทุกตารางต้อง `enable row level security` และมี policy ครบ select/insert/update/delete
   - ผู้ใช้เห็นเฉพาะข้อมูลของ project ที่ตัวเองเป็นสมาชิก (ผ่าน `project_members`)
   - service_role key และ VAPID private key ห้ามอยู่ใน frontend เด็ดขาด — ใช้ Supabase Secrets
   - Storage bucket ต้องมี RLS ด้วย
2. **Mobile-first**
   - ออกแบบที่ความกว้าง 375px ก่อน
   - ปุ่ม/จุดกดสูงอย่างน้อย 44px, font input อย่างน้อย 16px
   - เมนูหลักเป็น bottom navigation
   - ช่องจำนวนเงินใช้ `inputmode="decimal"`
   - รองรับ safe-area ของ iPhone (`env(safe-area-inset-bottom)`)
3. **โค้ด**
   - แยกไฟล์ตามหน้า ฟังก์ชันสั้น อ่านง่าย คอมเมนต์ภาษาไทยได้
   - SQL ทุกการเปลี่ยนแปลงเขียนเป็นไฟล์ migration ใหม่ใน `/supabase/migrations/` ห้ามแก้ไฟล์เก่า
   - จัดการ error ทุกครั้งที่เรียก Supabase และแสดงข้อความภาษาไทยที่เข้าใจง่าย
4. **ก่อนจบงานทุกครั้ง** สรุปว่าแก้ไฟล์อะไร และบอกขั้นตอนที่ผมต้องทำเองใน Supabase Dashboard (ถ้ามี)

## ฐานข้อมูล (ห้ามทำข้อมูลหาย)
โปรเจกต์นี้ต่อยอดจากโค้ดเว็บเดิม team-money แต่ใช้ Supabase project ของตัวเอง
schema ทั้งหมดอยู่ใน `supabase/000_full_schema.sql` (อ่านไฟล์นี้แทน old_schema.sql)
ห้ามรันไฟล์เก่าใน `supabase/migrations/` ซ้ำ — รวมไว้ใน 000 แล้ว
ตารางที่มีอยู่แล้ว:
- `projects` (สร้างผ่าน rpc `create_project_for_admin(p_name, p_budget)`)
- `project_members` (project_id, user_id, role 'admin' | 'member') — สิทธิ์ผูกกับ "โปรเจกต์" ไม่ใช่ "ทีม"
- `transactions` (project_id, type, description, amount, category, note, user_id, recorded_by)
- `work_schedules` (project_id, work_date, job_title, work_site, start_time, end_time, attendees, note, created_by)
- functions: `is_project_member`, `is_project_admin`, `is_any_project_admin`, `add_project_member`,
  `get_project_members`, `delete_project`
- RLS ปัจจุบัน: transactions ดู/แก้ได้เฉพาะ admin ของโปรเจกต์, work_schedules สมาชิกโปรเจกต์เห็นได้

กฎฐานข้อมูล:
- ห้าม drop / rename ตารางหรือคอลัมน์เดิม ห้าม truncate
- เปลี่ยนแปลงได้เฉพาะแบบเพิ่ม (add column nullable / ตารางใหม่ / policy ใหม่) ผ่าน migration ไฟล์ใหม่
- ก่อนเขียน migration ให้อ่าน `supabase/000_full_schema.sql` ทุกครั้ง
- ทุก migration ต้องรันซ้ำได้ (if not exists / drop policy if exists)

ตารางใหม่ที่จะเพิ่ม:
- `profiles` (id = auth.users.id, display_name, avatar_url)
- `push_subscriptions` (id, user_id, endpoint unique, p256dh, auth, user_agent, created_at)
- `notification_prefs` (user_id, new_transaction, assigned_work, daily_reminder, budget_alert)
- `audit_log` (Phase 6)
- คอลัมน์เพิ่มใน transactions: `date`, `receipt_path`, `vat`, `wht` (nullable)
- คอลัมน์เพิ่มใน work_schedules: `assignees uuid[]` (เก็บ attendees แบบข้อความเดิมไว้ด้วย)

## สิทธิ์ (ตามระบบเดิม)
- admin ของโปรเจกต์: จัดการเงิน สมาชิก และงานของโปรเจกต์นั้น
- member: เห็นและจัดการตารางงานของโปรเจกต์ที่ตัวเองอยู่ ไม่เห็นข้อมูลเงิน
- **ตั้งแต่ migration 20261213100000 (เจ้าของระบบขอ): ทุกคนเป็น admin ของทุก Project** — คนสมัครใหม่และ Project ใหม่ได้ admin อัตโนมัติ (ยังลดเป็น member รายคนได้ในตั้งค่า → สมาชิก)

## Phase
- [ ] Phase 0 สร้าง Supabase ของตัวเองด้วย 000_full_schema.sql + แยกไฟล์ index.html ให้เป็นโครงสร้างใหม่ (แยกไฟล์เสร็จ, ใส่ค่าใน js/config.js แล้ว — รอยืนยันว่ารัน supabase/setup_all.sql สำเร็จและ login ได้)
- [ ] Phase 1 ฟีเจอร์หลักบนมือถือ
- [x] Phase 2 PWA (manifest.json, sw.js, icons/, js/pwa.js — **ทุกครั้งที่ deploy ให้เปลี่ยน `VERSION` ใน sw.js** ผู้ใช้จะเห็นแถบ "มีเวอร์ชันใหม่")
- [x] Phase 3 Web Push (js/push.js, supabase/functions/send-push, migration 20261208100000 — ตั้งค่าใน Supabase แล้ว: Secrets, deploy send-push, Vault, VAPID public key ใน config.js)
- [x] Phase 4 ใบเสร็จ + ตารางงาน (js/receipt.js, bucket receipts + migration 20261209100000 — ตารางงานใช้ attendee_ids ที่ทำไว้ในขั้น 5 แทน assignees)
- [x] Phase 5 การเงินและรายงาน (js/tax.js, VAT/หัก ณ ที่จ่ายในฟอร์ม + สรุปภาษีในรายงาน, migration 20261210100000 — ไม่เพิ่มคอลัมน์ date เพราะใช้ created_at เป็นวันที่รายการอยู่แล้ว)
- [x] Phase 6 backup + keep-alive + audit log (audit: js/pages/audit.js + migration 20261211100000 · backup: supabase/functions/backup + js/pages/backup.js + migration 20261212100000 · keep-alive: .github/workflows/keep-alive.yml — ทำงานเมื่อ merge เข้า branch หลัก · deploy backup + Vault แล้ว · migration 20261215100000 ให้สิทธิ์ service_role)
- [x] ความคืบหน้า + สถานะ Project + เงินค้างรับ (js/pages/project.js, js/pages/receivables.js, js/progress.js, หน้า #/project?id=… · migration 20261217100000 รันแล้ว · cron แจ้งเงินค้างรับ 07:35 · backup รวมตารางใหม่แล้ว)
- [x] v3 ออกแบบใหม่ + ลูกค้า + ใบเสนอราคา/ใบแจ้งหนี้ (แถบหัวกรมท่า, เมนูล่าง วันนี้/Project/+/ตารางงาน/เงิน · js/pages/create.js, projectlist.js, recvpage.js, customers.js, quotes.js, doc.js · migration 20261218100000 รันแล้ว · backup รวมตารางใหม่แล้ว · พิมพ์ PDF ผ่าน window.print())
- [x] เชื่อมขั้นตอน ↔ งาน + ยืนยันติ๊กเสร็จพร้อมรายละเอียด (js/pages/taskdone.js · ฟอร์มงานเลือก "ขั้นตอน" ไม่มีช่องประเภทงานแล้ว (work_type = ชื่อขั้นตอน หรือ null) · work_schedules.task_id, project_tasks.done_note · migration 20261219100000 รันแล้ว)
- [x] คนที่ไปงาน (attendee_ids) แก้ไขงานนั้นได้ แต่ลบ/ย้าย Project ไม่ได้ (migration 20261220100000 รันแล้ว · canEditJob / canDeleteJob ใน schedule.js)
- [x] ปักหมุดสถานที่งานจากแผนที่ (js/mappicker.js: Leaflet + OpenStreetMap จาก CDN, ค้นหาผ่าน Photon แล้วค่อย Nominatim, ค้นไม่เจอมีลิงก์ไปค้นใน Google Maps, วางพิกัด/ลิงก์ Google Maps, ใช้ตำแหน่งตอนนี้ · work_schedules.site_lat/site_lng · ปุ่ม "นำทาง" เปิดตรงพิกัด · migration 20261221100000 รันแล้ว)
- [x] ชื่อเล่นผู้ใช้ + หน้าต้อนรับครั้งแรก (js/people.js personName() แทนอีเมลทั้งแอป, js/welcome.js ถามชื่อเล่น + ชวนเปิดแจ้งเตือน (ไว้ทีหลัง = ไม่ถาม 3 วัน), ตั้งค่า → ตั้งชื่อเล่น · ตาราง profiles + display_name_of() · แจ้งเตือนรายการเงินใช้ชื่อเล่น · migration 20261222100000 รันแล้ว · backup รวม profiles แล้ว)
- [x] ใบเสร็จรับเงิน / ใบกำกับภาษี (js/pages/salesreceipt.js + #/doc?receipt=… · ตั้งค่า → ข้อมูลบริษัท สวิตช์ "จดทะเบียน VAT" เปิด = TAX-ปีพ.ศ.-0001 ใบเสร็จรับเงิน/ใบกำกับภาษี, ปิด = RC-… ใบเสร็จรับเงิน · ออกจากเงินค้างรับที่ได้รับแล้ว · ออกแล้วแก้ไม่ได้ ต้องยกเลิกแล้วออกใหม่ (issue_receipt / void_receipt) · company_info.vat_registered/branch, customers.branch · migration 20261223100000 รันแล้ว · backup รวม receipts แล้ว)
- [x] หน้าเอกสาร (เงิน → เอกสาร) รวม ใบเสนอราคา / ใบแจ้งหนี้ / ใบเสร็จ (js/pages/doclists.js · ออกใบแจ้งหนี้/ใบเสร็จจากหน้านี้ได้ โดยเลือกงวดเงินค้างรับ · #/doc?…&from=docs กลับมาหน้าเอกสาร) + ฟอร์มใบเสนอราคาแบบย่อรายการ แถบบันทึกติดล่าง ลบต้องยืนยัน
- [x] ถามก่อนทิ้งการแก้ไข (askDiscard / sheetDirty / formSnapshot ใน js/ui.js — ทุก sheet ที่มี <form> ถามเมื่อกด X, พื้นหลัง, Esc, ยกเลิก, ปุ่ม back ของมือถือ · หน้าที่แก้ค้างใช้ setLeaveGuard(fn) ใน js/router.js: ใบเสนอราคา, ข้อมูลบริษัท · sheet ที่ไม่ต้องถามใช้ openSheet(..., { guard: false }))
- [x] แชร์ PDF (js/pdfshare.js: html2canvas จาก CDN + เขียน PDF เอง ภาพ JPEG หน้า A4, ตัดหน้าตามแถวตาราง · สร้างไฟล์ไว้ก่อนตอนเปิดเอกสาร แล้ว navigator.share / ไม่มีเมนูแชร์ = ดาวน์โหลด) + ขั้นตอนเอกสารของแต่ละงวด (js/pages/docchain.js ใน Project แท็บเงิน และใบเสนอราคาที่ตกลงแล้ว) + ยกเลิกใบเสร็จล้าง VAT/หัก ณ ที่จ่ายในรายการรายรับ (migration 20261224100000 รันแล้ว)
- [x] คัดลอกใบเสนอราคา (#/quote?id=new&from=<id> · ปุ่ม "คัดลอกรายการจากใบเสนอราคาเก่า" ในใบใหม่ / "คัดลอกเป็นใบใหม่" ในใบที่บันทึกแล้ว · ไม่เอาวันครบกำหนดงวด) + แนะนำรายการที่เคยใช้ตอนพิมพ์ชื่อรายการ (ชื่อ หน่วย ราคาล่าสุด จาก 300 ใบล่าสุด)
- [x] งวดชำระในใบเสนอราคา กรอกเป็น % หรือบาทก็ได้ (คำนวณให้กัน), ป้ายเลขงวด, ช่องครบกำหนดมีป้าย + วันที่ไทย, เพิ่มงวดได้ % ที่ยังขาดอัตโนมัติ, หัวการ์ดบอก "ขาดอีก x% / ครบ 100%" · ย่อเป็นบรรทัดเดียวเหมือนรายการ แตะเพื่อแก้ (openInst)
- [x] หน้าลูกค้า (js/pages/customer.js, #/customer?id=… · admin แตะลูกค้าจากรายชื่อ/หน้า Project → หน้านี้ ส่วน member ยังเป็น sheet เดิม · ยอดค้างรับ/รับแล้ว/งานที่ตกลง + งวดค้างรับ, Project, ใบเสนอราคา, ใบแจ้งหนี้, ใบเสร็จ · เอกสารเปิดด้วย &from=cust-<id> กลับมาหน้าลูกค้า) + ค้นหาในหน้าเอกสาร (#docSearch, matchDoc() ใน doclists.js: ทุกคำต้องเจอ ในเลขที่/ลูกค้า/ชื่องาน/ยอดเงิน ใช้ร่วมทั้ง 3 ชนิด)
- [x] ต้นทุนในรายการใบเสนอราคา (items[].cost ต่อหน่วย ใน jsonb เดิม ไม่ต้อง migration · ช่อง "ต้นทุน/หน่วย" มีรูปกุญแจ · แสดงกำไร/% ต่อรายการ และกล่อง "กำไรโดยประมาณ" (#qProfit, calcCost) ใต้ยอดรวม = ยอดก่อน VAT − ต้นทุนรวม · doc.js ไม่แสดงต้นทุนใน PDF · คัดลอกใบ/แนะนำรายการเอาต้นทุนมาด้วย)
- [x] จัดหมวดเมนูใหม่ (แบบ A): เมนูล่างเหมือนเดิม · เงิน → แท็บ "ขาย" = เสนอราคา/แจ้งหนี้/ใบเสร็จ/ลูกค้า (docKind customer ใน quotes.js, #/quotes?kind=invoice|receipt|customer, #/customers เก่า redirect มาที่นี่) · ปุ่ม + แบ่งกลุ่ม งาน/เงิน/ขาย เป็นไทล์ (GROUPS ใน create.js; เพิ่มใบแจ้งหนี้ ใบเสร็จ ลูกค้าใหม่) · ตั้งค่าแบ่งกลุ่ม บริษัท/ทีม/แอป/ข้อมูล (บริษัท+ทีม เฉพาะ admin)
- [x] โครงเมนูใหม่ (v4) — หน้าตารางงานมีปุ่มใหญ่ #schedAdd "เพิ่มตารางงาน(วันนี้ | วันที่)" ใต้รายการงานของวันที่เลือก (แบบปุ่มสร้าง Project) · ปุ่ม + ของ admin เปิดเมนูสร้างใหม่ทุกหน้ารวมหน้าตารางงาน (กลุ่มงาน = เพิ่มตารางงาน / สร้าง Project / เพิ่มขั้นตอน; member ยังเปิดฟอร์มงานทันที): เมนูล่าง admin = วันนี้ | งาน | + | ขาย | เงิน · member = วันนี้ | + | งาน · แต่ละหมวดมีแท็บบน (#groupTabs, TAB_GROUPS ใน app.js, ปุ่มเมนูจำแท็บล่าสุด): งาน = ตารางงาน/Project · ขาย = เสนอราคา (#/quotes) / เก็บเงิน (#/receivables?mode=open|received|invoice|receipt — recvpage.js รวมค้างรับ รับแล้ว ใบแจ้งหนี้ ใบเสร็จ + ค้นหา) / ลูกค้า (#/customers) · เงิน = รายการ/รายงาน · route.group = work|sales|money · ลิงก์เก่า #/quotes?kind=… redirect ให้
- [x] แหล่งอ้างอิงราคา + สมุดราคา: แต่ละรายการในใบเสนอราคามีส่วน "แหล่งซื้อ / อ้างอิง" (ลูกค้าไม่เห็น) = items[].ref_shop / ref_url / ref_file / ref_file_name ใน jsonb เดิม · ไฟล์ใบราคาจากซัพอยู่ bucket `quote-refs` (private, 10 MB, รูป/PDF, เฉพาะ admin — migration 20261225100000 รันแล้ว · js/quoteref.js · ไฟล์ที่บันทึกแล้วไม่ลบเพราะใบที่คัดลอกอาจใช้ร่วม) · js/pricebook.js รวมรายการจาก 500 ใบล่าสุด (ช่วงราคาขาย ทุนล่าสุด ร้าน ลิงก์ เตือนทุนเก่า > 90 วัน) · ขาย → แท็บ "ราคา" (#/prices, js/pages/prices.js) แตะดูประวัติทุกครั้ง · ตอนพิมพ์ชื่อรายการ คำแนะนำโชว์ราคาเก่า/ทุน/ร้าน และกล่อง "เคยเสนอ x ครั้ง" กดดูประวัติได้
- [x] ราคาจากซัพ (ตาราง price_refs: item, unit, cost, shop, url, file_path, file_name, note, quoted_on · RLS เฉพาะ admin · migration 20261226100000 รันแล้ว · backup รวม price_refs + deploy backup แล้ว) — บันทึกราคาทุน/ร้าน/ลิงก์/ไฟล์ได้โดยไม่ต้องออกใบเสนอราคา (js/pages/priceref.js openPriceRefForm) · ปุ่ม + มีกลุ่ม "ราคา" (เพิ่มรายการราคา / รายการราคา → #/prices) · หน้า ขาย → ราคา มีปุ่ม "เพิ่มรายการราคา" · ในประวัติขึ้นว่า "เพิ่มเอง" · pricebook รวมเข้าเป็นประวัติเดียวกัน (sells / sups) แก้/ลบได้จากประวัติ · ไฟล์ของ price_refs ลบตามเมื่อเปลี่ยน/ลบ
- [x] จัดวางใหม่ v4.3: เมนู + เป็นแถวเล็ก 2 คอลัมน์ (ไอคอน + ชื่อ) (GROUPS ใน create.js เรียงตายตัว) · หน้า ขาย → ราคา: ค้นหา + ปุ่ม "เพิ่ม" บรรทัดเดียว, ตัวเรียง ล่าสุด/ใช้บ่อย/ทุนเก่า (นับจำนวน), การ์ดรายการโชว์ ขายล่าสุด / ทุนล่าสุด (ต่อหน่วย) + ป้าย % กำไร + เสนอกี่ครั้ง ช่วงราคา ร้าน + เตือนทุนเก่า
- [x] รายการที่เปิดในใบเสนอราคาแบ่ง 2 แท็บ (itemTab ใน quotes.js): "ลูกค้าเห็น" = ชื่อ จำนวน หน่วย ราคา + แถบ "เคยขาย …" (pastMiniHtml) · "ดูเอง" = เคยเสนอ/ทุนเก่า, ต้นทุน + กำไร, ร้าน ลิงก์ ไฟล์ (ownPaneHtml) · แท็บดูเองมีป้ายกำไร % · เมนู + เรียงตายตัว งาน เงิน ขาย ราคา · v4.4.1 ตรวจทาน: เพิ่ม/แก้ราคาจากประวัติระหว่างแก้ใบเสนอราคา → คำแนะนำราคาอัปเดตทันที (et:data-changed ใน quotes.js), ลบโค้ด/CSS เก่าของ .q-ref ที่ไม่ใช้แล้ว
- [x] จอคอม v4.5: ใบเสนอราคา ≥1100px แบ่ง 2 ฝั่ง (.q-aside = ยอดรวม/กำไร/แถบบันทึก/ปุ่มอื่น ติดขวาตอนเลื่อน · มือถือใช้ display: contents + order ลำดับเดิม) · หน้า ขาย → ราคา ≥900px การ์ด 2 คอลัมน์ · ตั้งค่า กว้างสุด 760px
- [x] ตรวจ UI v4.6: ฟอร์มงาน ชื่องาน/วันที่ขึ้นก่อน ขั้นตอนย่อ 4 อัน + "ดูทั้งหมด" (STEP_PEEK ใน jobform.js) · เมนู + มีแถวใช้บ่อย (QUICK ใน create.js: บันทึกรายจ่าย / เพิ่มตารางงาน ไม่ซ้ำในกลุ่ม) · วันที่ไทยใต้ช่องวันที่ในใบเสนอราคา (addThaiDateHints export ใน ui.js) · ช่องค้นหา + ปุ่มเพิ่มบรรทัดเดียวทุกหน้ารายการ (.search-add / .add-btn) · เก็บเงิน: โหมดเป็นชิป ไม่ใช่แท็บซ้อน (#rpAdd, #rpHint) · ป้ายสถานะไม่ยืด (แก้ชื่อชนกัน .q-side → .q-aside) · การ์ด Project เงินมีสตางค์ ไม่ซ้ำ % · custInitial() ข้าม บจก./หจก. · งานของฉันไม่ซ้ำกับวันที่เลือก · หน้าราคา "ยังไม่เคยขาย / ยังไม่ใส่ทุน"
- [x] สต็อกของ v4.7 (งาน → แท็บ "สต็อก" #/stock, js/stock.js + js/pages/stock.js · ตาราง stock_items/stock_moves + function stock_list/stock_receive/stock_withdraw/stock_return/stock_adjust/stock_my_outs (security definer) · migration 20261227100000 รันแล้ว · backup รวมแล้ว + deploy แล้ว) — รับเข้า (Admin, ทุนเฉลี่ยถ่วงน้ำหนัก) / เบิกไปงาน (ทุกคนที่อยู่ใน Project — ตัดสต็อก + ลงรายจ่าย "วัสดุ/อุปกรณ์" ให้อัตโนมัติ, ห้ามเบิกเกิน) / คืน (คนที่เบิกหรือ Admin — ลดรายจ่ายตาม) / นับปรับยอด (Admin, ไม่ลงรายจ่าย) · ช่างไม่เห็นทุน/มูลค่า · ตารางเขียนตรงไม่ได้ (Admin แก้ได้แค่ชื่อ หน่วย ขั้นต่ำ หมายเหตุ) · ลิงก์: ปุ่ม + กลุ่ม "สต็อก", รายละเอียดงาน "เบิกของจากสต็อกไปงานนี้", หน้าวันนี้ "ของใกล้หมด" (#/stock?low=1), สมุดราคามีประวัติ "รับเข้าสต็อก" · แผน/สเปก docs/superpowers/
- [x] สต็อก ↔ ราคา v4.7.1 (ไม่ย้ายหมวด — สต็อกอยู่ งาน, ราคาอยู่ ขาย): loadPriceBook ใส่ e.inStock จาก stock_list (จับคู่ itemKey ชื่อ) · stockTagHtml/stockTagText/openPriceHistoryFor ใน pricebook.js · หน้าราคา + คำแนะนำในใบเสนอราคา + แถบ "เคยขาย" มีป้าย "มีในสต็อก x" / "สต็อกหมด" · ประวัติราคามีปุ่ม "ดูในสต็อก" (เปิด openStockItem) · รายละเอียดของในสต็อก (Admin) มีปุ่ม "ประวัติราคา"
