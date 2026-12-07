# Test Plan & Quantitative Metrics — Smart Sleep IoT

เอกสารนี้สรุปแผนการทดสอบระบบ **Smart Sleep IoT** ครอบคลุมทั้งการใช้งานปกติ (Normal Cases), เคสขอบเขต (Edge Cases) และเงื่อนไขความขัดข้อง (Failure Conditions) พร้อมตัวชี้วัดเชิงปริมาณ (Quantitative Metrics) ที่วัดจริงจากระบบเพื่อใช้อ้างอิงใน Self-assessment และ Final Report

## 1. ขอบเขตและสภาพแวดล้อมการทดสอบ (Test Environment)

* **Sensor Node (ESP32 WROOM):** MAX30102 (`0x57`) + MPU6050 (`0x68`) บนบัส I2C (`SDA = D21`, `SCL = D22`) ส่งข้อมูลผ่าน ESP-NOW + ACK ทุก 1 วินาที (`NodeDataPacket`)
* **Gateway (ESP32 WROOM):** DHT11 (`D32`), KY-018 แสง (`D34`), KY-037 เสียง (`D35`), พัดลม 12V PWM MOSFET (`D25`), ปุ่มกด ISR (`D33`) และ RTC DS1302 (`CLK D27 / DAT D14 / RST D13`) รัน FreeRTOS 5 Tasks ส่งข้อมูลขึ้น Server แบบ HTTPS JSON Batch ทุก 5 วินาที เฟิร์มแวร์ `1.0.4`
* **Backend, Cloud & Dashboard:** Next.js API (`https://smart-sleep-iot.vercel.app`) + Supabase + Gemini AI + Discord Webhook พร้อม `main-dashboard` ครบ 4 แท็บ (`Live`, `History`, `Report`, `System`)
* **เครื่องมือ:** `tools/ota.cmd` (ดับเบิลคลิกเพื่ออัปเฟิร์มแวร์ gateway ผ่าน Wi-Fi)
* **แหล่งข้อมูลวัดผลจริง:** `GET https://smart-sleep-iot.vercel.app/api/data` (ปุ่ม **Copy results table** ในแท็บ `System`) และตารางบน Supabase เมื่อวันที่ **7 ธ.ค. 2026 เวลา 17:23 น. (Asia/Bangkok)**

## 2. แผนการทดสอบและผลลัพธ์ (Test Plan & Procedure)

### 2.1 Normal Cases (การใช้งานปกติ)

| รหัส | เคสทดสอบ | ขั้นตอนการทดสอบ (Procedure) | เกณฑ์ผ่าน (Pass Criteria) | ผลลัพธ์ |
| :---- | :---- | :---- | :---- | :---- |
| **N-01** | **End-to-End Telemetry Flow** | เปิดระบบ Node + Gateway และสวมเซนเซอร์ที่นิ้ว/ข้อมือ ตรวจสอบหน้า Dashboard (`Live`) | สถานะ Gateway/Node ขึ้น Online 🟢, ค่า `hr`, `move_avg`, `temp`, `hum`, `% ความสว่าง`, `noise` อัปเดตทุก ~5 วิ และบันทึกลง Supabase | [x] Pass |
| **N-02** | **Remote Control (Auto / Manual)** | กดสลับโหมด `auto` / `manual`, ปรับสไลเดอร์ `fan_level` (เช่น 70%) และกดหยุด/เปิดพัดลมผ่าน Dashboard (`POST /api/control`) | Gateway รับคำสั่งภายใน 5–10 วิ, พัดลม 12V เปลี่ยนความเร็วตามจริง และ `gateway_status.fan_stopped` / `telemetry.fan_level` อัปเดตตรงกัน | [x] Pass |
| **N-03** | **AI Closed-Loop (Gemini)** | กดปุ่ม **"เริ่มนอน"** (`sleep_start`) บนเว็บหรือกดปุ่มที่ gateway 3 ครั้ง → เก็บข้อมูลการนอน → กด **"ตื่นแล้ว"** (`wake`) บนเว็บหรือกดปุ่มค้าง 3 วิ และรอผลวิเคราะห์ | AI ใช้เวลาประมวลผลประมาณ **10–50 วินาที** จากนั้นคืนค่า `score`, `summary`, `advice` และ `fan_level_next_night` ลง `sleep_reports` พร้อมแจ้งเตือนเข้า Discord และ Gateway นำค่าไปคุมพัดลมคืนถัดไป | [x] Pass |
| **N-04** | **OTA Firmware Update (E6)** | แก้ `FW_VERSION` ใน `firmware-gateway/include/config.h` แล้วดับเบิลคลิก `tools/ota.cmd` (สคริปต์อ่านรหัส OTA จาก `secrets.h` โดยไม่แสดงบนจอ, หา IP ของ gateway จาก dashboard, อัปโหลดด้วย ArduinoOTA) อัปจริงจาก `1.0.3` → `1.0.4` เมื่อ 7 ธ.ค. และเดโมสด `1.0.4` → `1.0.5` | พัดลมหยุดทำงานทันทีเมื่อเริ่มอัปเดต, บอร์ดรับไฟล์และรีบูตสำเร็จ โดย `gateway_status.status.fw` เปลี่ยนเป็นเวอร์ชันใหม่และส่งข้อมูลต่อได้ปกติ | [x] Pass |

