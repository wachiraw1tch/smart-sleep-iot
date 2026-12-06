// POST /api/control — ปุ่มบนเว็บ (ของเราหรือของเพื่อน)
// body: { action: "stop" | "resume" | "mode" | "fan_level" | "wake" | "rating", value?: ... }
import { db, nightDateFor } from "@/lib/server";
import { analyzeNight } from "@/lib/analyze";

export const maxDuration = 60;

export async function POST(req: Request) {
  const { action, value } = (await req.json().catch(() => ({}))) as { action?: string; value?: unknown };
  const s = db();
  const now = new Date().toISOString();

  switch (action) {
    case "stop":
    case "resume": {
      // ตัวนับเพิ่มขึ้น 1 -> gateway เห็นเลขใหม่แล้วทำตาม (กันสั่งซ้ำ)
      const col = action === "stop" ? "stop_cmd" : "resume_cmd";
      const { data } = await s.from("settings").select(col).eq("id", 1).single();
      const next = ((data as Record<string, number> | null)?.[col] ?? 0) + 1;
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
    case "wake":
      try {
        return Response.json(await analyzeNight("web", value === "force"));
      } catch (e) {
        return Response.json({ error: String(e) }, { status: 500 });
      }
    case "rating": {
      const rating = Math.round(Number(value));
      if (!(rating >= 1 && rating <= 5)) return Response.json({ error: "rating 1-5" }, { status: 400 });
      await s.from("user_ratings").upsert({ night_date: nightDateFor(new Date()), rating });
      return Response.json({ ok: true });
    }
    default:
      return Response.json({ error: "unknown action" }, { status: 400 });
  }
}
