// =====================================================================
// โค้ดฝั่ง server เท่านั้น (API routes) — ใช้ secret key ของ Supabase จึงห้าม import ในหน้าเว็บฝั่ง client
// =====================================================================
import "server-only";
import { createClient, SupabaseClient } from "@supabase/supabase-js";

let admin: SupabaseClient | null = null;

// Supabase client ที่มีสิทธิ์เขียน (ข้าม RLS) — ใช้ secret key จาก environment ของ Vercel
export function db(): SupabaseClient {
  if (!admin) {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.SUPABASE_SECRET_KEY;
    if (!url || !key) throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SECRET_KEY");
    admin = createClient(url, key, { auth: { persistSession: false } });
  }
  return admin;
}

// E5: gateway ต้องแนบ "Authorization: Bearer <DEVICE_TOKEN>" ทุกครั้ง
export function isDevice(req: Request): boolean {
  const token = process.env.DEVICE_TOKEN;
  const header = req.headers.get("authorization") ?? "";
  return !!token && header === `Bearer ${token}`;
}

// CORS: ให้ dashboard ของเพื่อน (คนละโดเมน) เรียก /api/control และ /api/data จากเบราว์เซอร์ได้
export const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

export function withCors(res: Response): Response {
  for (const [k, v] of Object.entries(CORS_HEADERS)) res.headers.set(k, v);
  return res;
}

export function unauthorized() {
  return Response.json({ error: "unauthorized" }, { status: 401 });
}

// ---------------------------------------------------------------------
// แจ้งเตือน Discord (M6) — key ใช้กันส่งเรื่องเดิมซ้ำถี่เกินไป
// ---------------------------------------------------------------------
export async function notify(message: string, key?: string, minIntervalMin = 30): Promise<boolean> {
  const url = process.env.DISCORD_WEBHOOK_URL;
  if (!url) return false;
  if (key) {
    const { data } = await db().from("alerts").select("last_sent").eq("key", key).maybeSingle();
    if (data && Date.now() - new Date(data.last_sent).getTime() < minIntervalMin * 60_000) return false;
    await db().from("alerts").upsert({ key, last_sent: new Date().toISOString() });
  }
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content: message.slice(0, 1900) }),
  });
  return res.ok;
}

// วันที่ของ "คืน" ตามเวลาไทย: นับถอยไป 12 ชม. (ตื่น 07:00 วันที่ 8 -> คืนวันที่ 7)
export function nightDateFor(at: Date): string {
  const bangkok = new Date(at.getTime() + 7 * 3600_000 - 12 * 3600_000);
  return bangkok.toISOString().slice(0, 10);
}
