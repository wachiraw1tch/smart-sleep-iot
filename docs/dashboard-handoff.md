# Smart Sleep IoT — ข้อมูลสำหรับทำ Dashboard หลัก

> ไฟล์นี้รวมทุกอย่างที่ต้องใช้ทำหน้า dashboard: ระบบทำงานยังไง, ข้อมูลอยู่ที่ไหน, แต่ละค่าหมายถึงอะไร, ปุ่มสั่งงาน, และสิ่งที่ dashboard ควรมีเพื่อเก็บคะแนน

---

## 1. ภาพรวมระบบ

```
[Sensor node]  MAX30102 (หัวใจ) + MPU6050 (การขยับ)   — ติดตัวคนนอน
      │ ESP-NOW ทุก 1 วินาที
      ▼
[Gateway]  DHT11 (อุณหภูมิ/ความชื้น) + KY-018 (แสง) + KY-037 (เสียง) + พัดลม 12V + ปุ่มหยุด
      │ HTTPS ทุก 5 วินาที
      ▼
[Backend]  https://smart-sleep-iot.vercel.app  (Next.js API บน Vercel)
      │
      ├── Supabase (ฐานข้อมูล)  ◄── Dashboard อ่านข้อมูลจากตรงนี้
      ├── Gemini (AI วิเคราะห์การนอนหลังตื่น -> ตั้งพัดลมคืนถัดไป)
      └── Discord (แจ้งเตือน)
```

**Dashboard ทำได้ 2 อย่าง:** อ่านข้อมูล (จาก Supabase หรือ API) และกดปุ่มสั่งงาน (ผ่าน API)

---

## 2. ค่าที่ต้องใช้ (สาธารณะ ใส่ในโค้ดหน้าเว็บได้)

| ชื่อ | ค่า |
|---|---|
| Backend URL | `https://smart-sleep-iot.vercel.app` |
| Supabase URL | `https://aseejpnkkfcrnnltytqg.supabase.co` |
| Supabase publishable key | `sb_publishable_wrowd2-49QHOw6HjlwWaBQ_rCps85Hy` |

- publishable key **อ่านได้อย่างเดียว** (เปิด RLS ไว้) เขียน/ลบไม่ได้ จึงปลอดภัยที่จะอยู่ในหน้าเว็บ
- **ห้ามขอ/ใช้ secret key ในหน้าเว็บ** — ถ้าต้องการสั่งงาน ให้เรียก `/api/control` (หัวข้อ 5)

---

## 3. อ่านข้อมูล (เลือกทางใดทางหนึ่ง)

### ทาง A: API ของ backend (ง่ายสุด ไม่ต้องติดตั้งอะไร)
```js
const res = await fetch("https://smart-sleep-iot.vercel.app/api/data");
const data = await res.json();
```
ผลลัพธ์:
```jsonc
{
  "latest":   [ /* telemetry 200 แถวล่าสุด ใหม่สุดอยู่บน (หัวข้อ 4.1) */ ],
  "status":   [ { "device": "gateway-1", "updated_at": "...", "status": { /* หัวข้อ 4.2 */ } } ],
  "settings": { "mode": "auto", "fan_level": 0, "ai_fan_level": 50, "stop_cmd": 3, "resume_cmd": 4, ... },
  "reports":  [ /* sleep_reports 7 คืนล่าสุด (หัวข้อ 4.4) */ ],
  "ratings":  [ /* user_ratings 7 คืนล่าสุด */ ],
  "latency":  { "samples": 120, "mean_ms": 1850, "min_ms": 870, "max_ms": 5200 },
  "error":    null
}
```
แนะนำ: เรียกทุก 5 วินาที (gateway ส่งขึ้นทุก 5 วินาที)

