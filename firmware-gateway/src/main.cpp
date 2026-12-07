// =====================================================================
// Gateway — Smart Sleep IoT  (ESP32 WROOM)
//
// หน้าที่: รับข้อมูลจาก sensor node (ESP-NOW) + อ่านเซนเซอร์ของตัวเอง + คุมพัดลม + ส่งขึ้น cloud
//
// FreeRTOS tasks (E1) — เรียงตาม priority สูง -> ต่ำ:
//   5  TaskButton   ปุ่มหยุดพัดลม (ความปลอดภัย M7) ต้องตอบสนองเร็วที่สุด  <- semaphore จาก ISR (E2)
//   4  TaskNodeRx   รับข้อมูล node จาก queue, ตอบ ACK, นับ packet loss        <- queue จาก ESP-NOW callback
//   3  TaskControl  คำนวณระดับพัดลมแบบ real-time (ทุก 200 ms)
//   2  TaskEnv      อ่าน DHT11 / แสง / เสียง (ทุก 1 วิ)
//   1  TaskCloud    WiFi, NTP, บันทึก record, ส่งขึ้น cloud, อ่านคำสั่ง (ช้า/บล็อกได้ จึงต่ำสุด)
// การสื่อสารระหว่าง task: rxQueue, eventQueue, buttonSem (binary semaphore), mutex x3
// =====================================================================
#include <Arduino.h>
#include <WiFi.h>
#include <esp_now.h>
#include <esp_wifi.h>
#include <HTTPClient.h>
#include <WiFiClientSecure.h>
#include <ArduinoJson.h>
#include <ArduinoOTA.h>
#include <DHT.h>
#include <ThreeWire.h>
#include <RtcDS1302.h>
#include <sys/time.h>

#include "config.h"
#include "sleep_protocol.h"
#include "cloud_ca.h"          // root CA ของ Vercel (สาธารณะ) ใช้ตรวจ certificate — E5
#if __has_include("secrets.h")
#include "secrets.h"
#else
#include "secrets.example.h"
#warning "ไม่พบ include/secrets.h -> ใช้ค่าตัวอย่าง (ยังไม่ต่อ WiFi/cloud จริง)"
#endif

// =====================================================================
// สถานะที่แชร์ระหว่าง task (ป้องกันด้วย mutex)
// =====================================================================
struct EnvState {
    float temp = NAN, hum = NAN;
    bool dhtOk = false;
    uint16_t light = 0;       // 0-4095 (ADC)
    uint16_t noiseAvg = 0;    // ความดังเฉลี่ย (peak-to-peak)
    uint16_t noiseMax = 0;    // ความดังสูงสุดใน 1 วิ
};

struct NodeState {
    bool used = false;
    bool simulated = false;
    uint8_t mac[6] = {};
    NodeDataPacket last = {};
    uint32_t lastSeenMs = 0;
    uint32_t lastFingerMs = 0;
    uint16_t lastSeq = 0;
    bool seqInit = false;
    uint32_t received = 0;    // ข้อความใหม่ที่ได้รับ
    uint32_t missed = 0;      // seq ที่ขาดหาย (นับจากช่องว่างของ seq)
    uint32_t duplicates = 0;  // ข้อความซ้ำ (node retry เพราะ ACK หาย)
};

struct RxItem {               // ของที่ ESP-NOW callback ส่งเข้า rxQueue
    uint8_t mac[6];
    NodeDataPacket pkt;
    bool simulated;
};

enum EventType : uint8_t { EV_WAKE = 1, EV_SLEEP_START = 2 };
struct GatewayEvent { EventType type; uint32_t ts; };

struct __attribute__((packed)) Record {   // 1 แถวที่จะส่งขึ้น cloud
    uint32_t ts;              // Unix time (UTC), 0 = ยังไม่รู้เวลา
    uint8_t node_id;          // 0 = ไม่มี node (มีแต่ค่าห้อง)
    uint8_t flags;            // bit0 MAX ok, bit1 MPU ok, bit6 node online, bit7 simulated
    uint8_t finger;
    uint8_t fan_level;        // ระดับพัดลมขณะนั้น 0-100
    uint16_t seq;
    uint16_t hr;
    float move_avg, move_max;
    float temp, hum;
    uint16_t light, noise_avg, noise_max;
};

EnvState env;
NodeState nodes[MAX_NODES];
SemaphoreHandle_t envMutex, nodesMutex, fanMutex;
SemaphoreHandle_t buttonSem;
QueueHandle_t rxQueue, eventQueue;

