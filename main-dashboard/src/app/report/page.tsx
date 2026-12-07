"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Star, Loader2, RotateCw } from "lucide-react";
import { control, fmt, fmtDate, fmtDateTime, supabase, type Rating, type SleepReport } from "@/lib/api";
import { Btn, Header, SectionTitle } from "@/components/ui";

const TRIGGER: Record<string, string> = { button: "button on the device", web: "dashboard", cron: "daily schedule" };

function scoreColor(s: number | null) {
  if (s === null) return "#6d675c";
  if (s >= 70) return "#9bd1a0";
  if (s >= 50) return "#f0b35a";
  return "#ef8a7b";
}

function HourlyBars({ hourly, k, unit, digits = 0 }: { hourly: NonNullable<SleepReport["stats"]>["hourly"]; k: "hr" | "move" | "temp" | "noise"; unit: string; digits?: number }) {
  const entries = Object.entries(hourly ?? {}).sort(([a], [b]) => a.localeCompare(b));
  const vals = entries.map(([, v]) => v[k] ?? null);
  const max = Math.max(...vals.map((v) => v ?? 0), 0) || 1;
  if (!entries.length) return <p className="text-sm text-[#9a9388]">No hourly data.</p>;
  return (
    <div className="flex h-32 items-end gap-1.5">
      {entries.map(([h, v]) => {
        const val = v[k] ?? null;
        return (
          <div key={h} className="group relative flex h-full flex-1 flex-col justify-end" title={`${h} · ${val === null ? "--" : val.toFixed(digits)} ${unit}`}>
            <div className="rounded-t-[4px] bg-[#f1ebdf]/80 transition group-hover:bg-[#f0b35a]" style={{ height: `${val === null ? 0 : Math.max(3, (val / max) * 100)}%` }} />
            <span className="mt-1.5 text-center text-[10px] text-[#6d675c]">{h.slice(0, 2)}</span>
            <span className="pointer-events-none absolute -top-6 left-1/2 hidden -translate-x-1/2 whitespace-nowrap rounded border border-[#34312b] bg-[#1d1b17] px-1.5 py-0.5 text-[11px] group-hover:block">
              {val === null ? "--" : val.toFixed(digits)} {unit}
            </span>
          </div>
        );
      })}
    </div>
  );
}

function qualityColor(p: number) {
  if (p >= 80) return "#9bd1a0";
  if (p >= 50) return "#f0b35a";
  return "#ef8a7b";
}

function QualityBar({ label, pct }: { label: string; pct: number | undefined }) {
  const p = pct === undefined || pct === null ? null : Math.max(0, Math.min(100, Math.round(pct)));
  return (
    <div>
      <div className="flex items-baseline justify-between text-sm">
        <span className="text-[#cfc7b8]">{label}</span>
        <span className="font-medium tabular-nums" style={{ color: p === null ? "#6d675c" : qualityColor(p) }}>
          {p === null ? "--" : `${p}% of sleep time`}
        </span>
      </div>
      <div className="mt-2 h-2 rounded-full bg-[#2a2823]">
        {p !== null && <div className="h-2 rounded-full" style={{ width: `${p}%`, background: qualityColor(p) }} />}
      </div>
    </div>
  );
}

