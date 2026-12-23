import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError } from "@/lib/sessions/service";
import {
  deleteStudentBiometricData,
  exportStudentBiometricData,
} from "@/lib/face/service";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * NDPA 2023 Biometric Data Subject Access Export (Section 16).
 */
export async function GET(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req, { allowedRoles: ["admin", "auditor"] });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  try {
    const data = await exportStudentBiometricData(auth.ctx.db, {
      studentId: id,
      actor: auth.ctx.user,
      ip: getClientIp(req),
    });
    return jsonOk(data);
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Failed to export biometric data.", 500);
  }
}

/**
 * NDPA 2023 Biometric Erasure / Consent Withdrawal Path (Section 16).
 */
export async function DELETE(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req, { allowedRoles: ["admin"], requireCsrf: true });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  try {
    const result = await deleteStudentBiometricData(auth.ctx.db, {
      studentId: id,
      actor: auth.ctx.user,
      ip: getClientIp(req),
    });
    return jsonOk(result);
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Failed to delete biometric data.", 500);
  }
}
