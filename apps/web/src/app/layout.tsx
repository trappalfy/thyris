import { GeistMono } from "geist/font/mono";
import { GeistSans } from "geist/font/sans";
import type { Metadata, Viewport } from "next";
import { env } from "@/lib/env";
import "./globals.css";

const title = "Thyris · Perpetuals for Solana's most active tokens";
const description = "Perpetual markets for Solana's most active tokens. Margin secured by post-quantum signatures.";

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
    <html lang="en" className={`${GeistSans.variable} ${GeistMono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
