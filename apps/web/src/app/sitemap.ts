import type { MetadataRoute } from "next";
import { env } from "@/lib/env";
import { DOCS } from "@/components/docs/nav";

export default function sitemap(): MetadataRoute.Sitemap {
  const base = env.siteUrl;
  return [
    { url: `${base}/`, changeFrequency: "daily", priority: 1 },
    { url: `${base}/docs`, changeFrequency: "weekly", priority: 0.8 },
    ...DOCS.filter((d) => d.slug).map((d) => ({ url: `${base}/docs/${d.slug}`, changeFrequency: "weekly" as const, priority: 0.6 })),
    { url: `${base}/app`, changeFrequency: "daily", priority: 0.7 },
  ];
}