### ทาง B: Supabase ตรง (ได้ Realtime — ข้อมูลใหม่เด้งเข้ามาเอง)
```bash
npm install @supabase/supabase-js
```
```js
import { createClient } from "@supabase/supabase-js";

const supabase = createClient(
  "https://aseejpnkkfcrnnltytqg.supabase.co",
  "sb_publishable_wrowd2-49QHOw6HjlwWaBQ_rCps85Hy"
);

// ข้อมูลล่าสุด 100 แถว
const { data: rows } = await supabase
  .from("telemetry").select("*")
  .order("received_at", { ascending: false }).limit(100);

// ข้อมูลช่วงเวลา (เช่น ทั้งคืน) สำหรับกราฟย้อนหลัง — ดึงทีละ 1000 แถว
const { data: night } = await supabase
  .from("telemetry").select("received_at,node_id,hr,finger,move_avg,temp,hum,light,noise_avg,fan_level")
  .gte("received_at", "2026-12-07T15:00:00Z").lte("received_at", "2026-12-08T03:00:00Z")
  .eq("node_id", 1).order("received_at").range(0, 999);

// Realtime: แถวใหม่เข้ามาเมื่อไหร่ได้ทันที
supabase.channel("live")
  .on("postgres_changes", { event: "INSERT", schema: "public", table: "telemetry" },
      (payload) => console.log(payload.new))
  .subscribe();

// รายงาน AI / สถานะ gateway / ค่าตั้ง
const { data: reports }  = await supabase.from("sleep_reports").select("*").order("night_date", { ascending: false });
const { data: status }   = await supabase.from("gateway_status").select("*");
const { data: settings } = await supabase.from("settings").select("*").eq("id", 1).single();
```

> **เวลา:** ทุกคอลัมน์เวลาเป็น UTC — แสดงผลให้แปลงเป็นเวลาไทย เช่น
> `new Date(r.received_at).toLocaleString("th-TH", { timeZone: "Asia/Bangkok" })`

---

## 4. ตารางและความหมายของแต่ละค่า

### 4.1 `telemetry` — ข้อมูลดิบ (แถวใหม่ทุก 5 วินาที ต่อ node)

| คอลัมน์ | ชนิด | ความหมาย | หมายเหตุสำหรับแสดงผล |
|---|---|---|---|
| `id` | int | ลำดับแถว | |
| `received_at` | เวลา (UTC) | เวลาที่ server ได้รับ | ใช้เป็นแกนเวลาของกราฟ |
| `device_ts` | เวลา (UTC) / null | เวลาที่ gateway วัด | `received_at − device_ts` = latency |
| `node_id` | int | **0** = ค่าห้องอย่างเดียว (ไม่มี node), **1–8** = node จริง, **101–102** = node จำลอง | กรอง `simulated = false` ถ้าจะแสดงเฉพาะของจริง |
| `simulated` | bool | ข้อมูลจาก node จำลอง (ทดสอบ scalability) | แสดงป้าย "จำลอง" |
| `online` | bool | node ยังส่งข้อมูลมาใน 10 วิล่าสุด | 🟢 / 🔴 |
| `max_ok` | bool | เซนเซอร์หัวใจ MAX30102 ทำงาน | false = แจ้ง "เซนเซอร์หัวใจมีปัญหา" |
| `mpu_ok` | bool | เซนเซอร์การขยับ MPU6050 ทำงาน | false = แจ้ง "เซนเซอร์การขยับมีปัญหา" |
| `seq` | int | เลขลำดับข้อความจาก node | ไม่ต้องแสดง |
| `hr` | int | อัตราการเต้นหัวใจ (BPM) | **0 = ไม่มีค่า** (ไม่มีนิ้ว/จับจังหวะไม่ได้) → แสดง "--" |
| `finger` | bool | **มีคนนอน/สวมเซนเซอร์อยู่** | ใช้แสดงสถานะ "กำลังนอน / ไม่อยู่บนเตียง" |
| `move_avg` | float | การขยับเฉลี่ยใน 1 วิ (m/s²) | ~0.00–0.05 นิ่ง, > 0.1 ขยับ, > 0.5 ขยับแรง/พลิกตัว |
| `move_max` | float | การขยับสูงสุดใน 1 วิ | ใช้จับ "พลิกตัว" |
| `temp` | float / null | อุณหภูมิห้อง (°C) | null = เซนเซอร์อ่านไม่ได้ |
| `hum` | float / null | ความชื้น (%) | |
| `light` | int | แสง ค่าดิบ 0–4095 | **ค่ายิ่งสูงยิ่งมืด** (เปิดไฟ ~1200–1500, ปิดไฟ ~3900) → แสดงเป็น % ความสว่าง = `round(100 × (1 − light/4095))` |
| `noise_avg` | int | ความดังเฉลี่ย (ค่าดิบ peak-to-peak) | ไม่ใช่ dB — แสดงเป็นระดับ "เงียบ/ปกติ/ดัง" |
| `noise_max` | int | ความดังสูงสุดใน 1 วิ | > ~600 = เสียงดังกระทันหัน |
| `fan_level` | int | ความแรงพัดลมตอนนั้น 0–100 % | |

