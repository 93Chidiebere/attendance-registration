"use client";

import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import QRCode from "qrcode";
import type { InstitutionBranding } from "@/lib/env";
import type { StudentExamPassProfile } from "@/lib/exams/service";

interface StudentExamPassPanelProps {
  initialProfile: StudentExamPassProfile;
  branding: InstitutionBranding;
  csrfToken: string;
}

/**
 * Resize and compress any uploaded or camera-snapped passport photo on the client
 * into a crisp 320x320 JPEG (~25-45 KB) for fast 3G loading in exam halls.
 */
async function compressImageToPassportDataUrl(source: HTMLImageElement | HTMLVideoElement): Promise<string> {
  const canvas = document.createElement("canvas");
  const size = 320;
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unsupported in this browser.");

  const srcW = source instanceof HTMLVideoElement ? source.videoWidth : source.naturalWidth;
  const srcH = source instanceof HTMLVideoElement ? source.videoHeight : source.naturalHeight;
  const minDim = Math.min(srcW, srcH);
  const sx = (srcW - minDim) / 2;
  const sy = (srcH - minDim) / 2;

  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, size, size);
  ctx.drawImage(source, sx, sy, minDim, minDim, 0, 0, size, size);
  return canvas.toDataURL("image/jpeg", 0.8);
}

