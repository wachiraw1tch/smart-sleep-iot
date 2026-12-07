# คู่มือเฟิร์มแวร์ Smart Sleep IoT — อะไรอยู่ตรงไหน ใช้อะไร (ไว้ตอบ Q&A)

## 1. ภาพรวม

```
[Sensor node]  MAX30102 + MPU6050 (I2C)
      │  ESP-NOW ทุก 1 วิ  (NodeDataPacket: node_id, seq, hr, finger, move ...)
      ▼  ◄── AckPacket (ACK ทุกข้อความ)
[Gateway]  KY-015 DHT11, KY-018 แสง, KY-037 เสียง, ปุ่ม, DS1302, พัดลม (MOSFET PWM)
      │  HTTPS + DEVICE_TOKEN  (POST /api/ingest, GET /api/settings, POST /api/wake)
      ▼
[Cloud]  Vercel API -> Supabase  -> Dashboard / AI หลังตื่น / Discord
```

| ไฟล์ | หน้าที่ |
|---|---|
| `shared/sleep_protocol.h` | **รูปแบบข้อความ** node ↔ gateway (ใช้ร่วมกันทั้งสองบอร์ด) |
| `firmware-nodes/src/main.cpp` | เฟิร์มแวร์ sensor node |
| `firmware-nodes/include/config.h` | MAC ของ gateway, ขา, ช่วงเวลา, NODE_ID |
| `firmware-gateway/src/main.cpp` | เฟิร์มแวร์ gateway (FreeRTOS 5 task) |
| `firmware-gateway/include/config.h` | ขา, ค่าพัดลม, ขนาดบัฟเฟอร์ |
| `firmware-gateway/include/secrets.h` | WiFi, URL, DEVICE_TOKEN, CA cert — **ไม่ขึ้น repo** (.gitignore) |
| `firmware-gateway/include/secrets.example.h` | แม่แบบของ secrets.h (ขึ้น repo ได้) |
| `tools/node-test`, `tools/gateway-test` | โค้ดทดสอบฮาร์ดแวร์ทีละตัว |

## 2. ขา

**Sensor node (ESP32 WROOM)**

| อุปกรณ์ | ขา | โปรโตคอล |
|---|---|---|
| MAX30102 (0x57) | SDA D21, SCL D22, 3V3, GND | I2C 100 kHz |
| MPU6050 (0x68) | SDA D21, SCL D22, 3V3, GND | I2C (บัสเดียวกัน คนละ address) |

**Gateway (ESP32 WROOM, MAC 30:76:F5:93:05:00)**

| อุปกรณ์ | ขา | ทำไมขานี้ |
|---|---|---|
| KY-018 แสง | D34 | analog ต้องใช้ ADC1 (D32–D39) เพราะ ADC2 ใช้ไม่ได้ตอนเปิด WiFi |
| KY-037 เสียง | D35 | ADC1 เหมือนกัน |
| KY-015 DHT11 | D32 (ขากลาง = DATA) | digital 1 สาย |
| ปุ่มหยุดพัดลม | D33 → GND | INPUT_PULLUP + interrupt |
| พัดลม (MOSFET) | D25 | PWM 1 kHz 8 bit |
| DS1302 | CLK D27, DAT D14, RST D13 | 3-wire serial (ไม่ใช่ I2C) |
| ห้ามใช้ | D12, D0, D2, D15, TX, RX, D6–D11 | ขา strapping / flash / USB serial |

## 3. Sensor node — ทำงานยังไง

- **`loop()`** ทำงาน 3 จังหวะ
  - ทุกรอบ: `sampleHeart()` อ่าน IR ของ MAX30102 ถี่ที่สุด เพราะการจับจังหวะหัวใจต้องเห็นรูปคลื่นต่อเนื่อง
  - ทุก 20 ms (50 Hz): `sampleMotion()` อ่าน MPU6050 คำนวณ |a| − g แล้วสะสมค่าเฉลี่ยกับค่าสูงสุด
  - ทุก 1 วิ: สร้าง `NodeDataPacket` แล้ว `sendPacket()`
