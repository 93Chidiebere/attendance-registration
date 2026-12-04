import { NextResponse } from "next/server";
import { getInstitutionBranding } from "@/lib/env";

export const dynamic = "force-dynamic";

export async function GET() {
  const brand = getInstitutionBranding();
  const manifest = {
    name: `${brand.name} Attendance Portal`,
    short_name: brand.shortName,
    description: `${brand.name} (${brand.campus}) — ${brand.motto}. Campus Attendance PWA.`,
    start_url: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: brand.secondaryColor,
    theme_color: brand.primaryColor,
    icons: [
      {
        src: "/brand/icon.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any maskable",
      },
      {
        src: brand.logoPath,
        sizes: "512x270",
        type: "image/png",
        purpose: "any",
      },
    ],
  };

  return new NextResponse(JSON.stringify(manifest, null, 2), {
    status: 200,
    headers: {
      "Content-Type": "application/manifest+json; charset=utf-8",
      "Cache-Control": "public, max-age=300",
    },
  });
}
