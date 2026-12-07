// POST /api/wake — gateway แจ้งว่าตื่นแล้ว (กดปุ่มค้าง 3 วิ) -> ให้ AI วิเคราะห์ทั้งคืน (M4)
import { isDevice, unauthorized } from "@/lib/server";
import { analyzeNight } from "@/lib/analyze";

export const maxDuration = 60; // Vercel Hobby สูงสุด 60 วิ

export async function POST(req: Request) {
  if (!isDevice(req)) return unauthorized();
  try {
    return Response.json(await analyzeNight("button"));
  } catch (e) {
    return Response.json({ error: String(e) }, { status: 500 });
  }
}
