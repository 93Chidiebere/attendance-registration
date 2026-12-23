import Image from "next/image";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getInstitutionBranding } from "@/lib/env";
import { getServerSession } from "@/lib/auth/server-session";
import { toInstitutionWallClock } from "@/lib/sessions/state-machine";
import { PUBLIC_SESSION_COLUMNS } from "@/lib/sessions/service";
import {
  LecturerWorkspace,
  type LecturerSessionItem,
} from "@/components/lecturer/LecturerWorkspace";

export const dynamic = "force-dynamic";

export default async function LecturerPage() {
  const branding = getInstitutionBranding();
  const { user, csrfToken, db } = await getServerSession();

  if (!user) redirect("/api/auth/login?returnTo=/lecturer");
  if (!["lecturer", "hod", "admin"].includes(user.role)) redirect("/");

  const todayDate = toInstitutionWallClock(new Date(), branding.timezone).dateStr;

  const [sessionsRes, venuesRes, offeringsRes] = await Promise.all([
    db.query<LecturerSessionItem>(
      `SELECT ${PUBLIC_SESSION_COLUMNS}
         FROM class_sessions cs
         JOIN course_offerings co ON co.id = cs.offering_id
         JOIN courses c ON c.id = co.course_id
         JOIN venues v ON v.id = cs.venue_id
         JOIN users u ON u.id = cs.lecturer_id
        WHERE cs.lecturer_id = $1
           OR EXISTS (
             SELECT 1 FROM offering_lecturers ol
              WHERE ol.offering_id = cs.offering_id AND ol.lecturer_id = $1
           )
        ORDER BY cs.scheduled_start DESC
        LIMIT 40`,
      [user.id],
    ),
    db.query<{ id: string; name: string; building: string }>(
      `SELECT id, name, building FROM venues ORDER BY name ASC`,
    ),
    db.query<{ id: string; course_code: string; course_title: string; section: string }>(
      user.role === "admin"
        ? `SELECT co.id, c.code AS course_code, c.title AS course_title, co.section
             FROM course_offerings co
             JOIN courses c ON c.id = co.course_id
            ORDER BY c.code ASC`
        : `SELECT co.id, c.code AS course_code, c.title AS course_title, co.section
             FROM course_offerings co
             JOIN courses c ON c.id = co.course_id
             JOIN offering_lecturers ol ON ol.offering_id = co.id
            WHERE ol.lecturer_id = $1
            ORDER BY c.code ASC`,
      user.role === "admin" ? [] : [user.id],
    ),
  ]);

  const serializedSessions: LecturerSessionItem[] = sessionsRes.rows.map((s) => ({
    ...s,
    scheduled_start: new Date(s.scheduled_start).toISOString(),
    scheduled_end: new Date(s.scheduled_end).toISOString(),
    opened_at: s.opened_at ? new Date(s.opened_at).toISOString() : null,
    closed_at: s.closed_at ? new Date(s.closed_at).toISOString() : null,
  }));

  return (
    <div className="min-h-screen flex flex-col bg-slate-50">
      <header className="text-white shadow-sm" style={{ backgroundColor: "var(--brand-primary)" }}>
        <div className="max-w-5xl mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <Image
              src={branding.logoPath}
              alt={branding.name}
              width={120}
              height={36}
              className="h-9 w-auto rounded bg-[#12416C] object-contain"
            />
            <div>
              <p className="text-sm font-semibold">Lecturer Sessions &amp; Timetable</p>
              <p className="text-xs opacity-80">{user.name}</p>
            </div>
          </div>

          <Link
            href="/"
            className="min-h-10 px-3.5 py-2 rounded-lg text-xs font-semibold bg-white/15 hover:bg-white/25 inline-flex items-center"
          >
            &larr; Dashboard
          </Link>
        </div>
      </header>

      <main className="max-w-5xl w-full mx-auto px-4 py-6 flex-1">
        <LecturerWorkspace
          csrfToken={csrfToken}
          timezone={branding.timezone}
          todayDate={todayDate}
          initialSessions={serializedSessions}
          venues={venuesRes.rows}
          offerings={offeringsRes.rows}
        />
      </main>
    </div>
  );
}
