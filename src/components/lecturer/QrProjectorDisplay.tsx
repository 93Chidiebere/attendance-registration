"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import Link from "next/link";
import QRCode from "qrcode";
import type { InstitutionBranding } from "@/lib/env";
import type { SessionQrSnapshot } from "@/lib/qr/service";

interface QrProjectorDisplayProps {
  initialSnapshot: SessionQrSnapshot;
  branding: InstitutionBranding;
  csrfToken: string;
}

type ConnectionMode = "sse" | "polling" | "reconnecting" | "closed";

interface WakeLockSentinelLike {
  released: boolean;
  release(): Promise<void>;
}

export function QrProjectorDisplay({
  initialSnapshot,
  branding,
  csrfToken,
}: QrProjectorDisplayProps) {
  const [snapshot, setSnapshot] = useState<SessionQrSnapshot>(initialSnapshot);
  const [qrSvg, setQrSvg] = useState<string>("");
  const [secondsLeft, setSecondsLeft] = useState<number>(initialSnapshot.remainingSeconds);
  const [mode, setMode] = useState<ConnectionMode>("sse");
  const [compact, setCompact] = useState(false);
  const [wakeLockActive, setWakeLockActive] = useState(false);
  const [closing, setClosing] = useState(false);
  const [closeNote, setCloseNote] = useState("");
  const [closedMessage, setClosedMessage] = useState<string | null>(null);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);

  const serverSkewMsRef = useRef<number>(
    Date.parse(initialSnapshot.serverTimeUtc) - Date.now(),
  );
  const wakeLockRef = useRef<WakeLockSentinelLike | null>(null);
  const sseRef = useRef<EventSource | null>(null);
  const pollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sseRetryTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isClosedRef = useRef(false);

  const applySnapshot = useCallback((next: SessionQrSnapshot) => {
    serverSkewMsRef.current = Date.parse(next.serverTimeUtc) - Date.now();
    setSnapshot(next);
    setErrorBanner(null);
  }, []);

  // Render crisp SVG QR whenever token rotates
  useEffect(() => {
    let active = true;
    QRCode.toString(snapshot.token, {
      type: "svg",
      errorCorrectionLevel: "M",
      margin: 2,
      color: {
        dark: "#0B1F33",
        light: "#FFFFFF",
      },
    })
      .then((svg) => {
        if (active) setQrSvg(svg);
      })
      .catch(() => {
        if (active) setErrorBanner("Failed to render QR graphic.");
      });
    return () => {
      active = false;
    };
  }, [snapshot.token]);

  // Smooth countdown timer synced to authoritative server rotation timestamp
  useEffect(() => {
    const tick = () => {
      const approxServerNow = Date.now() + serverSkewMsRef.current;
      const targetMs = Date.parse(snapshot.nextRotationAtUtc);
      const rem = Math.max(0, Math.ceil((targetMs - approxServerNow) / 1000));
      setSecondsLeft(rem);
    };
    tick();
    const id = setInterval(tick, 250);
    return () => clearInterval(id);
  }, [snapshot.nextRotationAtUtc]);

  // Screen Wake Lock API (Section 6.1 & 18)
  useEffect(() => {
    const requestWakeLock = async () => {
      const nav = navigator as Navigator & {
        wakeLock?: { request(type: "screen"): Promise<WakeLockSentinelLike> };
      };
      if (!nav.wakeLock) return;
      try {
        wakeLockRef.current = await nav.wakeLock.request("screen");
        setWakeLockActive(true);
      } catch {
        setWakeLockActive(false);
      }
    };

    void requestWakeLock();

    const onVisibility = () => {
      if (document.visibilityState === "visible" && !isClosedRef.current) {
        void requestWakeLock();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      if (wakeLockRef.current && !wakeLockRef.current.released) {
        void wakeLockRef.current.release().catch(() => undefined);
      }
    };
  }, []);

  // SSE stream with automatic polling fallback & reconnect on dropped connections (Section 8 & 17)
  useEffect(() => {
    const sessionId = initialSnapshot.sessionId;

    const clearTimers = () => {
      if (pollTimerRef.current) {
        clearTimeout(pollTimerRef.current);
        pollTimerRef.current = null;
      }
      if (sseRetryTimerRef.current) {
        clearTimeout(sseRetryTimerRef.current);
        sseRetryTimerRef.current = null;
      }
    };

    const closeSse = () => {
      if (sseRef.current) {
        sseRef.current.close();
        sseRef.current = null;
      }
    };

    const pollOnce = async (retryCount: number) => {
      if (isClosedRef.current) return;
      try {
        const res = await fetch(`/api/sessions/${sessionId}/qr-token`, {
          credentials: "same-origin",
          cache: "no-store",
        });
        if (res.status === 409) {
          const body = await res.json().catch(() => null);
          isClosedRef.current = true;
          clearTimers();
          closeSse();
          setMode("closed");
          setClosedMessage(body?.error?.message ?? "This class session has closed.");
          return;
        }
        if (!res.ok) throw new Error("Polling failed");
        const data = (await res.json()) as SessionQrSnapshot;
        applySnapshot(data);
        setMode("polling");

        const nextDelay = Math.max(1500, data.remainingSeconds * 1000 + 250);
        pollTimerRef.current = setTimeout(() => void pollOnce(0), nextDelay);
      } catch {
        setMode("reconnecting");
        setErrorBanner("Connection interrupted — retrying automatically...");
        const backoff = Math.min(10_000, 1500 * Math.pow(1.6, retryCount));
        pollTimerRef.current = setTimeout(() => void pollOnce(retryCount + 1), backoff);
      }
    };

    const connectSse = () => {
      if (isClosedRef.current) return;
      closeSse();
      clearTimers();

      if (typeof EventSource === "undefined") {
        setMode("polling");
        void pollOnce(0);
        return;
      }

      const es = new EventSource(`/api/sessions/${sessionId}/qr-stream`);
      sseRef.current = es;

      es.addEventListener("token", (event) => {
        try {
          const data = JSON.parse((event as MessageEvent<string>).data) as SessionQrSnapshot;
          applySnapshot(data);
          setMode("sse");
        } catch {
          // Ignore malformed event
        }
      });

      es.addEventListener("headcount", (event) => {
        try {
          const data = JSON.parse((event as MessageEvent<string>).data) as {
            checkedInCount?: number;
          };
          if (typeof data.checkedInCount === "number") {
            const nextCount = data.checkedInCount;
            setSnapshot((prev) =>
              prev.checkedInCount === nextCount ? prev : { ...prev, checkedInCount: nextCount },
            );
          }
        } catch {
          // Ignore malformed event
        }
      });

      es.addEventListener("session_closed", (event) => {
        isClosedRef.current = true;
        clearTimers();
        closeSse();
        setMode("closed");
        try {
          const data = JSON.parse((event as MessageEvent<string>).data) as { message?: string };
          setClosedMessage(data.message ?? "Class session closed.");
        } catch {
          setClosedMessage("Class session closed.");
        }
      });

      es.onerror = () => {
        if (isClosedRef.current) return;
        closeSse();
        setMode("reconnecting");
        setErrorBanner("Live stream interrupted — switching to fallback polling & reconnecting...");
        void pollOnce(0);
        // Attempt to restore SSE stream after 15s
        sseRetryTimerRef.current = setTimeout(() => {
          if (!isClosedRef.current) {
            connectSse();
          }
        }, 15_000);
      };
    };

    connectSse();

    return () => {
      isClosedRef.current = true;
      clearTimers();
      closeSse();
    };
  }, [initialSnapshot.sessionId, applySnapshot]);

  async function handleCloseSession() {
    setClosing(true);
    setErrorBanner(null);
    try {
      const res = await fetch(`/api/sessions/${snapshot.sessionId}/close`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-csrf-token": csrfToken,
        },
        credentials: "same-origin",
        body: JSON.stringify({ note: closeNote.trim() || undefined }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error?.message ?? "Failed to close session");
      isClosedRef.current = true;
      if (sseRef.current) sseRef.current.close();
      setMode("closed");
      setClosedMessage("Class session closed cleanly.");
    } catch (err) {
      setErrorBanner(err instanceof Error ? err.message : "Could not close session");
    } finally {
      setClosing(false);
    }
  }

  function toggleFullscreen() {
    if (typeof document === "undefined") return;
    if (!document.fullscreenElement) {
      void document.documentElement.requestFullscreen?.().catch(() => undefined);
    } else {
      void document.exitFullscreen?.().catch(() => undefined);
    }
  }

  const progressPct = Math.max(
    0,
    Math.min(100, (secondsLeft / Math.max(1, snapshot.ttlSeconds)) * 100),
  );

  if (mode === "closed") {
    return (
      <main
        className="min-h-screen flex items-center justify-center p-6 text-white"
        style={{ backgroundColor: "var(--brand-secondary)" }}
      >
        <div className="max-w-md w-full rounded-2xl bg-white text-slate-900 p-6 shadow-xl text-center space-y-4">
          <h1 className="text-xl font-bold">Session Closed</h1>
          <p className="text-sm text-slate-600">{closedMessage ?? "Attendance scanning is closed."}</p>
          <p className="text-sm font-semibold text-slate-800">
            {snapshot.courseCode} ({snapshot.section}) &middot; Checked in: {snapshot.checkedInCount}
          </p>
          <Link
            href="/lecturer"
            className="inline-flex items-center justify-center w-full min-h-11 rounded-xl text-sm font-semibold text-white"
            style={{ backgroundColor: "var(--brand-primary)" }}
          >
            Return to Lecturer Workspace
          </Link>
        </div>
      </main>
    );
  }

  return (
    <main
      className="min-h-screen flex flex-col text-white select-none"
      style={{ backgroundColor: "var(--brand-secondary)" }}
    >
      {/* Top projector control bar */}
      <header className="px-4 py-3 border-b border-white/15 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <Image
            src={branding.logoPath}
            alt={branding.name}
            width={110}
            height={34}
            className="h-8 w-auto rounded bg-[#12416C] object-contain shrink-0"
          />
          <div className="min-w-0">
            <p className="text-base sm:text-lg font-bold truncate">
              {snapshot.courseCode} ({snapshot.section}) &mdash; {snapshot.courseTitle}
            </p>
            <p className="text-xs text-slate-200 truncate">
              {snapshot.venueName} ({snapshot.venueBuilding})
              {!snapshot.authorised ? " · FLAGGED UNAUTHORISED TIMING" : ""}
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`text-xs font-semibold px-2.5 py-1 rounded-full ${
              mode === "sse"
                ? "bg-emerald-500/25 text-emerald-200 border border-emerald-400/40"
                : mode === "polling"
                  ? "bg-sky-500/25 text-sky-200 border border-sky-400/40"
                  : "bg-amber-500/25 text-amber-200 border border-amber-400/40"
            }`}
          >
            {mode === "sse"
              ? "Live SSE"
              : mode === "polling"
                ? "Polling Fallback"
                : "Reconnecting..."}
          </span>

          {wakeLockActive ? (
            <span className="text-xs px-2.5 py-1 rounded-full bg-white/10 text-slate-200">
              Screen Awake
            </span>
          ) : null}

          <button
            type="button"
            onClick={() => setCompact((v) => !v)}
            className="min-h-9 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white/15 hover:bg-white/25 cursor-pointer"
          >
            {compact ? "Projector Mode" : "Compact Desk Mode"}
          </button>

          <button
            type="button"
            onClick={toggleFullscreen}
            className="min-h-9 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white/15 hover:bg-white/25 cursor-pointer"
          >
            Fullscreen
          </button>

          <Link
            href="/lecturer"
            className="min-h-9 px-3 py-1.5 rounded-lg text-xs font-semibold bg-white/10 hover:bg-white/20 inline-flex items-center"
          >
            Back
          </Link>
        </div>
      </header>

      {errorBanner ? (
        <div
          role="alert"
          className="px-4 py-2 text-center text-xs font-semibold bg-amber-600 text-white"
        >
          {errorBanner}
        </div>
      ) : null}

      {/* Main high-contrast QR Stage */}
      <div
        className={`flex-1 flex flex-col items-center justify-center p-4 sm:p-6 ${
          compact ? "max-w-md mx-auto w-full" : "max-w-5xl mx-auto w-full"
        }`}
      >
        <div
          className={`w-full grid gap-6 items-center ${
            compact ? "grid-cols-1" : "grid-cols-1 lg:grid-cols-5"
          }`}
        >
          {/* High-contrast white QR container */}
          <div
            className={`${
              compact ? "" : "lg:col-span-3"
            } rounded-3xl bg-white p-5 sm:p-8 shadow-2xl flex flex-col items-center`}
          >
            <div
              className={`w-full aspect-square ${compact ? "max-w-[260px]" : "max-w-[420px]"}`}
              aria-label="Live rotating classroom attendance QR code"
              dangerouslySetInnerHTML={{ __html: qrSvg }}
            />

            <div className="w-full mt-4 space-y-1.5">
              <div className="h-2.5 w-full rounded-full bg-slate-200 overflow-hidden">
                <div
                  className="h-full transition-all duration-200"
                  style={{
                    width: `${progressPct}%`,
                    backgroundColor: secondsLeft <= 3 ? "var(--brand-alert)" : "var(--brand-accent)",
                  }}
                />
              </div>
              <div className="flex items-center justify-between text-xs text-slate-600 font-medium">
                <span>Scan inside {branding.shortName} app</span>
                <span className="font-mono font-bold text-slate-900">
                  Refreshes in {secondsLeft}s
                </span>
              </div>
            </div>
          </div>

          {/* Live headcount & lecturer controls */}
          <div className={`${compact ? "" : "lg:col-span-2"} space-y-4`}>
            <div className="rounded-2xl bg-white/10 border border-white/15 p-5 text-center">
              <p className="text-xs uppercase tracking-widest text-slate-200">
                Students Checked In
              </p>
              <p
                className="mt-2 text-6xl font-extrabold tabular-nums"
                style={{ color: "var(--brand-gold)" }}
              >
                {snapshot.checkedInCount}
              </p>
              <p className="mt-2 text-xs text-slate-300">
                Compare this live count against students physically present in {snapshot.venueName}.
              </p>
            </div>

            <div className="rounded-2xl bg-white/10 border border-white/15 p-4 text-xs text-slate-200 space-y-1.5">
              <p className="font-semibold text-white">Anti-Share Protection Active</p>
              <p>
                &bull; Opaque in-app code (no copyable URL) rotating silently every{" "}
                <strong>{snapshot.ttlSeconds}s</strong>.
              </p>
              <p>&bull; Students scan once on arrival; latecomers can scan until scan window ends.</p>
              <p className="font-mono text-[11px] text-slate-300 pt-1">
                Bucket #{snapshot.bucket} &middot; Issued #{snapshot.qrTokensIssued}
              </p>
            </div>

            <div className="rounded-2xl bg-white/10 border border-white/15 p-4 space-y-2.5">
              <label className="block text-xs font-medium text-slate-200">
                Optional Lecture Topic Note (saved on close)
                <input
                  type="text"
                  value={closeNote}
                  onChange={(e) => setCloseNote(e.target.value)}
                  placeholder="e.g. Week 4 — Graph Traversal"
                  className="mt-1.5 w-full rounded-lg bg-white text-slate-900 px-3 py-2 text-xs"
                />
              </label>
              <button
                type="button"
                disabled={closing}
                onClick={handleCloseSession}
                className="w-full min-h-11 rounded-xl text-sm font-bold text-white shadow cursor-pointer disabled:opacity-60"
                style={{ backgroundColor: "var(--brand-alert)" }}
              >
                {closing ? "Closing Session..." : "Close Session & Stop QR"}
              </button>
            </div>
          </div>
        </div>
      </div>
    </main>
  );
}
