import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError } from "@/lib/sessions/service";
import { getLecturerAccountabilityReport } from "@/lib/reports/service";
import { buildCsvDocument } from "@/lib/reports/csv";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req, {
    allowedRoles: ["lecturer", "hod", "admin", "auditor"],
  });
  if (!auth.ok) return auth.response;

  const sp = req.nextUrl.searchParams;
  const format = sp.get("format") === "csv" ? "csv" : "json";
  const departmentId = sp.get("departmentId") ?? undefined;

  try {
    const rows = await getLecturerAccountabilityReport(auth.ctx.db, auth.ctx.user, {
      departmentId,
    });

    if (format === "csv") {
      const csv = buildCsvDocument(
        [
          "Staff No",
          "Lecturer Name",
          "Department",
          "Course Code",
          "Course Title",
          "Held Sessions",
          "Missed Sessions",
          "Cancelled Excluded",
          "Rescheduled",
          "Unauthorised Sessions",
          "Held vs Scheduled %",
          "Avg Open Delay (min)",
          "Punctual Start %",
          "Student Absent Reports",
        ],
        rows.map((r) => [
          r.staffNo,
          r.lecturerName,
          r.departmentCode,
          r.courseCode,
          r.courseTitle,
          r.heldSessions,
          r.missedSessions,
          r.cancelledSessions,
          r.rescheduledSessions,
          r.unauthorisedSessions,
          r.heldVsScheduledPct,
          r.avgOpenDelayMin ?? "",
          r.punctualStartPct ?? "",
          r.lecturerAbsentReports,
        ]),
      );

      return new Response(csv, {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="lecturer-accountability-${new Date().toISOString().slice(0, 10)}.csv"`,
          "Cache-Control": "no-store",
        },
      });
    }

    return jsonOk({ rows });
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Failed to build lecturer accountability report.", 500);
  }
}