### 2.2 Edge Cases (เคสขอบเขตและความปลอดภัย)

| รหัส | เคสทดสอบ | ขั้นตอนการทดสอบ (Procedure) | เกณฑ์ผ่าน (Pass Criteria) | ผลลัพธ์ |
| :---- | :---- | :---- | :---- | :---- |
| **E-01** | **Hardware ISR Stop Button (E2 & M7)** | ขณะพัดลม 12V กำลังหมุน ให้กดปุ่มหยุด (`D33`) ที่ตัว Gateway (และทดสอบกดสั้นเปิดกลับ / กด 3 ครั้งเริ่มนอน / กดค้าง 3 วิ ตื่นแล้ว) | Hardware Interrupt (`onButtonIsr`) ปลุก `TaskButton` ตัดพัดลมหยุดทันทีโดยไม่รอปล่อยปุ่ม และรายงาน `fan_stopped = true` ขึ้น Dashboard | [x] Pass |
| **E-02** | **Safety Failsafe Auto-Cutoff (M7)** | (1) รีบูต Gateway เพื่อดูสถานะเริ่มต้น (2) ทดสอบโหมด Auto **ขณะไม่ได้อยู่ในโหมดนอน** (ยังไม่กด "เริ่มนอน" หรือกดตื่นแล้ว) โดยถอดเซนเซอร์ออก (`finger = false`) ทิ้งไว้เกิน 10 นาที (3) ตรวจสอบลอจิกตัดไฟเมื่อเปิดเกิน 10 ชม. | (1) เปิดเครื่องมาพัดลมต้องปิดเสมอ (`0%`) (2) เมื่อไม่มีคนนอนครบ 10 นาที พัดลมตัดอัตโนมัติ *(หมายเหตุ: หากกด "เริ่มนอน" ไว้ พัดลมจะไม่ตัด เพื่อกันพัดลมดับเวลาเซนเซอร์หลุดจากนิ้วกลางดึก)* (3) **ตรวจจากโค้ด (`FAN_MAX_RUNTIME_MS` ใน `TaskControl`)** ไม่ได้ทดสอบรันจริง 10 ชม. | [x] Pass (Live 1–2 / Code Inspection 3) |
| **E-03** | **Multi-Node Scalability** | แก้ `SIMULATED_NODES` เป็น `2` ใน `firmware-gateway/include/config.h` แล้วดับเบิลคลิก `tools/ota.cmd` เพื่อรัน Node จำลอง (`node_id = 101, 102`) คู่กับ Node จริง (`node_id = 1`) จากนั้นแก้กลับเป็น `0` แล้วรัน `ota.cmd` อีกครั้ง | Gateway รับแพ็กเก็ตแยกตาม `node_id` ได้ครบ (ทดสอบ 7 ธ.ค.: เห็น node `101, 102, 1`), บันทึกลง `telemetry` โดยติดแฟล็ก `simulated = true`, หน้า `System` แสดงสถิติครบทุก Node และ node จำลองไม่ถูกนำไปคุมพัดลม / วิเคราะห์ AI / แจ้งเตือน | [x] Pass |
| **E-04** | **Finger Hysteresis & Missing HR** | ถอดนิ้วออกจาก MAX30102 ชั่วคราว (< 3 วิ) และถอดยาว (> 3 วิ) จากนั้นตรวจสอบบน `main-dashboard` (`Live` และ `History`) | ถอดสั้นๆ ค่า `finger` ไม่กระพริบ (Hysteresis 3 วิ), เมื่อไม่มีสัญญาณ (`hr = 0`) หน้า `main-dashboard` แสดง `--` และกราฟย้อนหลังเว้นช่วง (`null`) ไม่ดิ่งลง 0 | [x] Pass |
| **E-05** | **API Security (E5)** | ส่ง request ไปที่ `POST /api/ingest`, `POST /api/wake`, `GET /api/cron/analyze` โดยไม่มี token และด้วย token ที่ผิด | Server ตอบ `401 Unauthorized` ทุกกรณี (ทดสอบ 7 ธ.ค.: ได้ `401` ครบทั้ง 4 แบบ) ข้อมูลไม่ถูกเขียนลงฐานข้อมูล | [x] Pass |

