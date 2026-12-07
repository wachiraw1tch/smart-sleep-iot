"use client";

import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import { brightness, currentNight, fetchRange, supabase, fmtDate, fmtDateTime, nightWindow, nodeName, shiftDate, tsOf, type Telemetry } from "@/lib/api";
import { Header, LineChart, Segmented, SectionTitle, type Pt } from "@/components/ui";
import { useNow } from "@/lib/hooks";

const COLS = ["received_at", "device_ts", "node_id", "simulated", "max_ok", "mpu_ok", "hr", "finger", "move_avg", "temp", "hum", "light", "noise_avg", "fan_level"] as const;
type Row = Pick<Telemetry, (typeof COLS)[number]>;
const BUCKET_MS = 60_000;

interface Bucket {
  t: number;
  hr: number | null;
  move: number | null;
  temp: number | null;
  hum: number | null;
  light: number | null;
  noise: number | null;
  fan: number | null;
  inBed: boolean;
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** 1-minute averages. HR 0 (= no value) and rows from a failed sensor are skipped, so the line breaks instead of dropping to 0. */
function bucketize(rows: Row[]): Bucket[] {
  const m = new Map<number, Row[]>();
  for (const r of rows) {
    const k = Math.floor(tsOf(r) / BUCKET_MS) * BUCKET_MS;
    (m.get(k) ?? m.set(k, []).get(k)!).push(r);
  }
  return [...m.entries()]
    .sort((a, b) => a[0] - b[0])
    .map(([t, rs]) => ({
      t,
      hr: mean(rs.filter((r) => r.max_ok && r.hr > 0).map((r) => r.hr)),
      move: mean(rs.filter((r) => r.mpu_ok).map((r) => r.move_avg)),
      temp: mean(rs.filter((r) => r.temp !== null).map((r) => r.temp!)),
      hum: mean(rs.filter((r) => r.hum !== null).map((r) => r.hum!)),
      light: mean(rs.map((r) => brightness(r.light)!)),
      noise: mean(rs.map((r) => r.noise_avg)),
      fan: mean(rs.map((r) => r.fan_level)),
      inBed: rs.filter((r) => r.finger).length > rs.length / 2,
    }));
}

/** Series with a null wherever data is missing for > 3 min, so outages show as breaks. */
function series(bs: Bucket[], k: keyof Bucket): Pt[] {
  const out: Pt[] = [];
  let prev: number | null = null;
  for (const b of bs) {
    if (prev !== null && b.t - prev > 3 * BUCKET_MS) out.push({ t: prev + BUCKET_MS, v: null });
    out.push({ t: b.t, v: b[k] as number | null });
    prev = b.t;
  }
  return out;
}

function bedSpans(bs: Bucket[]): [number, number][] {
  const spans: [number, number][] = [];
  let start: number | null = null;
  let prev = 0;
  for (const b of bs) {
    const contiguous = b.t - prev <= 3 * BUCKET_MS;
    if (b.inBed && start === null) start = b.t;
    if ((!b.inBed || !contiguous) && start !== null) {
      spans.push([start, prev + BUCKET_MS]);
      start = b.inBed ? b.t : null;
    }
    prev = b.t;
  }
  if (start !== null) spans.push([start, prev + BUCKET_MS]);
  return spans;
}

type Range = { kind: "night"; date: string } | { kind: "24h" };

export default function HistoryPage() {
  // The clock is only read in the browser (null during prerender) to avoid a hydration mismatch.
  const now = useNow(60_000);
  if (now === null) return <Header title="History" />;
  return <HistoryView now={now} />;
}

function HistoryView({ now }: { now: number }) {
  const tonight = currentNight(now);
  const [range, setRange] = useState<Range>({ kind: "night", date: tonight });
  const [picked, setPicked] = useState<number | null>(null);
  const win = useMemo(() => {
    if (range.kind === "night") return nightWindow(range.date);
    const to = new Date();
    return { from: new Date(to.getTime() - 24 * 3600_000), to };
  }, [range]);
  const key = `${win.from.toISOString()}|${win.to.toISOString()}`;
  const [res, setRes] = useState<{ key: string; rows: Row[]; error: string | null } | null>(null);
  const loading = res?.key !== key;

  useEffect(() => {
    let alive = true;
    const k = `${win.from.toISOString()}|${win.to.toISOString()}`;
    fetchRange(win.from, win.to, [...COLS])
      .then((rows) => alive && setRes({ key: k, rows, error: null }))
      .catch((e) => alive && setRes({ key: k, rows: [], error: String(e.message ?? e) }));
    return () => {
      alive = false;
    };
  }, [win]);

  const rows = useMemo(() => (res && !loading ? res.rows : []), [res, loading]);
  const nodeIds = useMemo(() => [...new Set(rows.map((r) => r.node_id))].sort((a, b) => a - b), [rows]);
  const defaultNode = nodeIds.find((id) => id > 0 && !rows.find((r) => r.node_id === id)?.simulated) ?? nodeIds[0] ?? null;
  const nodeId = picked !== null && nodeIds.includes(picked) ? picked : defaultNode;
  const buckets = useMemo(() => bucketize(rows.filter((r) => r.node_id === nodeId)), [rows, nodeId]);
  // Latest "Start sleep" press; only the most recent one is stored by the backend.
  const [sleepStart, setSleepStart] = useState<number | null>(null);
  useEffect(() => {
    supabase()
      .from("settings")
      .select("sleep_start")
      .eq("id", 1)
      .single()
      .then(({ data }) => setSleepStart(data?.sleep_start ? new Date(data.sleep_start).getTime() : null));
  }, []);
  const fromButton = sleepStart !== null && sleepStart >= win.from.getTime() && sleepStart < win.to.getTime() && buckets.some((b) => b.t >= sleepStart);
  const spans = useMemo((): [number, number][] => {
    if (!fromButton) return bedSpans(buckets);
    // From "Start sleep" until the last minute someone was in bed (= woke up).
    const after = buckets.filter((b) => b.t >= sleepStart!);
    const lastIn = [...after].reverse().find((b) => b.inBed) ?? after[after.length - 1];
    return [[sleepStart!, lastIn.t + BUCKET_MS]];
  }, [buckets, fromButton, sleepStart]);
  const xDomain: [number, number] | undefined = buckets.length ? [buckets[0].t, buckets[buckets.length - 1].t + BUCKET_MS] : undefined;
  const bedMin = buckets.filter((b) => b.inBed).length;
  const late = rows.filter((r) => r.node_id === nodeId && r.device_ts && new Date(r.received_at).getTime() - new Date(r.device_ts).getTime() > 60_000).length;

  const charts: { title: string; k: keyof Bucket; unit: string; digits?: number; lo?: number; hi?: number }[] = [
    { title: "Heart rate", k: "hr", unit: "BPM", lo: 40, hi: 120 },
    { title: "Movement", k: "move", unit: "m/s²", digits: 2, lo: 0 },
    { title: "Room temperature", k: "temp", unit: "°C", digits: 1 },
    { title: "Noise level", k: "noise", unit: "p-p" },
    { title: "Brightness", k: "light", unit: "%", lo: 0, hi: 100 },
    { title: "Fan speed", k: "fan", unit: "%", lo: 0, hi: 100 },
  ];

  return (
    <div>
      <Header
        title="History"
        right={
          <span>
            {fmtDateTime(win.from.getTime())} – {fmtDateTime(win.to.getTime())}
          </span>
        }
      />

      <div className="mt-8 flex flex-wrap items-center gap-3 border-t border-[#34312b] pt-6 text-sm">
        <Segmented
          options={[
            { value: "night", label: "By night" },
            { value: "24h", label: "Last 24 h" },
          ]}
          value={range.kind}
          onChange={(k) => setRange(k === "night" ? { kind: "night", date: tonight } : { kind: "24h" })}
        />
        {range.kind === "night" && (
          <div className="flex items-center gap-1">
            <button className="rounded-md border border-[#34312b] p-1.5 hover:border-[#9a9388]" onClick={() => setRange({ kind: "night", date: shiftDate(range.date, -1) })} aria-label="Previous night">
              <ChevronLeft className="h-4 w-4" />
            </button>
            <span className="min-w-36 text-center">
              {fmtDate(range.date)} → {fmtDate(shiftDate(range.date, 1))}
            </span>
            <button
              className="rounded-md border border-[#34312b] p-1.5 hover:border-[#9a9388] disabled:opacity-30"
              disabled={range.date >= tonight}
              onClick={() => setRange({ kind: "night", date: shiftDate(range.date, 1) })}
              aria-label="Next night"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        )}
        {nodeIds.length > 1 && (
          <Segmented options={nodeIds.map((id) => ({ value: id, label: nodeName(id) }))} value={nodeId ?? nodeIds[0]} onChange={setPicked} />
        )}
        <span className="ml-auto text-[#9a9388]">
          {loading ? (
            <Loader2 className="inline h-4 w-4 animate-spin" />
          ) : (
            <>
              {rows.filter((r) => r.node_id === nodeId).length.toLocaleString()} readings · in bed {Math.floor(bedMin / 60)}h {bedMin % 60}m
              {late > 0 && <span className="text-[#f0b35a]"> · {late} sent late</span>}
            </>
          )}
        </span>
      </div>
      {res?.error && <p className="mt-4 text-sm text-[#ef8a7b]">{res.error}</p>}
      <p className="mt-3 text-xs text-[#8a8478]">
        <span className="mr-1.5 inline-block h-2.5 w-2.5 rounded-sm bg-[#8fb0e8]/30 align-middle" />
        {fromButton ? "Shaded = sleep period (from Start sleep to waking)." : "Shaded = in bed (sensor worn)."} Gaps in a line = no data or sensor not working.
      </p>

      <div className="mt-6 grid gap-x-12 gap-y-10 md:grid-cols-2">
        {charts.map((c) => (
          <section key={c.k}>
            <SectionTitle title={c.title} right={c.unit} />
            <div className="mt-4 border-b border-[#34312b] pb-2">
              {loading ? (
                <div className="h-44 animate-pulse rounded bg-[#1b1a16]" />
              ) : (
                <LineChart data={series(buckets, c.k)} unit={c.unit} digits={c.digits} lo={c.lo} hi={c.hi} spans={spans} xDomain={xDomain} />
              )}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}