// พัดลม
volatile bool fanStopped = false;      // true = ถูกสั่งหยุด (ปุ่ม/เว็บ/timeout)
volatile uint8_t fanLevel = 0;         // ระดับที่ใช้อยู่จริง 0-100
uint8_t aiFanLevel = DEFAULT_AI_FAN_LEVEL;  // ค่าที่ AI ตั้งให้คืนนี้ (จาก cloud)
uint8_t manualFanLevel = 0;            // ค่าจากแถบเลื่อนบนเว็บ
bool manualMode = false;
volatile bool sleepSession = false;    // อยู่ในช่วงนอน (กดเริ่มนอนแล้ว ยังไม่กดตื่น) — จาก server หรือปุ่มที่เครื่อง
uint32_t lastStopCmd = 0;              // ตัวนับคำสั่งหยุดจากเว็บ (กันสั่งซ้ำ)
uint32_t fanOnSinceMs = 0;

// ปุ่ม
volatile uint32_t buttonIsrCount = 0;

// Cloud
Record recBuf[RECORD_BUFFER_SIZE];     // ring buffer (E4)
uint16_t recHead = 0, recCount = 0;
uint32_t recDropped = 0;
bool cloudOnline = false;
uint32_t uploadOk = 0, uploadFail = 0;
uint32_t uploadRetryAt = 0;            // ส่งไม่ผ่าน -> รอ 15 วิ ค่อยลองใหม่ (ไม่ยิง server ถี่)

DHT dht(PIN_DHT, DHT11);
ThreeWire rtcWire(PIN_RTC_DAT, PIN_RTC_CLK, PIN_RTC_RST);
RtcDS1302<ThreeWire> rtc(rtcWire);

// =====================================================================
// พัดลม
// =====================================================================
void applyFan(uint8_t level) {
    xSemaphoreTake(fanMutex, portMAX_DELAY);
    uint32_t duty = level == 0 ? 0 : map(level, 1, 100, FAN_MIN_DUTY, 255);
    ledcWrite(PIN_FAN, duty);
    if (level > 0 && fanLevel == 0) fanOnSinceMs = millis();
    fanLevel = level;
    xSemaphoreGive(fanMutex);
}

// =====================================================================
// ISR ปุ่ม (E2): ทำแค่ "ปลุก" TaskButton แล้วจบ — งานจริงทำใน task (deferred processing)
// =====================================================================
void IRAM_ATTR onButtonIsr() {
    buttonIsrCount = buttonIsrCount + 1;
    BaseType_t woken = pdFALSE;
    xSemaphoreGiveFromISR(buttonSem, &woken);
    if (woken) portYIELD_FROM_ISR();
}

// =====================================================================
// ESP-NOW callback: รันใน WiFi task -> แค่คัดลอกข้อมูลเข้า queue แล้วจบ
// =====================================================================
void onEspNowRecv(const esp_now_recv_info_t *info, const uint8_t *data, int len) {
    if (len != sizeof(NodeDataPacket) || data[0] != PKT_NODE_DATA) return;
    RxItem item;
    memcpy(item.mac, info->src_addr, 6);
    memcpy(&item.pkt, data, sizeof(NodeDataPacket));
    item.simulated = false;
    xQueueSend(rxQueue, &item, 0);   // ห้ามรอใน callback
}

// =====================================================================
// Task 5: ปุ่ม — กดเมื่อไหร่ "หยุดพัดลมทันที" / กดค้าง 3 วิ = ตื่นแล้ว / กดสั้นตอนหยุดอยู่ = เปิดกลับ
//                กดสั้น 3 ครั้งติดกัน = เริ่มนอน (พัดลมกลับไปสถานะเดิมก่อนกด)
// =====================================================================
void TaskButton(void *) {
    uint8_t pressCount = 0;          // นับการกดสั้นที่ติดกัน (ห่างกันไม่เกิน BUTTON_MULTI_GAP_MS)
    uint32_t lastReleaseMs = 0;
    bool stoppedBeforeSeq = false;   // สถานะพัดลมก่อนเริ่มกดชุดนี้ -> คืนค่าเมื่อกดครบ 3 ครั้ง
    for (;;) {
        xSemaphoreTake(buttonSem, portMAX_DELAY);          // หลับจนกว่า ISR จะปลุก (ไม่ busy polling)
        vTaskDelay(pdMS_TO_TICKS(BUTTON_DEBOUNCE_MS));
        if (digitalRead(PIN_BUTTON) != LOW) continue;       // สัญญาณรบกวน/ปุ่มเด้ง

        bool wasStopped = fanStopped;
        if (pressCount > 0 && millis() - lastReleaseMs <= BUTTON_MULTI_GAP_MS) pressCount++;
        else { pressCount = 1; stoppedBeforeSeq = wasStopped; }
        fanStopped = true;
        applyFan(0);                                        // M7: หยุดทันที ไม่รอปล่อยปุ่ม
        Serial.println("[BTN] pressed -> fan STOP");

        uint32_t start = millis();
        bool wakeSent = false;
        while (digitalRead(PIN_BUTTON) == LOW) {            // วัดเวลากดค้าง
            if (!wakeSent && millis() - start >= BUTTON_HOLD_WAKE_MS) {
                GatewayEvent ev = {EV_WAKE, (uint32_t)time(nullptr)};
                xQueueSend(eventQueue, &ev, 0);
                wakeSent = true;
                sleepSession = false;                       // ตื่นแล้ว -> จบช่วงนอนทันที ไม่ต้องรอ server
                Serial.println("[BTN] hold 3s -> WAKE event");
            }
            vTaskDelay(pdMS_TO_TICKS(20));
        }
        lastReleaseMs = millis();
        if (wakeSent) {
            pressCount = 0;
        } else if (pressCount >= 3) {                       // กด 3 ครั้งติดกัน = เริ่มนอน
            GatewayEvent ev = {EV_SLEEP_START, (uint32_t)time(nullptr)};
            xQueueSend(eventQueue, &ev, 0);
            fanStopped = stoppedBeforeSeq;                  // ไม่ให้การกดชุดนี้เปลี่ยนสถานะพัดลม
            sleepSession = true;                            // เริ่มช่วงนอนทันที แม้เน็ตยังไม่ส่ง
            pressCount = 0;
            Serial.println("[BTN] triple press -> SLEEP START event");
        } else if (wasStopped) {                            // กดสั้นตอนพัดลมหยุดอยู่ = เปิดกลับ
            fanStopped = false;
            Serial.println("[BTN] short press while stopped -> fan RESUME");
        }
        xSemaphoreTake(buttonSem, 0);                       // ทิ้งสัญญาณเด้งที่ค้างอยู่
    }
}

