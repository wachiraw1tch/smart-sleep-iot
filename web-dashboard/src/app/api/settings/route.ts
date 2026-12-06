// GET /api/settings — gateway อ่านคำสั่งจากเว็บ + ระดับพัดลมที่ AI ตั้ง ทุก 5 วิ
import { db, isDevice, unauthorized } from "@/lib/server";

export async function GET(req: Request) {
  if (!isDevice(req)) return unauthorized();
  const { data, error } = await db()
    .from("settings")
    .select("mode,fan_level,ai_fan_level,stop_cmd,resume_cmd")
    .eq("id", 1)
    .single();
  if (error) return Response.json({ error: error.message }, { status: 500 });
  return Response.json(data);
}