- **หัวใจ:** ใช้ `checkForBeat()` ของ SparkFun (PBA algorithm) หาจังหวะ → เฉลี่ย 4 จังหวะล่าสุด → กรองค่านอกช่วง 35–200 BPM
  - **finger** = IR > 50,000 แปลว่ามีนิ้วหรือข้อมือแนบ ใช้แทน "อยู่บนเตียง"
  - ไม่มีนิ้ว หรือจับจังหวะไม่ได้เกิน 3 วิ → ส่ง hr = 0 ไม่ส่งค่าเก่าค้าง
  - **ปิดไฟแดง** (`setPulseAmplitudeRed(0)`) เพราะรบกวนการนอน วัด BPM ใช้ IR อย่างเดียวพอ
- **ESP-NOW + ACK/retry (E4):**
  - ส่งแบบ **unicast** ไปที่ MAC ของ gateway (broadcast ไม่มี ACK)
  - รอ `AckPacket` 60 ms ถ้าไม่ได้ → ส่งซ้ำ seq เดิม สูงสุด 3 ครั้ง (`pkt.retries` บอกว่าส่งซ้ำกี่ครั้ง)
- **หา channel อัตโนมัติ (`scanForGateway`):** gateway ต่อ WiFi อยู่ ESP-NOW จึงต้องอยู่ channel เดียวกับ AP ถ้าส่งไม่ถึง 5 ข้อความติด → ลอง channel 1–13 จนกว่า gateway ตอบ ACK
- **กู้บัส I2C (`recoverI2C`):** เซนเซอร์ไม่ตอบ → ปิด Wire, ส่ง clock 9 ครั้งให้เซนเซอร์ปล่อย SDA, ส่ง STOP, เปิด Wire ใหม่, เริ่มเซนเซอร์ใหม่ (แก้ Error 259 ที่เจอตอนสายกระตุก)
  - ถ้ากู้ไม่สำเร็จ จะรอนานขึ้นเรื่อย ๆ (1, 2, 4 ... สูงสุด 30 วิ) ไม่ขับขา SDA/SCL ทุกวินาที เพราะถ้าสายต่อผิด (เช่น SDA ไปแตะ 3V3) การขับขาถี่ ๆ ทำให้ชิปร้อน
- **หลาย node:** `NODE_ID` มาจาก `platformio.ini` (`env:esp32dev` = 1, `env:node2` = 2) โค้ดเดียว build ได้หลายตัว

## 4. Gateway — FreeRTOS 5 task (E1)

| Priority | Task | ทำอะไร | ทำไม priority นี้ |
|---|---|---|---|
| 5 | `TaskButton` | รอ semaphore จาก ISR → หยุดพัดลมทันที → วัดกดค้าง | ความปลอดภัย (M7) ต้องตอบสนองก่อนทุกอย่าง |
| 4 | `TaskNodeRx` | รับ packet จาก queue → ตอบ ACK → นับ seq ที่หาย/ซ้ำ | node รอ ACK แค่ 60 ms ต้องตอบเร็ว |
| 3 | `TaskControl` | ทุก 200 ms คำนวณระดับพัดลม (real-time processing) | ควบคุม actuator ต้องสม่ำเสมอ |
| 2 | `TaskEnv` | อ่าน DHT11 / แสง / เสียง ทุก ~1 วิ | ค่าห้องเปลี่ยนช้า |
| 1 | `TaskCloud` | WiFi, NTP, บันทึก record, ส่ง HTTPS, อ่านคำสั่งเว็บ | HTTPS บล็อกหลายร้อย ms จึงต้องต่ำสุด ไม่ให้ไปขวาง task อื่น |

**การสื่อสารระหว่าง task**
- `rxQueue`: ESP-NOW callback → TaskNodeRx (callback รันใน WiFi task จึงห้ามทำงานหนัก แค่คัดลอกเข้า queue)
- `eventQueue`: TaskButton → TaskCloud (เหตุการณ์ "ตื่นแล้ว")
- `buttonSem` (binary semaphore): ISR → TaskButton
- `envMutex`, `nodesMutex`, `fanMutex`: ป้องกันข้อมูลที่หลาย task อ่านและเขียนพร้อมกัน

