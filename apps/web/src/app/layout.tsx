import type { Metadata, Viewport } from "next";
import { fontVars } from "@/fonts";
import { env } from "@/lib/env";
import "./globals.css";

const title = "Thyris · Perpetuals for Solana's most active tokens";
const description = "Perpetual markets on Solana's most active tokens, priced live from their own pools. Your margin only leaves with a post-quantum signature.";

export const metadata: Metadata = {
  metadataBase: new URL(env.siteUrl),
  title: { default: title, template: "%s · Thyris" },
  description,
  applicationName: "Thyris",
  openGraph: { title, description, url: env.siteUrl, siteName: "Thyris", type: "website" },
  twitter: { card: "summary_large_image", title, description },
  manifest: "/manifest.webmanifest",
};

export const viewport: Viewport = {
  themeColor: "#070B0A",
  colorScheme: "dark",
  width: "device-width",
  initialScale: 1,
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className={fontVars}>
      <body>
        {children}
        <div className="grain" aria-hidden="true" />
      </body>
    </html>
  );
}
