import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: "Thyris",
    short_name: "Thyris",
    description: "Perpetual markets for Solana's most active tokens. Margin secured by post-quantum signatures.",
    start_url: "/app",
    display: "standalone",
    background_color: "#070B0A",
    theme_color: "#070B0A",
    icons: [
      { src: "/brand/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/brand/icon-512.png", sizes: "512x512", type: "image/png" },
    ],
  };
}