### 2.3 Failure Conditions (เงื่อนไขความขัดข้องและการกู้คืน)

| รหัส | เคสทดสอบ | ขั้นตอนการทดสอบ (Procedure) | เกณฑ์ผ่าน (Pass Criteria) | ผลลัพธ์ |
| :---- | :---- | :---- | :---- | :---- |
| **F-01** | **Wi-Fi / Internet Disconnected (E4)** | ปิด Router/Hotspot ขณะระบบทำงานเป็นเวลา 5–10 นาที จากนั้นเปิดเน็ตกลับคืน | Gateway เก็บข้อมูลลง Ring Buffer (ทุก 30 วิ, สูงสุด 1,200 แถว ≈ 10 ชม.) ค่า `buffered` เพิ่มขึ้น และเมื่อเน็ตกลับมาจะส่งเป็น JSON Batch ย้อนหลังครบโดยไม่เสียข้อมูล (ลบเมื่อได้ HTTP `2xx`) | [x] Pass |
| **F-02** | **Boot Without Internet (RTC Backup)** | ปิด Wi-Fi แล้วจ่ายไฟเปิดเครื่อง Gateway ใหม่ รอ 2–3 นาทีแล้วเปิดเน็ตคืน | Gateway อ่านเวลาจาก **RTC DS1302** (`[RTC] time loaded from DS1302`) ได้ `device_ts` ที่ถูกต้องสำหรับข้อมูลใน Buffer ก่อนต่อเน็ต ข้อมูลช่วงนั้นขึ้นบนเว็บด้วยเวลาที่วัดจริง | [x] Pass |
| **F-03** | **ESP-NOW Interference / Channel Shift** | เปลี่ยน Wi-Fi Channel ของ Gateway (เช่น ย้ายไปใช้ hotspot มือถือ) หรือนำ Node ออกนอกระยะชั่วคราวแล้วนำกลับเข้าใกล้ | Node ส่งซ้ำสูงสุด 3 ครั้งเมื่อไม่ได้ ACK ภายใน `ACK_TIMEOUT_MS` (**100 ms**) หากพลาดติดกัน 5 รอบจะสแกน Channel 1–13 (`scanForGateway`) และ **gateway ส่ง channel ที่ใช้จริงมาใน ACK** node ย้ายตามทันทีและจำ channel ไว้ใน flash (NVS) กลับมาเชื่อมต่อได้เองโดย `duplicates` ไม่พุ่ง | [x] Pass |
| **F-04** | **I2C Sensor Unplugged / Loose Wire** | ถอดสาย MAX30102 หรือ MPU6050 ระหว่างทำงาน แล้วเสียบกลับคืน | Node กู้บัส I2C เอง (9 clock + STOP, รอนานขึ้นเรื่อยๆ 1→30 วิ) เพิ่มตัวนับ `i2c_resets`, ส่ง `max_ok/mpu_ok = false`, ระบบส่งแจ้งเตือนเซนเซอร์เสียเข้า Discord (เรื่องเดิมไม่ถี่กว่า 30 นาที) และหน้า `main-dashboard` ขึ้นแบนเนอร์เตือนสีแดงพร้อมแสดงค่า `i2c_resets` | [x] Pass |
| **F-05** | **Gateway Power Off / Offline** | ถอดปลั๊ก Gateway ทิ้งไว้เกิน 30 วินาที แล้วตรวจสอบหน้า `main-dashboard` (`Live` และ `System`) | หน้า Dashboard ตรวจพบ `updated_at > 30s` และเปลี่ยนสถานะเป็น Offline 🔴 ทันที *(ข้อจำกัดปัจจุบัน: Discord แจ้งเตือนเฉพาะกรณี Node offline / เซนเซอร์เสีย ยังไม่มี Watchdog ภายนอกฝั่ง Server สำหรับแจ้งเตือนเมื่อ Gateway ไฟดับ)* | [x] Pass |

