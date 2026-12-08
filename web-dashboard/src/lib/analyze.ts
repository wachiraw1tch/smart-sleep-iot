// =====================================================================
// AI หลังตื่น (M4): สรุปสถิติทั้งคืน -> Gemini -> คะแนน/สรุป/ระดับพัดลมคืนถัดไป
//   -> บันทึก sleep_reports + ตั้ง settings.ai_fan_level (gateway ใช้คืนถัดไป = closed loop)
//   -> ส่งสรุปเข้า Discord (M6)
// =====================================================================
import "server-only";
import { db, notify, nightDateFor } from "./server";

type Row = {
  received_at: string;
  device_ts: string | null;
  node_id: number;
  simulated: boolean | null;
  max_ok: boolean | null;
  mpu_ok: boolean | null;
  hr: number | null;
  finger: boolean | null;
  move_avg: number | null;
  move_max: number | null;
  temp: number | null;
  hum: number | null;
  light: number | null;
  noise_avg: number | null;
  noise_max: number | null;
  fan_level: number | null;
};

const MOVE_EVENT = 0.5;   // m/s^2: ขยับตัวชัดเจน
const NOISE_EVENT = 600;  // peak-to-peak: เสียงดังกระทันหัน

const avg = (a: number[]) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);
const round = (x: number | null, d = 1) => (x == null ? null : Math.round(x * 10 ** d) / 10 ** d);

