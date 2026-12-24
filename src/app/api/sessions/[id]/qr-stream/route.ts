import { NextRequest } from "next/server";
import { requireAuth } from "@/lib/auth/rbac";
import { DomainError } from "@/lib/sessions/service";
import { getCheckedInCountSafe, issueSessionQrSnapshot } from "@/lib/qr/service";
import { jsonError } from "@/lib/api/errors";

export const dynamic = "force-dynamic";

interface RouteContext {
  params: Promise<{ id: string }>;
}

/**
 * Server-Sent Events stream of rotating QR tokens for the lecturer projector display (Section 8).
 * Rotates automatically at exact server time-bucket boundaries; emits `session_closed` when closed.
 */
export async function GET(req: NextRequest, context: RouteContext) {
  const auth = await requireAuth(req, { allowedRoles: ["lecturer", "hod", "admin"] });
  if (!auth.ok) return auth.response;

  const { id } = await context.params;
  const maxEventsParam = req.nextUrl.searchParams.get("maxEvents");
  const maxEvents =
    maxEventsParam && Number.isInteger(Number(maxEventsParam)) && Number(maxEventsParam) > 0
      ? Math.min(Number(maxEventsParam), 100)
      : null;

  // Validate authorization and initial open state before upgrading to SSE stream
  let firstSnapshot;
  try {
    firstSnapshot = await issueSessionQrSnapshot(auth.ctx.db, {
      sessionId: id,
      user: auth.ctx.user,
    });
  } catch (err) {
    if (err instanceof DomainError) {
      return jsonError(err.code, err.message, err.status, err.details);
    }
    return jsonError("INTERNAL_ERROR", "Failed to start QR stream.", 500);
  }

  const encoder = new TextEncoder();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let heartbeat: ReturnType<typeof setInterval> | null = null;
  let headcountPoller: ReturnType<typeof setInterval> | null = null;
  let closed = false;

  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let emittedCount = 0;
      let lastCheckedInCount = firstSnapshot.checkedInCount;

      const cleanup = () => {
        if (closed) return;
        closed = true;
        if (timer) clearTimeout(timer);
        if (heartbeat) clearInterval(heartbeat);
        if (headcountPoller) clearInterval(headcountPoller);
        try {
          controller.close();
        } catch {
          // Stream already closed
        }
      };

      const sendEvent = (eventName: string, data: unknown) => {
        if (closed) return;
        const frame = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
        controller.enqueue(encoder.encode(frame));
      };

      const scheduleNext = (remainingSeconds: number) => {
        if (closed) return;
        if (maxEvents !== null && emittedCount >= maxEvents) {
          cleanup();
          return;
        }
        // Align next push right after the bucket rollover (+150ms safety buffer)
        const delayMs = Math.max(500, remainingSeconds * 1000 + 150);
        timer = setTimeout(async () => {
          if (closed) return;
          try {
            const next = await issueSessionQrSnapshot(auth.ctx.db, {
              sessionId: id,
              user: auth.ctx.user,
            });
            lastCheckedInCount = next.checkedInCount;
            emittedCount++;
            sendEvent("token", next);
            scheduleNext(next.remainingSeconds);
          } catch (err) {
            if (err instanceof DomainError && err.code === "SESSION_CLOSED") {
              sendEvent("session_closed", {
                sessionId: id,
                message: err.message,
                state: err.details?.state ?? "closed",
              });
            } else {
              sendEvent("error", { message: "Temporary QR stream error; client should retry." });
            }
            cleanup();
          }
        }, delayMs);
      };

      req.signal.addEventListener("abort", cleanup);

      // Push initial token immediately
      emittedCount++;
      sendEvent("token", firstSnapshot);
      scheduleNext(firstSnapshot.remainingSeconds);

      // Keepalive comment every 10s + live headcount diff push every 2s
      if (maxEvents === null) {
        heartbeat = setInterval(() => {
          if (closed) return;
          try {
            controller.enqueue(encoder.encode(": keepalive\n\n"));
          } catch {
            cleanup();
          }
        }, 10_000);

        headcountPoller = setInterval(async () => {
          if (closed) return;
          try {
            const count = await getCheckedInCountSafe(auth.ctx.db, id);
            if (!closed && count !== lastCheckedInCount) {
              lastCheckedInCount = count;
              sendEvent("headcount", { checkedInCount: count });
            }
          } catch {
            // Transient DB blip; next tick or token rotation will reconcile
          }
        }, 2_000);
      }
    },
    cancel() {
      closed = true;
      if (timer) clearTimeout(timer);
      if (heartbeat) clearInterval(heartbeat);
      if (headcountPoller) clearInterval(headcountPoller);
    },
  });

  return new Response(stream, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store, no-cache, must-revalidate, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no",
    },
  });
}
