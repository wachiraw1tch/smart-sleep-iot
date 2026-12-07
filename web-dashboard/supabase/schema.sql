-- =====================================================================
-- Smart Sleep IoT — Supabase schema
-- วิธีใช้: Supabase -> SQL Editor -> New query -> วางทั้งไฟล์ -> Run (รันครั้งเดียว)
--
-- ความปลอดภัย (E5):
--   - ทุกตารางเปิด RLS และมีแค่ policy "อ่าน" สำหรับ anon (หน้าเว็บ/เพื่อน)
--   - ไม่มี policy เขียน -> เขียนได้เฉพาะฝั่ง server (Next.js API) ที่ใช้ secret key เท่านั้น
-- =====================================================================

-- ---------- ข้อมูลดิบจากเซนเซอร์ (M5: raw data) ----------
create table if not exists telemetry (
  id          bigint generated always as identity primary key,
  received_at timestamptz not null default now(),  -- เวลาที่ server ได้รับ (ใช้วัด latency)
  device_ts   timestamptz,                         -- เวลาที่ gateway บันทึก (null = gateway ยังไม่รู้เวลา)
  device      text not null default 'gateway-1',
  node_id     smallint not null,                   -- 0 = ค่าห้องอย่างเดียว (ยังไม่มี node)
  online      boolean,
  simulated   boolean default false,
  max_ok      boolean,
  mpu_ok      boolean,
  seq         integer,
  hr          smallint,                            -- 0 = ไม่มีค่า
  finger      boolean,                             -- มีคนนอน/สวมเซนเซอร์
  move_avg    real,
  move_max    real,
  temp        real,
  hum         real,
  light       integer,
  noise_avg   integer,
  noise_max   integer,
  fan_level   smallint
);
create index if not exists telemetry_received_idx on telemetry (received_at desc);
create index if not exists telemetry_node_idx on telemetry (node_id, received_at desc);

-- ---------- สถานะล่าสุดของ gateway (packet stats, buffer, fw) ----------
create table if not exists gateway_status (
  device     text primary key,
  updated_at timestamptz not null default now(),
  status     jsonb not null
);

-- ---------- คำสั่งจากเว็บ -> gateway (gateway อ่านทุก 5 วิ) ----------
create table if not exists settings (
  id           smallint primary key default 1 check (id = 1),
  mode         text not null default 'auto' check (mode in ('auto', 'manual')),
  fan_level    smallint not null default 0 check (fan_level between 0 and 100),     -- ใช้ตอน manual
  ai_fan_level smallint not null default 50 check (ai_fan_level between 0 and 100), -- AI ตั้งให้ (M4)
  stop_cmd     integer not null default 0,   -- ตัวนับ: เพิ่มขึ้น = สั่งหยุดพัดลม
  resume_cmd   integer not null default 0,   -- ตัวนับ: เพิ่มขึ้น = สั่งเปิดพัดลมกลับ
  sleep_start  timestamptz,                  -- เวลากดปุ่ม "เริ่มนอน" (AI ใช้ข้อมูลตั้งแต่ตอนนี้)
  updated_at   timestamptz not null default now()
);
insert into settings (id) values (1) on conflict (id) do nothing;
alter table settings add column if not exists sleep_start timestamptz;  -- สำหรับฐานข้อมูลที่สร้างไปก่อนแล้ว

-- ---------- ผลวิเคราะห์ของ AI หลังตื่น (M4) ----------
create table if not exists sleep_reports (
  id                   bigint generated always as identity primary key,
  night_date           date not null unique,     -- วันที่ของคืนนั้น (เวลาไทย)
  created_at           timestamptz not null default now(),
  trigger              text,                     -- button / web / cron
  score                smallint,                 -- 0-100
  summary              text,
  advice               text,
  fan_level_next_night smallint,                 -- AI ตัดสินใจ -> เขียนลง settings.ai_fan_level
  stats                jsonb,                    -- สถิติที่ส่งให้ AI
  model                text
);

-- ---------- คะแนนที่ผู้ใช้ให้เอง (ใช้วัดความแม่นของ AI) ----------
create table if not exists user_ratings (
  night_date date primary key,
  rating     smallint not null check (rating between 1 and 5),
  created_at timestamptz not null default now()
);

-- ---------- กันส่งแจ้งเตือนซ้ำ (M6) ----------
create table if not exists alerts (
  key        text primary key,
  last_sent  timestamptz not null default now()
);

-- ---------- RLS ----------
alter table telemetry      enable row level security;
alter table gateway_status enable row level security;
alter table settings       enable row level security;
alter table sleep_reports  enable row level security;
alter table user_ratings   enable row level security;
alter table alerts         enable row level security;

do $$
declare t text;
begin
  foreach t in array array['telemetry','gateway_status','settings','sleep_reports','user_ratings'] loop
    execute format('drop policy if exists "read for everyone" on %I', t);
    execute format('create policy "read for everyone" on %I for select to anon, authenticated using (true)', t);
  end loop;
end $$;

-- ---------- Realtime (ให้หน้าเว็บของเพื่อนได้ข้อมูลใหม่ทันที ถ้าต้องการ) ----------
do $$
begin
  alter publication supabase_realtime add table telemetry;
exception when duplicate_object then null;
end $$;