## 5. Interrupt (E2)

- `onButtonIsr()` (IRAM_ATTR) ทำงานตอนขอบขาลงของ D33 **ทำแค่ `xSemaphoreGiveFromISR`** แล้วจบ
- งานจริงทำใน `TaskButton` (deferred processing): debounce 30 ms, หยุดพัดลม, วัดกดค้าง
- task **หลับ**ใน `xSemaphoreTake(..., portMAX_DELAY)` จึงไม่มี busy polling

## 6. ปุ่มและความปลอดภัยพัดลม (M7)

| เหตุการณ์ | ผล |
|---|---|
| เริ่มกดปุ่ม (ทุกกรณี) | พัดลมหยุด**ทันที** ไม่รอปล่อย |
| กดค้าง 3 วิ | ส่ง "ตื่นแล้ว" → `/api/wake` → server เรียก AI วิเคราะห์ทั้งคืน |
| กดสั้น 3 ครั้งติดกัน (ห่างกัน ≤ 0.6 วิ) | ส่ง "เริ่มนอน" พร้อมเวลาที่กด → `/api/sleep-start` → AI ใช้ข้อมูลหลังเวลานี้เท่านั้น; พัดลมกลับไปสถานะก่อนกด (เน็ตหลุดก็เก็บไว้ส่งทีหลัง) |
| กดสั้นตอนพัดลมหยุดอยู่ | เปิดพัดลมกลับ |
| เปิดต่อเนื่องเกิน 10 ชม. | ปิดเอง (timeout) |
| บูตเครื่อง | พัดลม = 0 เสมอ |
| เว็บกด "หยุด" | ปิดพัดลม (ช้าสุด ~5 วิ เพราะ gateway อ่านคำสั่งทุก 5 วิ) |

## 7. ควบคุมพัดลม (TaskControl)

- **manual:** ใช้ค่าจากแถบเลื่อนบนเว็บ (`fan_level`)
- **auto:** ใช้ค่าที่ **AI ตั้งให้คืนนี้** (`ai_fan_level`) แต่ถ้า**ไม่มีคนนอน** (ไม่มีนิ้วบนเซนเซอร์) 10 นาที → ปิด
- PWM: level 1–100% → duty 90–255 (ต่ำกว่า 90 พัดลมไม่หมุน)
- **M4 closed loop:** AI วิเคราะห์ทั้งคืน → ตั้ง `ai_fan_level` ใน cloud → gateway อ่านผ่าน `/api/settings` → ใช้กับพัดลมคืนถัดไป

## 8. เซนเซอร์ของ gateway

- **เสียง (KY-037):** 10 หน้าต่าง × 20 ms วัด peak-to-peak → ส่ง `noise_avg` และ `noise_max` ลดค่าแกว่ง และยังจับเสียงดังกระทันหันได้ (เช่น รถผ่าน)
- **แสง (KY-018):** เฉลี่ย 16 ครั้ง
- **DHT11:** อ่านทุก 2 วิ (อ่านถี่กว่า ~1 วิไม่ได้) ถ้าพลาดใช้ค่าดีล่าสุด ถือว่าเสียเมื่อพลาดติดกัน 15 ครั้ง (~30 วิ)
- **DS1302:** เก็บเวลา UTC ตอนบูตโหลดเวลาจาก RTC (ไม่มีเน็ตก็รู้เวลา) พอต่อเน็ตได้ดึง NTP แล้วเขียนกลับ RTC ทุกชั่วโมง

## 9. Cloud + Store-and-forward (E4) + Security (E5)