export function StudentExamPassPanel({
  initialProfile,
  branding,
  csrfToken,
}: StudentExamPassPanelProps) {
  const [profile, setProfile] = useState<StudentExamPassProfile>(initialProfile);
  const [programme, setProgramme] = useState(
    initialProfile.programme ?? initialProfile.departmentName ?? "",
  );
  const [phone, setPhone] = useState(initialProfile.phone ?? "");
  const [photoData, setPhotoData] = useState<string | null>(initialProfile.passportPhotoData);
  const [photoChanged, setPhotoChanged] = useState(false);

  const [qrSvg, setQrSvg] = useState("");
  const [qrPngUrl, setQrPngUrl] = useState("");
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [cameraOpen, setCameraOpen] = useState(false);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  // Render crisp SVG + downloadable PNG for the student's signed printed Exam QR Pass
  useEffect(() => {
    let active = true;
    void QRCode.toString(profile.qrPassToken, {
      type: "svg",
      errorCorrectionLevel: "H", // High error correction survives folding/wear on paper ID cards
      margin: 2,
      color: { dark: "#0B1F33", light: "#FFFFFF" },
    }).then((svg) => {
      if (active) setQrSvg(svg);
    });

    void QRCode.toDataURL(profile.qrPassToken, {
      errorCorrectionLevel: "H",
      width: 512,
      margin: 2,
      color: { dark: "#0B1F33", light: "#FFFFFF" },
    }).then((png) => {
      if (active) setQrPngUrl(png);
    });

    return () => {
      active = false;
    };
  }, [profile.qrPassToken]);

  function stopCamera() {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    setCameraOpen(false);
  }

  useEffect(() => {
    return () => stopCamera();
  }, []);

  async function startPassportCamera() {
    setError(null);
    if (!navigator.mediaDevices?.getUserMedia) {
      setError("Camera unavailable — please upload a passport photo from your gallery instead.");
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: "user", width: { ideal: 480 }, height: { ideal: 480 } },
        audio: false,
      });
      streamRef.current = stream;
      setCameraOpen(true);
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          void videoRef.current.play();
        }
      }, 60);
    } catch {
      setError("Camera permission denied. Upload a passport photo from your gallery instead.");
    }
  }

  async function capturePassportFromCamera() {
    if (!videoRef.current || videoRef.current.videoWidth === 0) return;
    try {
      const dataUrl = await compressImageToPassportDataUrl(videoRef.current);
      setPhotoData(dataUrl);
      setPhotoChanged(true);
      stopCamera();
    } catch {
      setError("Could not capture photo. Please try again.");
    }
  }

  function handleFileUpload(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    const reader = new FileReader();
    reader.onload = () => {
      const img = new window.Image();
      img.onload = async () => {
        try {
          const dataUrl = await compressImageToPassportDataUrl(img);
          setPhotoData(dataUrl);
          setPhotoChanged(true);
        } catch {
          setError("Could not process image. Please try a JPEG or PNG photo.");
        }
      };
      img.src = String(reader.result);
    };
    reader.readAsDataURL(file);
  }

  async function handleSaveOnboarding(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch("/api/student/exam-pass", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-csrf-token": csrfToken,
        },
        credentials: "same-origin",
        body: JSON.stringify({
          programme: programme || null,
          phone: phone || null,
          ...(photoChanged
            ? { passport_photo_data: photoData }
            : { keep_existing_photo: true }),
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error?.message ?? "Could not save profile.");
      setProfile(body as StudentExamPassProfile);
      setPhotoChanged(false);
      setNotice(
        "Profile saved! Your Examination QR Pass below is active — print it and attach it to your physical ID card.",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save profile.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      {error ? (
        <div
          role="alert"
          className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 print:hidden"
        >
          {error}
        </div>
      ) : null}
      {notice ? (
        <div
          role="status"
          className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 print:hidden"
        >
          {notice}
        </div>
      ) : null}

      {/* 1. Self-Onboarding Form (hidden when printing QR Pass) */}
      <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs space-y-4 print:hidden">
        <div>
          <span
            className={`inline-block text-[11px] font-semibold uppercase px-2.5 py-0.5 rounded-full ${
              profile.onboarded ? "bg-emerald-100 text-emerald-900" : "bg-sky-100 text-sky-900"
            }`}
          >
            {profile.onboarded ? "Exam Profile Active" : "Step 1 · Self-Onboarding"}
          </span>
          <h1 className="mt-1.5 text-lg font-bold text-slate-900">
            Examination Profile &amp; Passport Photograph
          </h1>
          <p className="text-xs text-slate-600 mt-0.5">
            Snap or upload a clear passport photo and save your details. Examiners will scan your
            printed QR pass at the exam hall door and match your photo against your physical ID
            card.
          </p>
        </div>

        <form onSubmit={handleSaveOnboarding} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
              <p className="text-slate-500">Full Name (University SSO)</p>
              <p className="font-semibold text-slate-900 mt-0.5">{profile.name}</p>
            </div>
            <div className="rounded-xl bg-slate-50 border border-slate-200 p-3">
              <p className="text-slate-500">Matric Number &amp; Level</p>
              <p className="font-mono font-semibold text-slate-900 mt-0.5">
                {profile.matricNo}
                {profile.level ? ` · ${profile.level}L` : ""}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block text-xs">
              <span className="font-semibold text-slate-700">Programme / Department</span>
              <input
                type="text"
                value={programme}
                onChange={(e) => setProgramme(e.target.value)}
                placeholder="e.g. B.Sc. Computer Science"
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm"
              />
            </label>
            <label className="block text-xs">
              <span className="font-semibold text-slate-700">Phone Number (Optional)</span>
              <input
                type="tel"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="e.g. 0803 000 0000"
                className="mt-1 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm"
              />
            </label>
          </div>

          {/* Passport Photograph Capture / Upload */}
          <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
            <div className="flex flex-wrap items-center gap-4">
              {photoData ? (
                <Image
                  src={photoData}
                  alt="Student passport photograph"
                  width={96}
                  height={96}
                  className="h-24 w-24 rounded-xl object-cover border-2 border-white shadow-xs shrink-0"
                />
              ) : (
                <div className="h-24 w-24 rounded-xl bg-slate-200 text-slate-500 flex items-center justify-center text-xs text-center p-2 shrink-0">
                  No passport photo yet
                </div>
              )}

              <div className="space-y-2 flex-1 min-w-48">
                <p className="text-xs font-semibold text-slate-800">
                  Passport Photograph {profile.photoLocked ? "(Locked by Registrar)" : ""}
                </p>
                <p className="text-[11px] text-slate-600">
                  Clear front-facing photo in good lighting. Automatically compressed for instant
                  examiner display.
                </p>
                {!profile.photoLocked ? (
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => (cameraOpen ? stopCamera() : void startPassportCamera())}
                      className="min-h-10 px-3.5 py-2 rounded-lg text-xs font-semibold text-white cursor-pointer"
                      style={{ backgroundColor: "var(--brand-accent)" }}
                    >
                      {cameraOpen ? "Close Camera" : "Snap With Camera"}
                    </button>
                    <label className="min-h-10 px-3.5 py-2 rounded-lg text-xs font-semibold text-slate-800 bg-white border border-slate-300 hover:bg-slate-100 cursor-pointer inline-flex items-center">
                      Upload Photo
                      <input
                        type="file"
                        accept="image/*"
                        onChange={handleFileUpload}
                        className="sr-only"
                      />
                    </label>
                  </div>
                ) : null}
              </div>
            </div>

            {cameraOpen ? (
              <div className="space-y-2 pt-2">
                <video
                  ref={videoRef}
                  playsInline
                  muted
                  className="w-full max-w-xs mx-auto rounded-xl border border-slate-300 aspect-square object-cover bg-black"
                />
                <div className="flex justify-center">
                  <button
                    type="button"
                    onClick={() => void capturePassportFromCamera()}
                    className="min-h-11 px-6 py-2.5 rounded-xl text-xs font-bold text-white cursor-pointer"
                    style={{ backgroundColor: "var(--brand-primary)" }}
                  >
                    Capture Passport Photo
                  </button>
                </div>
              </div>
            ) : null}
          </div>

          <button
            type="submit"
            disabled={saving}
            className="w-full sm:w-auto min-h-11 px-6 py-2.5 rounded-xl text-sm font-bold text-white shadow-xs cursor-pointer disabled:opacity-60"
            style={{ backgroundColor: "var(--brand-primary)" }}
          >
            {saving ? "Saving..." : "Save Profile & Update Exam QR Pass"}
          </button>
        </form>
      </section>

      {/* 2. Printable ID-Card Sized Examination QR Pass */}
      <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs space-y-4 print:border-0 print:shadow-none print:p-0">
        <div className="flex flex-wrap items-center justify-between gap-2 print:hidden">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Printable Examination QR Pass (v{profile.passVersion})
            </h2>
            <p className="text-xs text-slate-500">
              Print this card and attach it to your physical Trinity University ID card for exam
              hall admission.
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => window.print()}
              className="min-h-10 px-4 py-2 rounded-xl text-xs font-bold text-white cursor-pointer"
              style={{ backgroundColor: "var(--brand-primary)" }}
            >
              Print QR Pass
            </button>
            {qrPngUrl ? (
              <a
                href={qrPngUrl}
                download={`exam-qr-${profile.matricNo.replace(/[^A-Za-z0-9]/g, "-")}.png`}
                className="min-h-10 px-4 py-2 rounded-xl text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 inline-flex items-center"
              >
                Download QR PNG
              </a>
            ) : null}
          </div>
        </div>

        {/* Crisp ID-card formatted pass (optimized for cutting & sticking onto physical ID card) */}
        <div
          id="printable-exam-pass"
          className="mx-auto max-w-sm rounded-2xl border-2 border-slate-900 overflow-hidden bg-white shadow-sm print:shadow-none"
        >
          <div
            className="px-4 py-3 text-white flex items-center justify-between gap-2"
            style={{ backgroundColor: "var(--brand-primary)" }}
          >
            <div className="flex items-center gap-2 min-w-0">
              <Image
                src={branding.logoPath}
                alt={branding.name}
                width={80}
                height={26}
                className="h-7 w-auto rounded bg-[#12416C] object-contain shrink-0"
              />
              <div className="min-w-0">
                <p className="text-xs font-bold truncate">{branding.name}</p>
                <p className="text-[10px] opacity-85 uppercase tracking-wider">
                  Examination QR Pass
                </p>
              </div>
            </div>
            <span className="text-[10px] font-mono bg-white/20 px-2 py-0.5 rounded">
              v{profile.passVersion}
            </span>
          </div>

          <div className="p-4 flex flex-col items-center text-center space-y-3">
            <div className="flex items-center gap-3 w-full text-left">
              {profile.passportPhotoData ? (
                <Image
                  src={profile.passportPhotoData}
                  alt={profile.name}
                  width={64}
                  height={64}
                  className="h-16 w-16 rounded-xl object-cover border border-slate-200 shrink-0"
                />
              ) : (
                <div className="h-16 w-16 rounded-xl bg-slate-100 border border-slate-200 flex items-center justify-center text-lg font-bold text-slate-600 shrink-0">
                  {profile.name
                    .split(" ")
                    .map((n) => n[0])
                    .slice(0, 2)
                    .join("")}
                </div>
              )}
              <div className="min-w-0">
                <p className="text-sm font-bold text-slate-900 truncate">{profile.name}</p>
                <p className="text-xs font-mono font-semibold text-sky-900">{profile.matricNo}</p>
                <p className="text-[11px] text-slate-600 truncate">
                  {profile.programme ?? profile.departmentName ?? "Student"}
                  {profile.level ? ` · ${profile.level}L` : ""}
                </p>
              </div>
            </div>

            {qrSvg ? (
              <div
                className="w-52 h-52 p-2 rounded-xl border border-slate-200 bg-white [&>svg]:w-full [&>svg]:h-full"
                dangerouslySetInnerHTML={{ __html: qrSvg }}
              />
            ) : (
              <div className="w-52 h-52 rounded-xl bg-slate-100 animate-pulse" />
            )}

            <p className="text-[10px] text-slate-500 leading-snug">
              Attach securely to your physical Student ID Card. Present to the invigilator at the
              examination hall entrance.
            </p>
          </div>
        </div>
      </section>
    </div>
  );
}