### 4.2 `gateway_status` — สถานะล่าสุดของ gateway (1 แถว)

| ค่าใน `status` | ความหมาย |
|---|---|
| `updated_at` (คอลัมน์) | อัปเดตล่าสุด — **เกิน 30 วิ = gateway offline** |
| `fw` | เวอร์ชันเฟิร์มแวร์ (เปลี่ยนตอน demo OTA) |
| `uptime_s` | gateway ทำงานมากี่วินาที (รีเซ็ต = รีสตาร์ท) |
| `buffered` | ข้อมูลที่ค้างรอส่ง (เน็ตหลุดจะเพิ่ม แล้วลดเมื่อส่งย้อนหลังได้) |
| `dropped` | ข้อมูลที่ทิ้งเพราะบัฟเฟอร์เต็ม |
| `fan_stopped` | พัดลมถูกสั่งหยุด (ปุ่ม/เว็บ) |
| `mode` | `auto` / `manual` |
| `nodes[]` | สถิติต่อ node: `node_id`, `received`, `missed`, `duplicates`, `i2c_resets`, `last_seen_ms_ago` |

**Packet delivery rate** = `received / (received + missed) × 100%`

### 4.3 `settings` — ค่าตั้ง (1 แถว, id = 1)

| คอลัมน์ | ความหมาย |
|---|---|
| `mode` | `auto` = ใช้ระดับที่ AI ตั้ง (เปิดเฉพาะตอนมีคนนอน), `manual` = ใช้ `fan_level` |
| `fan_level` | ความแรงที่ตั้งเอง 0–100 (โหมด manual) |
| `ai_fan_level` | ความแรงที่ AI ตั้งให้คืนนี้ 0–100 |
| `stop_cmd`, `resume_cmd` | เลขลำดับคำสั่งหยุด/เปิด (ไม่ต้องแสดง — ใช้ `gateway_status.fan_stopped` แทน) |
| `sleep_start` | เวลาที่กด "เริ่มนอน" ล่าสุด (UTC, null = ยังไม่เคยกด) — AI ใช้ข้อมูลตั้งแต่เวลานี้ |

### 4.4 `sleep_reports` — ผลวิเคราะห์ของ AI (1 แถวต่อคืน)

| คอลัมน์ | ความหมาย |
|---|---|
| `night_date` | วันที่ของคืนนั้น (เข้านอนวันที่เท่าไหร่) |
| `score` | คะแนนการนอน 0–100 |
| `summary` | สรุปภาษาไทย |
| `advice` | คำแนะนำ + เหตุผลที่ตั้งพัดลม |
| `fan_level_next_night` | ระดับพัดลมที่ AI ตั้งให้คืนถัดไป |
| `trigger` | ใครสั่งวิเคราะห์: `button` (กดปุ่มที่เครื่อง) / `web` / `cron` |
| `stats` | สถิติที่ส่งให้ AI (JSON) — ดูหัวข้อด้านล่าง |
| `model` | โมเดล AI ที่ใช้ |

**`stats`** (ใช้ทำการ์ดสรุปตอนเช้าได้เลย):
`bed_time_th`, `wake_time_th`, `hours_in_bed`, `awakenings` (ตื่นกลางดึกกี่ครั้ง), `hr_avg`, `hr_min`, `hr_max`,
`movement_avg`, `movement_events` (ขยับแรงกี่ครั้ง), `temp_avg`, `temp_max`, `hum_avg`,
`brightness_pct_avg` (ความสว่างเฉลี่ย 0–100 %, 0 = มืดสนิท), `noise_events` (เสียงดังกี่ครั้ง), `fan_level_avg`,
`sleep_start_source` (`button` = ผู้ใช้กด "เริ่มนอน", `auto` = ระบบเดาช่วงนอนเอง),
`data_quality` → `{ hr_valid_pct, movement_valid_pct }` (% ของเวลานอนที่เซนเซอร์อ่านค่าได้จริง),
`hourly` → `{ "23:00": { "move", "hr", "temp", "noise" }, ... }` (ค่าเฉลี่ยรายชั่วโมง — ทำกราฟแท่งได้)

### 4.5 `user_ratings` — คะแนนที่ผู้ใช้ให้เอง
`night_date`, `rating` (1–5) — ใช้เทียบกับ `sleep_reports.score` เพื่อวัดความแม่นของ AI

