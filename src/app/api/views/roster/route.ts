import { NextRequest } from "next/server";
import {
  canAccessDepartment,
  canReadOffering,
  getUserDepartmentScopes,
  requireAuth,
} from "@/lib/auth/rbac";
import { getRuntimeConfig } from "@/lib/config/service";
import {
  getDepartmentView,
  getFacultyRollup,
  getLevelView,
  getOfferingRosterView,
} from "@/lib/academics/queries";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

/**
 * Derived year/level, department, faculty, and course-offering views (Section 5 & 10)
 * enforcing strict RBAC and department/offering scoping (Section 4).
 */
export async function GET(req: NextRequest) {
  const auth = await requireAuth(req);
  if (!auth.ok) return auth.response;

  const { user, db } = auth.ctx;
  const view = req.nextUrl.searchParams.get("view");

  if (view === "offering") {
    const offeringId = req.nextUrl.searchParams.get("offeringId");
    if (!offeringId) {
      return jsonError("VALIDATION_ERROR", "offeringId is required for offering view.", 400);
    }
    const cfg = await getRuntimeConfig(db);
    const allowed = await canReadOffering(db, user, offeringId, cfg.COURSE_REP_ENABLED);
    if (!allowed) {
      return jsonError("FORBIDDEN", "You cannot access another lecturer's or department's offering.", 403);
    }
    const data = await getOfferingRosterView(db, offeringId);
    if (!data) return jsonError("NOT_FOUND", "Offering not found.", 404);
    return jsonOk(data);
  }

  if (view === "department") {
    const departmentId = req.nextUrl.searchParams.get("departmentId");
    if (!departmentId) {
      return jsonError("VALIDATION_ERROR", "departmentId is required for department view.", 400);
    }
    const allowed = await canAccessDepartment(db, user, departmentId);
    if (!allowed) {
      return jsonError("FORBIDDEN", "You do not have access to this department's data.", 403);
    }
    const data = await getDepartmentView(db, departmentId);
    if (!data) return jsonError("NOT_FOUND", "Department not found.", 404);
    return jsonOk(data);
  }

  if (view === "level") {
    const levelRaw = req.nextUrl.searchParams.get("level");
    const level = Number(levelRaw);
    if (!Number.isInteger(level) || ![100, 200, 300, 400, 500, 600].includes(level)) {
      return jsonError("VALIDATION_ERROR", "Valid level (100..600) is required.", 400);
    }

    const requestedDeptId = req.nextUrl.searchParams.get("departmentId") ?? undefined;

    if (user.role === "admin" || user.role === "auditor") {
      const data = await getLevelView(db, { level, departmentId: requestedDeptId });
      return jsonOk(data);
    }

    if (user.role === "hod") {
      const deptIds = await getUserDepartmentScopes(db, user.id);
      if (deptIds.length === 0) {
        return jsonError("FORBIDDEN", "No department scope assigned.", 403);
      }
      const targetDept = requestedDeptId ?? deptIds[0]!;
      if (!deptIds.includes(targetDept)) {
        return jsonError("FORBIDDEN", "You cannot query students outside your department.", 403);
      }
      const data = await getLevelView(db, { level, departmentId: targetDept });
      return jsonOk(data);
    }

    return jsonError("FORBIDDEN", "Only HODs, Admins, or Auditors can query level views.", 403);
  }

  if (view === "faculty") {
    if (user.role !== "admin" && user.role !== "auditor") {
      return jsonError("FORBIDDEN", "Faculty rollups require Admin or Auditor access.", 403);
    }
    const facultyId = req.nextUrl.searchParams.get("facultyId") ?? undefined;
    const rollups = await getFacultyRollup(db, facultyId);
    return jsonOk({ faculties: rollups });
  }

  return jsonError(
    "VALIDATION_ERROR",
    "Specify view=offering|department|level|faculty.",
    400,
  );
}
