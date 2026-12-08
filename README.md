# Smart Sleep IoT — ระบบติดตามการนอนและควบคุมสภาพแวดล้อมห้องนอนอัตโนมัติแบบ Closed-Loop

โครงงานรายวิชา **Embedded Systems** หลักสูตรวิศวกรรมคอมพิวเตอร์และเทคโนโลยีดิจิทัล (CEDT) จุฬาลงกรณ์มหาวิทยาลัย  
**กลุ่ม:** `hiw kaw 888`
* `6833263121` นายสิรภพ มีทอง
* `6833240721` นายวชิรวิทย์ ปัดถา
* `6833085821` นายณัฐปคัลภ์ สายน้ำ

---

## ลิงก์ระบบที่ใช้งานจริง (Live Deployment)
* **Web Dashboard (Next.js):** https://smart-sleep-iot-six.vercel.app/
* **Backend API (Vercel):** https://smart-sleep-iot.vercel.app
* **แผนการทดสอบ (Test Plan):** `docs/test-plan.md`

---

## สถาปัตยกรรมระบบ 4 ชั้น (4-Layer Architecture)
1. **Sensor Node (`ESP32 WROOM`):** อ่านค่าชีพจร (`MAX30102`) และการพลิกตัว (`MPU6050`) ผ่านบัส I2C พร้อมระบบกู้บัสอัตโนมัติ บีบอัดเป็น Binary Struct 24 ไบต์ ส่งผ่าน **ESP-NOW** ทุก 1 วินาที (รองรับ ACK + Retry สูงสุด 3 ครั้ง และขยายได้สูงสุด 8 โหนด)
2. **Bedside Gateway (`ESP32 WROOM` + `FreeRTOS` 5 Tasks):** อ่านสภาพแวดล้อมในห้อง ควบคุมความเร็วพัดลม 12V ด้วย PWM ผ่าน MOSFET รับคำสั่งปุ่มกดฉุกเฉินผ่าน Hardware ISR สำรองข้อมูลลง **Ring Buffer 1,200 แถว** (~10 ชั่วโมงเมื่อเน็ตหลุด) คู่กับ **RTC DS1302** และส่งข้อมูลขึ้น Cloud แบบ **HTTPS JSON Batch** ทุก 5 วินาที (รองรับการอัปเดตเฟิร์มแวร์ไร้สายผ่าน **ArduinoOTA**)
3. **Cloud Backend & AI Closed-Loop (`Vercel` + `Supabase` + `Gemini AI`):** รับข้อมูลผ่าน `/api/ingest` (ยืนยันตัวตนด้วย Bearer Token) แจ้งเตือนเหตุการณ์สำคัญผ่าน **Discord Webhook** และใช้ **Google Gemini AI** วิเคราะห์คุณภาพการนอนรายคืนเพื่อคำนวณค่า `fan_level_next_night` ส่งกลับมาปรับความแรงพัดลมอัตโนมัติในคืนถัดไป
4. **Web Dashboard (`main-dashboard` — Next.js):** แสดงผล 4 มุมมอง ได้แก่ **Live** (ค่าสดและคุมพัดลม Auto/Manual), **History** (กราฟย้อนหลัง), **Report** (ผลวิเคราะห์ AI และให้คะแนนดาว) และ **System** (PDR, Latency, Uptime, I2C resets)

---

## โครงสร้างโปรเจกต์ (Repository Structure)
* `firmware-nodes/` — เฟิร์มแวร์บอร์ดลูก Sensor Node (ESP32 WROOM + MAX30102 + MPU6050)
* `firmware-gateway/` — เฟิร์มแวร์บอร์ดแม่ Gateway (ESP32 WROOM + FreeRTOS 5 Tasks + Ring Buffer + OTA)
* `main-dashboard/` — เว็บแอปพลิเคชันหลัก (Next.js 4 แท็บ + Vercel API Routes)
* `shared/` — โครงสร้างข้อมูลและค่าคงที่ที่ใช้ร่วมกันระหว่าง Node และ Gateway
* `tools/` — สคริปต์เสริมสำหรับอัปเดตเฟิร์มแวร์ผ่าน OTA (`ota.cmd`)
* `docs/` — เอกสารแผนการทดสอบระบบ (`test-plan.md`)

---

## ตารางการเชื่อมต่อฮาร์ดแวร์ (Hardware Pinout)

### 1. Sensor Node (`ESP32 WROOM` — ติดตัวผู้ใช้งาน)
| อุปกรณ์ / โมดูล | ขาพิน ESP32 และโปรโตคอล | หน้าที่การทำงาน |
| :--- | :--- | :--- |
| **MAX30102** | `D21` (SDA), `D22` (SCL) — I2C (`0x57`) | วัดอัตราการเต้นหัวใจ (BPM) และตรวจจับการสวมนิ้ว (`finger`) |
| **MPU6050** | `D21` (SDA), `D22` (SCL) — I2C (`0x68`) | วัดความเร่งและการพลิกตัว (`move_avg`, `move_max`) แชร์บัส I2C |

### 2. Gateway (`ESP32 WROOM` — ข้างเตียง)
| อุปกรณ์ / โมดูล | ขาพิน ESP32 และโปรโตคอล | หน้าที่การทำงาน |
| :--- | :--- | :--- |
| **DHT11** | `D32` (Digital 1-Wire) | วัดอุณหภูมิและความชื้นสัมพัทธ์ในห้องนอน |
| **KY-018** | `D34` (ADC) | วัดระดับความสว่างในห้อง (แปลงเป็น 0–100%) |
| **KY-037** | `D35` (ADC) | วัดระดับเสียงรบกวน (`noise_avg`, `noise_max`) |
| **พัดลม 12V + MOSFET** | `D25` (PWM) | Actuator หลัก ปรับความเร็วพัดลม 0–100% |
| **ปุ่มกดฉุกเฉิน** | `D33` (Hardware ISR) | กดสั้นหยุดพัดลมทันที / กดค้าง 3 วินาทีแจ้งตื่นนอน |
| **RTC DS1302** | `CLK D27`, `DAT D14`, `RST D13` | สำรองเวลาจริง (Timestamp) เมื่อบูตขณะไม่มีอินเทอร์เน็ต |

---

## วิธีตั้งค่าและรันระบบ (Setup & Configuration)
1. **Firmware (PlatformIO):** สร้างไฟล์ `include/secrets.h` (ซึ่งถูกยกเว้นใน `.gitignore`) เพื่อกำหนดค่า `WIFI_SSID`, `WIFI_PASS`, `API_BASE_URL`, `DEVICE_TOKEN` และ `OTA_PASSWORD` ก่อน Build & Upload ลงบอร์ด ESP32 ทั้งสองชุด (หากต้องการทดสอบหลายโหนดจำลอง ให้ตั้งค่า `SIMULATED_NODES > 0`)
2. **Web Dashboard (Next.js):** เข้าไปที่โฟลเดอร์ `main-dashboard/` สร้างไฟล์ `.env.local` เพื่อระบุค่า `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `GEMINI_API_KEY` และ `DISCORD_WEBHOOK_URL` จากนั้นรัน `npm install && npm run dev`