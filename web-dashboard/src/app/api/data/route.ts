// GET /api/data — ข้อมูลสำหรับหน้าดูข้อมูล: แถวล่าสุด, สถานะ gateway, metrics, รายงาน AI
import { connection } from "next/server";
import { db, withCors, CORS_HEADERS } from "@/lib/server";

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function GET() {
  await connection(); // อ่านฐานข้อมูลทุกครั้งที่มีคนขอ ไม่ prerender
  const s = db();
  const [latest, status, settings, reports, ratings] = await Promise.all([
    s.from("telemetry").select("*").order("received_at", { ascending: false }).limit(200),
    s.from("gateway_status").select("*"),
    s.from("settings").select("*").eq("id", 1).single(),
    s.from("sleep_reports").select("*").order("night_date", { ascending: false }).limit(7),
    s.from("user_ratings").select("*").order("night_date", { ascending: false }).limit(7),
  ]);

  // Latency: เวลาที่ server ได้รับ - เวลาที่ gateway บันทึก (รวมช่วงรอส่งเป็นชุดด้วย)
  const lat = (latest.data ?? [])
    .filter((r) => r.device_ts)
    .map((r) => new Date(r.received_at).getTime() - new Date(r.device_ts).getTime())
    .filter((ms) => ms >= 0 && ms < 600_000);
  const latency = lat.length
    ? {
        samples: lat.length,
        mean_ms: Math.round(lat.reduce((a, b) => a + b, 0) / lat.length),
        min_ms: Math.min(...lat),
        max_ms: Math.max(...lat),
      }
    : null;

  return withCors(Response.json({
    latest: latest.data ?? [],
    status: status.data ?? [],
    settings: settings.data,
    reports: reports.data ?? [],
    ratings: ratings.data ?? [],
    latency,
    error: latest.error?.message ?? null,
  }));
}
