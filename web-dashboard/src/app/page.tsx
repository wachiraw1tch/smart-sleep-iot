"use client";
// หน้าดูข้อมูลแบบง่าย (dashboard หลักเป็นของเพื่อน) — ดึง /api/data ทุก 5 วิ
import { useEffect, useState } from "react";

type Row = Record<string, any>;
type Data = {
  latest: Row[];
  status: { device: string; updated_at: string; status: any }[];
  settings: Row | null;
  reports: Row[];
  ratings: Row[];
  latency: { samples: number; mean_ms: number; min_ms: number; max_ms: number } | null;
  error: string | null;
};

const th = (iso?: string | null) =>
  iso ? new Date(iso).toLocaleString("th-TH", { timeZone: "Asia/Bangkok", hour12: false }) : "-";

async function control(action: string, value?: unknown) {
  const res = await fetch("/api/control", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, value }),
  });
  return res.json();
}

export default function Page() {
  const [data, setData] = useState<Data | null>(null);
  const [msg, setMsg] = useState("");

  const load = async () => {
    try {
      setData(await (await fetch("/api/data", { cache: "no-store" })).json());
    } catch (e) {
      setMsg(String(e));
    }
  };
  useEffect(() => {
    load();
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, []);

  const act = async (action: string, value?: unknown) => {
    setMsg("กำลังส่ง...");
    const r = await control(action, value);
    setMsg(JSON.stringify(r));
    load();
  };

  if (!data) return <main className="p-6 text-sm">กำลังโหลด...</main>;

  const nodes = data.latest.filter((r) => r.node_id !== 0);
  const latestByNode = new Map<number, Row>();
  for (const r of nodes) if (!latestByNode.has(r.node_id)) latestByNode.set(r.node_id, r);
  const room = data.latest[0];
  const gw = data.status[0];
  const gwAge = gw ? (Date.now() - new Date(gw.updated_at).getTime()) / 1000 : null;

  return (
    <main className="mx-auto max-w-5xl p-4 text-sm leading-relaxed">
      <h1 className="text-2xl font-semibold">Smart Sleep — ข้อมูลระบบ</h1>
      {data.error && <p className="text-red-500">DB error: {data.error}</p>}

      <section className="mt-4">
        <h2 className="font-semibold">Gateway</h2>
        {gw ? (
          <p>
            {gwAge != null && gwAge < 30 ? "🟢 online" : "🔴 offline"} · อัปเดต {th(gw.updated_at)} · fw{" "}
            {gw.status?.fw} · uptime {gw.status?.uptime_s}s · buffer {gw.status?.buffered} · dropped{" "}
            {gw.status?.dropped} · พัดลม {gw.status?.fan_stopped ? "หยุด" : "ทำงาน"} · โหมด {gw.status?.mode}
          </p>
        ) : (
          <p>ยังไม่มีข้อมูลจาก gateway</p>
        )}
      </section>

      <section className="mt-4">
        <h2 className="font-semibold">Nodes (packet delivery)</h2>
        <table className="mt-1 w-full border-collapse">
          <thead>
            <tr className="text-left">
              <th>node</th><th>received</th><th>missed</th><th>delivery</th><th>duplicates</th><th>i2c resets</th><th>last seen</th>
            </tr>
          </thead>
          <tbody>
            {(gw?.status?.nodes ?? []).map((n: Row) => (
              <tr key={n.node_id}>
                <td>{n.node_id}</td>
                <td>{n.received}</td>
                <td>{n.missed}</td>
                <td>{n.received + n.missed ? ((100 * n.received) / (n.received + n.missed)).toFixed(2) + "%" : "-"}</td>
                <td>{n.duplicates}</td>
                <td>{n.i2c_resets}</td>
                <td>{(n.last_seen_ms_ago / 1000).toFixed(1)}s ago</td>
              </tr>
            ))}
          </tbody>
        </table>
        {data.latency && (
          <p className="mt-1">
            Latency (gateway → cloud, {data.latency.samples} แถว): mean {data.latency.mean_ms} ms · min{" "}
            {data.latency.min_ms} · max {data.latency.max_ms}
          </p>
        )}
      </section>

      <section className="mt-4">
        <h2 className="font-semibold">ค่าล่าสุด</h2>
        {[...latestByNode.values()].map((r) => (
          <p key={r.node_id}>
            Node {r.node_id}
            {r.simulated ? " (จำลอง)" : ""}: {r.online ? "🟢" : "🔴"} หัวใจ {r.hr || "-"} BPM · นิ้ว{" "}
            {r.finger ? "มี" : "ไม่มี"} · ขยับ {r.move_avg?.toFixed?.(3)} / {r.move_max?.toFixed?.(3)} · MAX{" "}
            {r.max_ok ? "OK" : "FAIL"} · MPU {r.mpu_ok ? "OK" : "FAIL"} · seq {r.seq}
          </p>
        ))}
        {room && (
          <p>
            ห้อง: {room.temp ?? "-"}°C · ความชื้น {room.hum ?? "-"}% · แสง {room.light} · เสียง {room.noise_avg}/
            {room.noise_max} · พัดลม {room.fan_level}% · {th(room.received_at)}
          </p>
        )}
      </section>

      <section className="mt-4">
        <h2 className="font-semibold">ควบคุม</h2>
        <p>
          โหมด {data.settings?.mode} · manual {data.settings?.fan_level}% · AI ตั้ง {data.settings?.ai_fan_level}%
        </p>
        <div className="mt-1 flex flex-wrap gap-2">
          <button className="rounded border px-2 py-1" onClick={() => act("stop")}>หยุดพัดลม</button>
          <button className="rounded border px-2 py-1" onClick={() => act("resume")}>เปิดพัดลมกลับ</button>
          <button className="rounded border px-2 py-1" onClick={() => act("mode", "auto")}>โหมด auto (AI)</button>
          <button className="rounded border px-2 py-1" onClick={() => act("mode", "manual")}>โหมด manual</button>
          {[0, 30, 60, 100].map((v) => (
            <button key={v} className="rounded border px-2 py-1" onClick={() => act("fan_level", v)}>
              manual {v}%
            </button>
          ))}
          <button className="rounded border px-2 py-1" onClick={() => act("sleep_start")}>เริ่มนอน</button>
          <button className="rounded border px-2 py-1" onClick={() => act("wake")}>ตื่นแล้ว (ให้ AI วิเคราะห์)</button>
          <button className="rounded border px-2 py-1" onClick={() => act("wake", "force")}>วิเคราะห์ใหม่</button>
        </div>
        {msg && <p className="mt-1 break-all text-xs opacity-70">{msg}</p>}
      </section>

      <section className="mt-4">
        <h2 className="font-semibold">รายงาน AI</h2>
        {data.reports.length === 0 && <p>ยังไม่มีรายงาน</p>}
        {data.reports.map((r) => {
          const rating = data.ratings.find((x) => x.night_date === r.night_date);
          return (
            <div key={r.id} className="mt-2 border-t pt-2">
              <p>
                <b>คืน {r.night_date}</b> · คะแนน AI {r.score}/100 · ผู้ใช้ให้ {rating ? `${rating.rating}/5` : "-"} ·
                พัดลมคืนถัดไป {r.fan_level_next_night}% · ({r.trigger}, {r.model})
              </p>
              <p>{r.summary}</p>
              <p className="whitespace-pre-line opacity-80">{r.advice}</p>
              <p className="mt-1">
                ให้คะแนนคืน {r.night_date} (แก้ได้ตลอด):{" "}
                {[1, 2, 3, 4, 5].map((v) => (
                  <button
                    key={v}
                    title={`${v}/5`}
                    className={`px-0.5 text-lg ${rating && v <= rating.rating ? "text-yellow-500" : "opacity-30"}`}
                    onClick={() => act("rating", { night_date: r.night_date, rating: v })}
                  >
                    ★
                  </button>
                ))}
              </p>
            </div>
          );
        })}
      </section>

      <section className="mt-4">
        <h2 className="font-semibold">ข้อมูลดิบ 20 แถวล่าสุด</h2>
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="text-left">
                <th>received</th><th>node</th><th>seq</th><th>hr</th><th>finger</th><th>move</th><th>temp</th><th>hum</th><th>light</th><th>noise</th><th>fan</th>
              </tr>
            </thead>
            <tbody>
              {data.latest.slice(0, 20).map((r) => (
                <tr key={r.id}>
                  <td>{th(r.received_at)}</td>
                  <td>{r.node_id}{r.simulated ? "*" : ""}</td>
                  <td>{r.seq}</td>
                  <td>{r.hr}</td>
                  <td>{r.finger ? "Y" : ""}</td>
                  <td>{r.move_avg?.toFixed?.(3)}</td>
                  <td>{r.temp}</td>
                  <td>{r.hum}</td>
                  <td>{r.light}</td>
                  <td>{r.noise_avg}/{r.noise_max}</td>
                  <td>{r.fan_level}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </main>
  );
}
