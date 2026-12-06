// ทดสอบฮาร์ดแวร์ Gateway (ESP32 WROOM)
// ขาตาม project-notes.md:
//   KY-018 แสง  S    -> GPIO34      KY-037 เสียง AO -> GPIO35
//   KY-015 DATA      -> GPIO32      ปุ่มหยุด        -> GPIO33 + GND
//   MOSFET PWM       -> GPIO25      DS1302 CLK/DAT/RST -> GPIO27/14/13
//   KY-009 R (ถ้ามี) -> GPIO26
// พัดลมจะหมุนสลับ 0 -> 40 -> 70 -> 100% ทุก 3 วินาที กดปุ่มเพื่อหยุด/เริ่มใหม่
#include <Arduino.h>
#include <DHT.h>
#include <ThreeWire.h>
#include <RtcDS1302.h>

#define LDR_PIN    34
#define SOUND_PIN  35
#define DHT_PIN    32
#define BUTTON_PIN 33
#define FAN_PIN    25
#define LED_PIN    26
#define RTC_CLK    27
#define RTC_DAT    14
#define RTC_RST    13

DHT dht(DHT_PIN, DHT11);
ThreeWire rtcWire(RTC_DAT, RTC_CLK, RTC_RST); // IO, SCLK, CE
RtcDS1302<ThreeWire> rtc(rtcWire);

volatile int buttonPresses = 0;
volatile bool fanStopped = false;
volatile unsigned long lastPressMs = 0;

void IRAM_ATTR onButton() {
    unsigned long now = millis();
    if (now - lastPressMs < 250) return; // กันปุ่มเด้ง
    lastPressMs = now;
    buttonPresses = buttonPresses + 1;
    fanStopped = !fanStopped;
}

void setFan(int percent) {
    ledcWrite(FAN_PIN, map(percent, 0, 100, 0, 255));
}

// วัดความดัง = ค่าสูงสุด - ต่ำสุด ในช่วง 50 ms
int readSoundLevel() {
    int lo = 4095, hi = 0;
    unsigned long start = millis();
    while (millis() - start < 50) {
        int v = analogRead(SOUND_PIN);
        if (v < lo) lo = v;
        if (v > hi) hi = v;
    }
    return hi - lo;
}

void setupRtc() {
    rtc.Begin();
    RtcDateTime compiled(__DATE__, __TIME__);
    if (rtc.GetIsWriteProtected()) rtc.SetIsWriteProtected(false);
    if (!rtc.GetIsRunning()) rtc.SetIsRunning(true);
    if (!rtc.IsDateTimeValid() || rtc.GetDateTime() < compiled) {
        Serial.println("[RTC] เวลาไม่ถูกต้อง -> ตั้งเป็นเวลาที่ compile");
        rtc.SetDateTime(compiled);
    }
}

void setup() {
    Serial.begin(115200);
    delay(1000);
    Serial.println("\n=== Gateway hardware test ===");

    // พัดลมต้องเริ่มที่ 0 เสมอ
    ledcAttach(FAN_PIN, 1000, 8);     // 1 kHz เพราะโมดูลมี optocoupler
    setFan(0);

    ledcAttach(LED_PIN, 5000, 8);

    pinMode(BUTTON_PIN, INPUT_PULLUP);
    attachInterrupt(digitalPinToInterrupt(BUTTON_PIN), onButton, FALLING);

    analogReadResolution(12);
    dht.begin();
    setupRtc();
}

// ตั้งเวลา RTC จาก Serial: พิมพ์  T2026-12-06 19:30:00  แล้วกด Enter
void readTimeCommand() {
    if (!Serial.available()) return;
    String line = Serial.readStringUntil('\n');
    line.trim();
    int y, mo, d, h, mi, s;
    if (line.length() > 1 && (line[0] == 'T' || line[0] == 't') &&
        sscanf(line.c_str() + 1, "%d-%d-%d %d:%d:%d", &y, &mo, &d, &h, &mi, &s) == 6) {
        rtc.SetDateTime(RtcDateTime(y, mo, d, h, mi, s));
        Serial.printf("[RTC] ตั้งเวลาเป็น %04d-%02d-%02d %02d:%02d:%02d แล้ว\n", y, mo, d, h, mi, s);
    }
}

void loop() {
    readTimeCommand();
    static int fanStep = 0;
    static unsigned long lastFanChange = 0;
    const int fanLevels[] = {0, 40, 70, 100};

    if (fanStopped) {
        setFan(0);
    } else if (millis() - lastFanChange > 3000) {
        lastFanChange = millis();
        fanStep = (fanStep + 1) % 4;
        setFan(fanLevels[fanStep]);
    }
    ledcWrite(LED_PIN, fanStopped ? 0 : map(fanLevels[fanStep], 0, 100, 0, 255));

    static unsigned long lastPrint = 0;
    if (millis() - lastPrint < 2000) return; // DHT11 อ่านได้ไม่เกินทุก ~2 วินาที
    lastPrint = millis();

    float t = dht.readTemperature();
    float h = dht.readHumidity();
    int light = analogRead(LDR_PIN);
    int sound = readSoundLevel();
    RtcDateTime now = rtc.GetDateTime();

    Serial.println("----------------------------------------");
    if (isnan(t) || isnan(h)) Serial.println("[DHT11] FAIL -> เช็กสาย DATA/VCC/GND");
    else Serial.printf("[DHT11] temp=%.1f C  hum=%.0f %%\n", t, h);
    Serial.printf("[LDR]   raw=%d  (เอามือบังแล้วค่าต้องเปลี่ยน)\n", light);
    Serial.printf("[SOUND] level=%d  (ปรบมือแล้วค่าต้องพุ่ง, ถ้า 0 ตลอดให้หมุนสกรูบนโมดูล)\n", sound);
    Serial.printf("[BTN]   presses=%d  state=%s\n", buttonPresses,
                  digitalRead(BUTTON_PIN) == LOW ? "PRESSED" : "released");
    if (now.IsValid())
        Serial.printf("[RTC]   %04u-%02u-%02u %02u:%02u:%02u\n", now.Year(), now.Month(), now.Day(),
                      now.Hour(), now.Minute(), now.Second());
    else
        Serial.println("[RTC]   FAIL -> เช็กสาย CLK/DAT/RST และถ่าน");
    Serial.printf("[FAN]   %s  level=%d%%\n", fanStopped ? "STOPPED (กดปุ่มเพื่อเริ่ม)" : "running",
                  fanStopped ? 0 : fanLevels[fanStep]);
}