// =====================================================================
// Task 4: รับข้อมูล node — หา/สร้าง slot ตาม node_id, ตอบ ACK, นับ seq ที่หาย
// =====================================================================
void sendAck(const uint8_t *mac, uint8_t nodeId, uint16_t seq) {
    if (!esp_now_is_peer_exist(mac)) {
        esp_now_peer_info_t peer = {};
        memcpy(peer.peer_addr, mac, 6);
        peer.channel = 0;
        peer.encrypt = false;
        esp_now_add_peer(&peer);
    }
    AckPacket ack = {PKT_ACK, nodeId, seq, (uint8_t)WiFi.channel()};
    esp_now_send(mac, (const uint8_t *)&ack, sizeof(ack));
}

void TaskNodeRx(void *) {
    RxItem item;
    for (;;) {
        if (xQueueReceive(rxQueue, &item, portMAX_DELAY) != pdTRUE) continue;
        const NodeDataPacket &p = item.pkt;
        if (!item.simulated) sendAck(item.mac, p.node_id, p.seq);   // E4: ตอบ ACK ทุกข้อความ (รวมข้อความซ้ำ)

        xSemaphoreTake(nodesMutex, portMAX_DELAY);
        int slot = -1;
        bool dup = false;
        for (int i = 0; i < MAX_NODES; i++)
            if (nodes[i].used && nodes[i].last.node_id == p.node_id) { slot = i; break; }
        if (slot < 0)
            for (int i = 0; i < MAX_NODES; i++)
                if (!nodes[i].used) { slot = i; nodes[i] = NodeState(); nodes[i].used = true; break; }
        if (slot >= 0) {
            NodeState &n = nodes[slot];
            memcpy(n.mac, item.mac, 6);
            n.simulated = item.simulated;
            if (n.seqInit && p.seq == n.lastSeq) {
                n.duplicates++;                               // retry ของข้อความเดิม -> ไม่นับซ้ำ
                dup = true;
            } else {
                if (n.seqInit && p.seq > n.lastSeq + 1) n.missed += p.seq - n.lastSeq - 1;
                // p.seq < lastSeq = node รีสตาร์ท -> เริ่มนับใหม่
                n.lastSeq = p.seq;
                n.seqInit = true;
                n.received++;
                n.last = p;
                n.lastSeenMs = millis();
                if (p.finger) n.lastFingerMs = millis();
            }
        }
        xSemaphoreGive(nodesMutex);

        if (slot >= 0 && !item.simulated)
            Serial.printf("[NODE %u] seq=%u hr=%u finger=%u move=%.2f retry=%u%s\n",
                          p.node_id, p.seq, p.hr_bpm, p.finger, p.move_avg, p.retries,
                          dup ? " (dup: ACK ก่อนหน้าไปไม่ถึง node -> node ส่งซ้ำ)" : "");
    }
}

