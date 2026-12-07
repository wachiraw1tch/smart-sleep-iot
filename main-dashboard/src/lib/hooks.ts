"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { fetchDashboard, supabase, type DashboardData, type Telemetry } from "./api";

export function useNow(intervalMs = 1000): number | null {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const first = setTimeout(() => setNow(Date.now()), 0);
    const t = setInterval(() => setNow(Date.now()), intervalMs);
    return () => {
      clearTimeout(first);
      clearInterval(t);
    };
  }, [intervalMs]);
  return now;
}

/**
 * Everything the Live/System pages need.
 * - GET /api/data every 5 s (the gateway uploads every 5 s)
 * - Supabase Realtime: new telemetry rows are pushed in instantly,
 *   gateway_status / settings changes trigger an immediate refetch.
 */
export function useDashboard() {
  const [data, setData] = useState<DashboardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [realtime, setRealtime] = useState(false);
  const alive = useRef(true);

  const refresh = useCallback(async () => {
    try {
      const d = await fetchDashboard();
      if (!alive.current) return;
      setData(d);
      setError(d.error);
    } catch (e) {
      if (alive.current) setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  useEffect(() => {
    alive.current = true;
    const first = setTimeout(refresh, 0);
    const poll = setInterval(refresh, 5000);
    const sb = supabase();
    const ch = sb
      .channel("live")
      .on("postgres_changes", { event: "INSERT", schema: "public", table: "telemetry" }, (p) => {
        const row = p.new as Telemetry;
        setData((d) => (d ? { ...d, latest: [row, ...d.latest.filter((r) => r.id !== row.id)].slice(0, 300) } : d));
      })
      .on("postgres_changes", { event: "*", schema: "public", table: "gateway_status" }, () => refresh())
      .on("postgres_changes", { event: "*", schema: "public", table: "settings" }, () => refresh())
      .subscribe((s) => alive.current && setRealtime(s === "SUBSCRIBED"));
    return () => {
      alive.current = false;
      clearTimeout(first);
      clearInterval(poll);
      sb.removeChannel(ch);
    };
  }, [refresh]);

  return { data, error, realtime, refresh };
}
