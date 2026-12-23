import type { Metadata, Viewport } from "next";
import type { CSSProperties, ReactNode } from "react";
import { getInstitutionBranding } from "@/lib/env";
import { PwaRegistrar } from "@/components/PwaRegistrar";
import { OfflineBanner } from "@/components/OfflineBanner";
import "./globals.css";

export function generateMetadata(): Metadata {
  const brand = getInstitutionBranding();
  return {
    title: `${brand.name} — Attendance Portal`,
    description: `${brand.name} (${brand.campus}) — ${brand.motto}. Verified campus attendance platform.`,
    manifest: "/manifest.webmanifest",
    appleWebApp: {
      capable: true,
      statusBarStyle: "black-translucent",
      title: brand.shortName,
    },
    icons: {
      icon: "/brand/icon.svg",
      apple: "/brand/icon.svg",
    },
  };
}

export function generateViewport(): Viewport {
  const brand = getInstitutionBranding();
  return {
    themeColor: brand.primaryColor,
    width: "device-width",
    initialScale: 1,
  };
}

export default function RootLayout({ children }: { children: ReactNode }) {
  const brand = getInstitutionBranding();

  const themeVars = {
    "--brand-primary": brand.primaryColor,
    "--brand-secondary": brand.secondaryColor,
    "--brand-accent": brand.accentColor,
    "--brand-alert": brand.alertColor,
    "--brand-gold": brand.goldColor,
  } as CSSProperties;

  return (
    <html lang="en" style={themeVars}>
      <body className="min-h-screen flex flex-col bg-slate-50 text-slate-900">
        <a href="#main-content" className="skip-link">
          Skip to main content
        </a>
        <PwaRegistrar />
        <OfflineBanner />
        <div id="main-content" tabIndex={-1} className="flex-1 flex flex-col outline-none">
          {children}
        </div>
      </body>
    </html>
  );
}
