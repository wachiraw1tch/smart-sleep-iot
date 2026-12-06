// =====================================================================
// config.h — ค่าตั้งของ Sensor node (ไม่มีความลับ จึง commit ได้)
// =====================================================================
#pragma once
#include <stdint.h>

// MAC ของบอร์ด gateway (ดูจากตอนอัปโหลด หรือจาก Serial ของ gateway ตอนบูต)
// gateway ตัวใหม่ 7 ธ.ค. = 30:76:F5:93:05:00
static const uint8_t GATEWAY_MAC[6] = {0x30, 0x76, 0xF5, 0x93, 0x05, 0x00};

// NODE_ID มาจาก platformio.ini (-DNODE_ID=1) เพื่อ build หลาย node จากโค้ดเดียว
#ifndef NODE_ID
#define NODE_ID 1
#endif

// ขา I2C (MAX30102 + MPU6050 ใช้บัสเดียวกัน)
#define PIN_SDA 21
#define PIN_SCL 22
#define I2C_CLOCK_HZ 100000      // 100 kHz ทนสายจัมเปอร์ได้ดีกว่า 400 kHz

#define SEND_INTERVAL_MS 1000    // ส่งข้อมูลทุก 1 วินาที
#define ACK_TIMEOUT_MS   100     // รอ ACK จาก gateway (60 ms เคยสั้นไปจน ACK มาช้ากว่า)
#define MAX_RETRIES      3       // ส่งซ้ำได้สูงสุด 3 ครั้งต่อข้อความ
#define RESCAN_AFTER_FAILS 5     // ส่งไม่ถึงติดกัน 5 ข้อความ -> หา WiFi channel ของ gateway ใหม่

#define FINGER_IR_THRESHOLD 50000  // IR สูงกว่านี้ = มีนิ้ว/ข้อมือแนบเซนเซอร์
#define GRAVITY 9.80665f
