import type { MetadataRoute } from "next";
import { env } from "@/lib/env";
import { DOCS } from "@/lib/docsNav";

export default function sitemap(): MetadataRoute.Sitemap {
  const base = env.siteUrl;
  return [
    { url: `${base}/`, changeFrequency: "daily", priority: 1 },
    { url: `${base}/docs`, changeFrequency: "weekly", priority: 0.8 },
    ...DOCS.filter((d) => d.slug).map((d) => ({ url: `${base}/docs/${d.slug}`, changeFrequency: "weekly" as const, priority: 0.6 })),
    { url: `${base}/app`, changeFrequency: "daily", priority: 0.7 },
    { url: `${base}/app/markets`, changeFrequency: "hourly", priority: 0.6 },
    { url: `${base}/status`, changeFrequency: "always", priority: 0.3 },
    { url: `${base}/terms`, changeFrequency: "monthly", priority: 0.2 },
    { url: `${base}/privacy`, changeFrequency: "monthly", priority: 0.2 },
  ];
}