## 3. ตัวชี้วัดเชิงปริมาณ (Quantitative Metrics)

> **ข้อมูลวัดจริงเมื่อ:** 7 ธ.ค. 2026 เวลา 17:23 น. (Asia/Bangkok) จาก `GET /api/data` (แท็บ **System** ของ `main-dashboard`) หลังอัปเดตเฟิร์มแวร์ gateway `1.0.4` และ node

| ตัวชี้วัด (Metric) | วิธีการวัด (Measurement Method) | จำนวนตัวอย่าง (N) | ค่าเฉลี่ย / ผลลัพธ์ | ช่วงค่า (Min – Max) | หมายเหตุ / การวิเคราะห์ผล |
| :---- | :---- | :---- | :---- | :---- | :---- |
| **1. End-to-End Latency** | คำนวณ `received_at - device_ts` บน Backend จาก 200 แถวล่าสุดที่ Gateway ส่งขึ้น Server | `200` samples | **1.91 s** (1,913 ms) | **0.89 s – 10.50 s** | ค่าส่วนใหญ่อยู่ที่ ~1–5 วิ เพราะ gateway รวมข้อมูลส่งเป็นชุดทุก 5 วิ ค่าที่สูงกว่านั้นเกิดจากแถวที่รอใน buffer ระหว่างส่งชุดก่อนหน้า (ข้อมูลที่ส่งย้อนหลังหลังเน็ตหลุดจะมี latency เป็นนาที ซึ่งเป็นพฤติกรรมของ store-and-forward ตามที่ออกแบบ) |
| **2. Packet Delivery Rate (PDR)** | คำนวณจาก `received / (received + missed) × 100%` ของ ESP-NOW (Node 1 → Gateway) จากตัวนับบน Gateway | `1,084` packets | **100.0%** | Missed: `0` / Duplicates: `0` | ไม่มีแพ็กเก็ตสูญหายและไม่มีการส่งซ้ำ หลังแก้บั๊ก channel (ดูหัวข้อ 4) |
| **3. System Uptime (24 h)** | วัดสัดส่วนเวลาที่ไม่มีข้อมูลขาดหายเกิน 30 วิ ในรอบ 24 ชม. ล่าสุด | รอบ `24` ชม. | Node 1: **84.1%** | Room only (`node_id=0`): `2.1%` | ช่วงที่หายไปเกิดจากการถอดปลั๊ก/แฟลชเฟิร์มแวร์ระหว่างพัฒนาและทดสอบ ส่วน `Room only` 2.1% คือช่วงที่เปิดเฉพาะ Gateway โดยไม่เปิด Node (วัดเมื่อ 15:18 น.) |
| **4. AI Accuracy (User vs. AI)** | เปรียบเทียบคะแนน AI (`score / 20` ปัดเป็นดาว 1–5) กับคะแนนที่ผู้ใช้ให้เอง (`user_ratings`) | `0` nights *(รอให้ดาวในหน้า Report)* | `--` | MAE: `--` | ให้ดาว 1–5 ได้ในการ์ดรายงานของแต่ละคืน (แก้คะแนนภายหลังได้) เก็บค่าหลังทดสอบนอนจริง |

