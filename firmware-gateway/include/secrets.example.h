// =====================================================================
// secrets.example.h — แม่แบบ (commit ได้ ไม่มีค่าจริง)
// วิธีใช้: คัดลอกไฟล์นี้เป็น include/secrets.h แล้วใส่ค่าจริง
// secrets.h อยู่ใน .gitignore -> ไม่ขึ้น repo (E5: no secrets committed)
// =====================================================================
#pragma once

#define WIFI_SSID  "YOUR_WIFI_OR_HOTSPOT"
#define WIFI_PASS  "YOUR_PASSWORD"

// เว็บบน Vercel เช่น "https://smart-sleep.vercel.app"  — เว้นว่าง = ยังไม่ส่งขึ้น cloud (แค่พิมพ์ลง Serial)
#define CLOUD_BASE_URL ""

// รหัสลับของอุปกรณ์ ต้องตรงกับ DEVICE_TOKEN ใน environment ของ Vercel
#define DEVICE_TOKEN "CHANGE_ME"

// รหัสผ่านอัปโหลด OTA (E6) — ต้องตรงกับ environment variable OTA_PASSWORD ตอนสั่ง pio run -e ota
#define OTA_PASSWORD "CHANGE_ME_OTA"

// Root CA ของโดเมน CLOUD_BASE_URL (PEM) — ใช้ตรวจว่าคุยกับเซิร์ฟเวอร์ตัวจริง (ห้าม setInsecure)
static const char CLOUD_CA_PEM[] = "";
