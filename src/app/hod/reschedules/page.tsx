import Image from "next/image";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getInstitutionBranding } from "@/lib/env";
import { getServerSession } from "@/lib/auth/server-session";
import { getUserDepartmentScopes } from "@/lib/auth/rbac";
import {
  HodRescheduleQueue,
  type HodAlertItem,
  type RescheduleQueueItem,
} from "@/components/hod/HodRescheduleQueue";

export const dynamic = "force-dynamic";

export default async function HodReschedulesPage() {
  const branding = getInstitutionBranding();
  const { user, csrfToken, db } = await getServerSession();

  if (!user) redirect("/api/auth/login?returnTo=/hod/reschedules");
  if (!["hod", "admin"].includes(user.role)) redirect("/");

  let requests: RescheduleQueueItem[] = [];
  if (user.role === "admin") {
    const res = await db.query<RescheduleQueueItem>(
      `SELECT rr.id, c.code AS course_code, c.title AS course_title, d.code AS department_code,
              req_u.name AS requested_by_name, orig.scheduled_start AS original_start,
              rr.new_start, rr.new_end, v.name AS new_venue_name, rr.reason, rr.status, rr.decision_note
         FROM reschedule_requests rr
         JOIN course_offerings co ON co.id = rr.offering_id
         JOIN courses c ON c.id = co.course_id
         JOIN departments d ON d.id = c.department_id
         JOIN venues v ON v.id = rr.new_venue_id
         JOIN users req_u ON req_u.id = rr.requested_by
         LEFT JOIN class_sessions orig ON orig.id = rr.class_session_id
        ORDER BY rr.created_at DESC
        LIMIT 50`,
    );
    requests = res.rows;
  } else {
    const deptIds = await getUserDepartmentScopes(db, user.id);
    if (deptIds.length > 0) {
      const res = await db.query<RescheduleQueueItem>(
        `SELECT rr.id, c.code AS course_code, c.title AS course_title, d.code AS department_code,
                req_u.name AS requested_by_name, orig.scheduled_start AS original_start,
                rr.new_start, rr.new_end, v.name AS new_venue_name, rr.reason, rr.status, rr.decision_note
           FROM reschedule_requests rr
           JOIN course_offerings co ON co.id = rr.offering_id
           JOIN courses c ON c.id = co.course_id
           JOIN departments d ON d.id = c.department_id
           JOIN venues v ON v.id = rr.new_venue_id
           JOIN users req_u ON req_u.id = rr.requested_by
           LEFT JOIN class_sessions orig ON orig.id = rr.class_session_id
          WHERE c.department_id = ANY($1::uuid[])
          ORDER BY rr.created_at DESC
          LIMIT 50`,
        [deptIds],
      );
      requests = res.rows;
    }
  }

  const alertsRes = await db.query<HodAlertItem>(
    `SELECT id, type, payload, sent_at::text AS sent_at
       FROM notifications
      WHERE user_id = $1
        AND type IN ('session.missed', 'session.unauthorised_opened', 'reschedule.submitted')
      ORDER BY sent_at DESC
      LIMIT 20`,
    [user.id],
  );

  const serializedRequests = requests.map((r) => ({
    ...r,
    original_start: r.original_start ? new Date(r.original_start).toISOString() : null,
    new_start: new Date(r.new_start).toISOString(),
    new_end: new Date(r.new_end).toISOString(),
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
              <p className="text-sm font-semibold">HOD Reschedule &amp; Accountability Queue</p>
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
        <HodRescheduleQueue
          csrfToken={csrfToken}
          timezone={branding.timezone}
          initialRequests={serializedRequests}
          alerts={alertsRes.rows}
        />
      </main>
    </div>
  );
}
