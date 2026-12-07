# Cloud: Supabase + Vercel + Gemini + Discord

## 1. ภาพรวม

```
Gateway ──HTTPS + DEVICE_TOKEN──► Vercel (Next.js API)  ──secret key──► Supabase (Postgres)
          POST /api/ingest   ข้อมูลเซนเซอร์                               telemetry, gateway_status
          GET  /api/settings คำสั่งพัดลม / ค่าที่ AI ตั้ง                   settings
          POST /api/wake     ตื่นแล้ว → AI วิเคราะห์ ──► Gemini              sleep_reports
                                                   └──► Discord (แจ้งเตือน)
หน้าเว็บ (ของเรา / ของเพื่อน) ── GET /api/data, POST /api/control
Vercel Cron 14:00 ── GET /api/cron/analyze (สำรอง ถ้ายังไม่มีใครกดตื่น)
```

| ไฟล์ | หน้าที่ |
|---|---|
| `web-dashboard/supabase/schema.sql` | สร้างตารางทั้งหมด + RLS (รันครั้งเดียวใน Supabase) |
| `web-dashboard/src/lib/server.ts` | Supabase client ฝั่ง server, ตรวจ DEVICE_TOKEN, ส่ง Discord |
| `web-dashboard/src/lib/analyze.ts` | สรุปสถิติทั้งคืน → Gemini → บันทึกรายงาน + ตั้งพัดลมคืนถัดไป |
| `web-dashboard/src/app/api/*/route.ts` | API ทั้งหมด |
| `web-dashboard/src/app/page.tsx` | หน้าดูข้อมูลแบบง่าย (dashboard หลักเป็นของเพื่อน) |
| `web-dashboard/vercel.json` | ตั้ง cron 07:00 UTC = 14:00 เวลาไทย |
| `web-dashboard/.env.example` | รายการ environment variables ที่ต้องใส่ |

## 2. Schema (ตาราง)

| ตาราง | เก็บอะไร | ใครเขียน | ใช้ทำอะไร |
|---|---|---|---|
| **telemetry** | ข้อมูลดิบทุกแถวจาก gateway (5 วิ/แถว/node): หัวใจ, นิ้ว, การขยับ, อุณหภูมิ, ความชื้น, แสง, เสียง, ระดับพัดลม, seq, สถานะเซนเซอร์ | `/api/ingest` | **M5** ข้อมูลดิบบน cloud, กราฟย้อนหลัง, ส่งให้ AI |
| **gateway_status** | สถานะล่าสุดของ gateway 1 แถว: fw, uptime, buffer, สถิติ packet ต่อ node | `/api/ingest` | online/offline, packet delivery rate |
| **settings** | 1 แถวเท่านั้น: `mode`, `fan_level` (manual), `ai_fan_level`, `stop_cmd`, `resume_cmd` | `/api/control`, AI | gateway อ่านทุก 5 วิ → คุมพัดลม |
| **sleep_reports** | 1 แถวต่อคืน: คะแนน, สรุป, คำแนะนำ, ระดับพัดลมคืนถัดไป, สถิติที่ส่งให้ AI | AI (`analyze.ts`) | **M4** ผลการตัดสินใจของ AI |
| **user_ratings** | 1 แถวต่อคืน: คะแนน 1–5 ที่ผู้ใช้ให้เอง | `/api/control` | วัด **AI accuracy** (เทียบกับคะแนน AI) |
| **alerts** | คีย์ของการแจ้งเตือน + เวลาส่งล่าสุด | `notify()` | กัน Discord แจ้งเรื่องเดิมรัว ๆ (M6) |

**คอลัมน์สำคัญของ telemetry**
- `received_at`: เวลาที่ server ได้รับ / `device_ts`: เวลาที่ gateway บันทึก → ใช้วัด **latency** ได้
- `node_id`: 0 = ค่าห้องอย่างเดียว, 1–8 = node จริง, 101–102 = node จำลอง (`simulated = true`)
- `seq`: ใช้ดูว่าข้อมูลขาดหายไหม
- `finger`: มีคนนอน (นิ้วแนบ MAX30102) → AI ใช้หาเวลาเข้านอนและตื่น

**ทำไม `stop_cmd` / `resume_cmd` เป็นตัวนับ ไม่ใช่ true/false?**
ถ้าเป็น true/false gateway จะไม่รู้ว่าเป็นคำสั่ง "ใหม่" หรือคำสั่งเดิมที่ทำไปแล้ว ถ้าเป็นตัวนับ gateway จะทำตามเฉพาะตอน**เลขเพิ่มขึ้น**เท่านั้น ปุ่มบนเครื่องกับปุ่มบนเว็บจึงไม่ทับกัน

