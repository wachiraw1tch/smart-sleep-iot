// =====================================================================
// Sensor node — Smart Sleep IoT
// อ่าน MAX30102 (หัวใจ) + MPU6050 (การขยับ) แล้วส่งให้ gateway ผ่าน ESP-NOW ทุก 1 วินาที
//
// ส่วนสำคัญที่ใช้ตอบคำถาม (ดู docs/firmware-guide.md ประกอบ):
//   [M3]  ส่งข้อมูล node -> gateway ด้วย ESP-NOW (sendPacket)
//   [E4]  ACK/retry: gateway ตอบ AckPacket, ถ้าไม่ได้ ACK ส่งซ้ำ MAX_RETRIES ครั้ง
//   [II]  node_id + seq ในทุกข้อความ (shared/sleep_protocol.h)
//   [III Robustness] กู้บัส I2C เองเมื่อเซนเซอร์หลุด (recoverI2C), หา channel ของ gateway ใหม่เอง (scanForGateway)
// =====================================================================
#include <Arduino.h>
#include <Wire.h>
#include <WiFi.h>
#include <esp_now.h>
#include <esp_wifi.h>
#include <Preferences.h>
#include <Adafruit_MPU6050.h>
#include <MAX30105.h>
#include <heartRate.h>

#include "config.h"
#include "sleep_protocol.h"

#define ADDR_MPU 0x68
#define ADDR_MAX 0x57

Adafruit_MPU6050 mpu;
MAX30105 pulse;
bool mpuOk = false;
bool maxOk = false;
uint16_t i2cResets = 0;

// ---------------- หัวใจ (MAX30102) ----------------
const uint8_t RATE_SIZE = 4;      // เฉลี่ย 4 จังหวะล่าสุด
uint8_t rates[RATE_SIZE];
uint8_t rateSpot = 0, rateCount = 0;
uint32_t lastBeatMs = 0;
int beatAvg = 0;
long lastIr = 0;
uint32_t lastFingerMs = 0;   // เห็นนิ้วครั้งล่าสุดเมื่อไหร่ (ใช้ hysteresis 3 วิ)

// ---------------- การขยับ (MPU6050) ----------------
float moveSum = 0, moveMax = 0;
uint32_t moveCount = 0;

// ---------------- ESP-NOW ----------------
volatile uint16_t ackedSeq = 0;   // seq ล่าสุดที่ gateway ตอบ ACK (เขียนใน callback)
volatile bool ackReceived = false;
volatile uint8_t ackChannel = 0;  // channel ที่ gateway บอกมาใน ACK (0 = ยังไม่รู้)
uint16_t seq = 0;
uint8_t consecutiveFails = 0;
uint8_t currentChannel = 1;
uint32_t sent = 0, delivered = 0; // สถิติไว้ดู packet delivery rate ฝั่ง node

// =====================================================================
// I2C
// =====================================================================
bool present(uint8_t addr) {
    Wire.beginTransmission(addr);
    return Wire.endTransmission() == 0;
}

// กู้บัส I2C ที่ค้าง (เช่น Error 259 หลังสายกระตุก):
// ปิด Wire -> ส่ง clock 9 ครั้งให้เซนเซอร์ปล่อย SDA -> ส่ง STOP -> เปิด Wire ใหม่
void recoverI2C() {
    i2cResets++;
    Wire.end();
    pinMode(PIN_SDA, INPUT_PULLUP);
    pinMode(PIN_SCL, OUTPUT_OPEN_DRAIN);
    for (int i = 0; i < 9; i++) {
        digitalWrite(PIN_SCL, LOW);  delayMicroseconds(5);
        digitalWrite(PIN_SCL, HIGH); delayMicroseconds(5);
    }
    pinMode(PIN_SDA, OUTPUT_OPEN_DRAIN);
    digitalWrite(PIN_SDA, LOW);  delayMicroseconds(5);
    digitalWrite(PIN_SDA, HIGH); delayMicroseconds(5);
    Wire.begin(PIN_SDA, PIN_SCL);
    Wire.setClock(I2C_CLOCK_HZ);
    Serial.printf("[I2C] bus recovered (#%u)\n", i2cResets);
}

bool startMax() {
    maxOk = pulse.begin(Wire, I2C_SPEED_STANDARD);
    if (maxOk) {
        pulse.setup();                    // ค่าเริ่มต้น: 400 sps เฉลี่ย 4 ตัวอย่าง
        pulse.setPulseAmplitudeRed(0);    // ปิดไฟแดง (รบกวนการนอน) — วัด BPM ใช้แค่ IR
        pulse.setPulseAmplitudeGreen(0);
    }
    return maxOk;
}

