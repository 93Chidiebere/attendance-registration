"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Image from "next/image";
import jsQR from "jsqr";
import type {
  ExamAdmissionDecision,
  ExamRegisterEntry,
  ExamStudentLookupResult,
} from "@/lib/exams/service";

interface BarcodeDetectorLike {
  detect(source: HTMLVideoElement | HTMLCanvasElement): Promise<Array<{ rawValue?: string }>>;
}

interface ExaminerScannerProps {
  examSessionId: string;
  courseCode: string;
  courseTitle: string;
  venueName: string;
  examDate: string;
  timezone: string;
  csrfToken: string;
  initialCounts: {
    totalRegistered: number;
    admitted: number;
    denied: number;
    unregisteredAdmitted: number;
    withOverrides: number;
  };
  initialRecords: ExamRegisterEntry[];
}

export function ExaminerScanner({
  examSessionId,
  courseCode,
  courseTitle,
  venueName,
  examDate,
  timezone,
  csrfToken,
  initialCounts,
  initialRecords,
}: ExaminerScannerProps) {
  const [counts, setCounts] = useState(initialCounts);
  const [records, setRecords] = useState<ExamRegisterEntry[]>(initialRecords);
  const [cameraActive, setCameraActive] = useState(false);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [manualInput, setManualInput] = useState("");
  const [loadingLookup, setLoadingLookup] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const [lookup, setLookup] = useState<ExamStudentLookupResult | null>(null);
  const [bookletNo, setBookletNo] = useState("");
  const [overrideReason, setOverrideReason] = useState("");
  const [toast, setToast] = useState<{ type: "ok" | "error"; text: string } | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const busyScanRef = useRef(false);

  const stopCamera = useCallback(() => {
    if (timerRef.current) {
      clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    setCameraActive(false);
  }, []);

  const refreshRegister = useCallback(async () => {
    const res = await fetch(`/api/exams/${examSessionId}/register`, {
      credentials: "same-origin",
      cache: "no-store",
    });
    if (res.ok) {
      const data = await res.json();
      setCounts(data.counts);
      setRecords(data.records);
    }
  }, [examSessionId]);

  const handleLookup = useCallback(
    async (rawInput: string) => {
      const trimmed = rawInput.trim();
      if (!trimmed) return;
      stopCamera();
      setLoadingLookup(true);
      setToast(null);
      setLookup(null);
      setBookletNo("");
      setOverrideReason("");

      try {
        const res = await fetch(`/api/exams/${examSessionId}/lookup`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
          credentials: "same-origin",
          body: JSON.stringify({ token_or_matric: trimmed }),
        });
        const body = await res.json();
        if (!res.ok) {
          setToast({
            type: "error",
            text: body?.error?.message ?? "Could not verify student QR pass.",
          });
          return;
        }
        setLookup(body as ExamStudentLookupResult);
        setManualInput("");
      } catch {
        setToast({
          type: "error",
          text: "Network error while verifying student pass. Check connection and try again.",
        });
      } finally {
        setLoadingLookup(false);
      }
    },
    [csrfToken, examSessionId, stopCamera],
  );

  const startCamera = useCallback(async () => {
    setCameraError(null);
    setLookup(null);
    busyScanRef.current = false;

    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setCameraError("Camera unavailable on this browser. Use manual matric lookup below.");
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
      setCameraActive(true);

      setTimeout(async () => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => undefined);
        }
      }, 40);

      const BarcodeDetectorCtor = (
        window as unknown as {
          BarcodeDetector?: new (opts: { formats: string[] }) => BarcodeDetectorLike;
        }
      ).BarcodeDetector;
      const nativeDetector = BarcodeDetectorCtor
        ? new BarcodeDetectorCtor({ formats: ["qr_code"] })
        : null;

      timerRef.current = setInterval(async () => {
        if (busyScanRef.current) return;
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
        if (!detected && canvasRef.current) {
          const canvas = canvasRef.current;
          canvas.width = video.videoWidth;
          canvas.height = video.videoHeight;
          const ctx = canvas.getContext("2d", { willReadFrequently: true });
          if (ctx) {
            ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
            const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const decoded = jsQR(imgData.data, imgData.width, imgData.height, {
              inversionAttempts: "dontInvert",
            });
            if (decoded?.data) detected = decoded.data;
          }
        }

        if (detected) {
          busyScanRef.current = true;
          void handleLookup(detected);
        }
      }, 250);
    } catch {
      setCameraError("Camera permission denied. Allow camera access or enter matric number below.");
    }
  }, [handleLookup]);

  useEffect(() => {
    return () => stopCamera();
  }, [stopCamera]);

  async function handleDecision(decision: ExamAdmissionDecision) {
    if (!lookup) return;
    setSubmitting(true);
    setToast(null);
    try {
      const res = await fetch(`/api/exams/${examSessionId}/admit`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        credentials: "same-origin",
        body: JSON.stringify({
          student_id: lookup.student.id,
          decision,
          booklet_or_seat_no: bookletNo.trim() || undefined,
          override_reason: overrideReason.trim() || undefined,
        }),
      });
      const body = await res.json();
      if (!res.ok) {
        setToast({ type: "error", text: body?.error?.message ?? "Failed to record decision." });
        return;
      }
      setToast({ type: "ok", text: body.message });
      setLookup(null);
      setBookletNo("");
      setOverrideReason("");
      await refreshRegister();
    } catch {
      setToast({ type: "error", text: "Network error while saving exam attendance." });
    } finally {
      setSubmitting(false);
    }
  }

  function fmtTime(iso: string) {
    return new Intl.DateTimeFormat("en-NG", {
      timeZone: timezone,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    }).format(new Date(iso));
  }

  return (
    <div className="space-y-5">
      {/* Live Hall Counter Strip */}
      <section className="rounded-2xl bg-white border border-slate-200 p-4 shadow-xs flex flex-wrap items-center justify-between gap-3">
        <div>
          <p className="text-xs font-mono font-bold text-slate-900">
            {courseCode} &mdash; {courseTitle}
          </p>
          <p className="text-xs text-slate-500">
            {venueName} &middot; {examDate}
          </p>
        </div>
        <div className="flex items-center gap-3">
          <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-1.5 text-center">
            <p className="text-[10px] uppercase font-semibold text-emerald-800">Admitted</p>
            <p className="text-lg font-extrabold text-emerald-950">{counts.admitted}</p>
          </div>
          <div className="rounded-xl bg-slate-50 border border-slate-200 px-3.5 py-1.5 text-center">
            <p className="text-[10px] uppercase font-semibold text-slate-500">Registered</p>
            <p className="text-lg font-bold text-slate-900">{counts.totalRegistered}</p>
          </div>
        </div>
      </section>

      {toast ? (
        <div
          role={toast.type === "error" ? "alert" : "status"}
          className={`rounded-xl border px-4 py-3 text-sm font-medium ${
            toast.type === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-900"
              : "border-rose-200 bg-rose-50 text-rose-800"
          }`}
        >
          {toast.text}
        </div>
      ) : null}

      {/* Candidate Verification Card (shown after scanning printed QR pass) */}
      {lookup ? (
        <section className="rounded-2xl bg-white border-2 border-slate-300 p-5 shadow-sm space-y-4">
          {/* Duplicate Entry Alert */}
          {lookup.existingRecord ? (
            <div
              role="alert"
              className="rounded-xl border-2 border-rose-500 bg-rose-50 px-4 py-3 text-xs text-rose-900 space-y-1"
            >
              <p className="font-bold uppercase text-rose-700">
                Duplicate Scan Alert &mdash; Already {lookup.existingRecord.decision}
              </p>
              <p>
                Recorded at <strong>{fmtTime(lookup.existingRecord.admittedAt)}</strong> by{" "}
                <strong>{lookup.existingRecord.invigilatorName}</strong>
                {lookup.existingRecord.bookletOrSeatNo
                  ? ` (Booklet/Seat: ${lookup.existingRecord.bookletOrSeatNo})`
                  : ""}
                . Do not admit a second candidate with the same ID pass.
              </p>
            </div>
          ) : null}

          {/* Student Passport Photo + Core Identity */}
          <div className="flex flex-col sm:flex-row items-center sm:items-start gap-4">
            {lookup.student.passportPhotoData ? (
              <Image
                src={lookup.student.passportPhotoData}
                alt={`${lookup.student.name} passport photograph`}
                width={144}
                height={144}
                className="h-36 w-36 rounded-2xl object-cover border-2 border-slate-200 shadow-xs shrink-0"
              />
            ) : (
              <div className="h-36 w-36 rounded-2xl bg-slate-100 border-2 border-slate-200 flex flex-col items-center justify-center text-slate-500 shrink-0">
                <span className="text-2xl font-bold text-slate-700">
                  {lookup.student.name
                    .split(" ")
                    .map((n) => n[0])
                    .slice(0, 2)
                    .join("")}
                </span>
                <span className="text-[10px] mt-1">No Passport Photo</span>
              </div>
            )}

            <div className="flex-1 min-w-0 text-center sm:text-left space-y-1.5">
              <h2 className="text-xl font-bold text-slate-900">{lookup.student.name}</h2>
              <p className="font-mono text-sm font-bold text-sky-900">{lookup.student.matricNo}</p>
              <p className="text-xs text-slate-600">
                {lookup.student.programme ?? lookup.student.departmentName ?? "Student"}
                {lookup.student.level ? ` · ${lookup.student.level} Level` : ""}
              </p>
              <p className="text-xs text-slate-500">
                {lookup.student.email}
                {lookup.student.phone ? ` · ${lookup.student.phone}` : ""}
              </p>

              {/* Small Amber Warning Badges (non-blocking, examiner can still Accept with override reason) */}
              <div className="flex flex-wrap justify-center sm:justify-start gap-1.5 pt-1">
                {lookup.verification.isRegistered ? (
                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-900">
                    Registered
                  </span>
                ) : null}
                {lookup.verification.lectureAttendancePct !== null &&
                !lookup.verification.belowEligibility ? (
                  <span className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-900">
                    Lecture Attendance: {lookup.verification.lectureAttendancePct}%
                  </span>
                ) : null}
                {lookup.verification.warnings.map((w) => (
                  <span
                    key={w.code}
                    className="text-[11px] font-semibold px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 border border-amber-200"
                  >
                    &#9888; {w.label}
                  </span>
                ))}
              </div>
            </div>
          </div>

          {/* Examiner Confirmation Inputs & Buttons */}
          {!lookup.existingRecord ? (
            <div className="pt-3 border-t border-slate-100 space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                <label className="block text-xs">
                  <span className="font-semibold text-slate-700">
                    Answer Booklet / Seat No (Optional)
                  </span>
                  <input
                    type="text"
                    value={bookletNo}
                    onChange={(e) => setBookletNo(e.target.value)}
                    placeholder="e.g. BK-0421 / Seat B14"
                    className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
                  />
                </label>
                <label className="block text-xs">
                  <span className="font-semibold text-slate-700">
                    {lookup.verification.warnings.length > 0
                      ? "Override Reason / Examiner Note"
                      : "Examiner Note (Optional)"}
                  </span>
                  <input
                    type="text"
                    value={overrideReason}
                    onChange={(e) => setOverrideReason(e.target.value)}
                    placeholder={
                      lookup.verification.warnings.length > 0
                        ? "e.g. Verified physical clearance slip / HOD approved"
                        : "Optional note"
                    }
                    className={`mt-1 w-full rounded-xl border px-3 py-2 text-sm ${
                      lookup.verification.warnings.length > 0
                        ? "border-amber-300 bg-amber-50/40"
                        : "border-slate-300"
                    }`}
                  />
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleDecision("admitted")}
                  className="sm:col-span-2 min-h-12 px-5 py-3 rounded-xl text-base font-bold text-white bg-emerald-700 hover:bg-emerald-800 shadow-xs cursor-pointer disabled:opacity-60"
                >
                  {submitting ? "Recording..." : "Accept & Admit Into Exam"}
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => void handleDecision("denied")}
                  className="min-h-12 px-4 py-3 rounded-xl text-sm font-bold text-rose-800 bg-rose-50 hover:bg-rose-100 border border-rose-200 cursor-pointer disabled:opacity-60"
                >
                  Deny Entry
                </button>
              </div>
            </div>
          ) : null}

          <button
            type="button"
            onClick={() => {
              setLookup(null);
              void startCamera();
            }}
            className="w-full min-h-10 rounded-xl text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 cursor-pointer"
          >
            Cancel &amp; Scan Next Student
          </button>
        </section>
      ) : (
        /* Camera Scanner Panel */
        <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs space-y-4">
          <div className="text-center space-y-1">
            <h1 className="text-base font-bold text-slate-900">
              Scan Student&rsquo;s Printed Exam QR Pass
            </h1>
            <p className="text-xs text-slate-500">
              Point your rear camera at the QR code attached to the student&rsquo;s physical ID
              card.
            </p>
          </div>

          {cameraError ? (
            <div className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
              {cameraError}
            </div>
          ) : null}

          <div className="relative overflow-hidden rounded-2xl bg-slate-950 aspect-[4/3] max-w-md mx-auto flex items-center justify-center">
            <video
              ref={videoRef}
              playsInline
              muted
              className={`w-full h-full object-cover ${cameraActive ? "block" : "hidden"}`}
            />
            <canvas ref={canvasRef} className="hidden" />
            {!cameraActive ? (
              <button
                type="button"
                disabled={loadingLookup}
                onClick={() => void startCamera()}
                className="min-h-12 px-6 py-3 rounded-xl text-sm font-bold text-white shadow cursor-pointer"
                style={{ backgroundColor: "var(--brand-accent)" }}
              >
                {loadingLookup ? "Verifying Pass..." : "Start Examiner Camera Scanner"}
              </button>
            ) : (
              <div className="pointer-events-none absolute inset-6 border-2 border-emerald-400/80 rounded-2xl" />
            )}
          </div>

          {cameraActive ? (
            <div className="text-center">
              <button
                type="button"
                onClick={stopCamera}
                className="text-xs font-semibold text-slate-500 hover:text-slate-800 underline cursor-pointer"
              >
                Stop camera
              </button>
            </div>
          ) : null}

          {/* Manual Matric Fallback (for damaged/creased paper printouts) */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void handleLookup(manualInput);
            }}
            className="pt-3 border-t border-slate-100 flex gap-2"
          >
            <input
              type="text"
              required
              value={manualInput}
              onChange={(e) => setManualInput(e.target.value)}
              placeholder="Fallback: Enter Matric No (e.g. TU/2023/CSC/0042) or TUP1..."
              className="flex-1 rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-mono"
            />
            <button
              type="submit"
              disabled={loadingLookup}
              className="min-h-11 px-4 rounded-xl text-xs font-bold text-white cursor-pointer disabled:opacity-60"
              style={{ backgroundColor: "var(--brand-primary)" }}
            >
              {loadingLookup ? "..." : "Verify"}
            </button>
          </form>
        </section>
      )}

      {/* Live Exam Register Table */}
      <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-slate-900">
            Exam Attendance Register ({records.length})
          </h2>
          <a
            href={`/api/exams/${examSessionId}/register?format=csv`}
            className="min-h-9 px-3.5 py-1.5 rounded-xl text-xs font-semibold text-white inline-flex items-center"
            style={{ backgroundColor: "var(--brand-primary)" }}
          >
            Export Official CSV
          </a>
        </div>

        {records.length === 0 ? (
          <p className="text-xs text-slate-500">No students scanned into this exam hall yet.</p>
        ) : (
          <div className="overflow-x-auto max-h-80">
            <table className="w-full text-xs text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 uppercase text-slate-500">
                  <th className="py-2 pr-3">Time</th>
                  <th className="py-2 pr-3">Matric No</th>
                  <th className="py-2 pr-3">Student</th>
                  <th className="py-2 pr-3">Booklet / Seat</th>
                  <th className="py-2 pr-3">Status</th>
                  <th className="py-2">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {[...records].reverse().map((r) => (
                  <tr key={r.id}>
                    <td className="py-2 pr-3 whitespace-nowrap text-slate-600">
                      {fmtTime(r.admitted_at)}
                    </td>
                    <td className="py-2 pr-3 font-mono font-semibold text-slate-900">
                      {r.matric_no}
                    </td>
                    <td className="py-2 pr-3 text-slate-800">{r.student_name}</td>
                    <td className="py-2 pr-3 font-mono text-slate-600">
                      {r.booklet_or_seat_no ?? "—"}
                    </td>
                    <td className="py-2 pr-3">
                      <span
                        className={`text-[10px] font-bold uppercase px-2 py-0.5 rounded-full ${
                          r.decision === "admitted"
                            ? "bg-emerald-100 text-emerald-900"
                            : "bg-rose-100 text-rose-900"
                        }`}
                      >
                        {r.decision}
                      </span>
                    </td>
                    <td className="py-2 text-slate-600">
                      {r.override_reason ?? (r.flags.length > 0 ? r.flags.join(", ") : "—")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
