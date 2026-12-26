import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError } from "@/lib/sessions/service";
import {
  getStudentExamPassProfile,
  upsertStudentExamPass,
} from "@/lib/exams/service";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

const upsertSchema = z.object({
  programme: z.string().trim().max(120).nullable().optional(),
  phone: z.string().trim().max(32).nullable().optional(),
  passport_photo_data: z.string().max(450_000).nullable().optional(),
  keep_existing_photo: z.boolean().optional(),
});

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req, { allowedRoles: ["student", "course_rep"] });
  if (!auth.ok) return auth.response;

  try {
    const profile = await getStudentExamPassProfile(auth.ctx.db, auth.ctx.user.id);
    return jsonOk(profile);
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Could not load exam pass profile.", 500);
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, {
    allowedRoles: ["student", "course_rep"],
    requireCsrf: true,
  });
  if (!auth.ok) return auth.response;

  const body = await req.json().catch(() => null);
  const parsed = upsertSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("VALIDATION_ERROR", "Invalid student exam profile payload.", 400, {
      issues: parsed.error.issues,
    });
  }

  try {
    const profile = await upsertStudentExamPass(auth.ctx.db, {
      student: auth.ctx.user,
      programme: parsed.data.programme ?? null,
      phone: parsed.data.phone ?? null,
      passportPhotoData: parsed.data.passport_photo_data ?? null,
      keepExistingPhoto: parsed.data.keep_existing_photo,
      ip: getClientIp(req),
    });
    return jsonOk(profile, 200);
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Could not save exam pass profile.", 500);
  }
}