## 4. ปัญหาที่พบจากการวัดผลและการแก้ไข (Discussion)

**อาการ:** ค่าที่วัดเมื่อ 7 ธ.ค. ช่วงบ่าย ได้ PDR 100% (missed 0) แต่ `duplicates` สูงผิดปกติ (ครั้งที่ 1: 5,538 received / 4,310 duplicates, ครั้งที่ 2: 7,195 received / 10,924 duplicates) แปลว่า node ส่งข้อความเดิมซ้ำเฉลี่ยมากกว่า 1 ครั้งต่อข้อความ

**สาเหตุ (ยืนยันจาก Serial ของ node):** node เริ่มที่ Wi-Fi channel 1 ทุกครั้งที่เปิดเครื่อง และสแกนแล้วเลือก "channel แรกที่ได้ ACK" แต่ Wi-Fi channel ที่อยู่ติดกันมีคลื่นเหลื่อมกัน node จึงล็อกอยู่บน channel ข้างเคียง (ch 1–2) ขณะที่ gateway อยู่ ch 3 ข้อความไปถึง gateway ได้แต่ ACK หายบ่อย node จึงส่งซ้ำ และเนื่องจากไม่เคยพลาดติดกันครบ 5 ครั้งจึงไม่สแกนใหม่

**การแก้ไข:** gateway ใส่ Wi-Fi channel ที่ใช้จริงลงใน `AckPacket` → node ย้ายไป channel นั้นทันทีและบันทึกลง flash (NVS) ครั้งต่อไปเปิดเครื่องจะเริ่มที่ channel ที่ถูกต้อง (commit `a1308fa`)

**ผลหลังแก้:** Serial ของ node ได้ `ACK` ครบ 58/58 ไม่มี retry และตัวนับบน gateway ได้ `1,084 received / 0 missed / 0 duplicates`

## 5. ข้อความสรุปสำหรับก๊อปวางใน Self-assessment (ข้อ 48)

> 1. **End-to-End Latency:** วัดจากผลต่าง `received_at - device_ts` บนระบบจริง (`N = 200` ตัวอย่าง, 7 ธ.ค. 17:23 น.) ได้ค่าเฉลี่ย **1.91 วินาที** (Min **0.89 วินาที**, Max **10.50 วินาที**) ค่าส่วนใหญ่ขึ้นกับรอบการส่งเป็นชุดทุก 5 วินาทีของ gateway
> 2. **Packet Delivery Rate (ESP-NOW + ACK):** วัดจากตัวนับบน Gateway สำหรับ Node 1 (`N = 1,084` แพ็กเก็ต) ได้อัตราการส่งสำเร็จ **100.0%** (`0 missed`, `0 duplicates`) ทั้งนี้การวัดรอบแรกพบ duplicates สูง (10,924 จาก 7,195 แพ็กเก็ต) จึงวิเคราะห์หาสาเหตุ (node ล็อก Wi-Fi channel ข้างเคียง) และแก้ไขให้ gateway ส่ง channel มาใน ACK หลังแก้ duplicates ลดเหลือ 0
> 3. **System Uptime (24 ชม.):** วัดจากสัดส่วนเวลาที่ไม่มีข้อมูลขาดหายเกิน 30 วินาที ได้ Uptime ของ Node 1 อยู่ที่ **84.1%** (ช่วงที่ขาดหายเกิดจากการปิดเครื่องเพื่อแฟลชเฟิร์มแวร์และทดสอบ OTA/Failure cases)
