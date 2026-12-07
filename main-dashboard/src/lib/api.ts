"use client";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

// Public values from the backend team (docs: dashboard-handoff.md).
// The publishable key is read-only (RLS), so it is safe in the browser.
export const BACKEND_URL = process.env.NEXT_PUBLIC_BACKEND_URL ?? "https://smart-sleep-iot.vercel.app";
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL ?? "https://aseejpnkkfcrnnltytqg.supabase.co";
const SUPABASE_KEY = process.env.NEXT_PUBLIC_SUPABASE_KEY ?? "sb_publishable_wrowd2-49QHOw6HjlwWaBQ_rCps85Hy";

export const GATEWAY_STALE_MS = 30_000;

// ---------- types (match the backend's tables) ----------
export interface Telemetry {
  id: number;
  received_at: string;
  device_ts: string | null;
  device?: string;
  node_id: number;
  online: boolean;
  simulated: boolean;
  max_ok: boolean;
  mpu_ok: boolean;
  seq: number;
  hr: number; // 0 = no value
  finger: boolean;
  move_avg: number;
  move_max: number;
  temp: number | null;
  hum: number | null;
  light: number;
  noise_avg: number;
  noise_max: number;
  fan_level: number;
}

export interface NodeStat {
  node_id: number;
  received: number;
  missed: number;
  duplicates: number;
  i2c_resets: number;
  last_seen_ms_ago: number;
}

export interface GatewayStatus {
  device: string;
  updated_at: string;
  status: {
    fw?: string;
    mode?: "auto" | "manual";
    nodes?: NodeStat[];
    dropped?: number;
    buffered?: number;
    uptime_s?: number;
    fan_stopped?: boolean;
  };
}

export interface Settings {
  id: number;
  mode: "auto" | "manual";
  fan_level: number;
  ai_fan_level: number;
  /** Last time "Start sleep" was pressed (UTC), null = never. */
  sleep_start?: string | null;
  updated_at?: string;
}

export interface SleepReport {
  id: number;
  night_date: string;
  created_at: string;
  trigger: string | null;
  score: number | null;
  summary: string | null;
  advice: string | null;
  fan_level_next_night: number | null;
  model: string | null;
  stats: {
    bed_time_th?: string;
    wake_time_th?: string;
    hours_in_bed?: number;
    awakenings?: number;
    hr_avg?: number;
    hr_min?: number;
    hr_max?: number;
    movement_avg?: number;
    movement_events?: number;
    temp_avg?: number;
    temp_max?: number;
    hum_avg?: number;
    noise_events?: number;
    fan_level_avg?: number;
    brightness_pct_avg?: number;
    sleep_start_source?: "button" | "auto";
    data_quality?: { hr_valid_pct?: number; movement_valid_pct?: number };
    hourly?: Record<string, { hr?: number; move?: number; temp?: number; noise?: number }>;
  } | null;
}

export interface Rating {
  night_date: string;
  rating: number;
}

export interface DashboardData {
  latest: Telemetry[];
  status: GatewayStatus[];
  settings: Settings | null;
  reports: SleepReport[];
  ratings: Rating[];
  latency: { samples: number; mean_ms: number | null; min_ms: number | null; max_ms: number | null } | null;
  error: string | null;
}

// ---------- clients ----------
let sb: SupabaseClient | null = null;
export function supabase(): SupabaseClient {
  if (!sb) sb = createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: false } });
  return sb;
}

export async function fetchDashboard(): Promise<DashboardData> {
  const res = await fetch(`${BACKEND_URL}/api/data`, { cache: "no-store" });
  if (!res.ok) throw new Error(`Backend HTTP ${res.status}`);
  return res.json();
}

export type ControlAction = "stop" | "resume" | "mode" | "fan_level" | "wake" | "sleep_start" | "rating" | "test_alert";

/** Commands go through the backend (no key in the browser). */
export async function control(action: ControlAction, value?: string | number): Promise<Record<string, unknown>> {
  const res = await fetch(`${BACKEND_URL}/api/control`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(value === undefined ? { action } : { action, value }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || json.error) throw new Error(json.error ?? `HTTP ${res.status}`);
  return json;
}

/** Fetch all telemetry rows in a time range, 1000 per page (Supabase limit). */
export async function fetchRange<K extends keyof Telemetry>(
  from: Date,
  to: Date,
  columns: K[],
  nodeId?: number,
  maxRows = 30_000,
): Promise<Pick<Telemetry, K>[]> {
  const out: Pick<Telemetry, K>[] = [];
  for (let offset = 0; offset < maxRows; offset += 1000) {
    let q = supabase()
      .from("telemetry")
      .select(columns.join(","))
      .gte("received_at", from.toISOString())
      .lt("received_at", to.toISOString())
      .order("received_at")
      .range(offset, offset + 999);
    if (nodeId !== undefined) q = q.eq("node_id", nodeId);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    out.push(...((data ?? []) as unknown as Pick<Telemetry, K>[]));
    if (!data || data.length < 1000) break;
  }
  return out;
}

// ---------- helpers ----------
export const TZ = "Asia/Bangkok";
const OFFSET_MS = 7 * 3600_000;

/** Time axis: when the reading was measured; buffered rows keep their real time. */
export const tsOf = (r: { device_ts?: string | null; received_at: string }) => new Date(r.device_ts ?? r.received_at).getTime();

export const fmt = (v: number | null | undefined, digits = 0) =>
  v === null || v === undefined || Number.isNaN(v) ? "--" : digits > 0 ? v.toFixed(digits) : String(Math.round(v));

export const fmtTime = (t: number | string, seconds = false) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}) }).format(new Date(t));

export const fmtDateTime = (t: number | string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: TZ, day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" }).format(new Date(t));

export const fmtDate = (d: string) =>
  new Intl.DateTimeFormat("en-GB", { timeZone: "UTC", weekday: "short", day: "numeric", month: "short" }).format(new Date(`${d}T00:00:00Z`));

/** A night = 18:00 on `date` to 12:00 the next day, Thai time. */
export function nightWindow(date: string) {
  const [y, m, d] = date.split("-").map(Number);
  return { from: new Date(Date.UTC(y, m - 1, d, 18) - OFFSET_MS), to: new Date(Date.UTC(y, m - 1, d + 1, 12) - OFFSET_MS) };
}

/** Most recent night: before 18:00 Thai time it is still last night (the one that started yesterday evening). */
export function currentNight(now = Date.now()) {
  const local = new Date(now + OFFSET_MS);
  if (local.getUTCHours() < 18) local.setUTCDate(local.getUTCDate() - 1);
  return local.toISOString().slice(0, 10);
}

export function shiftDate(date: string, days: number) {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function ago(t: number | string | null, now: number) {
  if (t === null) return "never";
  const s = Math.max(0, Math.round((now - new Date(t).getTime()) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/** Light sensor: raw 0–4095, higher = darker. Shown as brightness %. */
export const brightness = (light: number | null | undefined) => (light === null || light === undefined ? null : Math.round(100 * (1 - light / 4095)));

/** A "Start sleep" press counts for 14 h. */
export const SLEEP_START_VALID_MS = 14 * 3600_000;

export const nodeName = (id: number) => (id === 0 ? "Room only" : id >= 100 ? `Sim node ${id}` : `Node ${id}`);
