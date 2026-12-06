// POST /api/ingest — gateway ส่งข้อมูลเซนเซอร์ขึ้น cloud (M5) ผ่าน HTTPS + DEVICE_TOKEN (E5)
import { db, isDevice, unauthorized, notify } from "@/lib/server";

type InRecord = {
  ts: number; node_id: number; online: boolean; simulated: boolean; max_ok: boolean; mpu_ok: boolean;
  seq: number; hr: number; finger: boolean; move_avg: number; move_max: number;
  temp: number | null; hum: number | null; light: number; noise_avg: number; noise_max: number; fan_level: number;
};

export async function POST(req: Request) {
  if (!isDevice(req)) return unauthorized();
  const body = await req.json().catch(() => null);
  if (!body || !Array.isArray(body.records)) return Response.json({ error: "bad body" }, { status: 400 });

  const device = String(body.device ?? "gateway-1");
  const rows = (body.records as InRecord[]).map((r) => ({
    device,
    device_ts: r.ts > 1_700_000_000 ? new Date(r.ts * 1000).toISOString() : null,
    node_id: r.node_id,
    online: r.online,
    simulated: r.simulated,
    max_ok: r.max_ok,
    mpu_ok: r.mpu_ok,
    seq: r.seq,
    hr: r.hr,
    finger: r.finger,
    move_avg: r.move_avg,
    move_max: r.move_max,
    temp: r.temp,
    hum: r.hum,
    light: r.light,
    noise_avg: r.noise_avg,
    noise_max: r.noise_max,
    fan_level: r.fan_level,
  }));

  if (rows.length) {
    const { error } = await db().from("telemetry").insert(rows);
    if (error) return Response.json({ error: error.message }, { status: 500 });
  }
  if (body.status) {
    await db().from("gateway_status").upsert({ device, status: body.status, updated_at: new Date().toISOString() });
  }

  // แจ้งเตือนเหตุผิดปกติ (M6) — ส่งเรื่องเดิมไม่ถี่กว่า 30 นาที
  const latest = new Map<number, (typeof rows)[number]>();
  for (const r of rows) if (r.node_id !== 0 && !r.simulated) latest.set(r.node_id, r);
  for (const r of latest.values()) {
    if (!r.online) await notify(`⚠️ Sensor node ${r.node_id} หลุดการเชื่อมต่อจาก gateway`, `offline-${r.node_id}`);
    else if (!r.max_ok || !r.mpu_ok)
      await notify(`⚠️ Node ${r.node_id}: เซนเซอร์ ${!r.max_ok ? "MAX30102 " : ""}${!r.mpu_ok ? "MPU6050" : ""} ไม่ตอบ`, `sensor-${r.node_id}`);
    else if (r.finger && r.hr > 0 && (r.hr < 40 || r.hr > 120))
      await notify(`❤️ Node ${r.node_id}: อัตราการเต้นหัวใจผิดปกติ ${r.hr} BPM`, `hr-${r.node_id}`, 10);
  }

  return Response.json({ ok: true, inserted: rows.length });
}
