// POST /api/sleep-start — gateway แจ้งว่า "เริ่มนอน" (กดปุ่ม 3 ครั้งติดกัน)
// body: { ts } = เวลาที่กด (Unix วินาที, UTC) — ถ้าส่งช้าเพราะเน็ตหลุด ก็ยังได้เวลาที่กดจริง
import { db, isDevice, unauthorized } from "@/lib/server";

export async function POST(req: Request) {
  if (!isDevice(req)) return unauthorized();
  const { ts } = (await req.json().catch(() => ({}))) as { ts?: number };
  const now = Date.now();
  // ใช้เวลาจากเครื่องถ้าดูสมเหตุสมผล (ไม่เกินอนาคต และไม่เก่ากว่า 14 ชม.) ไม่งั้นใช้เวลา server
  const ms = ts && ts * 1000 <= now + 60_000 && ts * 1000 > now - 14 * 3600_000 ? ts * 1000 : now;
  const at = new Date(ms).toISOString();
  const { error } = await db().from("settings").update({ sleep_start: at, updated_at: new Date(now).toISOString() }).eq("id", 1);
  if (error) return Response.json({ error: error.message }, { status: 500 });
  return Response.json({ ok: true, sleep_start: at });
}
