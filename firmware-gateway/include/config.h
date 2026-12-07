// =====================================================================
// config.h — ค่าตั้งของ Gateway (ไม่มีความลับ จึง commit ได้)
// ความลับ (WiFi, token, URL) อยู่ใน secrets.h ซึ่งไม่ขึ้น repo (E5)
// =====================================================================
#pragma once

// เปลี่ยนเลขนี้ก่อนอัปโหลด OTA ตอน demo -> เห็นใน Serial/dashboard ว่าเวอร์ชันใหม่ขึ้นแล้ว (E6)
#define FW_VERSION   "1.0.3"
#define OTA_HOSTNAME "smartsleep-gateway"   // อัปโหลดผ่าน WiFi ที่ smartsleep-gateway.local

// ---------------- ขา (ESP32 WROOM, ฝั่ง EN) ----------------
#define PIN_LDR     34   // KY-018 S   (ADC1 — ใช้ได้ตอนเปิด WiFi)
#define PIN_SOUND   35   // KY-037 AO  (ADC1)
#define PIN_DHT     32   // KY-015 DATA (ขากลาง)
#define PIN_BUTTON  33   // ปุ่มหยุดพัดลม -> GND (INPUT_PULLUP, interrupt)
#define PIN_FAN     25   // โมดูล MOSFET ขั้วเขียว PWM
#define PIN_RTC_CLK 27   // DS1302 CLK
#define PIN_RTC_DAT 14   // DS1302 DAT
#define PIN_RTC_RST 13   // DS1302 RST (CE)

// ---------------- พัดลม ----------------
#define FAN_PWM_FREQ   1000   // 1 kHz เพราะโมดูลมี optocoupler (ตอบสนองช้า)
#define FAN_PWM_BITS   8
#define FAN_MIN_DUTY   90     // ต่ำกว่านี้พัดลมไม่หมุน -> level 1% = duty 90
#define FAN_MAX_RUNTIME_MS (10UL * 3600UL * 1000UL)  // M7: เปิดต่อเนื่องเกิน 10 ชม. -> ปิดเอง
#define NO_SLEEPER_OFF_MS  (10UL * 60UL * 1000UL)    // ไม่มีคนนอน (ไม่มีนิ้วบนเซนเซอร์) 10 นาที -> ปิด (โหมด auto)
#define DEFAULT_AI_FAN_LEVEL 50                      // ระดับพัดลมเริ่มต้น ก่อน AI ตั้งค่า

// ---------------- ปุ่ม ----------------
#define BUTTON_DEBOUNCE_MS 30
#define BUTTON_HOLD_WAKE_MS 3000   // กดค้าง 3 วิ = "ตื่นแล้ว"
#define BUTTON_MULTI_GAP_MS 600    // กดสั้น 3 ครั้ง ห่างกันไม่เกิน 0.6 วิ = "เริ่มนอน"

// ---------------- Node ----------------
#define MAX_NODES          8
#define NODE_OFFLINE_MS    10000   // ไม่ได้ยินจาก node เกิน 10 วิ = offline
#ifndef SIMULATED_NODES
#define SIMULATED_NODES    0       // Scalability: build ด้วย env:sim (-DSIMULATED_NODES=2) = จำลอง node id 101, 102
#endif

// ---------------- Cloud ----------------
#define RECORD_INTERVAL_ONLINE_MS   5000    // มีเน็ต: บันทึกทุก 5 วิ
#define RECORD_INTERVAL_OFFLINE_MS  30000   // เน็ตหลุด: บันทึกทุก 30 วิ (ให้บัฟเฟอร์อยู่ได้ทั้งคืน)
#define RECORD_BUFFER_SIZE          1200    // 1200 x 30 วิ = 10 ชม. (E4 store-and-forward)
#define UPLOAD_BATCH                40      // ส่งขึ้นครั้งละไม่เกิน 40 records
#define SETTINGS_POLL_MS            5000    // อ่านคำสั่งจาก dashboard ทุก 5 วิ
#define WIFI_RETRY_MS               10000
#define NTP_SERVER1 "pool.ntp.org"
#define NTP_SERVER2 "time.google.com"