- ทุก 5 วิ (มีเน็ต) หรือ 30 วิ (เน็ตหลุด) สร้าง `Record` เก็บใน **ring buffer 1,200 ช่อง** ≈ 10 ชม. เมื่อใช้ 30 วิ พอสำหรับ 1 คืน
- ส่งครั้งละ ≤ 40 records ไป `POST /api/ingest` และ**ลบออกจากบัฟเฟอร์เมื่อ server ตอบ 2xx เท่านั้น** เน็ตหลุดข้อมูลจึงไม่หาย ส่งย้อนหลังได้
- บัฟเฟอร์เต็ม → ทับข้อมูลเก่าสุด และนับ `dropped`
- ไฟดับ → ข้อมูลในบัฟเฟอร์หาย (อยู่ใน RAM) เป็นข้อจำกัดที่เขียนในรายงาน
- **E5:** HTTPS + ตรวจ certificate ด้วย `CLOUD_CA_PEM` (ไม่ใช้ `setInsecure`) + header `Authorization: Bearer DEVICE_TOKEN` + ความลับทั้งหมดอยู่ใน `secrets.h` ซึ่งอยู่ใน `.gitignore`
- ลิงก์ node ↔ gateway ไม่เข้ารหัส (โจทย์ให้เป็นทางเลือก)

**รูปแบบ JSON ที่ส่งขึ้น `/api/ingest`**
```json
{
  "device": "gateway-1",
  "status": { "uptime_s": 1234, "buffered": 3, "dropped": 0, "fan_stopped": false, "mode": "auto",
              "nodes": [ { "node_id": 1, "received": 900, "missed": 2, "duplicates": 5,
                           "i2c_resets": 0, "last_seen_ms_ago": 400 } ] },
  "records": [ { "ts": 1796600000, "node_id": 1, "online": true, "simulated": false,
                 "max_ok": true, "mpu_ok": true, "seq": 900, "hr": 62, "finger": true,
                 "move_avg": 0.041, "move_max": 0.210, "temp": 29.5, "hum": 42,
                 "light": 1450, "noise_avg": 160, "noise_max": 410, "fan_level": 50 } ]
}
```
**`GET /api/settings` ตอบ:** `{"mode":"auto","fan_level":0,"ai_fan_level":50,"stop_cmd":3,"resume_cmd":2}`
(`stop_cmd`/`resume_cmd` เป็นตัวนับ เพิ่มขึ้นเมื่อกดบนเว็บ gateway จะทำตามเฉพาะตอนเลขเพิ่ม จึงไม่สั่งซ้ำ)

## 9.1 OTA update (E6) — ใช้แทน E3 (ไม่มีมิเตอร์วัดกระแส)

- ใช้ `ArduinoOTA` บน gateway (`setupOta()` ใน `TaskCloud`) เริ่มทำงานเมื่อ WiFi ต่อติด
- **อัปโหลดผ่าน WiFi:** คอมกับ gateway ต้องอยู่ WiFi เดียวกัน แล้วใน PowerShell:
  ```
  $env:OTA_PASSWORD="รหัสเดียวกับใน secrets.h"
  pio run -e ota -t upload
  ```
  - ถ้าชื่อ `smartsleep-gateway.local` หาไม่เจอ ให้ใช้ IP แทน: `pio run -e ota -t upload --upload-port 192.168.68.136` (IP ดูได้จาก Serial บรรทัด `[WIFI] connected`)
  - ต้องอนุญาต `python.exe` ของ PlatformIO ใน Windows Firewall (Private network) เพราะตอน OTA บอร์ดจะเชื่อมต่อกลับมาที่คอมเพื่อดึงไฟล์
  - **ทดสอบแล้ว 7 ธ.ค.:** อัปเดต 1.0.0 → 1.0.1 ผ่าน WiFi สำเร็จ ใช้เวลาประมาณ 40 วิ
- **มีรหัสผ่าน:** `OTA_PASSWORD` อยู่ใน `secrets.h` และ environment variable ไม่อยู่ใน repo (E5)
- **ปลอดภัย:** ตอนเริ่มอัปเดตหยุดพัดลมก่อน (`onStart`) ใช้ partition 2 ช่อง เขียนลงช่องที่ไม่ได้ใช้ ตรวจผ่านแล้วค่อยสลับไปบูต ถ้าอัปเดตพังกลางทาง บอร์ดยังบูตเวอร์ชันเดิมได้
- **วิธี demo:** แก้ `FW_VERSION` ใน `config.h` เช่น "1.0.0" → "1.0.1" → อัปโหลด OTA โดยไม่ต่อสาย USB → Serial และ dashboard แสดงเวอร์ชันใหม่ (`status.fw`)
- **ในรายงาน:** เขียนว่าเปลี่ยนจาก E3 (Low power) เป็น E6 เพราะไม่มีเครื่องมือวัดกระแส และ MAX30102 ต้องอ่านต่อเนื่องทั้งคืนจึงหลับระหว่างนอนไม่ได้