// สรุปสถิติจากข้อมูลดิบ 24 ชม. ล่าสุด (เฉพาะช่วงที่มีคนนอน = finger)
// sleepStartMs = เวลากดปุ่ม "เริ่มนอน" (ถ้ามี) -> ใช้ข้อมูลตั้งแต่ตอนนั้นทั้งหมด ไม่ต้องเดาช่วงนอน
// wakeMs = เวลากดปุ่ม "ตื่นแล้ว" ล่าสุด (ถ้ามี) -> ตัดข้อมูลหลังกดตื่นทิ้ง (ถอดเซนเซอร์แล้ววางทับผ้าห่ม IR ยังสะท้อน = นิ้วหลอก)
export function summarize(allRows: Row[], sleepStartMs?: number | null, wakeMs?: number | null) {
  const t = (r: Row) => new Date(r.device_ts ?? r.received_at).getTime();
  const rows = sleepStartMs ? allRows.filter((r) => t(r) >= sleepStartMs) : allRows;
  const real = rows.filter((r) => !r.simulated && r.node_id !== 0);
  const withFinger = real.filter((r) => r.finger).sort((a, b) => t(a) - t(b));
  if (withFinger.length < 10) return null;

  // หา "ช่วงนอนหลัก": รวมช่วงที่มีนิ้วซึ่งห่างกันไม่เกิน 20 นาทีเป็นก้อนเดียว แล้วเลือกก้อนที่ยาวที่สุด
  // -> ตัดการแตะเซนเซอร์ตอนทดสอบก่อนนอน/หลังตื่นทิ้ง ไม่ให้ AI นับเป็นเวลานอน
  const segments: Row[][] = [];
  for (const r of withFinger) {
    const last = segments[segments.length - 1];
    if (last && t(r) - t(last[last.length - 1]) <= 20 * 60_000) last.push(r);
    else segments.push([r]);
  }
  const span = (s: Row[]) => t(s[s.length - 1]) - t(s[0]);
  let asleep = sleepStartMs ? withFinger : segments.reduce((a, b) => (span(b) > span(a) ? b : a));
  // ใช้เวลากดตื่นเฉพาะเมื่อกดหลังเริ่มนอนของรอบนี้ (ถ้าเป็นการกดตื่นของรอบก่อน ไม่ต้องสนใจ)
  if (wakeMs && wakeMs > t(asleep[0])) asleep = asleep.filter((r) => t(r) <= wakeMs);
  if (asleep.length < 10) return null;
  const start = t(asleep[0]);
  const end = t(asleep[asleep.length - 1]);

  // ช่วงที่ "หลุดจากเซนเซอร์" เกิน 5 นาที = ตื่น/ลุกจากเตียง
  let awakenings = 0;
  for (let i = 1; i < asleep.length; i++) if (t(asleep[i]) - t(asleep[i - 1]) > 5 * 60_000) awakenings++;

  // ข้ามค่าจากเซนเซอร์ที่รายงานว่าเสีย/อ่านพลาด (hr = 0 = ไม่มีค่า, mpu_ok = false = การขยับเชื่อไม่ได้)
  const hrs = asleep.filter((r) => r.max_ok !== false).map((r) => r.hr ?? 0).filter((h) => h > 0);
  const goodMove = asleep.filter((r) => r.mpu_ok !== false && r.move_avg != null);
  const moves = goodMove.map((r) => r.move_avg as number);
  const env = rows.filter((r) => t(r) >= start && t(r) <= end);
  const temps = env.map((r) => r.temp).filter((x): x is number => x != null);
  const hums = env.map((r) => r.hum).filter((x): x is number => x != null);

  // ชั่วโมงละ: การขยับเฉลี่ย (ให้ AI เห็นช่วงกระสับกระส่าย)
  const hourly: Record<string, { move: number | null; hr: number | null; temp: number | null; noise: number | null }> = {};
  for (const r of env) {
    const h = new Date(t(r) + 7 * 3600_000).toISOString().slice(11, 13) + ":00";
    (hourly[h] ??= { move: 0, hr: 0, temp: 0, noise: 0 });
  }
  for (const h of Object.keys(hourly)) {
    const inH = env.filter((r) => new Date(t(r) + 7 * 3600_000).toISOString().slice(11, 13) + ":00" === h);
    hourly[h] = {
      move: round(avg(inH.map((r) => r.move_avg ?? 0)), 3),
      hr: round(avg(inH.map((r) => r.hr ?? 0).filter((x) => x > 0)), 0),
      temp: round(avg(inH.map((r) => r.temp).filter((x): x is number => x != null))),
      noise: round(avg(inH.map((r) => r.noise_avg ?? 0)), 0),
    };
  }

  return {
    bed_start_ms: start,
    sleep_start_source: sleepStartMs ? "button" : "auto",   // button = ผู้ใช้กด "เริ่มนอน", auto = ระบบเดาจากช่วงที่มีนิ้ว
    bed_time_th: new Date(start + 7 * 3600_000).toISOString().slice(11, 16),
    wake_time_th: new Date(end + 7 * 3600_000).toISOString().slice(11, 16),
    hours_in_bed: round((end - start) / 3600_000, 2),
    samples: asleep.length,
    awakenings,
    hr_avg: round(avg(hrs), 0),
    hr_min: hrs.length ? Math.min(...hrs) : null,
    hr_max: hrs.length ? Math.max(...hrs) : null,
    movement_avg: round(avg(moves), 3),
    movement_events: goodMove.filter((r) => (r.move_max ?? 0) > MOVE_EVENT).length,
    data_quality: {
      hr_valid_pct: round((100 * hrs.length) / asleep.length, 0),
      movement_valid_pct: round((100 * goodMove.length) / asleep.length, 0),
    },
    temp_avg: round(avg(temps)),
    temp_max: temps.length ? Math.max(...temps) : null,
    hum_avg: round(avg(hums), 0),
    // KY-018 ค่าดิบยิ่งสูงยิ่งมืด (ทดสอบจริง: เปิดไฟ ~1200-1500, ปิดไฟ ~3900) -> แปลงเป็น % ความสว่าง
    brightness_pct_avg: round(avg(env.map((r) => 100 * (1 - (r.light ?? 4095) / 4095))), 0),
    noise_events: env.filter((r) => (r.noise_max ?? 0) > NOISE_EVENT).length,
    fan_level_avg: round(avg(env.map((r) => r.fan_level ?? 0)), 0),
    hourly,
  };
}

