"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import jsQR from "jsqr";
import type { AuthenticatedUser } from "@/lib/auth/types";
import type { InstitutionBranding } from "@/lib/env";
import type { SubmitScanResult, ValidateScanResult } from "@/lib/attendance/service";
import type { FaceCaptureFrame } from "@/lib/face/types";
import { LivenessCameraCapture } from "@/components/student/LivenessCameraCapture";

interface StudentScannerProps {
  user: AuthenticatedUser;
  branding: InstitutionBranding;
  csrfToken: string;
  initialToken?: string;
}

type Stage = "scanning" | "validating" | "ready_to_submit" | "submitting" | "result" | "error";

const DEVICE_STORAGE_KEY = "tu_attendance_device_id";

function getOrCreateDeviceId(): string {
  if (typeof window === "undefined") return "server-device-placeholder";
  const existing = window.localStorage.getItem(DEVICE_STORAGE_KEY);
  if (existing && existing.length >= 8) return existing;
  const created =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `dev-${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
  window.localStorage.setItem(DEVICE_STORAGE_KEY, created);
  return created;
}

interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement): Promise<Array<{ rawValue?: string }>>;
}

export function StudentScanner({
  user,
  branding,
  csrfToken,
  initialToken,
}: StudentScannerProps) {
  const [stage, setStage] = useState<Stage>("scanning");
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [manualToken, setManualToken] = useState(initialToken ?? "");
  const [showManual, setShowManual] = useState(Boolean(initialToken));

  const [validated, setValidated] = useState<ValidateScanResult | null>(null);
  const [submitResult, setSubmitResult] = useState<SubmitScanResult | null>(null);
  const [errorInfo, setErrorInfo] = useState<{ code: string; message: string } | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState<string>("");
  const [geoState, setGeoState] = useState<{
    status: "pending" | "granted" | "denied" | "unavailable";
    lat?: number;
    lng?: number;
    accuracyM?: number;
  }>({ status: "pending" });

  const captureGeolocation = useCallback(() => {
    if (typeof navigator === "undefined" || !("geolocation" in navigator)) {
      setGeoState({ status: "unavailable" });
      return;
    }
    setGeoState({ status: "pending" });
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGeoState({
          status: "granted",
          lat: pos.coords.latitude,
          lng: pos.coords.longitude,
          accuracyM: Math.round(pos.coords.accuracy),
        });
      },
      (err) => {
        if (err.code === err.PERMISSION_DENIED) {
          setGeoState({ status: "denied" });
        } else {
          setGeoState({ status: "unavailable" });
        }
      },
      { enableHighAccuracy: true, timeout: 6_000, maximumAge: 15_000 },
    );
  }, []);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const scanTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const handlingCodeRef = useRef(false);

  const stopCamera = useCallback(() => {
    if (scanTimerRef.current) {
      clearInterval(scanTimerRef.current);
      scanTimerRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    setCameraActive(false);
  }, []);

  const handleValidateToken = useCallback(
    async (rawToken: string) => {
      const token = rawToken.trim();
      if (!token) return;
      stopCamera();
      setStage("validating");
      setErrorInfo(null);

      try {
        const deviceId = getOrCreateDeviceId();
        const res = await fetch("/api/scan/validate", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "x-csrf-token": csrfToken,
          },
          credentials: "same-origin",
          body: JSON.stringify({ token, device_id: deviceId }),
        });
        const body = await res.json();
        if (!res.ok) {
          setErrorInfo({
            code: body?.error?.code ?? "VALIDATION_ERROR",
            message: body?.error?.message ?? "Could not validate QR code.",
          });
          setStage("error");
          return;
        }

        const data = body as ValidateScanResult;
        setValidated(data);

        if (data.alreadyMarked && data.existingRecord) {
          setSubmitResult({
            idempotent: true,
            record: data.existingRecord,
            session: {
              id: data.session.id,
              courseCode: data.session.courseCode,
              courseTitle: data.session.courseTitle,
              venueName: data.session.venueName,
            },
            message: `Already checked in as ${data.existingRecord.status.toUpperCase()} for ${data.session.courseCode}.`,
          });
          setStage("result");
          return;
        }

        const idemKey =
          typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
            ? crypto.randomUUID()
            : `idem-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
        setIdempotencyKey(idemKey);
        setStage("ready_to_submit");
        if (data.proximityEnforcementEnabled) {
          captureGeolocation();
        } else {
          setGeoState({ status: "unavailable" });
        }
      } catch {
        setErrorInfo({
          code: "NETWORK_ERROR",
          message: "Network request failed. Check your campus Wi-Fi or mobile data and try again.",
        });
        setStage("error");
      }
    },
    [csrfToken, stopCamera, captureGeolocation],
  );

  // Strip ?t=... from URL immediately if deep-linked & auto-validate once
  useEffect(() => {
    if (initialToken && typeof window !== "undefined") {
      window.history.replaceState({}, "", "/scan");
      void handleValidateToken(initialToken);
    }
  }, [initialToken, handleValidateToken]);

  const startCamera = useCallback(async () => {
    setCameraError(null);
    handlingCodeRef.current = false;

    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setCameraError(
        "Camera access is unavailable on this browser. Ensure you are on HTTPS or use the manual QR code input below.",
      );
      setShowManual(true);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: "environment" },
          width: { ideal: 640 },
          height: { ideal: 480 },
        },
        audio: false,
      });
      streamRef.current = stream;

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraActive(true);

      const BarcodeDetectorCtor = (
        window as unknown as {
          BarcodeDetector?: new (opts: { formats: string[] }) => BarcodeDetectorLike;
        }
      ).BarcodeDetector;
      const nativeDetector = BarcodeDetectorCtor
        ? new BarcodeDetectorCtor({ formats: ["qr_code"] })
        : null;

      scanTimerRef.current = setInterval(async () => {
        if (handlingCodeRef.current) return;
        const video = videoRef.current;
        if (!video || video.readyState < 2 || video.videoWidth === 0) return;

        let detected: string | null = null;

        if (nativeDetector) {
          try {
            const codes = await nativeDetector.detect(video);
            detected = codes[0]?.rawValue ?? null;
          } catch {
            // Fall through to jsQR
          }
        }

        if (!detected) {
          const canvas = canvasRef.current;
          if (canvas) {
            canvas.width = video.videoWidth;
            canvas.height = video.videoHeight;
            const ctx = canvas.getContext("2d", { willReadFrequently: true });
            if (ctx) {
              ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
              const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
              const qr = jsQR(img.data, img.width, img.height, { inversionAttempts: "dontInvert" });
              if (qr?.data) detected = qr.data;
            }
          }
        }

        if (detected) {
          handlingCodeRef.current = true;
          void handleValidateToken(detected);
        }
      }, 250);
    } catch {
      setCameraError(
        "Camera permission was denied or no rear camera was found. Grant camera access or use the fallback code input below.",
      );
      setShowManual(true);
    }
  }, [handleValidateToken]);

  useEffect(() => {
    return () => stopCamera();
  }, [stopCamera]);

  async function handleConfirmSubmit(capturedFrames?: FaceCaptureFrame[]) {
    if (!validated?.ticketId) return;
    setStage("submitting");
    setErrorInfo(null);

    try {
      const deviceId = getOrCreateDeviceId();
      const res = await fetch("/api/scan/submit", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-csrf-token": csrfToken,
        },
        credentials: "same-origin",
        body: JSON.stringify({
          ticket_id: validated.ticketId,
          device_id: deviceId,
          idempotency_key: idempotencyKey,
          proximity: {
            location_status: geoState.status === "pending" ? "unavailable" : geoState.status,
            lat: geoState.lat ?? null,
            lng: geoState.lng ?? null,
            accuracy_m: geoState.accuracyM ?? null,
          },
          ...(validated.livenessChallenge && capturedFrames
            ? {
                face: {
                  challenge_id: validated.livenessChallenge.challengeId,
                  frames: capturedFrames,
                },
              }
            : {}),
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        setErrorInfo({
          code: body?.error?.code ?? "INTERNAL_ERROR",
          message: body?.error?.message ?? "Attendance submission failed.",
        });
        setStage("error");
        return;
      }

      setSubmitResult(body as SubmitScanResult);
      setStage("result");
    } catch {
      setErrorInfo({
        code: "NETWORK_ERROR",
        message:
          "Connection dropped while submitting. Tap Retry — your submission is idempotent and safe to retry.",
      });
      setStage("error");
    }
  }

  function resetScanner() {
    setValidated(null);
    setSubmitResult(null);
    setErrorInfo(null);
    setManualToken("");
    handlingCodeRef.current = false;
    setStage("scanning");
  }

  function fmtServerTime(iso: string) {
    return new Intl.DateTimeFormat("en-NG", {
      timeZone: branding.timezone,
      dateStyle: "medium",
      timeStyle: "medium",
    }).format(new Date(iso));
  }

  return (
    <div className="space-y-5">
      {/* Verified authenticated student identity banner (Spec §6.2: never free-text) */}
      <section className="rounded-2xl bg-white border border-slate-200 p-4 shadow-xs flex items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-xs text-slate-500">Authenticated Student Identity</p>
          <p className="font-bold text-slate-900 truncate">{user.name}</p>
          <p className="text-xs font-mono text-slate-600">{user.matricOrStaffNo}</p>
        </div>
        <Link
          href="/student/attendance"
          className="min-h-10 px-3.5 py-2 rounded-xl text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-800 inline-flex items-center shrink-0"
        >
          My Attendance
        </Link>
      </section>

      {/* Stage 1: Camera QR Scanner */}
      {stage === "scanning" ? (
        <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs space-y-4">
          <div>
            <h1 className="text-lg font-bold text-slate-900">Scan Classroom Attendance QR</h1>
            <p className="text-xs text-slate-600 mt-0.5">
              Point your camera at the live code on the lecture hall projector or lecturer&rsquo;s
              desk screen.
            </p>
          </div>

          <div className="relative rounded-2xl overflow-hidden bg-slate-950 aspect-[4/3] flex items-center justify-center">
            <video
              ref={videoRef}
              playsInline
              muted
              className={`w-full h-full object-cover ${cameraActive ? "block" : "hidden"}`}
            />
            <canvas ref={canvasRef} className="hidden" />

            {cameraActive ? (
              <div
                className="pointer-events-none absolute inset-0 flex items-center justify-center"
                aria-hidden="true"
              >
                <div className="w-52 h-52 rounded-2xl border-4 border-[#0EA5B7] shadow-[0_0_0_9999px_rgba(0,0,0,0.4)]" />
              </div>
            ) : (
              <div className="p-6 text-center space-y-3">
                <p className="text-sm text-slate-200">Camera is idle to save battery.</p>
                <button
                  type="button"
                  onClick={() => void startCamera()}
                  className="min-h-12 px-6 py-3 rounded-xl text-sm font-bold text-slate-950 shadow cursor-pointer"
                  style={{ backgroundColor: "var(--brand-gold)" }}
                >
                  Open Camera Scanner
                </button>
              </div>
            )}
          </div>

          {cameraActive ? (
            <button
              type="button"
              onClick={stopCamera}
              className="w-full min-h-11 rounded-xl text-sm font-semibold bg-slate-100 hover:bg-slate-200 text-slate-800 cursor-pointer"
            >
              Stop Camera
            </button>
          ) : null}

          {cameraError ? (
            <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-xs text-amber-900">
              {cameraError}
            </div>
          ) : null}

          <div className="pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setShowManual((v) => !v)}
              className="text-xs font-semibold text-sky-800 hover:underline cursor-pointer"
            >
              {showManual ? "Hide fallback code input" : "Camera unavailable? Enter/paste QR code"}
            </button>

            {showManual ? (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleValidateToken(manualToken);
                }}
                className="mt-3 flex gap-2"
              >
                <input
                  type="text"
                  required
                  value={manualToken}
                  onChange={(e) => setManualToken(e.target.value)}
                  placeholder="TU1...."
                  className="flex-1 rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-mono"
                />
                <button
                  type="submit"
                  className="min-h-11 px-4 rounded-xl text-xs font-semibold text-white cursor-pointer"
                  style={{ backgroundColor: "var(--brand-primary)" }}
                >
                  Verify
                </button>
              </form>
            ) : null}
          </div>
        </section>
      ) : null}

      {/* Stage 2: Validating / Submitting Spinner */}
      {stage === "validating" || stage === "submitting" ? (
        <section className="rounded-2xl bg-white border border-slate-200 p-8 text-center space-y-3 shadow-xs">
          <div className="mx-auto h-10 w-10 rounded-full border-4 border-slate-200 border-t-[#12416C] animate-spin" />
          <p className="text-sm font-semibold text-slate-900">
            {stage === "validating"
              ? "Verifying QR code & course registration..."
              : "Recording attendance with server timestamp..."}
          </p>
        </section>
      ) : null}

      {/* Stage 3: Ready to confirm & submit ticket */}
      {stage === "ready_to_submit" && validated ? (
        <section className="rounded-2xl bg-white border border-slate-200 p-6 shadow-xs space-y-4">
          <div>
            <span className="inline-block text-xs font-semibold uppercase px-2.5 py-1 rounded-full bg-emerald-100 text-emerald-900">
              QR Verified &middot; Registered
            </span>
            <h2 className="mt-2 text-xl font-bold text-slate-900">
              {validated.session.courseCode} ({validated.session.section})
            </h2>
            <p className="text-sm text-slate-700">{validated.session.courseTitle}</p>
            <p className="text-xs text-slate-500 mt-1">Venue: {validated.session.venueName}</p>
          </div>

          <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-xs text-slate-600 space-y-1.5">
            <p>
              Attempt ticket active for {validated.ttlSeconds}s, bound to your authenticated account
              (<span className="font-mono font-semibold text-slate-900">{user.matricOrStaffNo}</span>).
            </p>
            {validated.proximityEnforcementEnabled ? (
              <p>
                Proximity check:{" "}
                {geoState.status === "pending" ? (
                  <span className="font-semibold text-sky-800">Reading campus location signal...</span>
                ) : geoState.status === "granted" ? (
                  <span className="font-semibold text-emerald-700">
                    Location captured (±{geoState.accuracyM ?? "?"} m)
                  </span>
                ) : geoState.status === "denied" ? (
                  <span className="font-semibold text-amber-800">
                    Location permission denied — will fall back to Pending review if on venue Wi-Fi or
                    fresh scan.
                  </span>
                ) : (
                  <span className="font-semibold text-amber-800">
                    Location unavailable — server will verify via venue Wi-Fi or mark Pending review.
                  </span>
                )}
              </p>
            ) : (
              <p>
                Presence check:{" "}
                <span className="font-semibold text-emerald-700">
                  Verified via live rotating QR (GPS proximity suspended).
                </span>
              </p>
            )}
          </div>

          {validated.faceVerificationEnabled &&
          (validated.faceStatus === "not_enrolled" || validated.faceStatus === "revoked") ? (
            <div className="rounded-xl bg-amber-50 border border-amber-200 p-4 space-y-2.5 text-xs text-amber-950">
              <p className="font-semibold">One-Time Face Enrolment Required</p>
              <p>
                Complete quick face enrolment (or select the supervised non-biometric option) before
                submitting attendance.
              </p>
              <Link
                href="/student/enrol"
                className="inline-flex items-center justify-center min-h-10 px-4 rounded-xl text-xs font-bold text-white"
                style={{ backgroundColor: "var(--brand-primary)" }}
              >
                Go to Face Enrolment &amp; Consent
              </Link>
            </div>
          ) : validated.faceVerificationEnabled && validated.faceStatus === "pending_admin_review" ? (
            <div className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-xs text-amber-950">
              Your face enrolment is awaiting Admin review against your portal photo. Ask your
              lecturer for a supervised override.
            </div>
          ) : validated.faceVerificationEnabled &&
            validated.faceStatus === "active" &&
            validated.livenessChallenge ? (
            <LivenessCameraCapture
              prompt={validated.livenessChallenge.prompt}
              instruction={validated.livenessChallenge.instruction}
              busy={validated.proximityEnforcementEnabled && geoState.status === "pending"}
              onCaptureComplete={(frames) => void handleConfirmSubmit(frames)}
            />
          ) : (
            <button
              type="button"
              disabled={validated.proximityEnforcementEnabled && geoState.status === "pending"}
              onClick={() => void handleConfirmSubmit()}
              className="w-full min-h-12 rounded-xl text-base font-bold text-white shadow cursor-pointer disabled:opacity-60"
              style={{ backgroundColor: "var(--brand-primary)" }}
            >
              {validated.proximityEnforcementEnabled && geoState.status === "pending"
                ? "Checking Proximity..."
                : validated.faceStatus === "opted_out"
                  ? "Submit for Supervised Non-Biometric Verification"
                  : "Mark My Attendance Now"}
            </button>
          )}

          <button
            type="button"
            onClick={resetScanner}
            className="w-full min-h-10 rounded-xl text-xs font-semibold text-slate-600 hover:bg-slate-100 cursor-pointer"
          >
            Cancel
          </button>
        </section>
      ) : null}

      {/* Stage 4: Clear Result Screen (Present / Late / Already Marked) */}
      {stage === "result" && submitResult ? (
        <section className="rounded-2xl bg-white border border-slate-200 p-6 shadow-xs text-center space-y-4">
          <div
            className={`mx-auto inline-flex items-center px-4 py-1.5 rounded-full text-sm font-bold uppercase ${
              submitResult.record.status === "present"
                ? "bg-emerald-100 text-emerald-900"
                : submitResult.record.status === "late"
                  ? "bg-amber-100 text-amber-900"
                  : submitResult.record.status === "pending_review"
                    ? "bg-purple-100 text-purple-900"
                    : "bg-sky-100 text-sky-900"
            }`}
          >
            {submitResult.record.status.replace("_", " ")}
          </div>

          <h2 className="text-xl font-bold text-slate-900">
            {submitResult.session.courseCode} &mdash; {submitResult.session.courseTitle}
          </h2>
          <p className="text-sm text-slate-700">{submitResult.message}</p>

          <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 text-xs text-slate-600 space-y-1">
            <p>
              Student:{" "}
              <span className="font-mono font-semibold text-slate-900">{user.matricOrStaffNo}</span>
            </p>
            <p>Venue: {submitResult.session.venueName}</p>
            <p>
              Server Timestamp ({branding.timezone}):{" "}
              <strong>{fmtServerTime(submitResult.record.checked_in_at)}</strong>
            </p>
          </div>

          <p className="text-xs text-slate-500">
            Borrowed a classmate&rsquo;s phone? Remember to sign out on the Dashboard before returning
            it.
          </p>

          <div className="flex flex-col sm:flex-row gap-2">
            <Link
              href="/student/attendance"
              className="flex-1 min-h-11 rounded-xl text-sm font-semibold text-white inline-flex items-center justify-center"
              style={{ backgroundColor: "var(--brand-primary)" }}
            >
              View My Attendance
            </Link>
            <button
              type="button"
              onClick={resetScanner}
              className="flex-1 min-h-11 rounded-xl text-sm font-semibold bg-slate-100 hover:bg-slate-200 text-slate-900 cursor-pointer"
            >
              Scan Another Class
            </button>
          </div>
        </section>
      ) : null}

      {/* Stage 5: Actionable Rejection Screen */}
      {stage === "error" && errorInfo ? (
        <section className="rounded-2xl bg-white border border-rose-200 p-6 shadow-xs text-center space-y-4">
          <div className="mx-auto inline-flex items-center px-3.5 py-1 rounded-full text-xs font-bold uppercase bg-rose-100 text-rose-900">
            Rejected &middot; {errorInfo.code}
          </div>
          <h2 className="text-lg font-bold text-slate-900">Attendance Not Recorded</h2>
          <p className="text-sm text-slate-700">{errorInfo.message}</p>

          <div className="flex flex-col sm:flex-row gap-2 pt-2">
            {errorInfo.code === "NETWORK_ERROR" && validated?.ticketId ? (
              <button
                type="button"
                onClick={() => void handleConfirmSubmit()}
                className="flex-1 min-h-11 rounded-xl text-sm font-semibold text-white cursor-pointer"
                style={{ backgroundColor: "var(--brand-accent)" }}
              >
                Retry Submission Safely
              </button>
            ) : null}
            <button
              type="button"
              onClick={resetScanner}
              className="flex-1 min-h-11 rounded-xl text-sm font-semibold text-white cursor-pointer"
              style={{ backgroundColor: "var(--brand-primary)" }}
            >
              Scan Live QR Again
            </button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
