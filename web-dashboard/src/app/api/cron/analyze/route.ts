// GET /api/cron/analyze — Vercel Cron เรียกวันละครั้ง 14:00 (เวลาไทย) เป็นตัวสำรอง
// ถ้าคืนนั้นวิเคราะห์ไปแล้ว (จากปุ่ม) จะข้าม
import { analyzeAndReport } from "@/lib/analyze";

export const maxDuration = 60; // Vercel Hobby สูงสุด 60 วิ

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`) {
    return Response.json({ error: "unauthorized" }, { status: 401 });
  }
  try {
    return Response.json(await analyzeAndReport("cron"));
  } catch (e) {
    return Response.json({ error: String(e) }, { status: 500 });
  }
}
