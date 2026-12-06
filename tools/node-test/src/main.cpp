// ทดสอบฮาร์ดแวร์ Sensor node ทีละตัว
// ต่อสาย: 3V3, GND, SDA = GPIO21, SCL = GPIO22 (ทั้งสองเซนเซอร์ใช้สายชุดเดียวกัน)
//
// พิมพ์ใน Serial Monitor แล้วกด Enter เพื่อเลือกโหมด:
//   x = ทดสอบ MAX30102 อย่างเดียว (ค่าเริ่มต้น)
//   m = ทดสอบ MPU6050 อย่างเดียว
//   s = สแกน I2C ครั้งเดียว
//   a = ทดสอบทั้งสองตัวพร้อมกัน
//   r = เปิด/ปิดไฟแดงของ MAX30102 (ไว้ดูด้วยตาว่าเซนเซอร์ทำงาน)
#include <Arduino.h>
#include <Wire.h>
#include <Adafruit_MPU6050.h>
#include <MAX30105.h>
#include <heartRate.h>

#define ADDR_MPU 0x68
#define ADDR_MAX 0x57

Adafruit_MPU6050 mpu;
MAX30105 pulse;

enum Mode { MODE_MAX, MODE_MPU, MODE_ALL };
Mode mode = MODE_MAX;

bool mpuOk = false;
bool maxOk = false;
int maxDrops = 0; // นับครั้งที่ MAX30102 หลุดจากบัส
int mpuDrops = 0; // นับครั้งที่ MPU6050 หลุดจากบัส
bool redOn = false; // ไฟแดงปิดไว้เป็นค่าเริ่มต้น (รบกวนการนอน)

// ค่าเฉลี่ย BPM 4 ครั้งล่าสุด
const byte RATE_SIZE = 4;
byte rates[RATE_SIZE];
byte rateSpot = 0;
byte rateCount = 0;
long lastBeat = 0;
int beatAvg = 0;

bool present(byte addr) {
    Wire.beginTransmission(addr);
    return Wire.endTransmission() == 0;
}

// กู้บัส I2C ที่ค้าง (Error 259 ESP_ERR_INVALID_STATE):
// หลังหน้าสัมผัสกระตุก เซนเซอร์อาจดึง SDA ค้างไว้ และไดรเวอร์ I2C ของ ESP32 จะติดสถานะเสีย
// วิธีแก้มาตรฐาน: ปิด Wire -> ส่ง clock 9 ครั้งให้เซนเซอร์ปล่อย SDA -> ส่ง STOP -> เปิด Wire ใหม่
int busResets = 0;
void recoverBus() {
    busResets++;
    Wire.end();
    pinMode(21, INPUT_PULLUP);           // SDA
    pinMode(22, OUTPUT_OPEN_DRAIN);      // SCL
    for (int i = 0; i < 9; i++) {
        digitalWrite(22, LOW);  delayMicroseconds(5);
        digitalWrite(22, HIGH); delayMicroseconds(5);
    }
    pinMode(21, OUTPUT_OPEN_DRAIN);      // STOP: SDA LOW -> HIGH ขณะ SCL HIGH
    digitalWrite(21, LOW);  delayMicroseconds(5);
    digitalWrite(21, HIGH); delayMicroseconds(5);
    Wire.begin(21, 22);
    Wire.setClock(100000);
    Serial.printf("      [BUS] กู้บัส I2C ใหม่ (ครั้งที่ %d)\n", busResets);
}

void scanI2C() {
    Serial.println("\n=== I2C scan ===");
    int found = 0;
    for (byte addr = 1; addr < 127; addr++) {
        if (present(addr)) {
            const char *name = addr == ADDR_MPU ? " (MPU6050)" : addr == ADDR_MAX ? " (MAX30102)" : "";
            Serial.printf("  found 0x%02X%s\n", addr, name);
            found++;
        }
    }
    if (found == 0) Serial.println("  ไม่เจออะไรเลย -> เช็กสาย SDA/SCL/3V3/GND ที่ฝั่ง ESP32");
    Serial.println();
}

