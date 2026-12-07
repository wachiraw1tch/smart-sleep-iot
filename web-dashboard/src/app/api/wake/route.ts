// POST /api/wake — gateway แจ้งว่าตื่นแล้ว (กดปุ่มค้าง 3 วิ) -> ให้ AI วิเคราะห์ทั้งคืน (M4)
// ตอบกลับทันที (202) แล้วค่อยวิเคราะห์เบื้องหลังด้วย after()
// เพราะ AI ใช้เวลา 10-50 วิ แต่ gateway รอ HTTP ได้แค่ 8 วิ -> ถ้ารอจนเสร็จ gateway จะคิดว่าล้มเหลวแล้วส่งซ้ำ
// ผลการวิเคราะห์ส่งไป Discord / sleep_reports
import { after } from "next/server";
import { isDevice, unauthorized } from "@/lib/server";
import { analyzeAndReport, markWake } from "@/lib/analyze";

export const maxDuration = 60; // Vercel Hobby สูงสุด 60 วิ (after() ใช้เวลาเดียวกันนี้)

export async function POST(req: Request) {
  if (!isDevice(req)) return unauthorized();
  await markWake();   // จบช่วงนอน -> พัดลมโหมด auto กลับไปดูจากเซนเซอร์นิ้วอย่างเดียว
  after(async () => {
    try {
      await analyzeAndReport("button");
    } catch {
      /* แจ้ง Discord แล้วใน analyzeAndReport; cron 14:00 จะลองใหม่ */
    }
  });
  return Response.json({ accepted: true }, { status: 202 });
}