// =====================================================================
// Task 3: คุมพัดลม real-time
//   manual : ใช้ค่าจากแถบเลื่อนบนเว็บ
//   auto   : ใช้ค่าที่ AI ตั้งให้คืนนี้ แต่ถ้าไม่มีคนนอน (ไม่มีนิ้วบนเซนเซอร์) 10 นาที -> ปิด
//   ความปลอดภัย: ถูกสั่งหยุด หรือเปิดเกิน 10 ชม. -> ปิด
// =====================================================================
void TaskControl(void *) {
    for (;;) {
        uint8_t target = 0;
        if (!fanStopped) {
            if (manualMode) {
                target = manualFanLevel;
            } else {
                uint32_t lastSleeper = 0;
                xSemaphoreTake(nodesMutex, portMAX_DELAY);
                for (auto &n : nodes)
                    if (n.used && !n.simulated && n.lastFingerMs > lastSleeper) lastSleeper = n.lastFingerMs;
                xSemaphoreGive(nodesMutex);
                // มีคนนอน = เห็นนิ้วบนเซนเซอร์ใน 10 นาทีล่าสุด หรือ อยู่ในช่วงนอน (กันพัดลมดับเมื่อเซนเซอร์หลุดจากนิ้วกลางดึก)
                bool sleeper = sleepSession || (lastSleeper && millis() - lastSleeper < NO_SLEEPER_OFF_MS);
                target = sleeper ? aiFanLevel : 0;
            }
            if (fanLevel > 0 && millis() - fanOnSinceMs > FAN_MAX_RUNTIME_MS) {
                fanStopped = true;                      // M7 timeout
                target = 0;
                Serial.println("[FAN] max runtime reached -> STOP");
            }
        }
        if (target != fanLevel) applyFan(target);
        vTaskDelay(pdMS_TO_TICKS(200));
    }
}

// =====================================================================
// Task 2: เซนเซอร์ของ gateway
// =====================================================================
void TaskEnv(void *) {
    dht.begin();
    uint32_t lastDht = 0;
    uint8_t dhtFails = 0;
    for (;;) {
        // เสียง: ทำ 10 หน้าต่าง x 20 ms วัด peak-to-peak -> เฉลี่ย + สูงสุด (ลดค่าแกว่ง)
        uint32_t sum = 0;
        uint16_t mx = 0;
        for (int w = 0; w < 10; w++) {
            int lo = 4095, hi = 0;
            uint32_t t0 = millis();
            while (millis() - t0 < 20) {
                int v = analogRead(PIN_SOUND);
                if (v < lo) lo = v;
                if (v > hi) hi = v;
            }
            uint16_t p2p = hi - lo;
            sum += p2p;
            if (p2p > mx) mx = p2p;
        }
        // แสง: เฉลี่ย 16 ครั้ง
        uint32_t lsum = 0;
        for (int i = 0; i < 16; i++) lsum += analogRead(PIN_LDR);

        // DHT11: อ่านได้ไม่ถี่กว่า ~1 วิ, อ่านพลาดเป็นบางครั้งเป็นเรื่องปกติ -> ใช้ค่าดีล่าสุด
        float t = NAN, h = NAN;
        if (millis() - lastDht >= 2000) {
            lastDht = millis();
            t = dht.readTemperature();
            h = dht.readHumidity();
            dhtFails = (isnan(t) || isnan(h)) ? min(dhtFails + 1, 255) : 0;
        }

        xSemaphoreTake(envMutex, portMAX_DELAY);
        env.noiseAvg = sum / 10;
        env.noiseMax = mx;
        env.light = lsum / 16;
        if (!isnan(t) && !isnan(h)) { env.temp = t; env.hum = h; }
        env.dhtOk = dhtFails < 15;                      // พลาดติดกัน ~30 วิ ถึงถือว่าเสีย
        xSemaphoreGive(envMutex);

        vTaskDelay(pdMS_TO_TICKS(800));                 // รวมกับ 200 ms ที่วัดเสียง = ประมาณ 1 วิ
    }
}

// =====================================================================
// จำลอง node (Scalability rubric: node จริง 1 + จำลอง 2) — ปิดไว้ (SIMULATED_NODES 0)
// =====================================================================
void TaskSimNodes(void *) {
    uint16_t seqs[SIMULATED_NODES + 1] = {};
    for (;;) {
        for (int i = 0; i < SIMULATED_NODES; i++) {
            RxItem item = {};
            item.simulated = true;
            item.pkt.type = PKT_NODE_DATA;
            item.pkt.version = SLEEP_PROTO_VERSION;
            item.pkt.node_id = 101 + i;
            item.pkt.sensor_flags = SENSOR_MAX30102_OK | SENSOR_MPU6050_OK;
            item.pkt.seq = ++seqs[i];
            item.pkt.hr_bpm = 58 + random(0, 12);
            item.pkt.finger = 1;
            item.pkt.move_avg = random(0, 30) / 100.0f;
            item.pkt.move_max = item.pkt.move_avg * 2;
            item.pkt.uptime_ms = millis();
            xQueueSend(rxQueue, &item, 0);
        }
        vTaskDelay(pdMS_TO_TICKS(1000));
    }
}

// =====================================================================
// เวลา: DS1302 (เก็บ UTC) <-> นาฬิการะบบ <-> NTP
// =====================================================================
bool timeValid() { return time(nullptr) > 1700000000; }

