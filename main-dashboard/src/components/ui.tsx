"use client";

import { useRef, useState, type ReactNode } from "react";
import { fmtTime } from "@/lib/api";

// Palette of the original "Sleep monitor" design
export const C = {
  bg: "#14130f",
  ink: "#f1ebdf",
  ink2: "#cfc7b8",
  sub: "#b3ab9c",
  muted: "#9a9388",
  faint: "#6d675c",
  line: "#34312b",
  amber: "#f0b35a",
  blue: "#8fb0e8",
  red: "#ef8a7b",
  green: "#9bd1a0",
};

export function Header({ title, right }: { title: string; right?: ReactNode }) {
  return (
    <header className="flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
      <div>
        <p className="text-sm font-medium text-[#f0b35a]">Smart Sleep Cycle &amp; Wake-up Assistant</p>
        <h1 className="mt-1 text-3xl font-semibold tracking-tight md:text-4xl">{title}</h1>
      </div>
      {right && <div className="flex flex-col gap-1.5 text-sm text-[#b3ab9c] sm:items-end">{right}</div>}
    </header>
  );
}

export function Dot({ on, warn }: { on: boolean; warn?: boolean }) {
  return <span className={`h-2 w-2 shrink-0 rounded-full ${warn ? "bg-[#f0b35a]" : on ? "bg-[#9bd1a0]" : "bg-[#ef8a7b]"}`} aria-hidden />;
}

export function StatusLine({ on, warn, children }: { on: boolean; warn?: boolean; children: ReactNode }) {
  return (
    <span className="flex items-center gap-2">
      <Dot on={on} warn={warn} />
      {children}
    </span>
  );
}

export function Metric({ label, sensor, value, unit, sub, tone }: { label: string; sensor: string; value: string; unit: string; sub: ReactNode; tone?: "ok" | "warn" | "bad" }) {
  const toneCls = tone === "bad" ? "text-[#ef8a7b]" : tone === "warn" ? "text-[#f0b35a]" : "text-[#b3ab9c]";
  return (
    <div className="py-6 md:px-6 md:first:pl-0 md:last:pr-0">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-medium text-[#f1ebdf]">{label}</span>
        <span className="text-xs text-[#8a8478]">{sensor}</span>
      </div>
      <div className="mt-3 flex items-baseline gap-1.5">
        <span className="text-5xl font-semibold tabular-nums tracking-tight">{value}</span>
        <span className="text-base text-[#b3ab9c]">{unit}</span>
      </div>
      <p className={`mt-2 text-sm ${toneCls}`}>{sub}</p>
    </div>
  );
}

export function SectionTitle({ title, right }: { title: string; right?: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4">
      <h3 className="text-xl font-semibold">{title}</h3>
      {right && <span className="text-sm text-[#9a9388]">{right}</span>}
    </div>
  );
}

export function Warning({ children }: { children: ReactNode }) {
  return (
    <div role="alert" className="flex items-start gap-3 border-l-2 border-[#ef8a7b] bg-[#ef8a7b]/10 px-4 py-3 text-sm text-[#f1ebdf]">
      {children}
    </div>
  );
}

export function Btn({ children, onClick, disabled, primary, className = "" }: { children: ReactNode; onClick?: () => void; disabled?: boolean; primary?: boolean; className?: string }) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className={`flex items-center justify-center gap-2 rounded-md px-4 py-3 text-sm font-semibold transition disabled:cursor-not-allowed ${
        primary
          ? "bg-[#f1ebdf] text-[#14130f] hover:bg-white disabled:bg-[#2a2823] disabled:text-[#8a8478]"
          : "border border-[#4a463d] hover:border-[#9a9388] disabled:border-[#2a2823] disabled:text-[#8a8478]"
      } ${className}`}
    >
      {children}
    </button>
  );
}