## 10. Metrics ที่ได้จากเฟิร์มแวร์ (Testing rubric)

| Metric | มาจาก |
|---|---|
| Packet delivery rate | `received / (received + missed)` ต่อ node (gateway นับจากช่องว่างของ seq) |
| คุณภาพลิงก์ | `duplicates` = ครั้งที่ ACK หายแล้ว node ส่งซ้ำ, `retries` ในแต่ละ packet |
| Latency | `received_at` (server) − `ts` (gateway) |
| Uptime | ช่วงที่ไม่มี record ใน Supabase, `uptime_s` บอกว่า gateway รีสตาร์ทหรือไม่ |
| Robustness | `i2c_resets` (กู้บัสกี่ครั้ง), WiFi ต่อใหม่เอง, node หา channel ใหม่เอง |

## 11. Scalability

- ทุกข้อความมี `node_id` และ gateway เก็บได้ `MAX_NODES = 8` ตัว
- **2 คะแนน:** ตั้ง `SIMULATED_NODES 2` ใน `firmware-gateway/include/config.h` จะได้ node จำลอง id 101, 102 (record มี `simulated: true`)
- **3 คะแนน:** build node ตัวที่ 2 ด้วย `env:node2` ลงบอร์ดจริงอีกตัว

## 12. คำถามที่น่าจะโดนถาม

- **ทำไมใช้ ESP-NOW ไม่ใช้ WiFi ทั้งสองตัว?** ไม่ต้องต่อ AP, latency ต่ำ (ms), ใช้ไฟน้อยกว่า, node ไม่ต้องรู้รหัส WiFi
- **ทำไม node ต้องหา channel?** วิทยุมีตัวเดียว gateway ต่อ WiFi อยู่ ESP-NOW จึงต้องใช้ channel ของ AP นั้น
- **ACK ต่างจาก MAC-level ACK ของ ESP-NOW ยังไง?** MAC ACK บอกแค่ว่าวิทยุรับแล้ว ACK ของเราบอกว่า**เฟิร์มแวร์ gateway รับและประมวลผล**แล้ว
- **ถ้าส่งซ้ำแล้ว gateway นับซ้ำไหม?** ไม่ ใช้ seq เดิม gateway เห็น seq ซ้ำจึงนับเป็น duplicate ไม่ใช่ข้อมูลใหม่
- **ทำไมเรียก HTTPS ใน task priority ต่ำสุด?** HTTPS + TLS handshake บล็อกหลายร้อย ms ถ้าอยู่ priority สูงจะทำให้ปุ่มหรือ ACK ช้า
- **ISR ทำอะไรบ้าง?** แค่ give semaphore เพราะใน ISR ห้ามทำงานนาน ห้ามใช้ Serial หรือ delay
- **ทำไม DHT11 บางครั้ง FAIL?** โปรโตคอล 1 สายไวต่อจังหวะ อ่านพลาดเป็นครั้งคราวได้ จึงใช้ค่าดีล่าสุดและถือว่าเสียเมื่อพลาดติดกันเท่านั้น
- **ทำไม ADC ต้อง D32–D39?** ADC2 ใช้วงจรร่วมกับ WiFi อ่านค่าไม่ได้ตอน WiFi ทำงาน
- **ทำไม PWM 1 kHz?** โมดูล MOSFET มี optocoupler ตอบสนองช้า ความถี่สูงจะทำให้ duty ผิดเพี้ยน

---

## เหตุการณ์ที่อาจเกิดตอนใช้งานจริง และระบบรับมือยังไง (Robustness)

