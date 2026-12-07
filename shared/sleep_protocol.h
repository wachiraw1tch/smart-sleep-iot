// =====================================================================
// sleep_protocol.h — รูปแบบข้อความระหว่าง Sensor node <-> Gateway (ESP-NOW)
// ใช้ร่วมกันทั้ง firmware-nodes และ firmware-gateway (include ผ่าน -I../shared)
//
// Rubric II (Architecture): "defined message format between sensor node and gateway"
// Rubric II (Scalability):  ทุกข้อความมี node_id -> gateway แยกได้หลาย node
// Rubric IV (Metrics):      seq ใช้นับ packet delivery rate
// E4 (Reliable comm):       gateway ตอบ AckPacket กลับทุกข้อความ, node retry ถ้าไม่ได้ ACK
// =====================================================================
#pragma once
#include <stdint.h>

#define SLEEP_PROTO_VERSION 1

enum PacketType : uint8_t {
    PKT_NODE_DATA = 1,   // node -> gateway : ค่าเซนเซอร์
    PKT_ACK       = 2,   // gateway -> node : ยืนยันว่าได้รับ seq นี้แล้ว
};

// บิตใน NodeDataPacket.sensor_flags
#define SENSOR_MAX30102_OK  (1 << 0)
#define SENSOR_MPU6050_OK   (1 << 1)

// node -> gateway (ส่งทุก 1 วินาที)
struct __attribute__((packed)) NodeDataPacket {
    uint8_t  type;          // PKT_NODE_DATA
    uint8_t  version;       // SLEEP_PROTO_VERSION
    uint8_t  node_id;       // 1, 2, 3 ... (กำหนดตอน build ด้วย -DNODE_ID)
    uint8_t  sensor_flags;  // SENSOR_*_OK : เซนเซอร์ตัวไหนใช้งานได้
    uint16_t seq;           // เลขลำดับ เพิ่มทีละ 1 ทุกข้อความใหม่ (retry ใช้ seq เดิม)
    uint16_t hr_bpm;        // อัตราการเต้นหัวใจเฉลี่ย, 0 = ไม่มีค่า (ไม่มีนิ้ว/จับจังหวะไม่ได้)
    uint8_t  finger;        // 1 = มีนิ้ว/ข้อมือแนบ MAX30102 (ใช้แทน "อยู่บนเตียง")
    uint8_t  retries;       // ข้อความนี้ถูกส่งซ้ำไปแล้วกี่ครั้ง (ใช้ดูคุณภาพลิงก์)
    uint16_t i2c_resets;    // จำนวนครั้งที่กู้บัส I2C (robustness metric)
    float    move_avg;      // การขยับเฉลี่ยใน 1 วินาที |a| - g  (m/s^2)
    float    move_max;      // การขยับสูงสุดใน 1 วินาที (m/s^2)
    uint32_t uptime_ms;     // เวลาตั้งแต่ node บูต (ไว้เช็กว่า node รีสตาร์ทหรือไม่)
};

// gateway -> node
struct __attribute__((packed)) AckPacket {
    uint8_t  type;          // PKT_ACK
    uint8_t  node_id;
    uint16_t seq;           // seq ที่ได้รับ
    uint8_t  channel;       // WiFi channel ที่ gateway ใช้อยู่ -> node ย้ายตามได้ทันที
                            // (channel ติดกันคลื่นเหลื่อมกัน: node อยู่ ch ผิดก็ยังส่งถึงบ้าง แต่ ACK หาย -> ส่งซ้ำเยอะ)
};