bool startMpu() {
    mpuOk = mpu.begin();
    if (mpuOk) {
        mpu.setAccelerometerRange(MPU6050_RANGE_4_G);
        mpu.setFilterBandwidth(MPU6050_BAND_21_HZ);
    }
    return mpuOk;
}

void resetBpm() {
    beatAvg = 0;
    rateCount = 0;
    rateSpot = 0;
}

// เรียกทุกรอบ loop: MAX30102 ต้องอ่านถี่ ๆ ถึงจะจับจังหวะหัวใจได้
void sampleHeart() {
    if (!maxOk) return;
    long ir = pulse.getIR();
    if (ir == 0) return;          // IR = 0 = อ่าน I2C พลาด (ไม่ใช่ "ไม่มีนิ้ว") -> ข้าม ไม่ส่งเข้าอัลกอริทึม
    lastIr = ir;
    if (ir > FINGER_IR_THRESHOLD) lastFingerMs = millis();
    if (checkForBeat(ir)) {                       // อัลกอริทึม PBA ของ SparkFun
        uint32_t now = millis();
        uint32_t delta = now - lastBeatMs;
        lastBeatMs = now;
        float bpm = 60000.0f / delta;
        if (bpm > 35 && bpm < 200) {              // กรองค่าที่เป็นไปไม่ได้
            rates[rateSpot++] = (uint8_t)bpm;
            rateSpot %= RATE_SIZE;
            if (rateCount < RATE_SIZE) rateCount++;
            int sum = 0;
            for (uint8_t i = 0; i < rateCount; i++) sum += rates[i];
            beatAvg = sum / rateCount;
        }
    }
}

// เรียกทุก 20 ms (50 Hz): สะสมค่าการขยับไว้เฉลี่ยตอนส่ง
void sampleMotion() {
    if (!mpuOk) return;
    sensors_event_t a, g, t;
    mpu.getEvent(&a, &g, &t);
    float mag = sqrtf(a.acceleration.x * a.acceleration.x +
                      a.acceleration.y * a.acceleration.y +
                      a.acceleration.z * a.acceleration.z);
    // 0 ทุกแกน = อ่านพลาด (สายกระตุก) — พลาดครั้งเดียวไม่ถือว่าเสีย ข้ามค่านั้นไป
    // พลาดติดกัน 10 ครั้ง (~0.2 วิ) ถึงถือว่า MPU หลุดจริง -> ให้ checkSensors กู้บัส
    static uint8_t zeroStreak = 0;
    if (mag < 0.01f) {
        if (++zeroStreak >= 10) {
            mpuOk = false;
            zeroStreak = 0;
        }
        return;
    }
    zeroStreak = 0;
    // MPU แต่ละตัวอ่านแรงโน้มถ่วงคลาดจาก 9.81 ได้ (ตัวนี้ได้ ~10.5) -> ใช้ค่าเฉลี่ยเคลื่อนที่ช้า ๆ เป็นฐานแทน
    // (time constant ~2 วิ) การขยับคือส่วนที่ต่างจากฐาน -> วางนิ่งได้ ~0 ไม่ว่าเซนเซอร์จะวางเอียงแค่ไหน
    static float baseline = 0;
    if (baseline == 0) baseline = mag;
    baseline += 0.01f * (mag - baseline);
    float dev = fabsf(mag - baseline);
    moveSum += dev;
    moveCount++;
    if (dev > moveMax) moveMax = dev;
}

// เรียกทุก 1 วินาที: ถ้าเซนเซอร์ไม่ตอบ -> กู้บัสแล้วเริ่มเซนเซอร์ใหม่
// กู้ไม่สำเร็จ -> รอนานขึ้นเรื่อย ๆ (1, 2, 4 ... สูงสุด 30 วิ) ไม่ขับขา SDA/SCL ถี่ ๆ
// (ถ้าสายต่อผิด เช่น SDA ไปแตะ 3V3 การกู้บัสถี่ ๆ ทำให้ชิปร้อน)
uint32_t nextRecoverMs = 0;
uint32_t recoverBackoffMs = 1000;