void loadTimeFromRtc() {
    rtc.Begin();
    if (rtc.GetIsWriteProtected()) rtc.SetIsWriteProtected(false);
    if (!rtc.GetIsRunning()) rtc.SetIsRunning(true);
    RtcDateTime now = rtc.GetDateTime();
    if (rtc.IsDateTimeValid() && now.Unix32Time() > 1700000000) {
        timeval tv = {(time_t)now.Unix32Time(), 0};
        settimeofday(&tv, nullptr);
        Serial.printf("[RTC] time loaded from DS1302: %lu\n", (unsigned long)now.Unix32Time());
    } else {
        Serial.println("[RTC] DS1302 time invalid -> wait for NTP");
    }
}

void saveTimeToRtc() {
    RtcDateTime dt;
    dt.InitWithUnix32Time((uint32_t)time(nullptr));
    rtc.SetDateTime(dt);
    Serial.println("[RTC] DS1302 updated from NTP");
}

// =====================================================================
// Cloud helpers
// =====================================================================
bool cloudEnabled() { return strlen(CLOUD_BASE_URL) > 0; }
// ยังไม่ได้ใส่ชื่อ WiFi จริง -> ไม่ต่อ WiFi เลย (กันวิทยุสแกนไปมาจน ESP-NOW พลาด) ใช้ทดสอบ node<->gateway ได้
bool wifiConfigured() { return strcmp(WIFI_SSID, "YOUR_WIFI_OR_HOTSPOT") != 0; }

void pushRecord(const Record &r) {
    uint16_t idx = (recHead + recCount) % RECORD_BUFFER_SIZE;
    if (recCount == RECORD_BUFFER_SIZE) {               // เต็ม -> ทับข้อมูลเก่าสุด
        recHead = (recHead + 1) % RECORD_BUFFER_SIZE;
        recDropped++;
    } else {
        recCount++;
    }
    recBuf[idx] = r;
}

void snapshotRecords() {
    EnvState e;
    xSemaphoreTake(envMutex, portMAX_DELAY);
    e = env;
    xSemaphoreGive(envMutex);

    uint32_t ts = timeValid() ? (uint32_t)time(nullptr) : 0;
    bool any = false;
    xSemaphoreTake(nodesMutex, portMAX_DELAY);
    for (auto &n : nodes) {
        if (!n.used) continue;
        any = true;
        bool online = millis() - n.lastSeenMs < NODE_OFFLINE_MS;
        Record r = {};
        r.ts = ts;
        r.node_id = n.last.node_id;
        r.flags = n.last.sensor_flags | (online ? 0x40 : 0) | (n.simulated ? 0x80 : 0);
        r.finger = online ? n.last.finger : 0;
        r.fan_level = fanLevel;
        r.seq = n.last.seq;
        r.hr = online ? n.last.hr_bpm : 0;
        r.move_avg = n.last.move_avg;
        r.move_max = n.last.move_max;
        r.temp = e.dhtOk ? e.temp : NAN;
        r.hum = e.dhtOk ? e.hum : NAN;
        r.light = e.light;
        r.noise_avg = e.noiseAvg;
        r.noise_max = e.noiseMax;
        pushRecord(r);
    }
    xSemaphoreGive(nodesMutex);
    if (!any) {                                         // ยังไม่มี node เลย -> บันทึกค่าห้องอย่างเดียว
        Record r = {};
        r.ts = ts;
        r.fan_level = fanLevel;
        r.temp = e.dhtOk ? e.temp : NAN;
        r.hum = e.dhtOk ? e.hum : NAN;
        r.light = e.light;
        r.noise_avg = e.noiseAvg;
        r.noise_max = e.noiseMax;
        pushRecord(r);
    }
}

void recordToJson(const Record &r, JsonObject o) {
    o["ts"] = r.ts;
    o["node_id"] = r.node_id;
    o["online"] = (bool)(r.flags & 0x40);
    o["simulated"] = (bool)(r.flags & 0x80);
    o["max_ok"] = (bool)(r.flags & SENSOR_MAX30102_OK);
    o["mpu_ok"] = (bool)(r.flags & SENSOR_MPU6050_OK);
    o["seq"] = r.seq;
    o["hr"] = r.hr;
    o["finger"] = (bool)r.finger;
    o["move_avg"] = serialized(String(r.move_avg, 3));
    o["move_max"] = serialized(String(r.move_max, 3));
    if (isnan(r.temp)) o["temp"] = nullptr; else o["temp"] = serialized(String(r.temp, 1));
    if (isnan(r.hum)) o["hum"] = nullptr; else o["hum"] = serialized(String(r.hum, 0));
    o["light"] = r.light;
    o["noise_avg"] = r.noise_avg;
    o["noise_max"] = r.noise_max;
    o["fan_level"] = r.fan_level;
}