export default function ReportPage() {
  const [reports, setReports] = useState<SleepReport[] | null>(null);
  const [ratings, setRatings] = useState<Record<string, number>>({});
  const [openId, setOpenId] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);

  const load = async () => {
    const sb = supabase();
    const [r, u] = await Promise.all([
      sb.from("sleep_reports").select("*").order("night_date", { ascending: false }).limit(30),
      sb.from("user_ratings").select("night_date,rating"),
    ]);
    setReports((r.data ?? []) as SleepReport[]);
    setRatings(Object.fromEntries(((u.data ?? []) as Rating[]).map((x) => [x.night_date, x.rating])));
  };

  useEffect(() => {
    let alive = true;
    const sb = supabase();
    Promise.all([sb.from("sleep_reports").select("*").order("night_date", { ascending: false }).limit(30), sb.from("user_ratings").select("night_date,rating")]).then(([r, u]) => {
      if (!alive) return;
      setReports((r.data ?? []) as SleepReport[]);
      setRatings(Object.fromEntries(((u.data ?? []) as Rating[]).map((x) => [x.night_date, x.rating])));
    });
    const ch = sb
      .channel("reports")
      .on("postgres_changes", { event: "*", schema: "public", table: "sleep_reports" }, (p) => {
        const row = p.new as SleepReport;
        if (!row?.id) return;
        setReports((l) => [row, ...(l ?? []).filter((x) => x.id !== row.id)].sort((a, b) => b.night_date.localeCompare(a.night_date)));
      })
      .subscribe();
    return () => {
      alive = false;
      sb.removeChannel(ch);
    };
  }, []);

  const report = reports?.find((r) => r.id === openId) ?? reports?.[0] ?? null;
  const isLatest = !!report && report.id === reports?.[0]?.id;
  const s = report?.stats ?? {};
  const rating = report ? ratings[report.night_date] ?? null : null;

  const act = async (key: string, fn: () => Promise<unknown>, done: string) => {
    setBusy(key);
    setMsg(null);
    try {
      await fn();
      setMsg(done);
      await load();
    } catch (e) {
      setMsg(`Failed: ${e instanceof Error ? e.message : e}`);
    } finally {
      setBusy(null);
    }
  };

  return (
    <div>
      <Header title="Morning report" right={report ? <span>Analysed {fmtDateTime(report.created_at)} · by {TRIGGER[report.trigger ?? ""] ?? report.trigger}</span> : undefined} />

      {reports === null && <Loader2 className="mt-10 h-5 w-5 animate-spin text-[#9a9388]" />}
      {reports && !reports.length && (
        <p className="mt-10 border-t border-[#34312b] pt-10 text-[#cfc7b8]">
          No report yet. Press <b>I&apos;m awake</b> on the{" "}
          <Link href="/" className="underline">
            Live
          </Link>{" "}
          page, hold the button on the device, or wait for the daily run.
        </p>
      )}

      {report && (
        <>
          <section className="mt-10 grid gap-12 border-t border-[#34312b] pt-10 md:grid-cols-[1.6fr_1fr] md:gap-16">
            <div>
              <p className="text-sm font-medium text-[#b3ab9c]">
                Night of {fmtDate(report.night_date)} · sleep score
              </p>
              <div className="mt-3 flex items-baseline gap-2">
                <span className="text-7xl font-semibold tabular-nums tracking-tight" style={{ color: scoreColor(report.score) }}>
                  {report.score ?? "--"}
                </span>
                <span className="text-lg text-[#b3ab9c]">/ 100</span>
              </div>
              <p className="mt-5 max-w-xl text-base leading-relaxed text-[#cfc7b8]">{report.summary}</p>
            </div>

            <div>
              <p className="text-sm font-medium text-[#b3ab9c]">Fan for next night</p>
              <div className="mt-3 flex items-baseline gap-1.5 border-b border-[#34312b] pb-4">
                <span className="text-5xl font-semibold tabular-nums">{fmt(report.fan_level_next_night)}</span>
                <span className="text-base text-[#b3ab9c]">% · set by AI</span>
              </div>
              <p className="mt-4 whitespace-pre-line text-sm leading-relaxed text-[#cfc7b8]">{report.advice}</p>
            </div>
          </section>

          <section className="mt-12 grid grid-cols-2 divide-[#34312b] border-y border-[#34312b] md:grid-cols-4 md:divide-x">
            {[
              ["In bed", `${s.bed_time_th ?? "--"} – ${s.wake_time_th ?? "--"}`, s.hours_in_bed != null ? `${s.hours_in_bed.toFixed(1)} h` : ""],
              ["Woke up", `${fmt(s.awakenings)}`, "times during the night"],
              ["Heart rate", `${fmt(s.hr_avg)}`, `BPM avg · ${fmt(s.hr_min)}–${fmt(s.hr_max)}`],
              ["Room", `${fmt(s.temp_avg, 1)}°C`, `max ${fmt(s.temp_max, 1)}°C · ${fmt(s.hum_avg)}% RH · ${fmt(s.brightness_pct_avg)}% bright`],
            ].map(([label, value, sub]) => (
              <div key={label} className="py-6 md:px-6 md:first:pl-0 md:last:pr-0">
                <div className="text-sm font-medium">{label}</div>
                <div className="mt-2 text-3xl font-semibold tabular-nums tracking-tight">{value}</div>
                <div className="mt-1 text-sm text-[#b3ab9c]">{sub}</div>
              </div>
            ))}
          </section>

          <section className="mt-12">
            <SectionTitle
              title="Data quality"
              right={
                s.sleep_start_source === "button" ? (
                  <span className="text-[#9bd1a0]">Sleep period from the Start sleep button ✓</span>
                ) : s.sleep_start_source === "auto" ? (
                  <span className="text-[#f0b35a]">Sleep period guessed by the system</span>
                ) : undefined
              }
            />
            <div className="mt-5 grid gap-x-12 gap-y-5 md:grid-cols-2">
              <QualityBar label="Heart rate measured" pct={s.data_quality?.hr_valid_pct} />
              <QualityBar label="Movement measured" pct={s.data_quality?.movement_valid_pct} />
            </div>
            {Math.min(s.data_quality?.hr_valid_pct ?? 100, s.data_quality?.movement_valid_pct ?? 100) < 50 && (
              <p className="mt-4 text-sm text-[#ef8a7b]">Data is incomplete — the score may be inaccurate.</p>
            )}
          </section>

          <section className="mt-12 grid gap-x-12 gap-y-10 md:grid-cols-2">
            <div>
              <SectionTitle title="Movement by hour" right="m/s²" />
              <div className="mt-5">
                <HourlyBars hourly={s.hourly} k="move" unit="m/s²" digits={2} />
              </div>
            </div>
            <div>
              <SectionTitle title="Heart rate by hour" right="BPM" />
              <div className="mt-5">
                <HourlyBars hourly={s.hourly} k="hr" unit="BPM" />
              </div>
            </div>
          </section>

          <section className="mt-12 grid gap-12 border-t border-[#34312b] pt-10 md:grid-cols-[1.6fr_1fr] md:gap-16">
            <div>
              <SectionTitle title="How did you sleep?" />
              {isLatest ? (
                <>
                  <div className="mt-4 flex gap-1" role="radiogroup" aria-label="Rate your sleep">
                    {[1, 2, 3, 4, 5].map((i) => (
                      <button
                        key={i}
                        role="radio"
                        aria-checked={rating === i}
                        aria-label={`${i} stars`}
                        disabled={busy !== null}
                        onClick={() => act("rate", () => control("rating", i), `Saved ${i} star${i > 1 ? "s" : ""}.`)}
                        className="p-1 disabled:opacity-50"
                      >
                        <Star className={`h-8 w-8 ${rating !== null && i <= rating ? "fill-[#f0b35a] text-[#f0b35a]" : "text-[#6d675c] hover:text-[#b3ab9c]"}`} />
                      </button>
                    ))}
                  </div>
                  <p className="mt-2 text-sm text-[#9a9388]">Your rating is compared with the AI score to measure its accuracy.</p>
                </>
              ) : (
                <p className="mt-4 text-sm text-[#9a9388]">{rating ? `You rated this night ${rating} / 5.` : "Ratings can be given for the latest night only."}</p>
              )}
            </div>
            <div className="flex flex-col gap-3">
              <Btn disabled={busy !== null} onClick={() => act("force", () => control("wake", "force"), "Re-analysed the latest night.")}>
                {busy === "force" ? <Loader2 className="h-4 w-4 animate-spin" /> : <RotateCw className="h-4 w-4" />}
                Analyse again
              </Btn>
              {msg && <p className="text-sm text-[#cfc7b8]">{msg}</p>}
              <p className="text-xs text-[#8a8478]">Model: {report.model ?? "--"}</p>
            </div>
          </section>

          {reports!.length > 1 && (
            <section className="mt-12">
              <SectionTitle title="Previous nights" />
              <ul className="mt-4 divide-y divide-[#34312b] border-y border-[#34312b]">
                {reports!.map((r) => (
                  <li key={r.id}>
                    <button onClick={() => setOpenId(r.id)} className={`flex w-full items-center justify-between py-3 text-left text-sm hover:text-[#f1ebdf] ${r.id === report.id ? "text-[#f1ebdf]" : "text-[#cfc7b8]"}`}>
                      <span>
                        {fmtDate(r.night_date)}
                        {ratings[r.night_date] && <span className="ml-3 text-[#f0b35a]">{"★".repeat(ratings[r.night_date])}</span>}
                      </span>
                      <span className="font-medium tabular-nums" style={{ color: scoreColor(r.score) }}>
                        {r.score ?? "--"}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}
    </div>
  );
}