void checkSensors() {
    bool maxHere = present(ADDR_MAX);
    bool mpuHere = present(ADDR_MPU);
    if (maxHere && mpuHere && maxOk && mpuOk) {
        recoverBackoffMs = 1000;                 // ปกติดี -> รีเซ็ตช่วงรอ
        return;
    }
    if (millis() < nextRecoverMs) return;
    nextRecoverMs = millis() + recoverBackoffMs;
    recoverBackoffMs = min<uint32_t>(recoverBackoffMs * 2, 30000);
    {
        if (!maxHere || !mpuHere) recoverI2C();
        if (!maxOk || !present(ADDR_MAX)) {
            startMax();
            resetBpm();
        }
        if (!mpuOk || !present(ADDR_MPU)) startMpu();
    }
}

// =====================================================================
// ESP-NOW
// =====================================================================
// callback รันใน WiFi task -> ทำงานให้สั้นที่สุด แค่จดว่าได้ ACK seq ไหน
void onEspNowRecv(const esp_now_recv_info_t *info, const uint8_t *data, int len) {
    if (len < 4) return;                          // ACK แบบเก่า 4 ไบต์ / แบบใหม่มี channel ต่อท้าย
    const AckPacket *ack = (const AckPacket *)data;
    if (ack->type != PKT_ACK || ack->node_id != NODE_ID) return;
    ackedSeq = ack->seq;
    if (len >= (int)sizeof(AckPacket)) ackChannel = ack->channel;
    ackReceived = true;
}

bool waitForAck(uint16_t s) {
    uint32_t start = millis();
    while (millis() - start < ACK_TIMEOUT_MS) {
        if (ackReceived && ackedSeq == s) return true;
        sampleHeart();        // ระหว่างรอ ACK ยังอ่านหัวใจต่อ ไม่ให้พลาดจังหวะ
        delay(1);
    }
    return ackReceived && ackedSeq == s;   // เช็คอีกรอบ เผื่อ ACK มาถึงตอน sampleHeart ทำงานอยู่
}

// gateway บอก channel จริงมาใน ACK -> ถ้าไม่ตรงกับที่ใช้อยู่ ย้ายตามทันทีและจำลง flash
// (สแกนอาจเจอ ch ข้างเคียงที่คลื่นเหลื่อมกัน: ส่งถึงบ้างแต่ ACK หายบ่อย -> ส่งซ้ำเยอะ)
void followGatewayChannel() {
    uint8_t ch = ackChannel;
    if (ch < 1 || ch > 13 || ch == currentChannel) return;
    Serial.printf("[ESPNOW] gateway is on channel %u (was %u) -> switch\n", ch, currentChannel);
    currentChannel = ch;
    esp_wifi_set_channel(ch, WIFI_SECOND_CHAN_NONE);
    Preferences prefs;
    prefs.begin("node", false);
    prefs.putUChar("ch", ch);
    prefs.end();
}

// ส่ง 1 ข้อความ + retry สูงสุด MAX_RETRIES ครั้ง (E4)
bool sendPacket(NodeDataPacket &pkt) {
    for (uint8_t attempt = 0; attempt <= MAX_RETRIES; attempt++) {
        pkt.retries = attempt;
        ackReceived = false;
        esp_now_send(GATEWAY_MAC, (const uint8_t *)&pkt, sizeof(pkt));
        if (waitForAck(pkt.seq)) return true;
    }
    return false;
}

// gateway ต่อ WiFi บ้าน/hotspot -> ESP-NOW ต้องอยู่ channel เดียวกับ AP นั้น
// node ไม่รู้ channel ล่วงหน้า จึงลองทีละ channel 1-13 จนกว่า gateway ตอบ ACK
bool scanForGateway(NodeDataPacket &pkt) {
    Serial.println("[ESPNOW] scanning channels for gateway...");
    for (uint8_t ch = 1; ch <= 13; ch++) {
        esp_wifi_set_channel(ch, WIFI_SECOND_CHAN_NONE);
        ackReceived = false;
        pkt.retries = 0;
        esp_now_send(GATEWAY_MAC, (const uint8_t *)&pkt, sizeof(pkt));
        if (waitForAck(pkt.seq)) {
            currentChannel = ch;
            Serial.printf("[ESPNOW] gateway found on channel %u\n", ch);
            followGatewayChannel();
            return true;
        }
    }
    esp_wifi_set_channel(currentChannel, WIFI_SECOND_CHAN_NONE);
    Serial.println("[ESPNOW] gateway not found");
    return false;
}