---

## 5. ปุ่มสั่งงาน — `POST /api/control`

เรียกจากเบราว์เซอร์ได้เลย (เปิด CORS ไว้แล้ว) **ไม่ต้องใช้ key**

```js
async function control(action, value) {
  const res = await fetch("https://smart-sleep-iot.vercel.app/api/control", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, value }),
  });
  return res.json();
}
```

| ปุ่ม | เรียก | ผล | เวลา |
|---|---|---|---|
| หยุดพัดลม | `control("stop")` | ปิดพัดลม | ≤ 5 วิ |
| เปิดพัดลมกลับ | `control("resume")` | เปิดกลับ | ≤ 5 วิ |
| โหมดอัตโนมัติ (AI) | `control("mode", "auto")` | ใช้ระดับที่ AI ตั้ง เปิดเฉพาะตอนมีคนนอน | ≤ 5 วิ |
| โหมดตั้งเอง | `control("mode", "manual")` | ใช้ค่าจากแถบเลื่อน | ≤ 5 วิ |
| แถบเลื่อนความแรง | `control("fan_level", 70)` | 0–100 (มีผลในโหมด manual) | ≤ 5 วิ |
| **เริ่มนอน** | `control("sleep_start")` | บันทึกเวลาเริ่มนอน — AI จะใช้ข้อมูลหลังเวลานี้เท่านั้น | ทันที |
| ยกเลิกเริ่มนอน | `control("sleep_start", "clear")` | กลับไปให้ระบบเดาช่วงนอนเอง | ทันที |
| ตื่นแล้ว | `control("wake")` | AI วิเคราะห์ทั้งคืน + Discord (คืนละครั้ง) | 10–50 วิ |
| วิเคราะห์ใหม่ | `control("wake", "force")` | วิเคราะห์ทับของเดิม | 10–50 วิ |
| ให้คะแนนการนอน | `control("rating", { night_date: "2026-12-07", rating: 4 })` | 1–5, คืนที่มีรายงาน (กดซ้ำ = แก้คะแนน) · แบบเก่า `control("rating", 4)` = คืนล่าสุดที่มีรายงาน | ทันที |
| ทดสอบแจ้งเตือน | `control("test_alert")` | ส่งข้อความทดสอบเข้า Discord | ทันที |

ผลของ `wake` อาจเป็น `{"skipped": true, "reason": "not enough sleep data"}` (ยังไม่มีช่วงที่มีคนนอน) หรือ `"already analyzed"` (คืนนี้วิเคราะห์แล้ว — ใช้ `force`)

> หลังกดปุ่มพัดลม ให้รอดูผลจาก `gateway_status.status.fan_stopped` / `mode` และ `telemetry.fan_level` ที่เปลี่ยนตาม (ภายใน ~5–10 วิ) — แสดงสถานะ "กำลังส่งคำสั่ง..." ระหว่างรอ

---

## 6. หน้า dashboard ควรมีอะไร (เรียงตามคะแนนที่ได้)

**หน้า 1 — ตอนนี้ (Live)** — *UX, M5*
- สถานะ: Gateway 🟢/🔴 (`updated_at` < 30 วิ), Node แต่ละตัว 🟢/🔴 (`online`), เวลาอัปเดตล่าสุด
- สถานะคน: "กำลังนอน" (`finger`) / "ไม่อยู่บนเตียง"
- การ์ดค่าใหญ่ ๆ: หัวใจ (`hr`, 0 = "--"), การขยับ, อุณหภูมิ, ความชื้น, แสง, เสียง, พัดลม %
- ป้ายเตือนเซนเซอร์เสีย (`max_ok`/`mpu_ok` = false, `temp` = null) — *ใช้เป็นหลักฐาน test case "sensor unplugged"*
- ปุ่ม: **"เริ่มนอน"**, หยุด/เปิดพัดลม, auto/manual, แถบเลื่อนความแรง, "ตื่นแล้ว"

**หน้า 2 — ย้อนหลัง (History)** — *Field testing ≥ 24 ชม.*
- เลือกคืน → กราฟเส้นตามเวลา: หัวใจ, การขยับ, อุณหภูมิ, เสียง, แสง, ระดับพัดลม
- ไฮไลต์ช่วงที่ `finger = true` (ช่วงนอน)

