"use client";

import { useMemo, useState, type ReactNode } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Fan, Power, Sunrise, Loader2, Moon, X } from "lucide-react";
import { control, ago, brightness, fmt, fmtTime, nodeName, tsOf, GATEWAY_STALE_MS, SLEEP_START_VALID_MS, type Telemetry } from "@/lib/api";
import { useDashboard, useNow } from "@/lib/hooks";
import { Btn, Header, LineChart, Metric, Segmented, SectionTitle, StatusLine, Warning } from "@/components/ui";

const MAX_HISTORY = 30;

function bedState(r: Telemetry | null, online: boolean) {
  if (!r) return { label: "No data", note: "Waiting for the first telemetry message from the ESP32 gateway.", color: "#6d675c" };
  if (!online) return { label: "Offline", note: "The sensor node stopped reporting. Values below are the last ones received.", color: "#6d675c" };
  if (!r.finger) return { label: "Out of bed", note: "No one detected on the sensor.", color: "#ef8a7b" };
  if (r.move_avg > 0.1) return { label: "Moving", note: "Movement detected in bed — likely light sleep or turning over.", color: "#f0b35a" };
  return { label: "Sleeping", note: "Lying still with a steady heart rate.", color: "#8fb0e8" };
}

function lightNote(pct: number | null) {
  if (pct === null) return "No reading";
  if (pct < 10) return "Dark";
  if (pct < 40) return "Dim";
  return "Lights on";
}

function noiseNote(r: Telemetry | null) {
  if (!r) return "No reading";
  if (r.noise_max > 600) return "Sudden loud sound";
  if (r.noise_avg < 60) return "Quiet";
  if (r.noise_avg < 200) return "Some noise";
  return "Loud";
}

