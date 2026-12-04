"use client";

import { useEffect, useState } from "react";

export function OfflineBanner() {
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const sync = () => setOffline(!navigator.onLine);
    sync();

    window.addEventListener("online", sync);
    window.addEventListener("offline", sync);
    return () => {
      window.removeEventListener("online", sync);
      window.removeEventListener("offline", sync);
    };
  }, []);

  if (!offline) return null;

  return (
    <div
      role="alert"
      className="w-full px-4 py-3 text-sm font-medium text-white text-center"
      style={{ backgroundColor: "var(--brand-alert)" }}
    >
      You are currently offline. Live connection is required to sign in or mark attendance — please
      reconnect to campus Wi-Fi or mobile data.
    </div>
  );
}