void addStatus(JsonObject s) {
    s["fw"] = FW_VERSION;
    s["ip"] = WiFi.localIP().toString();   // ให้ tools/ota.cmd รู้ว่าต้องอัป OTA ไปที่ไหน (IP เปลี่ยนตาม WiFi/hotspot)
    s["uptime_s"] = millis() / 1000;
    s["buffered"] = recCount;
    s["dropped"] = recDropped;
    s["fan_stopped"] = (bool)fanStopped;
    s["mode"] = manualMode ? "manual" : "auto";
    JsonArray arr = s["nodes"].to<JsonArray>();
    xSemaphoreTake(nodesMutex, portMAX_DELAY);
    for (auto &n : nodes) {
        if (!n.used) continue;
        JsonObject o = arr.add<JsonObject>();
        o["node_id"] = n.last.node_id;
        o["received"] = n.received;
        o["missed"] = n.missed;
        o["duplicates"] = n.duplicates;
        o["i2c_resets"] = n.last.i2c_resets;
        o["last_seen_ms_ago"] = millis() - n.lastSeenMs;
    }
    xSemaphoreGive(nodesMutex);
}

// HTTPS + DEVICE_TOKEN (E5): ตรวจ certificate ด้วย CLOUD_CA_PEM, ไม่ใช้ setInsecure
int httpsRequest(const char *method, const String &path, const String &body, String *response) {
    if (strlen(CLOUD_CA_PEM) == 0) {
        Serial.println("[CLOUD] CLOUD_CA_PEM ว่าง -> ไม่ส่ง (ห้ามข้ามการตรวจ certificate)");
        return -1;
    }
    WiFiClientSecure client;
    client.setCACert(CLOUD_CA_PEM);
    HTTPClient http;
    http.setTimeout(8000);
    if (!http.begin(client, String(CLOUD_BASE_URL) + path)) return -1;
    http.addHeader("Authorization", String("Bearer ") + DEVICE_TOKEN);
    http.addHeader("Content-Type", "application/json");
    int code = strcmp(method, "GET") == 0 ? http.GET() : http.POST(body);
    if (response && code > 0) *response = http.getString();
    http.end();
    return code;
}

// ส่ง record ที่ค้างในบัฟเฟอร์ทีละชุด จนกว่าจะหมดหรือส่งไม่ผ่าน
void uploadBuffered() {
    while (recCount > 0) {
        uint16_t n = min<uint16_t>(recCount, UPLOAD_BATCH);
        JsonDocument doc;
        doc["device"] = "gateway-1";
        addStatus(doc["status"].to<JsonObject>());
        JsonArray arr = doc["records"].to<JsonArray>();
        for (uint16_t i = 0; i < n; i++)
            recordToJson(recBuf[(recHead + i) % RECORD_BUFFER_SIZE], arr.add<JsonObject>());
        String body;
        serializeJson(doc, body);
        int code = httpsRequest("POST", "/api/ingest", body, nullptr);
        if (code >= 200 && code < 300) {
            recHead = (recHead + n) % RECORD_BUFFER_SIZE;  // ลบออกจากบัฟเฟอร์เมื่อ server ยืนยันแล้วเท่านั้น
            recCount -= n;
            uploadOk++;
            cloudOnline = true;
        } else {
            uploadFail++;
            cloudOnline = false;
            uploadRetryAt = millis() + 15000;
            Serial.printf("[CLOUD] upload failed (%d), keep %u records\n", code, recCount);
            return;
        }
    }
}

void pollSettings() {
    String resp;
    int code = httpsRequest("GET", "/api/settings", "", &resp);
    if (code != 200) return;
    JsonDocument doc;
    if (deserializeJson(doc, resp)) return;
    manualMode = doc["mode"] == "manual";
    manualFanLevel = constrain((int)(doc["fan_level"] | 0), 0, 100);
    aiFanLevel = constrain((int)(doc["ai_fan_level"] | DEFAULT_AI_FAN_LEVEL), 0, 100);
    sleepSession = doc["sleeping"] | false;
    // stop_cmd / resume_cmd ใช้เลขลำดับร่วมกัน: ช่องที่เลขมากกว่า = คำสั่งล่าสุดจากเว็บ
    uint32_t stopCmd = doc["stop_cmd"] | 0;
    uint32_t resumeCmd = doc["resume_cmd"] | 0;
    uint32_t latest = max(stopCmd, resumeCmd);
    static bool synced = false;
    if (!synced) {                                     // อ่านครั้งแรกหลังบูต: จำเลขไว้เฉย ๆ ไม่ทำตามคำสั่งเก่า
        synced = true;
        lastStopCmd = latest;
        return;
    }
    if (latest > lastStopCmd) {
        lastStopCmd = latest;
        if (stopCmd > resumeCmd) {
            fanStopped = true;
            applyFan(0);
            Serial.println("[CLOUD] web STOP fan");
        } else {
            fanStopped = false;
            Serial.println("[CLOUD] web RESUME fan");
        }
    }
}

