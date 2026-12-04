"use client";

import { useState } from "react";

export interface VenueRowItem {
  id: string;
  name: string;
  building: string;
  capacity: number;
  lat: number | null;
  lng: number | null;
  tolerance_m: number;
  network_cidrs: string[];
  proximity_policy: { mode?: string; requireNetworkForHigh?: boolean };
}

interface VenuesManagerProps {
  csrfToken: string;
  initialVenues: VenueRowItem[];
}

export function VenuesManager({ csrfToken, initialVenues }: VenuesManagerProps) {
  const [venues, setVenues] = useState<VenueRowItem[]>(initialVenues);
  const [name, setName] = useState("");
  const [building, setBuilding] = useState("");
  const [capacity, setCapacity] = useState("80");
  const [lat, setLat] = useState("6.5095");
  const [lng, setLng] = useState("3.3711");
  const [toleranceM, setToleranceM] = useState("50");
  const [cidrs, setCidrs] = useState("");
  const [mode, setMode] = useState<"standard" | "strict_network" | "campus_geofence">("standard");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const networkCidrs = cidrs
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await fetch("/api/venues", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-csrf-token": csrfToken,
        },
        credentials: "same-origin",
        body: JSON.stringify({
          name,
          building,
          capacity: Number(capacity),
          lat: lat.trim() ? Number(lat) : null,
          lng: lng.trim() ? Number(lng) : null,
          tolerance_m: Number(toleranceM),
          network_cidrs: networkCidrs,
          proximity_policy: { mode, requireNetworkForHigh: mode === "strict_network" },
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.error?.message ?? "Failed to create venue");
      setVenues((prev) => [...prev, body.venue].sort((a, b) => a.name.localeCompare(b.name)));
      setName("");
      setBuilding("");
      setCidrs("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create venue");
    } finally {
      setBusy(false);
    }
  }

  async function handleDelete(id: string) {
    setError(null);
    const res = await fetch(`/api/venues/${id}`, {
      method: "DELETE",
      headers: { "x-csrf-token": csrfToken },
      credentials: "same-origin",
    });
    const body = await res.json();
    if (!res.ok) {
      setError(body?.error?.message ?? "Failed to delete venue");
      return;
    }
    setVenues((prev) => prev.filter((v) => v.id !== id));
  }

  return (
    <div className="space-y-6">
      {error ? (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
          {error}
        </div>
      ) : null}

      <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs">
        <h2 className="text-base font-semibold text-slate-900">Add Campus Venue</h2>
        <form onSubmit={handleCreate} className="mt-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
          <label className="text-xs font-medium text-slate-700">
            Venue Name *
            <input
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. ICT Lab 2"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </label>
          <label className="text-xs font-medium text-slate-700">
            Building *
            <input
              required
              value={building}
              onChange={(e) => setBuilding(e.target.value)}
              placeholder="e.g. Science & Computing Wing"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </label>
          <label className="text-xs font-medium text-slate-700">
            Capacity *
            <input
              type="number"
              required
              min={1}
              value={capacity}
              onChange={(e) => setCapacity(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </label>
          <label className="text-xs font-medium text-slate-700">
            Latitude
            <input
              value={lat}
              onChange={(e) => setLat(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
            />
          </label>
          <label className="text-xs font-medium text-slate-700">
            Longitude
            <input
              value={lng}
              onChange={(e) => setLng(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
            />
          </label>
          <label className="text-xs font-medium text-slate-700">
            GPS Tolerance (m)
            <input
              type="number"
              min={10}
              max={2000}
              value={toleranceM}
              onChange={(e) => setToleranceM(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </label>
          <label className="text-xs font-medium text-slate-700 sm:col-span-2">
            Venue Wi-Fi CIDRs (comma-separated, e.g. 10.20.2.0/24)
            <input
              value={cidrs}
              onChange={(e) => setCidrs(e.target.value)}
              placeholder="10.20.2.0/24, 10.20.3.0/24"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
            />
          </label>
          <label className="text-xs font-medium text-slate-700">
            Proximity Policy Mode
            <select
              value={mode}
              onChange={(e) =>
                setMode(e.target.value as "standard" | "strict_network" | "campus_geofence")
              }
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm bg-white"
            >
              <option value="standard">Standard (Wi-Fi or Campus GPS)</option>
              <option value="strict_network">Strict Venue Wi-Fi CIDR</option>
              <option value="campus_geofence">Campus Geofence</option>
            </select>
          </label>

          <div className="sm:col-span-2 lg:col-span-3 flex justify-end pt-1">
            <button
              type="submit"
              disabled={busy}
              className="min-h-11 px-5 py-2.5 rounded-xl text-sm font-semibold text-white cursor-pointer disabled:opacity-60"
              style={{ backgroundColor: "var(--brand-primary)" }}
            >
              {busy ? "Saving..." : "Add Venue"}
            </button>
          </div>
        </form>
      </section>

      <section className="rounded-2xl bg-white border border-slate-200 p-5 shadow-xs">
        <h2 className="text-base font-semibold text-slate-900">
          Configured Venues ({venues.length})
        </h2>
        {venues.length === 0 ? (
          <p className="mt-3 text-sm text-slate-500">
            No venues configured yet. Import the pilot dataset or add a venue above.
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                  <th className="py-2 pr-4">Venue</th>
                  <th className="py-2 pr-4">Building</th>
                  <th className="py-2 pr-4">Cap.</th>
                  <th className="py-2 pr-4">Wi-Fi CIDRs</th>
                  <th className="py-2 pr-4">Coords / Tol.</th>
                  <th className="py-2 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {venues.map((v) => (
                  <tr key={v.id}>
                    <td className="py-2.5 pr-4 font-semibold text-slate-900">{v.name}</td>
                    <td className="py-2.5 pr-4 text-slate-600">{v.building}</td>
                    <td className="py-2.5 pr-4">{v.capacity}</td>
                    <td className="py-2.5 pr-4 font-mono text-xs text-slate-700">
                      {v.network_cidrs.length > 0 ? v.network_cidrs.join(", ") : "—"}
                    </td>
                    <td className="py-2.5 pr-4 font-mono text-xs text-slate-600">
                      {v.lat !== null && v.lng !== null
                        ? `${v.lat.toFixed(4)}, ${v.lng.toFixed(4)} (±${v.tolerance_m}m)`
                        : `±${v.tolerance_m}m`}
                    </td>
                    <td className="py-2.5 text-right">
                      <button
                        type="button"
                        onClick={() => handleDelete(v.id)}
                        className="text-xs font-semibold text-rose-700 hover:underline cursor-pointer"
                      >
                        Delete
                      </button>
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
