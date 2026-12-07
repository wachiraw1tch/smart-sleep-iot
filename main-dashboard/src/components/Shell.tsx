"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { BACKEND_URL } from "@/lib/api";

const TABS = [
  { href: "/", label: "Live" },
  { href: "/history", label: "History" },
  { href: "/report", label: "Report" },
  { href: "/system", label: "System" },
];

export default function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  return (
    <div className="mx-auto max-w-5xl px-6 py-10 md:py-14">
      <nav className="mb-8 flex gap-6 text-sm">
        {TABS.map((t) => {
          const active = t.href === "/" ? path === "/" : path.startsWith(t.href);
          return (
            <Link
              key={t.href}
              href={t.href}
              className={`border-b pb-1 transition ${active ? "border-[#f0b35a] text-[#f1ebdf]" : "border-transparent text-[#9a9388] hover:text-[#cfc7b8]"}`}
            >
              {t.label}
            </Link>
          );
        })}
      </nav>
      {children}
      <footer className="mt-12 text-sm text-[#8a8478]">
        ESP32-S3 gateway · ESP-NOW sensor network · {BACKEND_URL.replace("https://", "")}
      </footer>
    </div>
  );
}