**ความปลอดภัย (E5)**
- ทุกตารางเปิด **RLS** และมีแค่ policy **อ่าน** สำหรับ anon → หน้าเว็บของเพื่อนอ่านข้อมูลด้วย publishable key ได้ แต่**เขียนไม่ได้**
- เขียนได้เฉพาะ API บน Vercel ที่ใช้ `SUPABASE_SECRET_KEY` (อยู่ใน environment ของ Vercel ไม่อยู่ใน repo)
- gateway ต้องแนบ `Authorization: Bearer DEVICE_TOKEN` ทุกคำขอ ไม่งั้นได้ 401

## 3. AI หลังตื่น (M4) — `analyze.ts`

1. ดึง telemetry 14 ชม. ล่าสุด
2. `summarize()`: หาเวลาเข้านอน–ตื่น (จาก `finger`), จำนวนครั้งที่ตื่นกลางดึก (หลุดเซนเซอร์ > 5 นาที), หัวใจเฉลี่ย/ต่ำสุด/สูงสุด, การขยับ, จำนวนครั้งที่ขยับแรง, อุณหภูมิ, ความชื้น, เสียงดัง และค่ารายชั่วโมง
3. ส่งสถิติให้ **Gemini** (บังคับตอบเป็น JSON ด้วย `responseSchema`): `score`, `summary`, `advice`, `fan_level_next_night`, `fan_reason`
4. บันทึก `sleep_reports` และ**เขียน `settings.ai_fan_level`** → gateway ใช้คุมพัดลมคืนถัดไป (**closed loop**)
5. ส่งสรุปเข้า Discord (M6)
- คืนเดียวกันวิเคราะห์ครั้งเดียว (ปุ่มกดซ้ำหรือ cron จะข้าม) ยกเว้นกด "วิเคราะห์ใหม่"

## 4. ขั้นตอนตั้งค่า (ทำครั้งเดียว)

### 4.1 Supabase
1. **SQL Editor → New query** → วางทั้งไฟล์ `web-dashboard/supabase/schema.sql` → **Run**
2. **Project Settings → API Keys** จดไว้ (ห้ามส่งในแชต):
   - Project URL → `NEXT_PUBLIC_SUPABASE_URL`
   - **Secret key** (หรือ `service_role`) → `SUPABASE_SECRET_KEY`

### 4.2 Gemini
- https://aistudio.google.com → **Get API key** → `GEMINI_API_KEY`

### 4.3 Discord
- ช่องแชต → Edit Channel → Integrations → Webhooks → New Webhook → Copy URL → `DISCORD_WEBHOOK_URL`

### 4.4 Vercel
1. https://vercel.com → **Add New → Project** → เลือก repo `smart-sleep-iot`
   - ⚠️ ต้อง push โค้ดชุดนี้ขึ้น GitHub ก่อน Vercel ถึงจะเห็น (หรือใช้ Vercel CLI deploy จากเครื่อง)
2. **Root Directory = `web-dashboard`**
3. **Environment Variables:** ใส่ทุกตัวใน `.env.example` (สุ่ม `DEVICE_TOKEN` และ `CRON_SECRET` เอง)
4. Deploy → จะได้ URL เช่น `https://smart-sleep-xxx.vercel.app`

### 4.5 Gateway
แก้ `firmware-gateway/include/secrets.h`:
- `CLOUD_BASE_URL` = URL ของ Vercel (ไม่มี `/` ท้าย)
- `DEVICE_TOKEN` = ค่าเดียวกับใน Vercel
- `CLOUD_CA_PEM` = root certificate ของโดเมน Vercel (Claude จะดึงให้หลัง deploy)
แล้วอัปโหลด (USB หรือ OTA)

## 5. ทดสอบ

| ทดสอบ | คาดหวัง |
|---|---|
| เปิดหน้าเว็บ Vercel | เห็น "Gateway 🟢 online" และค่าล่าสุดเปลี่ยนทุก 5 วิ |
| Supabase → Table editor → telemetry | มีแถวใหม่เพิ่มเรื่อย ๆ |
| กด "หยุดพัดลม" บนเว็บ | พัดลมหยุดภายใน ~5 วิ |
| ถอด node | Discord ได้ข้อความ "node หลุดการเชื่อมต่อ" |
| ปิด WiFi 5 นาทีแล้วเปิด | ข้อมูลช่วงที่หลุดถูกส่งย้อนหลังครบ (E4) |
| กดปุ่มค้าง 3 วิ หรือ "ตื่นแล้ว" บนเว็บ | ได้รายงาน AI + Discord + `ai_fan_level` เปลี่ยน |