| เหตุการณ์ | ระบบทำอะไร | อยู่ที่ไหน |
|---|---|---|
| WiFi/เน็ตหลุดกลางดึก | gateway เก็บข้อมูลใน RAM (1,200 แถว, ทุก 30 วิ ≈ 10 ชม.) แล้วส่งย้อนหลังพร้อมเวลาจริงเมื่อเน็ตกลับ, ต่อ WiFi ใหม่เองทุก 10 วิ | `TaskCloud`, `recBuf` (E4) |
| server ล่ม / ตอบ error | ไม่ลบข้อมูลออกจาก buffer จนกว่าได้ 2xx, เว้น 15 วิ ค่อยลองใหม่ | `uploadBuffered` |
| ไฟดับ / gateway รีบูต | เวลาโหลดจาก RTC DS1302 (ไม่ต้องรอเน็ต), พัดลมเริ่มที่ปิด, คำสั่งหยุด/เปิดเก่าจากเว็บไม่ถูกทำซ้ำ | `loadTimeFromRtc`, `pollSettings` |
| ข้อความ node หาย | node ส่งซ้ำ 3 ครั้ง (รอ ACK 100 ms), gateway นับ `missed`/`duplicates` จาก seq | `sendPacket` (E4) |
| hotspot เปลี่ยน channel | node ส่งไม่ผ่าน 5 ครั้งติด → สแกน channel 1–13 หา gateway ใหม่เอง | `scanForGateway` |
| สายเซนเซอร์หลวม / I2C ค้าง | กู้บัส (9 clock + STOP) แบบเว้นระยะ 1→30 วิ, ส่งสถานะ `max_ok/mpu_ok` ขึ้นเว็บ + แจ้ง Discord, AI ไม่เอาค่าจากเซนเซอร์ที่เสียมาคิด + บอก `data_quality` | `recoverI2C`, ingest, `summarize` |
| เซนเซอร์นิ้วหลุดกลางดึก | ถ้ากด "เริ่มนอน" ไว้ → พัดลม auto ทำงานต่อจนกดตื่น (ไม่ดับเพราะคิดว่าไม่มีคน) | `sleepSession`, `/api/settings` → `sleeping` |
| ลืมกด "เริ่มนอน" | AI เดาช่วงนอนเองจากช่วงที่สวมเซนเซอร์ต่อเนื่องนานสุด (ตัดการแตะตอนทดสอบ) | `summarize` |
| ลืมกด "ตื่นแล้ว" | cron วิเคราะห์อัตโนมัติ 14:00 ใช้ข้อมูลตั้งแต่กดเริ่มนอน (≤ 24 ชม.) | `vercel.json`, `analyzeNight` |
| กดปุ่มตอนเน็ตหลุด | เก็บเหตุการณ์ + เวลาที่กดจริงไว้ ส่งเมื่อเน็ตกลับ (ลองทุก 30 วิ, สูงสุด 20 ครั้ง) ตามลำดับที่กด | `TaskCloud` |
| AI ใช้เวลานาน (10–50 วิ) | `/api/wake` ตอบ 202 ทันทีแล้ววิเคราะห์เบื้องหลัง (`after()`) → gateway ไม่ timeout แล้วส่งซ้ำ | `wake/route.ts` |
| กดตื่นที่เครื่อง + บนเว็บพร้อมกัน | ล็อกการวิเคราะห์ 90 วิ (ไม่เรียก AI ซ้อน), คืนละ 1 รายงาน | `analyzeAndReport` |
| Gemini ล่ม / คนใช้เยอะ | ลองใหม่ → สลับโมเดลสำรอง ภายใน 50 วิ; ถ้ายังไม่ได้ แจ้ง Discord + cron 14:00 ลองใหม่ | `askGemini` |
| ข้อมูลไม่พอวิเคราะห์ | แจ้ง Discord ให้รู้ (ปุ่มที่เครื่องไม่มีจอ) | `analyzeAndReport` |
| พัดลมเปิดนานผิดปกติ | ตัดเองที่ 10 ชม., ปุ่มหยุดตอบสนองทันทีผ่าน ISR (priority สูงสุด) | `TaskControl`, `TaskButton` (M7) |
| หัวใจผิดปกติ / node หลุด | แจ้ง Discord (กันแจ้งซ้ำด้วยตาราง alerts) | ingest (M6) |
