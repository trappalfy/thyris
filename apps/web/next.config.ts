import createMDX from "@next/mdx";
import type { NextConfig } from "next";

const api = process.env.NEXT_PUBLIC_API_URL ?? "";
const ws = process.env.NEXT_PUBLIC_WS_URL ?? "";
const rpc = process.env.NEXT_PUBLIC_SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com";
const rpcWs = rpc.replace(/^http/, "ws");
const isDev = process.env.NODE_ENV !== "production";

// §10: connect-src = own API + WS + Solana RPC. No third-party trackers.
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  // token icons come through the same-origin /api/img proxy
  "img-src 'self' data: blob:",
  "font-src 'self'",
  `connect-src 'self' ${api} ${ws} ${rpc} ${rpcWs}${isDev ? " ws://localhost:* http://localhost:*" : ""}`.replace(/\s+/g, " ").trim(),
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "object-src 'none'",
].join("; ");

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // no generated AGENTS.md in the repo
  agentRules: false,
  experimental: { agentUpgrade: false },
  pageExtensions: ["ts", "tsx", "mdx"],
  transpilePackages: ["@thyris/core", "@thyris/pq", "@thyris/sdk"],
  // next/image serves the portal photo as AVIF/WebP at the sizes the layout asks for (§3.2)
  devIndicators: false,
  images: { formats: ["image/avif", "image/webp"], qualities: [75, 80], minimumCacheTTL: 60 * 60 * 24 * 30, deviceSizes: [390, 640, 828, 1080, 1280, 1440, 1920, 2560, 3200] },
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Content-Security-Policy", value: csp },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
};

const withMDX = createMDX({
  options: {
    remarkPlugins: ["remark-gfm"],
    rehypePlugins: ["rehype-slug"],
  },
});

export default withMDX(nextConfig);