// =====================================================================
// OTA (E6): อัปโหลดเฟิร์มแวร์ใหม่ผ่าน WiFi (pio run -e ota -t upload)
//   - มีรหัสผ่าน (OTA_PASSWORD ใน secrets.h) กันคนอื่นอัปโหลดแทน
//   - ระหว่างอัปเดต หยุดพัดลมไว้ก่อน (ความปลอดภัย)
//   - partition 2 ช่อง (app0/app1): เขียนลงช่องที่ไม่ได้ใช้ ตรวจผ่านแล้วค่อยสลับ
//     -> อัปเดตพังกลางทาง บอร์ดยังบูตเวอร์ชันเดิมได้
// =====================================================================
bool otaStarted = false;

void setupOta() {
    ArduinoOTA.setHostname(OTA_HOSTNAME);
    ArduinoOTA.setPassword(OTA_PASSWORD);
    ArduinoOTA.onStart([]() {
        fanStopped = true;
        applyFan(0);
        Serial.println("[OTA] start -> fan STOP");
    });
    ArduinoOTA.onProgress([](unsigned int done, unsigned int total) {
        static int lastPct = -10;
        int pct = done * 100 / total;
        if (pct >= lastPct + 10) { lastPct = pct; Serial.printf("[OTA] %d%%\n", pct); }
    });
    ArduinoOTA.onEnd([]() { Serial.println("[OTA] done -> reboot"); });
    ArduinoOTA.onError([](ota_error_t e) { Serial.printf("[OTA] error %u\n", e); });
    ArduinoOTA.begin();
    otaStarted = true;
    Serial.printf("[OTA] ready: %s.local  (fw %s)\n", OTA_HOSTNAME, FW_VERSION);
}

// =====================================================================
// Task 1: Cloud / WiFi / NTP — priority ต่ำสุด เพราะ HTTPS ใช้เวลาหลายร้อย ms
// =====================================================================
void TaskCloud(void *) {
    uint32_t lastWifiTry = 0, lastRecord = 0, lastSettings = 0, lastRtcSave = 0;
    bool ntpStarted = false;
    GatewayEvent pendingWake = {}, pendingSleep = {};
    bool wakePending = false, sleepPending = false;
    uint32_t eventRetryAt = 0;      // ส่งเหตุการณ์ไม่สำเร็จ -> รอ 30 วิ ค่อยลองใหม่ (ไม่ยิง server รัว ๆ)
    uint8_t eventTries = 0;

    for (;;) {
        bool wifiUp = WiFi.status() == WL_CONNECTED;

        // ---- WiFi: ต่อใหม่เองเมื่อหลุด (Robustness) ----
        if (wifiConfigured() && !wifiUp && millis() - lastWifiTry > WIFI_RETRY_MS) {
            lastWifiTry = millis();
            Serial.println("[WIFI] connecting...");
            WiFi.disconnect();
            WiFi.begin(WIFI_SSID, WIFI_PASS);
        }
        if (wifiUp && !ntpStarted) {
            configTime(0, 0, NTP_SERVER1, NTP_SERVER2);   // เก็บเป็น UTC
            ntpStarted = true;
            Serial.printf("[WIFI] connected %s ch=%d\n", WiFi.localIP().toString().c_str(), WiFi.channel());
        }
        if (!wifiUp) ntpStarted = false;
        if (wifiUp && !otaStarted) setupOta();
        if (otaStarted) ArduinoOTA.handle();
        if (wifiUp && timeValid() && millis() - lastRtcSave > 3600000UL) {
            lastRtcSave = millis();
            saveTimeToRtc();
        }

        // ---- บันทึก record: มีเน็ตทุก 5 วิ / เน็ตหลุดทุก 30 วิ ----
        uint32_t interval = (wifiUp && (cloudOnline || !cloudEnabled()))
                                ? RECORD_INTERVAL_ONLINE_MS : RECORD_INTERVAL_OFFLINE_MS;
        if (millis() - lastRecord >= interval) {
            lastRecord = millis();
            snapshotRecords();
            if (!cloudEnabled()) {                        // ยังไม่ตั้ง cloud -> พิมพ์ JSON ลง Serial แล้วทิ้ง
                JsonDocument doc;
                addStatus(doc["status"].to<JsonObject>());
                JsonArray arr = doc["records"].to<JsonArray>();
                for (uint16_t i = 0; i < recCount; i++)
                    recordToJson(recBuf[(recHead + i) % RECORD_BUFFER_SIZE], arr.add<JsonObject>());
                Serial.print("[JSON] ");
                serializeJson(doc, Serial);
                Serial.println();
                recCount = 0;
            }
        }

        // ---- เหตุการณ์จากปุ่ม (ตื่นแล้ว / เริ่มนอน) — เก็บไว้จนส่งสำเร็จ ----
        GatewayEvent ev;
        while (xQueueReceive(eventQueue, &ev, 0) == pdTRUE) {
            if (ev.type == EV_WAKE) { pendingWake = ev; wakePending = true; }
            else if (ev.type == EV_SLEEP_START) { pendingSleep = ev; sleepPending = true; }
            eventRetryAt = millis();
            eventTries = 0;
        }

        if (wifiUp && cloudEnabled()) {
            if ((int32_t)(millis() - uploadRetryAt) >= 0) uploadBuffered();
            // ส่งเหตุการณ์จากปุ่ม (เก็บไว้จนส่งสำเร็จ, เว้น 30 วิ ต่อครั้ง, ยอมแพ้หลัง 20 ครั้ง ≈ 10 นาที)
            if ((sleepPending || wakePending) && (int32_t)(millis() - eventRetryAt) >= 0) {
                bool isSleep = sleepPending && (!wakePending || pendingSleep.ts <= pendingWake.ts);   // ส่งตามลำดับที่กดจริง
                const GatewayEvent &e = isSleep ? pendingSleep : pendingWake;
                String body = String("{\"ts\":") + e.ts + "}";
                int code = httpsRequest("POST", isSleep ? "/api/sleep-start" : "/api/wake", body, nullptr);
                Serial.printf("[CLOUD] %s -> %d\n", isSleep ? "sleep-start" : "wake", code);
                if ((code >= 200 && code < 300) || ++eventTries >= 20) {
                    if (isSleep) sleepPending = false; else wakePending = false;
                    eventTries = 0;
                    eventRetryAt = millis();
                } else {
                    eventRetryAt = millis() + 30000;
                }
            }
            // ระหว่างยังส่งเหตุการณ์ไม่สำเร็จ ไม่อ่าน settings (ค่า sleeping จาก server ยังเก่า จะทับค่าจากปุ่ม)
            if (!sleepPending && !wakePending && millis() - lastSettings > SETTINGS_POLL_MS) {
                lastSettings = millis();
                pollSettings();
            }
        }
        vTaskDelay(pdMS_TO_TICKS(250));
    }
}