void setupEspNow() {
    Preferences prefs;                       // เริ่มที่ channel ที่จำไว้ครั้งก่อน ไม่ต้องเดาเป็น ch 1 ทุกครั้งที่เปิดเครื่อง
    prefs.begin("node", true);
    uint8_t saved = prefs.getUChar("ch", 1);
    prefs.end();
    if (saved >= 1 && saved <= 13) currentChannel = saved;
    WiFi.mode(WIFI_STA);
    WiFi.disconnect();
    esp_wifi_set_channel(currentChannel, WIFI_SECOND_CHAN_NONE);
    if (esp_now_init() != ESP_OK) {
        Serial.println("[ESPNOW] init failed -> restart");
        delay(1000);
        ESP.restart();
    }
    esp_now_register_recv_cb(onEspNowRecv);

    esp_now_peer_info_t peer = {};
    memcpy(peer.peer_addr, GATEWAY_MAC, 6);
    peer.channel = 0;          // 0 = ใช้ channel ปัจจุบัน (เปลี่ยนตามตอน scan ได้)
    peer.encrypt = false;      // E5: เข้ารหัสลิงก์ node-gateway ไม่บังคับ
    esp_now_add_peer(&peer);

    uint8_t myMac[6];
    esp_wifi_get_mac(WIFI_IF_STA, myMac);
    Serial.printf("[ESPNOW] node %d MAC %02X:%02X:%02X:%02X:%02X:%02X -> gateway %02X:%02X:%02X:%02X:%02X:%02X\n",
                  NODE_ID, myMac[0], myMac[1], myMac[2], myMac[3], myMac[4], myMac[5],
                  GATEWAY_MAC[0], GATEWAY_MAC[1], GATEWAY_MAC[2],
                  GATEWAY_MAC[3], GATEWAY_MAC[4], GATEWAY_MAC[5]);
}

// =====================================================================
void setup() {
    Serial.begin(115200);
    delay(500);
    Serial.printf("\n=== Smart Sleep sensor node %d ===\n", NODE_ID);

    Wire.begin(PIN_SDA, PIN_SCL);
    Wire.setClock(I2C_CLOCK_HZ);
    Serial.printf("MAX30102: %s\n", startMax() ? "OK" : "FAIL");
    Serial.printf("MPU6050 : %s\n", startMpu() ? "OK" : "FAIL");

    setupEspNow();
}

void loop() {
    sampleHeart();   // ทุกรอบ (ถี่ที่สุดเท่าที่ได้)

    static uint32_t lastMotion = 0;
    if (millis() - lastMotion >= 20) {
        lastMotion = millis();
        sampleMotion();
    }

    static uint32_t lastSend = 0;
    if (millis() - lastSend < SEND_INTERVAL_MS) return;
    lastSend = millis();

    checkSensors();

    // ---- สร้างข้อความ ----
    // มีนิ้ว = เห็นนิ้วภายใน 3 วิล่าสุด (อ่านพลาดชั่วขณะไม่ทำให้ "นิ้วหาย")
    bool finger = maxOk && lastFingerMs && millis() - lastFingerMs < 3000;
    if (!finger || millis() - lastBeatMs > 5000) resetBpm();   // ไม่มีนิ้ว/จับจังหวะไม่ได้นาน -> ไม่ส่งค่าเก่า

    NodeDataPacket pkt = {};
    pkt.type = PKT_NODE_DATA;
    pkt.version = SLEEP_PROTO_VERSION;
    pkt.node_id = NODE_ID;
    pkt.sensor_flags = (maxOk ? SENSOR_MAX30102_OK : 0) | (mpuOk ? SENSOR_MPU6050_OK : 0);
    pkt.seq = ++seq;
    pkt.hr_bpm = beatAvg;
    pkt.finger = finger;
    pkt.i2c_resets = i2cResets;
    pkt.move_avg = moveCount ? moveSum / moveCount : 0;
    pkt.move_max = moveMax;
    pkt.uptime_ms = millis();
    moveSum = 0; moveMax = 0; moveCount = 0;

    // ---- ส่ง ----
    sent++;
    bool ok = sendPacket(pkt);
    if (!ok && ++consecutiveFails >= RESCAN_AFTER_FAILS) {
        ok = scanForGateway(pkt);
        consecutiveFails = 0;
    }
    if (ok) {
        followGatewayChannel();
        delivered++;
        consecutiveFails = 0;
    }

    Serial.printf("[N%d] seq=%u hr=%u finger=%u move=%.2f/%.2f flags=%u i2c=%u ch=%u %s (%lu/%lu)\n",
                  NODE_ID, pkt.seq, pkt.hr_bpm, pkt.finger, pkt.move_avg, pkt.move_max,
                  pkt.sensor_flags, i2cResets, currentChannel,
                  ok ? (pkt.retries ? "ACK(retry)" : "ACK") : "NO-ACK",
                  (unsigned long)delivered, (unsigned long)sent);
}
