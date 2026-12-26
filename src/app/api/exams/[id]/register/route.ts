import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError } from "@/lib/sessions/service";
import { exportExamRegisterCsv, getExamAttendanceRegister } from "@/lib/exams/service";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function GET(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req, {
    allowedRoles: ["lecturer", "hod", "admin", "auditor"],
  });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const format = req.nextUrl.searchParams.get("format");

  try {
    const register = await getExamAttendanceRegister(auth.ctx.db, {
      examSessionId: id,
      actor: auth.ctx.user,
    });

    if (format === "csv") {
      const csv = exportExamRegisterCsv(register);
      const safeCode = register.examSession.course_code.replace(/[^A-Za-z0-9_-]/g, "");
      const filename = `exam-register-${safeCode}-${register.examSession.exam_date}.csv`;
      return new NextResponse(csv, {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="${filename}"`,
          "Cache-Control": "no-store",
        },
      });
    }

    return jsonOk(register);
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Could not load exam attendance register.", 500);
  }
}
