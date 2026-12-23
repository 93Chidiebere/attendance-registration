"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { FaceCaptureFrame, LivenessPrompt } from "@/lib/face/types";

interface LivenessCameraCaptureProps {
  prompt: LivenessPrompt;
  instruction: string;
  busy?: boolean;
  onCaptureComplete: (frames: FaceCaptureFrame[]) => void;
}

export function LivenessCameraCapture({
  prompt,
  instruction,
  busy = false,
  onCaptureComplete,
}: LivenessCameraCaptureProps) {
  const [cameraReady, setCameraReady] = useState(false);
  const [capturing, setCapturing] = useState(false);
  const [progressStep, setProgressStep] = useState(0);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [lightingHint, setLightingHint] = useState<string | null>(null);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);

  const stopCamera = useCallback(() => {
    if (streamRef.current) {
      for (const track of streamRef.current.getTracks()) {
        track.stop();
      }
      streamRef.current = null;
    }
    setCameraReady(false);
  }, []);

  const startCamera = useCallback(async () => {
    setCameraError(null);
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setCameraError(
        "Front camera is unavailable in this browser. Ensure HTTPS or select the supervised non-biometric path.",
      );
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: "user" },
          width: { ideal: 320 },
          height: { ideal: 240 },
        },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraReady(true);
    } catch {
      setCameraError(
        "Camera permission denied or front camera unavailable. Allow camera access or use the supervised non-biometric alternative.",
      );
    }
  }, []);

  useEffect(() => {
    return () => stopCamera();
  }, [stopCamera]);

  async function runGuidedCapture() {
    const video = videoRef.current;
    const canvas = canvasRef.current;
    if (!video || !canvas || !cameraReady) return;

    setCapturing(true);
    setProgressStep(0);
    setLightingHint(null);

    const frames: FaceCaptureFrame[] = [];
    const targetWidth = 320;
    const targetHeight = 240;
    canvas.width = targetWidth;
    canvas.height = targetHeight;
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) {
      setCapturing(false);
      return;
    }

    for (let i = 0; i < 3; i++) {
      setProgressStep(i + 1);
      ctx.drawImage(video, 0, 0, targetWidth, targetHeight);

      // Estimate average brightness (0..1) for real-time low-light guidance
      const img = ctx.getImageData(0, 0, targetWidth, targetHeight);
      let lumaSum = 0;
      const step = 16;
      let count = 0;
      for (let p = 0; p < img.data.length; p += 4 * step) {
        lumaSum +=
          (0.299 * img.data[p]! + 0.587 * img.data[p + 1]! + 0.114 * img.data[p + 2]!) / 255;
        count++;
      }
      const brightness = count > 0 ? Math.round((lumaSum / count) * 1000) / 1000 : 0.5;
      if (brightness < 0.12) {
        setLightingHint("Low light detected — face a window or bright light if possible.");
      }

      const dataBase64 = canvas.toDataURL("image/jpeg", 0.65);
      frames.push({
        dataBase64,
        capturedAtMs: Date.now(),
        width: targetWidth,
        height: targetHeight,
        clientMetrics: { brightness },
      });

      if (i < 2) {
        await new Promise((resolve) => setTimeout(resolve, 450));
      }
    }

    stopCamera();
    setCapturing(false);
    onCaptureComplete(frames);
  }

  return (
    <div className="space-y-3">
      <div className="rounded-xl bg-sky-50 border border-sky-200 p-3 text-xs text-sky-950">
        <p className="font-bold uppercase tracking-wide text-[11px] text-sky-800">
          Liveness Challenge: {prompt.replace("_", " ")}
        </p>
        <p className="mt-0.5 text-sm font-semibold">{instruction}</p>
      </div>

      <div className="relative rounded-2xl overflow-hidden bg-slate-950 aspect-[4/3] flex items-center justify-center">
        <video
          ref={videoRef}
          playsInline
          muted
          className={`w-full h-full object-cover scale-x-[-1] ${cameraReady ? "block" : "hidden"}`}
        />
        <canvas ref={canvasRef} className="hidden" />

        {cameraReady ? (
          <div
            className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center"
            aria-hidden="true"
          >
            <div className="w-44 h-56 rounded-full border-4 border-[#0EA5B7] shadow-[0_0_0_9999px_rgba(0,0,0,0.45)]" />
            <p className="mt-3 text-xs font-semibold text-white bg-black/60 px-3 py-1 rounded-full">
              {capturing
                ? `Capturing frame ${progressStep} of 3...`
                : "Center your face inside the oval"}
            </p>
          </div>
        ) : (
          <div className="p-6 text-center space-y-3">
            <p className="text-xs text-slate-200">
              Center your face in good light. Frames are compressed for low data usage.
            </p>
            <button
              type="button"
              onClick={() => void startCamera()}
              className="min-h-11 px-5 py-2.5 rounded-xl text-sm font-bold text-slate-950 cursor-pointer"
              style={{ backgroundColor: "var(--brand-gold)" }}
            >
              Start Front Camera
            </button>
          </div>
        )}
      </div>

      {lightingHint ? (
        <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
          {lightingHint}
        </p>
      ) : null}

      {cameraError ? (
        <p className="text-xs text-rose-800 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
          {cameraError}
        </p>
      ) : null}

      {cameraReady ? (
        <button
          type="button"
          disabled={capturing || busy}
          onClick={() => void runGuidedCapture()}
          className="w-full min-h-12 rounded-xl text-sm font-bold text-white shadow cursor-pointer disabled:opacity-60"
          style={{ backgroundColor: "var(--brand-primary)" }}
        >
          {capturing
            ? `Capturing (${progressStep}/3)...`
            : busy
              ? "Verifying..."
              : "Perform Prompt & Capture"}
        </button>
      ) : null}
    </div>
  );
}