async function askGemini(stats: object, currentFan: number) {
  const key = process.env.GEMINI_API_KEY;
  // ลองโมเดลหลักก่อน ถ้าคนใช้เยอะ (503/429) รอแล้วลองใหม่ แล้วค่อยเปลี่ยนไปใช้โมเดลสำรอง
  const models = [process.env.GEMINI_MODEL || "gemini-3.8-flash", process.env.GEMINI_FALLBACK_MODEL || "gemini-3.5-flash-lite"];
  if (!key) throw new Error("Missing GEMINI_API_KEY");

  const prompt = `คุณเป็นผู้ช่วยวิเคราะห์คุณภาพการนอนจากข้อมูลเซนเซอร์ IoT ในห้องนอน
ข้อมูลสรุปของคืนที่ผ่านมา (JSON):
${JSON.stringify(stats)}

ความหมาย: movement = แรงขยับตัว (m/s^2, ยิ่งมากยิ่งกระสับกระส่าย), awakenings = จำนวนครั้งที่หลุดจากเซนเซอร์เกิน 5 นาที,
brightness_pct_avg = ความสว่างในห้อง 0-100% (0 = มืดสนิท, ห้องเปิดไฟปกติ ~60%; ไม่ใช่หน่วยลักซ์),
noise_events = เสียงดังกระทันหัน, data_quality = % ของเวลานอนที่เซนเซอร์อ่านค่าได้จริง (ถ้าต่ำ ให้ระบุในสรุปว่าข้อมูลส่วนนั้นไม่ครบ), temp = อุณหภูมิห้อง (°C), fan_level = ความแรงพัดลม 0-100% ที่ใช้คืนนี้ (ตอนนี้ตั้งไว้ ${currentFan}%)

ให้ตอบเป็น JSON:
- score: คะแนนคุณภาพการนอน 0-100
- summary: สรุปภาษาไทย 2-3 ประโยค อ้างตัวเลขจริงจากข้อมูล
  ห้ามเดาหรือแต่งค่าที่ไม่มีในข้อมูล ถ้าค่าใดเป็น null หรือ data_quality ต่ำ ให้บอกตรง ๆ ว่าวัดไม่ได้/ไม่ครบ
- advice: คำแนะนำภาษาไทย 1-2 ข้อ
- fan_level_next_night: ระดับพัดลมที่ควรใช้คืนถัดไป 0-100 โดยพิจารณาอุณหภูมิ ความชื้น และการขยับตัวในช่วงที่อากาศร้อน
- fan_reason: เหตุผลสั้น ๆ ภาษาไทยที่เลือกระดับพัดลมนี้`;

  const body = JSON.stringify({
    contents: [{ role: "user", parts: [{ text: prompt }] }],
    generationConfig: GEN_CONFIG,
  });
  // Vercel Hobby ตัด function ที่ 60 วิ -> ให้เวลาทั้งหมดไม่เกิน ~50 วิ
  // โมเดลหลักได้ 25 วิ ถ้าช้า/คนใช้เยอะ (503/429) เปลี่ยนไปโมเดลสำรองที่เร็วกว่า
  const deadline = Date.now() + 50_000;
  let lastErr = "";
  for (const model of models) {
    const budget = Math.min(25_000, deadline - Date.now());
    if (budget < 5_000) break;
    try {
      const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body,
        signal: AbortSignal.timeout(budget),
      });
      if (res.ok) return parseGemini(await res.json(), model);
      lastErr = `Gemini ${model} ${res.status}: ${(await res.text()).slice(0, 200)}`;
      if (res.status !== 503 && res.status !== 429) break;   // error อื่น (เช่น key ผิด) เปลี่ยนโมเดลไม่ช่วย
    } catch (e) {
      lastErr = `Gemini ${model}: ${String(e)}`;             // timeout -> ลองโมเดลถัดไป
    }
  }
  throw new Error(lastErr);
}

