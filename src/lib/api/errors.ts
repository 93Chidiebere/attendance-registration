import { NextResponse } from "next/server";

export type ApiErrorCode =
  | "UNAUTHENTICATED"
  | "FORBIDDEN"
  | "CSRF_INVALID"
  | "VALIDATION_ERROR"
  | "NOT_FOUND"
  | "CONFLICT"
  | "RATE_LIMITED"
  | "INVALID_STATE_TRANSITION"
  | "OUTSIDE_OPEN_WINDOW"
  | "RESTRICTED_WINDOW"
  | "VENUE_CONFLICT"
  | "STUDENT_CLASH"
  | "TOKEN_EXPIRED"
  | "TOKEN_INVALID"
  | "TICKET_INVALID"
  | "TICKET_EXPIRED"
  | "TICKET_REUSED"
  | "TICKET_BINDING_MISMATCH"
  | "SCAN_WINDOW_CLOSED"
  | "NOT_REGISTERED"
  | "CONSENT_REQUIRED"
  | "FACE_NOT_ENROLLED"
  | "FACE_PENDING_REVIEW"
  | "FACE_MISMATCH"
  | "CHALLENGE_INVALID"
  | "CHALLENGE_EXPIRED"
  | "LIVENESS_FAILED"
  | "LIVENESS_RETRIES_EXCEEDED"
  | "LOW_PROXIMITY"
  | "DEVICE_LIMIT"
  | "SESSION_CLOSED"
  | "PASS_REVOKED"
  | "ALREADY_ADMITTED"
  | "INTERNAL_ERROR";

export interface ApiErrorBody {
  error: {
    code: ApiErrorCode;
    message: string;
    details?: Record<string, unknown>;
  };
}

export function jsonOk<T>(data: T, status = 200): NextResponse<T> {
  return NextResponse.json(data, { status });
}

export function jsonError(
  code: ApiErrorCode,
  message: string,
  status: number,
  details?: Record<string, unknown>,
): NextResponse<ApiErrorBody> {
  return NextResponse.json(
    {
      error: {
        code,
        message,
        ...(details ? { details } : {}),
      },
    },
    { status },
  );
}