**หน้า 3 — รายงานหลังตื่น (Report)** — *M4*
- คะแนน AI, สรุป, คำแนะนำ, พัดลมคืนถัดไป, การ์ดจาก `stats` (เข้านอน–ตื่น, ตื่นกลางดึก, หัวใจเฉลี่ย)
- กราฟรายชั่วโมงจาก `stats.hourly`
- ดาว 1–5 ให้คะแนนเอง ในการ์ดรายงานแต่ละคืน (`control("rating", { night_date, rating })`) แก้ได้ตลอด

**หน้า 4 — ระบบ/ผลทดสอบ (System)** — *Testing & Analysis (10 คะแนน)*
- Packet delivery rate ต่อ node, duplicates, i2c_resets (`gateway_status.status.nodes`)
- Latency mean/min/max (`/api/data` → `latency`)
- Uptime (ช่วงที่ไม่มีข้อมูลใน telemetry), fw version, buffered/dropped
- จำนวน node ที่ online (รวมจำลอง) — *Scalability*

**เพื่อคะแนน UX 3/3:** ธีมมืด (ใช้ตอนกลางคืน), ตัวเลขใหญ่, สีบอกสถานะ (เขียว/ส้ม/แดง), แสดง "--" แทนค่าที่ไม่มี, ใช้บนมือถือได้, ไม่ต้องอธิบายก็ใช้เป็น

---

## 7. ข้อควรรู้

- **ข้อมูลมาเป็นจังหวะ 5 วิ** — `seq` ในตารางจะกระโดดทีละ ~5 (node ส่งทุก 1 วิ แต่บันทึกทุก 5 วิ) ไม่ใช่ข้อมูลหาย
- **ตอนเน็ตหลุด** gateway บันทึกทุก 30 วิ แล้วส่งย้อนหลังทีเดียวเมื่อเน็ตกลับ → แถวพวกนั้น `received_at` จะเหมือนกัน แต่ `device_ts` ต่างกัน — **กราฟย้อนหลังควรใช้ `device_ts ?? received_at`** เป็นแกนเวลา
- **node_id 101, 102** มีเฉพาะตอนเปิดโหมดจำลอง
- **Git (M8):** commit โค้ด dashboard ขึ้น repo `wachiraw1tch/smart-sleep-iot` ด้วยบัญชีของตัวเอง (เช่นโฟลเดอร์ `main-dashboard/`) — ทุกคนต้องมี commit
- หน้าเว็บของ backend (`smart-sleep-iot.vercel.app`) เป็นหน้าดูข้อมูลแบบง่ายไว้ debug ใช้อ้างอิงวิธีเรียก API ได้ (`web-dashboard/src/app/page.tsx`)

---

## 8. ⭐ สิ่งที่ dashboard ต้องทำเพิ่ม (อัปเดต 7 ธ.ค.)

หลังทดสอบนอนจริงคืนแรก เจอว่า AI นับช่วงทดสอบก่อนนอนเป็นเวลานอน และเข้าใจค่าแสงผิด — backend แก้แล้ว แต่ **dashboard ต้องเพิ่มของพวกนี้**:

### 8.1 ปุ่ม "เริ่มนอน" (สำคัญสุด)
- ปุ่มใหญ่ในหน้า Live: กดตอนจะนอนจริง → `control("sleep_start")`
- ถ้าไม่กด ระบบจะเดาช่วงนอนเอง (อาจรวมช่วงทดสอบ/แตะเซนเซอร์ก่อนนอนเข้าไป)
- แสดงสถานะใต้ปุ่ม: ถ้า `settings.sleep_start` อยู่ภายใน 14 ชม. → "เริ่มนอนเมื่อ 23:10" (เวลาไทย) + ปุ่มเล็ก "ยกเลิก" (`control("sleep_start", "clear")`)
- ลำดับใช้งานจริง: **กด "เริ่มนอน" → นอน → ตื่นแล้วกด "ตื่นแล้ว"**
- ที่เครื่อง gateway ก็ทำได้: **กดปุ่ม 3 ครั้งติดกัน = เริ่มนอน**, **กดค้าง 3 วิ = ตื่นแล้ว** → `settings.sleep_start` เปลี่ยนเหมือนกดบนเว็บ (dashboard แค่อ่านค่ามาแสดง)

