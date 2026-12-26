import { NextRequest } from "next/server";
import { z } from "zod";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError } from "@/lib/sessions/service";
import { createExamSession, listExamSessionsForUser } from "@/lib/exams/service";
import { getClientIp } from "@/lib/request";
import { jsonError, jsonOk } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

const createExamSchema = z.object({
  offering_id: z.string().uuid(),
  venue_id: z.string().uuid(),
  exam_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  start_time: z.string().regex(/^\d{2}:\d{2}$/),
  end_time: z.string().regex(/^\d{2}:\d{2}$/),
  exam_type: z.enum(["mid_semester", "final", "resit", "practical"]).default("final"),
  open_immediately: z.boolean().optional(),
  invigilator_ids: z.array(z.string().uuid()).optional(),
  note: z.string().trim().max(500).optional(),
});

export async function GET(req: NextRequest) {
  const auth = await requireAuth(req, {
    allowedRoles: ["lecturer", "hod", "admin", "auditor"],
  });
  if (!auth.ok) return auth.response;

  try {
    const sessions = await listExamSessionsForUser(auth.ctx.db, auth.ctx.user);
    return jsonOk({ exams: sessions });
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Could not load exam sessions.", 500);
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireAuth(req, {
    allowedRoles: ["lecturer", "hod", "admin"],
    requireCsrf: true,
  });
  if (!auth.ok) return auth.response;

  const body = await req.json().catch(() => null);
  const parsed = createExamSchema.safeParse(body);
  if (!parsed.success) {
    return jsonError("VALIDATION_ERROR", "Invalid exam session details.", 400, {
      issues: parsed.error.issues,
    });
  }

  try {
    const exam = await createExamSession(auth.ctx.db, {
      offeringId: parsed.data.offering_id,
      venueId: parsed.data.venue_id,
      examDate: parsed.data.exam_date,
      startTime: parsed.data.start_time,
      endTime: parsed.data.end_time,
      examType: parsed.data.exam_type,
      openImmediately: parsed.data.open_immediately,
      invigilatorIds: parsed.data.invigilator_ids,
      note: parsed.data.note,
      actor: auth.ctx.user,
      ip: getClientIp(req),
    });
    return jsonOk({ exam }, 201);
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Could not create exam session.", 500);
  }
}
