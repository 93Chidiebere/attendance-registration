import { redirect } from "next/navigation";
import { getInstitutionBranding } from "@/lib/env";
import { getServerSession } from "@/lib/auth/server-session";
import { AdminNav } from "@/components/admin/AdminNav";
import { TimetableManager, type SlotItem } from "@/components/admin/TimetableManager";

export const dynamic = "force-dynamic";

export default async function AdminTimetablePage() {
  const branding = getInstitutionBranding();
  const { user, csrfToken, db } = await getServerSession();

  if (!user) redirect("/api/auth/login?returnTo=/admin/timetable");
  if (user.role !== "admin") redirect("/");

  const [slotsRes, offeringsRes, venuesRes, lecturersRes] = await Promise.all([
    db.query<SlotItem>(
      `SELECT ts.id, ts.offering_id, c.code AS course_code, c.title AS course_title,
              co.section, v.name AS venue_name, u.name AS lecturer_name,
              ts.weekday, ts.start_time::text AS start_time, ts.end_time::text AS end_time,
              ts.valid_from::text AS valid_from, ts.valid_to::text AS valid_to
         FROM timetable_slots ts
         JOIN course_offerings co ON co.id = ts.offering_id
         JOIN courses c ON c.id = co.course_id
         JOIN venues v ON v.id = ts.venue_id
         JOIN users u ON u.id = ts.lecturer_id
        ORDER BY ts.weekday ASC, ts.start_time ASC, c.code ASC`,
    ),
    db.query<{ id: string; label: string }>(
      `SELECT co.id, (c.code || ' — ' || c.title || ' (' || s.name || ' ' || sem.name || ', Sec ' || co.section || ')') AS label
         FROM course_offerings co
         JOIN courses c ON c.id = co.course_id
         JOIN academic_sessions s ON s.id = co.session_id
         JOIN semesters sem ON sem.id = co.semester_id
        ORDER BY c.code ASC`,
    ),
    db.query<{ id: string; label: string }>(
      `SELECT id, (name || ' (' || building || ', cap ' || capacity || ')') AS label
         FROM venues
        ORDER BY name ASC`,
    ),
    db.query<{ id: string; label: string }>(
      `SELECT id, (name || ' [' || matric_or_staff_no || ']') AS label
         FROM users
        WHERE role IN ('lecturer', 'hod') AND status = 'active'
        ORDER BY name ASC`,
    ),
  ]);

  return (
    <div className="min-h-screen flex flex-col bg-slate-50">
      <AdminNav branding={branding} activeTab="timetable" />
      <main className="max-w-5xl w-full mx-auto px-4 py-6 flex-1">
        <TimetableManager
          csrfToken={csrfToken}
          initialSlots={slotsRes.rows}
          offerings={offeringsRes.rows}
          venues={venuesRes.rows}
          lecturers={lecturersRes.rows}
        />
      </main>
    </div>
  );
}
