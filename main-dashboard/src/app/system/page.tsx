"use client";

import { useEffect, useMemo, useState } from "react";
import { Copy, Check, BellRing, Loader2 } from "lucide-react";
import { control, fetchRange, fmt, fmtDateTime, nodeName, tsOf, GATEWAY_STALE_MS } from "@/lib/api";
import { useDashboard, useNow } from "@/lib/hooks";
import { Btn, Header, SectionTitle, StatusLine, Warning } from "@/components/ui";

const GAP_MS = 30_000;
const WINDOW_MS = 24 * 3600_000;

interface Gap {
  node: number;
  from: number;
  to: number;
}

const pct = (v: number | null) => (v === null || Number.isNaN(v) ? "--" : `${(v * 100).toFixed(1)}%`);
const ms = (v: number | null | undefined) => (v == null ? "--" : v < 1000 ? `${Math.round(v)} ms` : `${(v / 1000).toFixed(2)} s`);
const dur = (s: number) => (s < 60 ? `${Math.round(s)} s` : s < 3600 ? `${Math.round(s / 60)} min` : `${(s / 3600).toFixed(1)} h`);
const hms = (s: number) => `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div className="py-6 md:px-6 md:first:pl-0 md:last:pr-0">
      <div className="text-sm font-medium">{label}</div>
      <div className="mt-3 text-4xl font-semibold tabular-nums tracking-tight">{value}</div>
      {sub && <div className="mt-2 text-sm text-[#b3ab9c]">{sub}</div>}
    </div>
  );
}

export default function SystemPage() {
  const now = useNow(5000);
  const { data } = useDashboard();
  const [uptime, setUptime] = useState<{ byNode: Record<number, { pct: number; first: number; last: number; n: number }>; gaps: Gap[] } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // Uptime over the last 24 h: share of time without a gap > 30 s between readings.
  useEffect(() => {
    let alive = true;
    const to = new Date();
    const from = new Date(to.getTime() - WINDOW_MS);
    fetchRange(from, to, ["received_at", "device_ts", "node_id"]).then((rows) => {
      if (!alive) return;
      const byNodeTs = new Map<number, number[]>();
      for (const r of rows) (byNodeTs.get(r.node_id) ?? byNodeTs.set(r.node_id, []).get(r.node_id)!).push(tsOf(r));
      const gaps: Gap[] = [];
      const byNode: Record<number, { pct: number; first: number; last: number; n: number }> = {};
      for (const [node, ts] of byNodeTs) {
        ts.sort((a, b) => a - b);
        let down = 0;
        for (let i = 1; i < ts.length; i++) {
          if (ts[i] - ts[i - 1] > GAP_MS) {
            down += ts[i] - ts[i - 1];
            gaps.push({ node, from: ts[i - 1], to: ts[i] });
          }
        }
        const tail = to.getTime() - ts[ts.length - 1];
        if (tail > GAP_MS) down += tail;
        const span = to.getTime() - ts[0];
        byNode[node] = { pct: span > 0 ? Math.max(0, 1 - down / span) : 1, first: ts[0], last: ts[ts.length - 1], n: ts.length };
      }
      setUptime({ byNode, gaps: gaps.sort((a, b) => b.from - a.from) });
    });
    return () => {
      alive = false;
    };
  }, []);

  const gw = data?.status?.[0] ?? null;
  const gwOnline = !!gw && now !== null && now - new Date(gw.updated_at).getTime() < GATEWAY_STALE_MS;
  const nodeStats = gw?.status?.nodes ?? [];

  const latestByNode = useMemo(() => {
    const m = new Map<number, { online: boolean; simulated: boolean; received_at: string; max_ok: boolean; mpu_ok: boolean }>();
    for (const r of data?.latest ?? []) if (!m.has(r.node_id)) m.set(r.node_id, r);
    return m;
  }, [data]);
  const onlineNodes = [...latestByNode.entries()].filter(([id, r]) => id > 0 && r.online && now !== null && now - new Date(r.received_at).getTime() < GATEWAY_STALE_MS);
  const totalNodes = [...latestByNode.keys()].filter((id) => id > 0).length;
  const sensorDown = [...latestByNode.entries()]
    .filter(([id, r]) => id > 0 && (!r.max_ok || !r.mpu_ok))
    .map(([id, r]) => `${nodeName(id)}: ${[!r.max_ok && "heart-rate sensor (MAX30102)", !r.mpu_ok && "motion sensor (MPU6050)"].filter(Boolean).join(" and ")} not working — check the wire at the wrist`);
  const simOnline = onlineNodes.filter(([, r]) => r.simulated).length;

  const pdrRows = nodeStats.map((n) => ({ ...n, pdr: n.received + n.missed > 0 ? n.received / (n.received + n.missed) : null }));
  const pdrVals = pdrRows.map((r) => r.pdr).filter((v): v is number => v !== null);
  const pdrMean = pdrVals.length ? pdrVals.reduce((a, b) => a + b, 0) / pdrVals.length : null;

  // AI accuracy: AI score / 20 -> stars, compared with the user's own 1-5 rating
  const pairs = useMemo(() => {
    const r = new Map((data?.ratings ?? []).map((x) => [x.night_date, x.rating]));
    return (data?.reports ?? [])
      .filter((x) => x.score !== null && r.has(x.night_date))
      .map((x) => ({ night: x.night_date, ai: Math.max(1, Math.min(5, Math.round(x.score! / 20))), user: r.get(x.night_date)! }));
  }, [data]);
  const within1 = pairs.length ? pairs.filter((p) => Math.abs(p.ai - p.user) <= 1).length / pairs.length : null;
  const mae = pairs.length ? pairs.reduce((a, p) => a + Math.abs(p.ai - p.user), 0) / pairs.length : null;

  const lat = data?.latency ?? null;
  const upVals = Object.values(uptime?.byNode ?? {}).map((u) => u.pct);

  const copy = async () => {
    const lines = [
      `Measured ${now ? fmtDateTime(now) : "--"} (Asia/Bangkok)`,
      "",
      "| Metric | Value | How it is measured |",
      "|---|---|---|",
      `| Latency | mean ${ms(lat?.mean_ms)}, min ${ms(lat?.min_ms)}, max ${ms(lat?.max_ms)} (n=${lat?.samples ?? 0}) | received_at − device_ts, last ${lat?.samples ?? 0} readings |`,
      ...pdrRows.map((r) => `| Packet delivery ${nodeName(r.node_id)} | ${pct(r.pdr)} (${r.received} received, ${r.missed} missed, ${r.duplicates} duplicates) | received / (received + missed), gateway counters |`),
      ...Object.entries(uptime?.byNode ?? {}).map(([id, u]) => `| Uptime ${nodeName(Number(id))} (24 h) | ${pct(u.pct)} | 1 − time with no data for > 30 s |`),
      `| AI accuracy | ${pct(within1)} within ±1 star, MAE ${mae?.toFixed(2) ?? "--"} (${pairs.length} nights) | AI score/20 vs user rating |`,
      `| Nodes online | ${onlineNodes.length}/${totalNodes} (${simOnline} simulated) | telemetry.online |`,
    ];
    await navigator.clipboard.writeText(lines.join("\n"));
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div>
      <Header
        title="System & tests"
        right={
          <>
            <StatusLine on={gwOnline}>{gw ? `Gateway ${gwOnline ? "online" : "offline"} · fw ${gw.status.fw ?? "--"}` : "Connecting…"}</StatusLine>
            <StatusLine on={onlineNodes.length > 0}>
              {onlineNodes.length}/{totalNodes} nodes online{simOnline ? ` · ${simOnline} simulated` : ""}
            </StatusLine>
          </>
        }
      />

      {sensorDown.length > 0 && (
        <div className="mt-6 space-y-2">
          {sensorDown.map((t) => (
            <Warning key={t}>{t}</Warning>
          ))}
        </div>
      )}

      <section className="mt-10 grid grid-cols-2 divide-[#34312b] border-y border-[#34312b] md:grid-cols-4 md:divide-x">
        <Stat label="Latency" value={ms(lat?.mean_ms)} sub={`min ${ms(lat?.min_ms)} · max ${ms(lat?.max_ms)}`} />
        <Stat label="Packet delivery" value={pct(pdrMean)} sub={pdrVals.length > 1 ? `min ${pct(Math.min(...pdrVals))} · max ${pct(Math.max(...pdrVals))}` : "received ÷ (received + missed)"} />
        <Stat label="Uptime · 24 h" value={upVals.length ? pct(upVals.reduce((a, b) => a + b, 0) / upVals.length) : uptime ? "--" : "…"} sub={`gaps > ${GAP_MS / 1000} s count as down`} />
        <Stat label="AI accuracy" value={pct(within1)} sub={pairs.length ? `±1 star · MAE ${mae!.toFixed(2)} · ${pairs.length} nights` : "needs user ratings"} />
      </section>

      <section className="mt-12">
        <SectionTitle title="Nodes" right="gateway counters since boot" />
        <div className="mt-4 overflow-x-auto">
          <table className="w-full min-w-[640px] text-sm tabular-nums">
            <thead className="text-left text-[#9a9388]">
              <tr className="border-b border-[#34312b]">
                <th className="py-2 font-normal">Node</th>
                <th className="py-2 text-right font-normal">Received</th>
                <th className="py-2 text-right font-normal">Missed</th>
                <th className="py-2 text-right font-normal">Delivery</th>
                <th className="py-2 text-right font-normal">Duplicates</th>
                <th className="py-2 text-right font-normal">I²C resets</th>
                <th className="py-2 text-right font-normal">Uptime 24 h</th>
                <th className="py-2 text-right font-normal">Last seen</th>
              </tr>
            </thead>
            <tbody>
              {pdrRows.map((r) => (
                <tr key={r.node_id} className="border-b border-[#34312b]/60">
                  <td className="py-2.5">{nodeName(r.node_id)}</td>
                  <td className="py-2.5 text-right">{r.received.toLocaleString()}</td>
                  <td className="py-2.5 text-right">{r.missed.toLocaleString()}</td>
                  <td className={`py-2.5 text-right ${r.pdr !== null && r.pdr < 0.95 ? "text-[#f0b35a]" : ""}`}>{pct(r.pdr)}</td>
                  <td className="py-2.5 text-right">{r.duplicates}</td>
                  <td className={`py-2.5 text-right ${r.i2c_resets > 0 ? "text-[#f0b35a]" : ""}`}>{r.i2c_resets}</td>
                  <td className="py-2.5 text-right">{uptime?.byNode[r.node_id] ? pct(uptime.byNode[r.node_id].pct) : "--"}</td>
                  <td className="py-2.5 text-right text-[#cfc7b8]">{(r.last_seen_ms_ago / 1000).toFixed(1)} s ago</td>
                </tr>
              ))}
              {!pdrRows.length && (
                <tr>
                  <td colSpan={8} className="py-6 text-center text-[#9a9388]">
                    {data ? "No node statistics from the gateway yet." : <Loader2 className="inline h-4 w-4 animate-spin" />}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <p className="mt-3 text-xs text-[#8a8478]">I²C resets that keep rising mean a loose sensor wire on that node.</p>
      </section>

      <section className="mt-12 grid gap-12 md:grid-cols-2 md:gap-16">
        <div>
          <SectionTitle title="Gateway" />
          <ul className="mt-4 divide-y divide-[#34312b] border-y border-[#34312b] text-sm">
            {[
              ["Firmware", gw?.status.fw ?? "--"],
              ["Running for", gw?.status.uptime_s != null ? hms(gw.status.uptime_s) : "--"],
              ["Buffered (waiting to send)", fmt(gw?.status.buffered)],
              ["Dropped (buffer full)", fmt(gw?.status.dropped)],
              ["Last update", gw ? fmtDateTime(gw.updated_at) : "--"],
            ].map(([k, v]) => (
              <li key={k} className="flex justify-between py-3">
                <span className="text-[#cfc7b8]">{k}</span>
                <span className="font-medium tabular-nums">{v}</span>
              </li>
            ))}
          </ul>
          <div className="mt-5 flex flex-wrap gap-3">
            <Btn onClick={copy}>
              {copied ? <Check className="h-4 w-4 text-[#9bd1a0]" /> : <Copy className="h-4 w-4" />}
              Copy results table
            </Btn>
            <Btn
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                setMsg(null);
                try {
                  await control("test_alert");
                  setMsg("Test alert sent to Discord.");
                } catch (e) {
                  setMsg(`Failed: ${e instanceof Error ? e.message : e}`);
                } finally {
                  setBusy(false);
                }
              }}
            >
              {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <BellRing className="h-4 w-4" />}
              Test Discord alert
            </Btn>
          </div>
          {msg && <p className="mt-3 text-sm text-[#cfc7b8]">{msg}</p>}
        </div>

        <div>
          <SectionTitle title="Data gaps · 24 h" right={`> ${GAP_MS / 1000} s`} />
          <ul className="mt-4 max-h-72 divide-y divide-[#34312b] overflow-y-auto border-y border-[#34312b] text-sm">
            {(uptime?.gaps ?? []).slice(0, 50).map((g) => (
              <li key={`${g.node}-${g.from}`} className="flex justify-between gap-3 py-2.5">
                <span className="text-[#cfc7b8]">
                  <span className="text-[#9a9388]">{nodeName(g.node)}</span> {fmtDateTime(g.from)} → {fmtDateTime(g.to)}
                </span>
                <span className="tabular-nums text-[#f0b35a]">{dur((g.to - g.from) / 1000)}</span>
              </li>
            ))}
            {uptime && !uptime.gaps.length && <li className="py-6 text-center text-[#9a9388]">No gaps in the last 24 h.</li>}
            {!uptime && (
              <li className="py-6 text-center text-[#9a9388]">
                <Loader2 className="inline h-4 w-4 animate-spin" />
              </li>
            )}
          </ul>
        </div>
      </section>

      <p className="mt-8 text-xs leading-relaxed text-[#8a8478]">
        How it is measured — <b>Latency</b>: received_at (server) − device_ts (gateway clock) over the last readings · <b>Packet delivery</b>: received ÷ (received + missed) from the gateway&apos;s per-node
        counters · <b>Uptime</b>: 1 − time without data for more than 30 s ÷ time observed · <b>AI accuracy</b>: AI score ÷ 20 rounded to stars, compared with the user&apos;s rating.
      </p>
    </div>
  );
}
