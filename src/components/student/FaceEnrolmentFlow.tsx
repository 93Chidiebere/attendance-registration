"use client";

import { useState } from "react";
import Link from "next/link";
import type { FaceStatusResponse } from "@/lib/face/service";
import type { FaceCaptureFrame, LivenessPrompt } from "@/lib/face/types";
import { LivenessCameraCapture } from "@/components/student/LivenessCameraCapture";

interface FaceEnrolmentFlowProps {
  csrfToken: string;
  initialStatus: FaceStatusResponse;
  institutionName: string;
}

export function FaceEnrolmentFlow({
  csrfToken,
  initialStatus,
  institutionName,
}: FaceEnrolmentFlowProps) {
  const [status, setStatus] = useState<FaceStatusResponse>(initialStatus);
  const [challenge, setChallenge] = useState<{
    challengeId: string;
    prompt: LivenessPrompt;
    instruction: string;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function submitConsent(mode: "biometric_face" | "non_biometric_alternative") {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/face/consent", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        credentials: "same-origin",
        body: JSON.stringify({ mode }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error?.message ?? "Failed to record consent");

      const fresh = await fetch("/api/face/status", { credentials: "same-origin" });
      if (fresh.ok) setStatus((await fresh.json()) as FaceStatusResponse);

      if (mode === "non_biometric_alternative") {
        setMessage(
          "Supervised non-biometric verification selected. Your scans will be queued for lecturer verification without storing any face template.",
        );
      } else {
        setMessage("Biometric consent recorded. Start your one-time face enrolment below.");
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Consent submission failed");
    } finally {
      setBusy(false);
    }
  }

  async function requestChallenge() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/face/challenge", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        credentials: "same-origin",
        body: JSON.stringify({ purpose: "enrol" }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error?.message ?? "Could not start liveness challenge");
      setChallenge(body.challenge);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not start challenge");
    } finally {
      setBusy(false);
    }
  }

  async function handleEnrolFrames(frames: FaceCaptureFrame[]) {
    if (!challenge) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/face/enrol", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-csrf-token": csrfToken },
        credentials: "same-origin",
        body: JSON.stringify({ challenge_id: challenge.challengeId, frames }),
      });
      const body = await res.json();
      if (!res.ok) {
        throw new Error(body?.error?.message ?? "Enrolment verification failed");
      }
      setChallenge(null);
      setMessage(body.message);
      const fresh = await fetch("/api/face/status", { credentials: "same-origin" });
      if (fresh.ok) setStatus((await fresh.json()) as FaceStatusResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Enrolment failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-5">
      {error ? (
        <div role="alert" className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800">
          {error}
        </div>
      ) : null}
      {message ? (
        <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          {message}
        </div>
      ) : null}

      <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs space-y-2">
        <p className="text-xs uppercase font-semibold text-slate-500">Current Enrolment Status</p>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-lg font-bold text-slate-900">
            {status.templateStatus === "active"
              ? "Enrolled & Ready to Scan"
              : status.templateStatus === "pending_admin_review"
                ? "Pending Admin Portal-Photo Review"
                : status.templateStatus === "opted_out"
                  ? "Supervised Non-Biometric Path Active"
                  : "One-Time Face Enrolment Required"}
          </h1>
          <span className="text-xs font-semibold uppercase px-2.5 py-1 rounded-full bg-slate-100 text-slate-800">
            {status.templateStatus.replaceAll("_", " ")}
          </span>
        </div>
        {status.templateStatus === "active" || status.templateStatus === "opted_out" ? (
          <div className="pt-2">
            <Link
              href="/scan"
              className="inline-flex items-center justify-center min-h-11 px-5 rounded-xl text-sm font-semibold text-white"
              style={{ backgroundColor: "var(--brand-primary)" }}
            >
              Proceed to Classroom QR Scanner
            </Link>
          </div>
        ) : null}
      </section>

      {/* Step 1: NDPA 2023 Explicit Consent */}
      <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs space-y-3">
        <h2 className="text-base font-bold text-slate-900">
          Biometric Privacy Notice (NDPA 2023)
        </h2>
        <ul className="text-xs text-slate-600 space-y-1.5 list-disc pl-5">
          <li>
            {institutionName} converts your enrolment capture into an{" "}
            <strong>AES-256 encrypted mathematical template</strong> solely to verify your classroom
            attendance and prevent proxy sign-ins.
          </li>
          <li>
            Raw video is never stored. Accepted attendance scans store only the match score and
            decision; failed/flagged captures are auto-purged after 30 days.
          </li>
          <li>
            You may withdraw consent or request deletion through the Registrar at any time, or
            choose the <strong>supervised non-biometric alternative</strong> below.
          </li>
        </ul>

        <div className="flex flex-col sm:flex-row gap-2.5 pt-2">
          <button
            type="button"
            disabled={busy}
            onClick={() => void submitConsent("biometric_face")}
            className="flex-1 min-h-11 px-4 py-2.5 rounded-xl text-sm font-semibold text-white cursor-pointer disabled:opacity-60"
            style={{ backgroundColor: "var(--brand-primary)" }}
          >
            I Consent to Face Verification
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void submitConsent("non_biometric_alternative")}
            className="flex-1 min-h-11 px-4 py-2.5 rounded-xl text-sm font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 cursor-pointer disabled:opacity-60"
          >
            Use Non-Biometric Supervised Path
          </button>
        </div>
      </section>

      {/* Step 2: Live Enrolment Capture */}
      {status.consentGranted && status.consentType === "biometric_face" ? (
        <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-bold text-slate-900">Capture Face Template</h2>
              <p className="text-xs text-slate-500">
                Compared once against your verified university portal photo.
              </p>
            </div>
            {!challenge ? (
              <button
                type="button"
                disabled={busy}
                onClick={() => void requestChallenge()}
                className="min-h-10 px-4 py-2 rounded-xl text-xs font-semibold text-white cursor-pointer"
                style={{ backgroundColor: "var(--brand-accent)" }}
              >
                Begin Live Capture
              </button>
            ) : null}
          </div>

          {challenge ? (
            <LivenessCameraCapture
              prompt={challenge.prompt}
              instruction={challenge.instruction}
              busy={busy}
              onCaptureComplete={(frames) => void handleEnrolFrames(frames)}
            />
          ) : null}
        </section>
      ) : null}
    </div>
  );
}