export default function LivePage() {
  const now = useNow();
  const { data, error, realtime, refresh } = useDashboard();
  const [picked, setPicked] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<ReactNode>(null);
  const [wakeMsg, setWakeMsg] = useState<ReactNode>(null);
  const router = useRouter();

  const latest = useMemo(() => data?.latest ?? [], [data]);
  const byNode = useMemo(() => {
    const m = new Map<number, Telemetry>();
    for (const r of latest) if (!m.has(r.node_id)) m.set(r.node_id, r);
    return m;
  }, [latest]);
  const nodeIds = useMemo(() => [...byNode.keys()].sort((a, b) => a - b), [byNode]);
  const defaultNode = nodeIds.find((id) => id > 0 && !byNode.get(id)?.simulated) ?? nodeIds[0] ?? null;
  const nodeId = picked !== null && byNode.has(picked) ? picked : defaultNode;
  const row = nodeId !== null ? byNode.get(nodeId) ?? null : null;

  const gw = data?.status?.[0] ?? null;
  const settings = data?.settings ?? null;
  const gwOnline = !!gw && now !== null && now - new Date(gw.updated_at).getTime() < GATEWAY_STALE_MS;
  const rowAge = row && now !== null ? now - new Date(row.received_at).getTime() : null;
  const nodeOnline = !!row && row.online && rowAge !== null && rowAge < GATEWAY_STALE_MS;
  const state = bedState(row, nodeOnline);
  const fanStopped = gw?.status?.fan_stopped ?? false;
  const mode = settings?.mode ?? gw?.status?.mode ?? "auto";

  const hrHistory = useMemo(
    () =>
      latest
        .filter((r) => r.node_id === nodeId && r.hr > 0)
        .slice(0, MAX_HISTORY)
        .reverse()
        .map((r) => ({ t: tsOf(r), v: r.hr })),
    [latest, nodeId],
  );

  const sleepStartMs = settings?.sleep_start ? new Date(settings.sleep_start).getTime() : null;
  const sleepActive = sleepStartMs !== null && now !== null && now - sleepStartMs < SLEEP_START_VALID_MS;

  const run = async (key: string, fn: () => Promise<ReactNode | void>) => {
    setBusy(key);
    setMsg(null);
    try {
      const m = await fn();
      setMsg(m ?? "Command sent — the gateway applies it within ~5 s.");
      refresh();
    } catch (e) {
      setMsg(<span className="text-[#ef8a7b]">Failed: {e instanceof Error ? e.message : String(e)}</span>);
    } finally {
      setBusy(null);
    }
  };

  // "I'm awake": the AI takes 10–50 s, then one of 4 outcomes.
  const wake = async (force = false) => {
    setBusy("wake");
    setMsg(null);
    setWakeMsg(null);
    try {
      const r = await control("wake", force ? "force" : undefined);
      const reason = String(r.reason ?? "");
      if (r.skipped && reason.includes("already")) {
        setWakeMsg(
          <>
            Tonight was already analysed.{" "}
            <button className="underline" onClick={() => wake(true)}>
              Analyse again
            </button>{" "}
            ·{" "}
            <Link href="/report" className="underline">
              Open the report
            </Link>
          </>,
        );
      } else if (r.skipped && reason.includes("not enough")) {
        setWakeMsg(<span className="text-[#f0b35a]">Not enough sleep data — wear the sensor for a while before pressing this.</span>);
      } else if (r.skipped) {
        setWakeMsg(<span className="text-[#f0b35a]">Not analysed: {reason || "skipped"}</span>);
      } else {
        setWakeMsg(<span className="text-[#9bd1a0]">Analysis done — sleep score {String(r.score ?? "--")}. Opening the report…</span>);
        setTimeout(() => router.push("/report"), 1500);
      }
      refresh();
    } catch {
      setWakeMsg(
        <span className="text-[#ef8a7b]">
          The AI did not respond (it can be busy at peak times).{" "}
          <button className="underline" onClick={() => wake(force)}>
            Try again
          </button>
        </span>,
      );
    } finally {
      setBusy(null);
    }
  };

  const sensorIssues: string[] = [];
  // The node can keep sending while a sensor on it is dead (loose wire), so check the latest row.
  if (row && row.node_id > 0) {
    if (!row.max_ok) sensorIssues.push("Heart-rate sensor (MAX30102) is not working — check the wire at the wrist");
    if (!row.mpu_ok) sensorIssues.push("Motion sensor (MPU6050) is not working — check the wire at the wrist");
  }
  if (row && gwOnline && row.temp === null) sensorIssues.push("Temperature sensor (DHT11) cannot be read");

  const hr = row && row.hr > 0 ? row.hr : null;
  const fanActual = row?.fan_level ?? null;

  let nodeStatus = "Waiting for device data";
  if (row && now !== null) nodeStatus = nodeOnline ? `${nodeName(row.node_id)} live · updated ${ago(row.received_at, now)}` : `${nodeName(row.node_id)} · no data for ${ago(row.received_at, now).replace(" ago", "")}`;

  return (
    <div>
      <Header
        title="Sleep monitor"
        right={
          <>
            <StatusLine on={gwOnline}>{gw ? `Gateway ${gwOnline ? "online" : "offline"}${gw.status.fw ? ` · fw ${gw.status.fw}` : ""}` : error ? "Backend unreachable" : "Connecting…"}</StatusLine>
            <StatusLine on={nodeOnline} warn={!row}>
              {nodeStatus}
            </StatusLine>
          </>
        }
      />

      {nodeIds.length > 1 && (
        <div className="mt-6 flex flex-wrap items-center gap-3 text-sm text-[#9a9388]">
          <span>Node</span>
          <Segmented
            options={nodeIds.map((id) => ({ value: id, label: `${nodeName(id)}${byNode.get(id)?.simulated ? " (sim)" : ""}` }))}
            value={nodeId ?? nodeIds[0]}
            onChange={setPicked}
          />
        </div>
      )}

      {(sensorIssues.length > 0 || (gw?.status?.buffered ?? 0) > 5) && (
        <div className="mt-6 space-y-2">
          {sensorIssues.map((s) => (
            <Warning key={s}>{s}. Its reading shows -- until it recovers.</Warning>
          ))}
          {(gw?.status?.buffered ?? 0) > 5 && <Warning>Gateway is sending {gw!.status.buffered} buffered readings saved while the connection was down.</Warning>}
        </div>
      )}

      {/* State + controls */}
      <section className="mt-10 grid gap-12 border-t border-[#34312b] pt-10 md:grid-cols-[1.6fr_1fr] md:gap-16">
        <div>
          <p className="text-sm font-medium text-[#b3ab9c]">Current state</p>
          <h2 className="mt-3 text-5xl font-semibold leading-tight tracking-tight transition-colors duration-700 md:text-6xl" style={{ color: state.color }}>
            {state.label}
          </h2>
          <p className="mt-4 max-w-md text-base leading-relaxed text-[#cfc7b8]">{state.note}</p>

          <dl className="mt-8 flex gap-12">
            <div>
              <dt className="text-sm text-[#b3ab9c]">Movement</dt>
              <dd className="mt-1 text-lg font-medium tabular-nums">
                {row && row.mpu_ok !== false ? fmt(row.move_avg, 2) : "--"} <span className="text-sm font-normal text-[#b3ab9c]">m/s²</span>
              </dd>
            </div>
            <div>
              <dt className="text-sm text-[#b3ab9c]">Bed occupancy</dt>
              <dd className="mt-1 text-lg font-medium">{row ? (row.finger ? "In bed" : "Empty") : "--"}</dd>
            </div>
          </dl>

          <div className="mt-10 border-t border-[#34312b] pt-6">
            <Btn primary className="w-full px-6 py-4 text-base sm:w-auto" disabled={busy !== null} onClick={() => run("sleep", () => control("sleep_start").then(() => "Sleep start saved — the AI will only use data from now on."))}>
              {busy === "sleep" ? <Loader2 className="h-5 w-5 animate-spin" /> : <Moon className="h-5 w-5" />}
              {sleepActive ? "Start sleep again" : "Start sleep"}
            </Btn>
            <p className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-[#b3ab9c]">
              {sleepActive ? (
                <>
                  <span>
                    Sleep started at <b className="font-semibold text-[#f1ebdf]">{fmtTime(sleepStartMs!)}</b>
                  </span>
                  <button
                    className="inline-flex items-center gap-1 text-[#9a9388] underline hover:text-[#f1ebdf] disabled:opacity-40"
                    disabled={busy !== null}
                    onClick={() => run("sleep", () => control("sleep_start", "clear").then(() => "Sleep start cleared — the system will guess the sleep period."))}
                  >
                    <X className="h-3.5 w-3.5" />
                    Cancel
                  </button>
                </>
              ) : (
                <span>Not started. Press it when you go to bed, then press I&apos;m awake in the morning.</span>
              )}
            </p>
          </div>
        </div>

        <div>
          <p className="text-sm font-medium text-[#b3ab9c]">Fan</p>
          <ul className="mt-3 divide-y divide-[#34312b] border-y border-[#34312b]">
            <li className="flex items-center justify-between py-4">
              <span className="text-base">Speed now</span>
              <span className={`text-sm font-medium ${fanActual ? "text-[#9bd1a0]" : "text-[#9a9388]"}`}>{fanActual === null ? "--" : `${fanActual}%`}</span>
            </li>
            <li className="flex items-center justify-between py-4">
              <span className="text-base">Mode</span>
              <span className="text-sm font-medium text-[#cfc7b8]">
                {mode === "auto" ? `Auto · AI ${fmt(settings?.ai_fan_level)}%` : `Manual · ${fmt(settings?.fan_level)}%`}
              </span>
            </li>
            <li className="flex items-center justify-between py-4">
              <span className="text-base">Status</span>
              <span className={`text-sm font-medium ${fanStopped ? "text-[#f0b35a]" : "text-[#9a9388]"}`}>{gw ? (fanStopped ? "Stopped" : "Running") : "--"}</span>
            </li>
          </ul>

          <div className="mt-5 flex gap-3">
            <Btn primary className="flex-1" disabled={busy !== null || !gw} onClick={() => run("fan", () => control(fanStopped ? "resume" : "stop").then(() => undefined))}>
              {busy === "fan" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Power className="h-4 w-4" />}
              {fanStopped ? "Resume fan" : "Stop fan"}
            </Btn>
            <Btn className="flex-1" disabled={busy !== null} onClick={() => wake()}>
              {busy === "wake" ? <Loader2 className="h-4 w-4 animate-spin" /> : <Sunrise className="h-4 w-4" />}
              I&apos;m awake
            </Btn>
          </div>
          {busy === "wake" && <p className="mt-3 text-sm text-[#cfc7b8]">Analysing your night… this takes 10–50 s.</p>}
          {wakeMsg && busy !== "wake" && <p className="mt-3 text-sm text-[#cfc7b8]">{wakeMsg}</p>}

          <div className="mt-5 flex items-center justify-between gap-3">
            <Segmented
              options={[
                { value: "auto", label: "Auto (AI)" },
                { value: "manual", label: "Manual" },
              ]}
              value={mode}
              onChange={(v) => run("mode", () => control("mode", v).then(() => undefined))}
            />
            <Fan className="h-4 w-4 text-[#9a9388]" />
          </div>
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            key={settings?.fan_level}
            defaultValue={settings?.fan_level ?? 0}
            disabled={mode !== "manual" || busy !== null}
            aria-label="Manual fan speed"
            onPointerUp={(e) => run("level", () => control("fan_level", Number((e.target as HTMLInputElement).value)).then(() => undefined))}
            onKeyUp={(e) => run("level", () => control("fan_level", Number((e.target as HTMLInputElement).value)).then(() => undefined))}
            className="mt-4 w-full accent-[#f0b35a] disabled:opacity-40"
          />
          <p className="mt-1 text-xs text-[#8a8478]">{mode === "manual" ? `Manual speed ${fmt(settings?.fan_level)}%` : "Switch to Manual to set the speed yourself"}</p>
          {msg && <p className="mt-3 text-sm text-[#cfc7b8]">{msg}</p>}
        </div>
      </section>

      {/* Metrics */}
      <section className="mt-12 grid grid-cols-1 divide-y divide-[#34312b] border-y border-[#34312b] sm:grid-cols-2 md:grid-cols-4 md:divide-x md:divide-y-0">
        <Metric label="Heart rate" sensor="MAX30102" value={fmt(hr)} unit="BPM" sub={!row ? "No reading" : row.finger ? (hr ? "Finger detected" : "Finding pulse…") : "No finger"} tone={hr !== null && (hr < 40 || hr > 120) ? "bad" : undefined} />
        <Metric label="Room temperature" sensor="DHT11" value={fmt(row?.temp, 1)} unit="°C" sub={`Humidity ${row?.hum == null ? "--" : `${fmt(row.hum)}%`}`} tone={row?.temp != null && row.temp > 30 ? "warn" : undefined} />
        <Metric label="Ambient light" sensor="KY-018" value={fmt(brightness(row?.light))} unit="% bright" sub={lightNote(brightness(row?.light))} />
        <Metric label="Noise level" sensor="KY-037" value={fmt(row?.noise_avg)} unit="p-p" sub={noiseNote(row)} tone={row && row.noise_max > 600 ? "warn" : undefined} />
      </section>

      {/* Heart rate trend */}
      <section className="mt-12">
        <SectionTitle title="Heart rate trend" right={`Last ${MAX_HISTORY} readings · BPM`} />
        <div className="mt-5 border-b border-[#34312b] pb-2">
          <LineChart data={hrHistory} unit="BPM" lo={40} hi={120} empty="No heart rate data received yet." />
        </div>
        <p className="mt-3 text-xs text-[#8a8478]">{realtime ? "Live via Supabase Realtime" : "Refreshing every 5 s"}</p>
      </section>
    </div>
  );
}