bool startMax() {
    maxOk = pulse.begin(Wire, I2C_SPEED_STANDARD);
    if (maxOk) {
        pulse.setup();
        pulse.setPulseAmplitudeRed(redOn ? 0x0A : 0); // วัด BPM ใช้แค่ IR (มองไม่เห็น)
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

void printHelp() {
    Serial.println("พิมพ์แล้วกด Enter:  x = MAX30102   m = MPU6050   s = สแกน I2C   a = ทั้งคู่   r = ไฟแดง MAX");
}

void setMode(Mode m) {
    mode = m;
    const char *names[] = {"MAX30102 อย่างเดียว", "MPU6050 อย่างเดียว", "ทั้งสองตัว"};
    Serial.printf("\n>>> โหมด: %s\n", names[m]);
    if (m == MODE_MAX || m == MODE_ALL) {
        Serial.printf("MAX30102 (0x57): %s\n", startMax() ? "OK" : "FAIL -> เช็กสาย VIN/GND/SDA/SCL ของ MAX");
        Serial.println("วางนิ้วเบา ๆ บนเซนเซอร์ แล้วนิ่ง 10 วิ");
    }
    if (m == MODE_MPU || m == MODE_ALL) {
        Serial.printf("MPU6050  (0x68): %s\n", startMpu() ? "OK" : "FAIL -> เช็กสาย VCC/GND/SDA/SCL ของ MPU");
        Serial.println("วางนิ่ง ๆ แล้วลองขยับบอร์ด");
    }
    Serial.println();
}

void readCommand() {
    while (Serial.available()) {
        char c = tolower(Serial.read());
        if (c == 'x') setMode(MODE_MAX);
        else if (c == 'm') setMode(MODE_MPU);
        else if (c == 'a') setMode(MODE_ALL);
        else if (c == 's') scanI2C();
        else if (c == 'r') {
            redOn = !redOn;
            if (maxOk) pulse.setPulseAmplitudeRed(redOn ? 0x0A : 0);
            Serial.printf("ไฟแดง MAX30102: %s\n", redOn ? "เปิด" : "ปิด");
        }
        else if (c == 'h' || c == '?') printHelp();
    }
}

// ---------- MAX30102 ----------
void sampleMax() {
    if (!maxOk) return;
    long ir = pulse.getIR();
    if (checkForBeat(ir)) {
        long delta = millis() - lastBeat;
        lastBeat = millis();
        float bpm = 60 / (delta / 1000.0);
        if (bpm > 20 && bpm < 255) {
            rates[rateSpot++] = (byte)bpm;
            rateSpot %= RATE_SIZE;
            if (rateCount < RATE_SIZE) rateCount++;
            beatAvg = 0;
            for (byte i = 0; i < rateCount; i++) beatAvg += rates[i];
            beatAvg /= rateCount;
        }
    }
}

void printMax() {
    if (!present(ADDR_MAX)) {
        recoverBus();
        maxDrops++;
        Serial.printf("[MAX] ไม่ตอบที่ 0x57 = สายหลุด (หลุดมาแล้ว %d ครั้ง) -> ลองเชื่อมใหม่ %s\n",
                      maxDrops, startMax() ? "OK" : "FAIL");
        resetBpm();
        return;
    }
    if (!maxOk) {
        Serial.printf("[MAX] เจอบนบัสแล้ว -> เริ่มเซนเซอร์ %s\n", startMax() ? "OK" : "FAIL");
        return;
    }
    long ir = pulse.getIR();
    bool finger = ir > 50000;
    long sinceBeat = millis() - lastBeat;
    if (!finger || sinceBeat > 3000) resetBpm();
    Serial.printf("[MAX] IR=%6ld  finger=%-3s  BPM=%3d  lastBeat=%4.1fs  drops=%d\n",
                  ir, finger ? "YES" : "no", beatAvg, sinceBeat / 1000.0, maxDrops);
    if (ir == 0) Serial.println("      IR = 0 ตลอด = อ่านค่าไม่ได้ -> สาย SDA/SCL ของ MAX หลวม");
}

// ---------- MPU6050 ----------
void printMpu() {
    if (!present(ADDR_MPU)) {
        recoverBus();
        mpuDrops++;
        Serial.printf("[MPU] ไม่ตอบที่ 0x68 = สายหลุด (หลุดมาแล้ว %d ครั้ง) -> ลองเชื่อมใหม่ %s\n",
                      mpuDrops, startMpu() ? "OK" : "FAIL");
        return;
    }
    if (!mpuOk) {
        Serial.printf("[MPU] เจอบนบัสแล้ว -> เริ่มเซนเซอร์ %s\n", startMpu() ? "OK" : "FAIL");
        return;
    }
    sensors_event_t a, g, t;
    mpu.getEvent(&a, &g, &t);
    float total = sqrt(a.acceleration.x * a.acceleration.x +
                       a.acceleration.y * a.acceleration.y +
                       a.acceleration.z * a.acceleration.z);
    if (total < 0.01) {
        recoverBus();
        mpuDrops++;
        Serial.printf("[MPU] ค่าเป็น 0 ทุกแกน = เซนเซอร์รีเซ็ต/ไฟกระตุก -> ลองเชื่อมใหม่ %s\n",
                      startMpu() ? "OK" : "FAIL");
        return;
    }
    Serial.printf("[MPU] ax=%6.2f ay=%6.2f az=%6.2f  Move=%5.2f  drops=%d\n",
                  a.acceleration.x, a.acceleration.y, a.acceleration.z, fabs(total - 9.8), mpuDrops);
}

void setup() {
    Serial.begin(115200);
    delay(1000);
    Wire.begin(21, 22);
    Wire.setClock(100000); // 100 kHz ทนสายจัมเปอร์ยาว/หลวมได้ดีกว่า 400 kHz
    Serial.println("\n=== Sensor node hardware test ===");
    scanI2C();
    printHelp();
    setMode(MODE_MAX);
}

void loop() {
    readCommand();

    // MAX30102 ต้องอ่านถี่ ๆ ห้ามใส่ delay ใน loop
    if (mode == MODE_MAX || mode == MODE_ALL) sampleMax();

    static unsigned long lastPrint = 0;
    if (millis() - lastPrint < 500) return;
    lastPrint = millis();

    if (mode == MODE_MAX || mode == MODE_ALL) printMax();
    if (mode == MODE_MPU || mode == MODE_ALL) printMpu();
}