const GEN_CONFIG = {
  responseMimeType: "application/json",
  responseSchema: {
    type: "OBJECT",
    properties: {
      score: { type: "INTEGER" },
      summary: { type: "STRING" },
      advice: { type: "STRING" },
      fan_level_next_night: { type: "INTEGER" },
      fan_reason: { type: "STRING" },
    },
    required: ["score", "summary", "advice", "fan_level_next_night", "fan_reason"],
  },
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function parseGemini(data: any, model: string) {
  const text = data?.candidates?.[0]?.content?.parts?.[0]?.text;
  if (!text) throw new Error("Gemini returned no text");
  const out = JSON.parse(text);
  return {
    model,
    score: Math.max(0, Math.min(100, Math.round(out.score))),
    summary: String(out.summary),
    advice: String(out.advice),
    fan: Math.max(0, Math.min(100, Math.round(out.fan_level_next_night))),
    fanReason: String(out.fan_reason),
  };
}

// trigger: "button" (กดค้างที่ gateway), "web" (ปุ่มบนเว็บ), "cron" (สำรอง 14:00)
export async function analyzeNight(trigger: string, force = false) {
  const now = new Date();
  // ถ้ากด "เริ่มนอน" ภายใน 24 ชม. -> ใช้ข้อมูลตั้งแต่ตอนนั้น (แม้ไม่กด "ตื่นแล้ว" แล้ว cron มาวิเคราะห์ตอนบ่าย ก็ยังได้ทั้งคืน)
  // ถ้าไม่ได้กด -> ใช้ 24 ชม. ล่าสุด แล้วเลือกช่วงนอนที่ยาวที่สุด (14 ชม. ไม่พอถ้ากดวิเคราะห์ใหม่ตอนเย็น)
  const { data: settings } = await db().from("settings").select("*").eq("id", 1).single();
  const sleepStartMs = settings?.sleep_start ? new Date(settings.sleep_start).getTime() : null;
  const useStart = sleepStartMs && sleepStartMs >= now.getTime() - 24 * 3600_000 && sleepStartMs <= now.getTime() ? sleepStartMs : null;
  const since = new Date(useStart ?? now.getTime() - 24 * 3600_000).toISOString();
  const rows: Row[] = [];
  for (let from = 0; ; from += 1000) {          // Supabase คืนครั้งละไม่เกิน 1000 แถว
    const { data, error } = await db()
      .from("telemetry")
      .select("received_at,device_ts,node_id,simulated,max_ok,mpu_ok,hr,finger,move_avg,move_max,temp,hum,light,noise_avg,noise_max,fan_level")
      .gte("received_at", since)
      .eq("simulated", false)                    // node จำลองไม่เกี่ยวกับการนอนจริง
      .order("received_at")
      .range(from, from + 999);
    if (error) throw error;
    rows.push(...(data as Row[]));
    if (!data || data.length < 1000) break;
  }

  const summary = summarize(rows, useStart, await getStamp("last-wake"));
  if (!summary) return { skipped: true, reason: "not enough sleep data", rows: rows.length };
  // "คืนไหน" นับจากเวลาเข้านอนจริง ไม่ใช่เวลาที่กดปุ่ม (กดหลังเที่ยงก็ยังเป็นคืนเดิม)
  const { bed_start_ms, ...stats } = summary;
  const night = nightDateFor(new Date(bed_start_ms));

  if (!force) {
    const { data: existing } = await db().from("sleep_reports").select("id").eq("night_date", night).maybeSingle();
    if (existing) return { skipped: true, reason: "already analyzed", night };
  }

  const ai = await askGemini(stats, settings?.ai_fan_level ?? 50);

  await db().from("sleep_reports").upsert(
    {
      night_date: night,
      trigger,
      score: ai.score,
      summary: ai.summary,
      advice: `${ai.advice}\nพัดลมคืนถัดไป ${ai.fan}%: ${ai.fanReason}`,
      fan_level_next_night: ai.fan,
      stats,
      model: ai.model,
    },
    { onConflict: "night_date" },
  );
  // closed loop: ค่าที่ AI ตัดสินใจถูกนำไปใช้คุมพัดลมจริงคืนถัดไป
  await db().from("settings").update({ ai_fan_level: ai.fan, updated_at: now.toISOString() }).eq("id", 1);

  await notify(
    `🌙 **สรุปการนอนคืน ${night}** — คะแนน **${ai.score}/100**\n` +
      `นอน ${stats.bed_time_th}–${stats.wake_time_th} (${stats.hours_in_bed} ชม.), ตื่นกลางดึก ${stats.awakenings} ครั้ง, หัวใจเฉลี่ย ${stats.hr_avg ?? "-"} BPM, ห้อง ${stats.temp_avg ?? "-"}°C\n` +
      `${ai.summary}\n💡 ${ai.advice}\n🌀 พัดลมคืนนี้ตั้งเป็น ${ai.fan}% — ${ai.fanReason}`,
  );

  return { night, score: ai.score, fan: ai.fan, summary: ai.summary };
}

// ---------------------------------------------------------------------
// สถานะ "กำลังนอน" ฝั่ง server (ใช้ตาราง alerts เก็บเวลาแบบ key -> เวลา ไม่ต้องเพิ่มคอลัมน์)
//   sleeping = กด "เริ่มนอน" ภายใน 12 ชม. และยังไม่ได้กด "ตื่นแล้ว" หลังจากนั้น
// gateway ใช้ค่านี้: ถ้ายังนอนอยู่ พัดลมโหมด auto ทำงานต่อแม้เซนเซอร์นิ้วหลุดกลางดึก
// ---------------------------------------------------------------------
async function getStamp(key: string): Promise<number | null> {
  const { data } = await db().from("alerts").select("last_sent").eq("key", key).maybeSingle();
  return data ? new Date(data.last_sent).getTime() : null;
}
async function setStamp(key: string, at = new Date()) {
  await db().from("alerts").upsert({ key, last_sent: at.toISOString() });
}

export const markWake = () => setStamp("last-wake");

export async function isSleeping(sleepStart: string | null | undefined): Promise<boolean> {
  if (!sleepStart) return false;
  const start = new Date(sleepStart).getTime();
  if (Date.now() - start > 12 * 3600_000) return false;
  const wake = await getStamp("last-wake");
  return !wake || wake < start;
}

// วิเคราะห์แบบมีตัวล็อก (กันกดปุ่มที่เครื่อง + บนเว็บพร้อมกัน แล้วเรียก AI ซ้อนกัน 2 รอบ)
// และแจ้ง Discord เมื่อวิเคราะห์ไม่ได้ — ปุ่มที่ gateway ไม่มีจอ ผู้ใช้ต้องรู้ผลจาก Discord
export async function analyzeAndReport(trigger: string, force = false) {
  const lock = await getStamp("analyze-lock");
  if (lock && Date.now() - lock < 90_000) return { skipped: true, reason: "analysis already running" };
  await setStamp("analyze-lock");
  try {
    const res = await analyzeNight(trigger, force);
    if ("skipped" in res && res.reason === "not enough sleep data" && trigger !== "web")
      await notify("😴 วิเคราะห์การนอนไม่ได้: ข้อมูลการนอนไม่พอ (เซนเซอร์อาจไม่ได้สวม/หลุดทั้งคืน)", "skip-nodata", 60);
    return res;
  } catch (e) {
    await notify(`⚠️ AI วิเคราะห์การนอนไม่สำเร็จ (${String(e).slice(0, 150)}) — ระบบจะลองใหม่ตอน 14:00 หรือกด "วิเคราะห์ใหม่" บนเว็บ`, "analyze-error", 30);
    throw e;
  } finally {
    await db().from("alerts").delete().eq("key", "analyze-lock");
  }
}
