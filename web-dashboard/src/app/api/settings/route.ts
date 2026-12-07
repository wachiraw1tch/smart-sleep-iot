// GET /api/settings — gateway อ่านคำสั่งจากเว็บ + ระดับพัดลมที่ AI ตั้ง ทุก 5 วิ
import { db, isDevice, unauthorized } from "@/lib/server";
import { isSleeping } from "@/lib/analyze";

export async function GET(req: Request) {
  if (!isDevice(req)) return unauthorized();
  const { data, error } = await db()
    .from("settings")
    .select("mode,fan_level,ai_fan_level,stop_cmd,resume_cmd,sleep_start")
    .eq("id", 1)
    .single();
  if (error) return Response.json({ error: error.message }, { status: 500 });
  // sleeping = อยู่ในช่วงนอน (กดเริ่มนอนแล้ว ยังไม่กดตื่น) -> gateway เปิดพัดลมต่อแม้เซนเซอร์นิ้วหลุด
  const { sleep_start, ...rest } = data;
  return Response.json({ ...rest, sleeping: await isSleeping(sleep_start) });
}