```js
const startMs = settings.sleep_start ? new Date(settings.sleep_start).getTime() : 0;
const sleeping = startMs && Date.now() - startMs < 14 * 3600_000;
label = sleeping ? `เริ่มนอนเมื่อ ${new Date(startMs).toLocaleTimeString("th-TH", { timeZone: "Asia/Bangkok", hour: "2-digit", minute: "2-digit" })}` : "ยังไม่ได้กดเริ่มนอน";
```

### 8.2 แสง → แสดงเป็น % ความสว่าง
- `light` ค่าดิบ **ยิ่งสูงยิ่งมืด** → แสดง `round(100 × (1 − light / 4095))` %
- ใน report ใช้ `stats.brightness_pct_avg` (ไม่มี `light_avg` แล้ว)
- ห้ามแสดงเป็น "ลักซ์" — เซนเซอร์นี้ไม่ได้วัดเป็นลักซ์

### 8.3 ความน่าเชื่อถือของข้อมูล (หน้า Report)
- แสดง `stats.data_quality.hr_valid_pct` / `movement_valid_pct` เป็นแถบ % เช่น "วัดหัวใจได้ 62% ของเวลานอน"
  - ≥ 80% เขียว, 50–79% ส้ม, < 50% แดง + ข้อความ "ข้อมูลไม่ครบ ผลอาจคลาดเคลื่อน"
- แสดงป้าย `stats.sleep_start_source`: `button` = "จากปุ่มเริ่มนอน ✓", `auto` = "ระบบเดาช่วงนอน"

### 8.4 ผลของปุ่ม "ตื่นแล้ว" ต้องแสดงให้ผู้ใช้รู้
AI ใช้เวลา **10–50 วิ** → ระหว่างรอแสดง "กำลังวิเคราะห์..." แล้วแสดงผลตามที่ได้:

| ผลที่ได้ | แสดง |
|---|---|
| `{ night, score, fan, summary }` | "วิเคราะห์เสร็จ คะแนน 72" แล้วไปหน้า Report |
| `{ skipped: true, reason: "not enough sleep data" }` | "ข้อมูลการนอนไม่พอ (ต้องสวมเซนเซอร์อย่างน้อยสักพัก)" |
| `{ skipped: true, reason: "already analyzed" }` | "คืนนี้วิเคราะห์แล้ว" + ปุ่ม "วิเคราะห์ใหม่" (`wake`, `force`) |
| `{ error: ... }` | "AI ไม่ตอบ ลองใหม่อีกครั้ง" (Gemini ช่วงคนใช้เยอะอาจล่ม) |
| `{ skipped: true, reason: "analysis already running" }` | "กำลังวิเคราะห์อยู่ (กดจากที่เครื่องแล้ว) รอผลใน ~1 นาที" |

### 8.5 เตือนเซนเซอร์บน node ดับ (หน้า Live + System)
- เมื่อคืนเซนเซอร์บน node ดับกลางดึก (สายหลวม) โดยที่ node ยังส่งข้อมูลปกติ → ผู้ใช้ไม่รู้ตัว
- ถ้า `max_ok = false` หรือ `mpu_ok = false` ในแถวล่าสุด → แบนเนอร์แดง "เซนเซอร์หัวใจ/การขยับไม่ทำงาน — ตรวจสายที่ข้อมือ"
- หน้า System: แสดง `i2c_resets` ต่อ node (`gateway_status.status.nodes[]`) — ถ้าเพิ่มขึ้นเรื่อย ๆ = สายมีปัญหา

### 8.6 กราฟย้อนหลัง (หน้า History)
- แรเงาช่วงตั้งแต่ `sleep_start` ถึงเวลาตื่น เป็น "ช่วงนอน"
- ค่า `hr = 0` อย่าพล็อตเป็น 0 (กราฟจะดิ่ง) → ใส่ `null` ให้เส้นขาดแทน
- แถวที่ `max_ok`/`mpu_ok = false` ก็ใส่ `null` เหมือนกัน

### Checklist
- [ ] ปุ่ม "เริ่มนอน" + สถานะ + ยกเลิก
- [ ] แสงเป็น % (Live, History, Report)
- [ ] แถบ data quality + ป้ายที่มาของช่วงนอนใน Report
- [ ] สถานะ/ผลของปุ่ม "ตื่นแล้ว" ครบ 4 กรณี
- [ ] แบนเนอร์เซนเซอร์ดับ + `i2c_resets` ในหน้า System
- [ ] กราฟ: `hr = 0` และเซนเซอร์เสีย → `null`
