// POST /api/control — ปุ่มบนเว็บ (ของเราหรือของเพื่อน)
// body: { action: "stop" | "resume" | "mode" | "fan_level" | "wake" | "rating" | "sleep_start" | "test_alert", value?: ... }
import { db, nightDateFor, withCors, CORS_HEADERS, notify } from "@/lib/server";
import { analyzeAndReport, markWake } from "@/lib/analyze";

export const maxDuration = 60; // Vercel Hobby สูงสุด 60 วิ

export function OPTIONS() {
  return new Response(null, { status: 204, headers: CORS_HEADERS });
}

export async function POST(req: Request) {
  return withCors(await handle(req));
}

async function handle(req: Request): Promise<Response> {
  const { action, value } = (await req.json().catch(() => ({}))) as { action?: string; value?: unknown };
  const s = db();
  const now = new Date().toISOString();

  switch (action) {
    case "stop":
    case "resume": {
      // เลขลำดับคำสั่งเดียวกัน: กดครั้งใหม่ = (ค่าที่มากกว่าของสองช่อง) + 1 แล้วเขียนลงช่องของคำสั่งนั้น
      // gateway ดูว่าช่องไหนมีเลขมากกว่า = คำสั่งล่าสุด -> ไม่สับสนแม้กดหยุด+เปิดในช่วง 5 วิเดียวกัน
      const col = action === "stop" ? "stop_cmd" : "resume_cmd";
      const { data } = await s.from("settings").select("stop_cmd,resume_cmd").eq("id", 1).single();
      const next = Math.max(data?.stop_cmd ?? 0, data?.resume_cmd ?? 0) + 1;
      await s.from("settings").update({ [col]: next, updated_at: now }).eq("id", 1);
      return Response.json({ ok: true, [col]: next });
    }
    case "mode": {
      if (value !== "auto" && value !== "manual") return Response.json({ error: "mode must be auto|manual" }, { status: 400 });
      await s.from("settings").update({ mode: value, updated_at: now }).eq("id", 1);
      return Response.json({ ok: true });
    }
    case "fan_level": {
      const level = Math.max(0, Math.min(100, Math.round(Number(value))));
      await s.from("settings").update({ fan_level: level, updated_at: now }).eq("id", 1);
      return Response.json({ ok: true, fan_level: level });
    }
    case "sleep_start": {
      // กดตอนจะนอนจริง -> AI จะวิเคราะห์เฉพาะข้อมูลหลังเวลานี้ (value = "clear" เพื่อยกเลิก)
      const at = value === "clear" ? null : now;
      const { error } = await s.from("settings").update({ sleep_start: at, updated_at: now }).eq("id", 1);
      if (error) return Response.json({ error: error.message, hint: "run: alter table settings add column sleep_start timestamptz;" }, { status: 500 });
      return Response.json({ ok: true, sleep_start: at });
    }
    case "wake":
      try {
        if (value !== "force") await markWake();   // "วิเคราะห์ใหม่" ไม่นับเป็นการตื่น
        return Response.json(await analyzeAndReport("web", value === "force"));
      } catch (e) {
        return Response.json({ error: String(e) }, { status: 500 });
      }
    case "rating": {
      // value = { night_date, rating } (ให้คะแนนคืนที่เลือก แก้ได้เรื่อยๆ) หรือ ตัวเลขเฉยๆ (แบบเก่า = คืนล่าสุดที่มีรายงาน)
      const v = (typeof value === "object" && value ? value : { rating: value }) as { night_date?: unknown; rating?: unknown };
      const rating = Math.round(Number(v.rating));
      if (!(rating >= 1 && rating <= 5)) return Response.json({ error: "rating 1-5" }, { status: 400 });
      let night: string;
      if (v.night_date !== undefined) {
        if (typeof v.night_date !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(v.night_date))
          return Response.json({ error: "night_date must be YYYY-MM-DD" }, { status: 400 });
        const { data: rep } = await s.from("sleep_reports").select("id").eq("night_date", v.night_date).limit(1).maybeSingle();
        if (!rep) return Response.json({ error: "no report for that night" }, { status: 404 });
        night = v.night_date;
      } else {
        const { data: last } = await s.from("sleep_reports").select("night_date").order("night_date", { ascending: false }).limit(1).maybeSingle();
        night = last?.night_date ?? nightDateFor(new Date());
      }
      const { error } = await s.from("user_ratings").upsert({ night_date: night, rating }, { onConflict: "night_date" });
      if (error) return Response.json({ error: error.message }, { status: 500 });
      return Response.json({ ok: true, night_date: night, rating });
    }
    case "test_alert": {
      const sent = await notify("✅ Smart Sleep: ทดสอบการแจ้งเตือน — ระบบแจ้งเตือนทำงานปกติ");
      return Response.json({ ok: sent, sent });
    }
    default:
      return Response.json({ error: "unknown action" }, { status: 400 });
  }
}
