import Image from "next/image";
import Link from "next/link";
import type { InstitutionBranding } from "@/lib/env";

interface AdminNavProps {
  branding: InstitutionBranding;
  activeTab: "import" | "venues" | "timetable" | "face";
}

export function AdminNav({ branding, activeTab }: AdminNavProps) {
  const tabs = [
    { key: "import" as const, label: "Portal Import & Overview", href: "/admin" },
    { key: "venues" as const, label: "Venues", href: "/admin/venues" },
    { key: "timetable" as const, label: "Timetable Slots", href: "/admin/timetable" },
    { key: "face" as const, label: "Face & Thresholds", href: "/admin/face-thresholds" },
  ];

  return (
    <header className="text-white shadow-sm" style={{ backgroundColor: "var(--brand-primary)" }}>
      <div className="max-w-5xl mx-auto px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <Image
            src={branding.logoPath}
            alt={branding.name}
            width={120}
            height={36}
            className="h-9 w-auto rounded bg-[#12416C] object-contain"
          />
          <div>
            <p className="text-sm font-semibold">{branding.name} &mdash; Admin Portal</p>
            <p className="text-xs opacity-80">Registrar &amp; Academic Structure</p>
          </div>
        </div>

        <Link
          href="/"
          className="min-h-10 px-3.5 py-2 rounded-lg text-xs font-semibold bg-white/15 hover:bg-white/25 transition inline-flex items-center"
        >
          &larr; Dashboard
        </Link>
      </div>

      <nav className="border-t border-white/15" style={{ backgroundColor: "var(--brand-secondary)" }}>
        <div className="max-w-5xl mx-auto px-4 flex gap-1 overflow-x-auto">
          {tabs.map((tab) => {
            const active = tab.key === activeTab;
            return (
              <Link
                key={tab.key}
                href={tab.href}
                className={`px-4 py-3 text-sm font-medium whitespace-nowrap border-b-2 transition ${
                  active
                    ? "border-[#F3E3C3] text-white"
                    : "border-transparent text-slate-300 hover:text-white"
                }`}
              >
                {tab.label}
              </Link>
            );
          })}
        </div>
      </nav>
    </header>
  );
}