export function Segmented<T extends string | number>({ options, value, onChange }: { options: { value: T; label: string }[]; value: T; onChange: (v: T) => void }) {
  return (
    <div className="inline-flex rounded-md border border-[#34312b] p-0.5 text-sm">
      {options.map((o) => (
        <button
          key={String(o.value)}
          onClick={() => onChange(o.value)}
          className={`rounded px-3 py-1.5 transition ${o.value === value ? "bg-[#2a2823] text-[#f1ebdf]" : "text-[#9a9388] hover:text-[#cfc7b8]"}`}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export interface Pt {
  t: number;
  v: number | null;
}

function niceTicks(lo: number, hi: number, n = 3): number[] {
  const span = hi - lo || 1;
  const raw = span / (n + 1);
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v < hi; v += step) if (v > lo) out.push(+v.toFixed(6));
  return out.slice(0, 5);
}

/**
 * Line chart in the original style: thin cream line, dashed grid, amber dot on the latest value.
 * One measure per chart. Hover shows time + value. `spans` shades periods (e.g. in bed).
 */
export function LineChart({
  data,
  unit,
  digits = 0,
  lo,
  hi,
  height = 176,
  spans,
  xDomain,
  empty = "No data in this period.",
}: {
  data: Pt[];
  unit: string;
  digits?: number;
  lo?: number;
  hi?: number;
  height?: number;
  spans?: [number, number][];
  xDomain?: [number, number];
  empty?: string;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ t: number; v: number } | null>(null);
  const pts = data.filter((d) => d.v !== null) as { t: number; v: number }[];
  if (pts.length < 2) {
    return (
      <div className="flex items-center justify-center text-sm text-[#9a9388]" style={{ height }}>
        {pts.length === 0 ? empty : "Waiting for more readings to draw the trend…"}
      </div>
    );
  }

  const W = 600;
  const H = 180;
  const padY = 14;
  const vMin = Math.min(...pts.map((p) => p.v));
  const vMax = Math.max(...pts.map((p) => p.v));
  const yLo = lo ?? vMin - (vMax - vMin) * 0.15 - (vMax === vMin ? 1 : 0);
  const yHi = hi ?? vMax + (vMax - vMin) * 0.15 + (vMax === vMin ? 1 : 0);
  const [t0, t1] = xDomain ?? [data[0].t, data[data.length - 1].t];
  const x = (t: number) => ((t - t0) / (t1 - t0 || 1)) * W;
  const y = (v: number) => H - padY - ((Math.min(yHi, Math.max(yLo, v)) - yLo) / (yHi - yLo || 1)) * (H - padY * 2);
  const grid = niceTicks(yLo, yHi);

  // break the line where values are null (gaps)
  let d = "";
  let pen = false;
  for (const p of data) {
    if (p.v === null) {
      pen = false;
      continue;
    }
    d += `${pen ? "L" : "M"}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)} `;
    pen = true;
  }
  const last = pts[pts.length - 1];

  const onMove = (e: React.MouseEvent) => {
    const box = ref.current?.getBoundingClientRect();
    if (!box) return;
    const t = t0 + ((e.clientX - box.left) / box.width) * (t1 - t0);
    let best = pts[0];
    for (const p of pts) if (Math.abs(p.t - t) < Math.abs(best.t - t)) best = p;
    setHover(best);
  };

  return (
    <div className="relative pr-10">
      <div className="relative" ref={ref} onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} className="w-full overflow-visible" style={{ height }} preserveAspectRatio="none">
          {spans?.map(([a, b], i) => (
            <rect key={i} x={x(a)} y={0} width={Math.max(0, x(b) - x(a))} height={H} fill="#8fb0e8" fillOpacity={0.07} />
          ))}
          {grid.map((g) => (
            <line key={g} x1={0} x2={W} y1={y(g)} y2={y(g)} stroke="#34312b" strokeWidth={1} strokeDasharray="3 5" vectorEffect="non-scaling-stroke" />
          ))}
          <path d={d} fill="none" stroke="#f1ebdf" strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        </svg>
        <span
          className="absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[#f0b35a]"
          style={{ left: `${(x(last.t) / W) * 100}%`, top: `${(y(last.v) / H) * 100}%` }}
        />
        {hover && (
          <>
            <div className="pointer-events-none absolute top-0 w-px bg-[#6d675c]" style={{ left: `${(x(hover.t) / W) * 100}%`, height }} />
            <span
              className="pointer-events-none absolute h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-[#14130f] bg-[#f1ebdf]"
              style={{ left: `${(x(hover.t) / W) * 100}%`, top: `${(y(hover.v) / H) * 100}%` }}
            />
            <div
              className="pointer-events-none absolute z-10 -translate-x-1/2 whitespace-nowrap rounded-md border border-[#34312b] bg-[#1d1b17] px-2.5 py-1.5 text-xs shadow-lg"
              style={{ left: `${Math.min(88, Math.max(12, (x(hover.t) / W) * 100))}%`, top: -38 }}
            >
              <span className="text-[#9a9388]">{fmtTime(hover.t, true)}</span>{" "}
              <span className="font-medium text-[#f1ebdf]">
                {hover.v.toFixed(digits)} {unit}
              </span>
            </div>
          </>
        )}
        {grid.map((g) => (
          <span key={g} className="absolute -right-10 -translate-y-1/2 text-xs tabular-nums text-[#9a9388]" style={{ top: `${(y(g) / H) * 100}%` }}>
            {Number.isInteger(g) ? g : g.toFixed(digits || 1)}
          </span>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-xs text-[#6d675c]">
        <span>{fmtTime(t0)}</span>
        <span>{fmtTime((t0 + t1) / 2)}</span>
        <span>{fmtTime(t1)}</span>
      </div>
    </div>
  );
}
