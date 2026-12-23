import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError } from "@/lib/sessions/service";
import { getStudentEligibilityReport } from "@/lib/reports/service";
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
  const offeringId = sp.get("offeringId") ?? undefined;
  const departmentId = sp.get("departmentId") ?? undefined;
  const levelRaw = sp.get("level");
  const level = levelRaw && Number.isInteger(Number(levelRaw)) ? Number(levelRaw) : undefined;

  try {
    const report = await getStudentEligibilityReport(auth.ctx.db, auth.ctx.user, {
      offeringId,
      departmentId,
      level,
    });

    if (format === "csv") {
      const csv = buildCsvDocument(
        [
          "Matric No",
          "Student Name",
          "Student Dept",
          "Level",
          "Course Code",
          "Course Title",
          "Section",
          "Registration Type",
          "Held Sessions",
          "Cancelled Excluded",
          "Present",
          "Late",
          "Pending Review",
          "Attended Count",
          "Attendance %",
          "Exam Eligible",
          "At Risk",
        ],
        report.rows.map((r) => [
          r.matricNo,
          r.studentName,
          r.studentDepartmentCode ?? "",
          r.studentLevel ?? "",
          r.courseCode,
          r.courseTitle,
          r.section,
          r.registrationType,
          r.heldSessions,
          r.cancelledSessions,
          r.presentCount,
          r.lateCount,
          r.pendingCount,
          r.attendedCount,
          r.attendancePct,
          r.eligible ? "YES" : "NO",
          r.atRisk ? "YES" : "NO",
        ]),
      );

      return new Response(csv, {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="attendance-eligibility-${new Date().toISOString().slice(0, 10)}.csv"`,
          "Cache-Control": "no-store",
        },
      });
    }

    return jsonOk(report);
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Failed to build eligibility report.", 500);
  }
}