// =====================================================================
void setup() {
    Serial.begin(115200);
    delay(300);
    Serial.printf("\n=== Smart Sleep gateway  fw %s ===\n", FW_VERSION);

    // พัดลมต้องเริ่มที่ 0 เสมอ (M7)
    ledcAttach(PIN_FAN, FAN_PWM_FREQ, FAN_PWM_BITS);
    ledcWrite(PIN_FAN, 0);

    envMutex = xSemaphoreCreateMutex();
    nodesMutex = xSemaphoreCreateMutex();
    fanMutex = xSemaphoreCreateMutex();
    buttonSem = xSemaphoreCreateBinary();
    rxQueue = xQueueCreate(16, sizeof(RxItem));
    eventQueue = xQueueCreate(4, sizeof(GatewayEvent));

    pinMode(PIN_BUTTON, INPUT_PULLUP);
    attachInterrupt(digitalPinToInterrupt(PIN_BUTTON), onButtonIsr, FALLING);
    analogReadResolution(12);

    loadTimeFromRtc();

    // WiFi + ESP-NOW ใช้วิทยุตัวเดียวกัน: ESP-NOW ทำงานบน channel ของ WiFi ที่ต่ออยู่
    WiFi.mode(WIFI_STA);
    WiFi.setSleep(false);              // ปิด modem sleep ไม่งั้นพลาดข้อความ ESP-NOW
    uint8_t myMac[6];
    esp_wifi_get_mac(WIFI_IF_STA, myMac);
    Serial.printf("[GW] MAC %02X:%02X:%02X:%02X:%02X:%02X  (ใส่ใน firmware-nodes/include/config.h)\n",
                  myMac[0], myMac[1], myMac[2], myMac[3], myMac[4], myMac[5]);
    if (esp_now_init() != ESP_OK) {
        Serial.println("[ESPNOW] init failed -> restart");
        delay(1000);
        ESP.restart();
    }
    esp_now_register_recv_cb(onEspNowRecv);
    if (wifiConfigured()) WiFi.begin(WIFI_SSID, WIFI_PASS);
    else Serial.println("[WIFI] ยังไม่ได้ตั้งค่าใน secrets.h -> ทำงานแบบไม่มีเน็ต (ESP-NOW channel 1)");

    xTaskCreate(TaskButton,  "button",  3072, nullptr, 5, nullptr);
    xTaskCreate(TaskNodeRx,  "nodeRx",  4096, nullptr, 4, nullptr);
    xTaskCreate(TaskControl, "control", 3072, nullptr, 3, nullptr);
    xTaskCreate(TaskEnv,     "env",     4096, nullptr, 2, nullptr);
    xTaskCreate(TaskCloud,   "cloud",   12288, nullptr, 1, nullptr);
    if (SIMULATED_NODES > 0) xTaskCreate(TaskSimNodes, "sim", 3072, nullptr, 1, nullptr);
}

void loop() {
    vTaskDelete(nullptr);   // งานทั้งหมดอยู่ใน task แล้ว
}
