/**
 * Same-origin token icon proxy (THYRIS-REDO §4.4): GET /api/img?src=<url>&w=64|128.
 * Only hosts on the allowlist are fetched: the indexer (NEXT_PUBLIC_API_URL), the IPFS gateway
 * (IPFS_GATEWAY) and IMG_ALLOWED_HOSTS. No redirects are followed, 3 MB cap, png/jpeg/gif/webp by
 * magic bytes (never SVG), re-encoded by sharp to a square WebP, cached for 7 days.
 * Being same-origin, a failed icon is a plain 404 the <img> can react to (no cross-origin ORB block).
 */
import sharp from "sharp";

export const runtime = "nodejs";

const SIZES = new Set([64, 128]);
const MAX_BYTES = 3 * 1024 * 1024;
const TIMEOUT_MS = 5000;
const WEEK = 7 * 24 * 3600;

function hostOf(u: string | undefined): string | null {
  if (!u) return null;
  try {
    return new URL(u).host;
  } catch {
    return null;
  }
}

const apiOrigin = (() => {
  try {
    return new URL(process.env.NEXT_PUBLIC_API_URL || "").origin;
  } catch {
    return null;
  }
})();

const ALLOWED = new Set(
  [
    hostOf(process.env.NEXT_PUBLIC_API_URL),
    ...(process.env.IPFS_GATEWAY || "https://ipfs.filebase.io/ipfs/,https://gateway.pinata.cloud/ipfs/").split(",").map((g) => hostOf(g.trim())),
    ...(process.env.IMG_ALLOWED_HOSTS || "").split(",").map((h) => h.trim().toLowerCase()),
  ].filter((h): h is string => Boolean(h)),
);

function allowed(raw: string): URL | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.username || u.password) return null;
  if (!ALLOWED.has(u.host.toLowerCase())) return null;
  // https everywhere; plain http only for the configured indexer origin (local development)
  if (u.protocol !== "https:" && !(u.protocol === "http:" && u.origin === apiOrigin)) return null;
  return u;
}

function sniff(b: Uint8Array): boolean {
  const png = b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47;
  const jpeg = b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  const gif = b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38;
  const webp = b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50;
  return b.length >= 12 && (png || jpeg || gif || webp);
}

async function readCapped(res: Response): Promise<Uint8Array | null> {
  const len = Number(res.headers.get("content-length"));
  if (Number.isFinite(len) && len > MAX_BYTES) return null;
  if (!res.body) return null;
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_BYTES) {
      await reader.cancel();
      return null;
    }
    parts.push(value);
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.byteLength;
  }
  return out;
}

/** Small in-process cache so a page full of icons does not re-encode the same picture. */
const memo = new Map<string, Uint8Array>();
const MEMO_MAX = 500;

const miss = (status = 404) => new Response(null, { status, headers: { "cache-control": "public, max-age=600" } });

export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const w = Number(q.get("w") || 64);
  const src = q.get("src") || "";
  if (!SIZES.has(w) || src.length > 1000) return miss(400);
  const u = allowed(src);
  if (!u) return miss(400);
  const key = `${w}|${u.href}`;
  let out = memo.get(key);
  if (!out) {
    let res: Response;
    try {
      res = await fetch(u, { redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS), headers: { accept: "image/webp,image/png,image/jpeg,image/gif" } });
    } catch {
      return miss(502);
    }
    if (res.status !== 200) {
      await res.body?.cancel();
      return miss();
    }
    const body = await readCapped(res);
    if (!body || !sniff(body)) return miss();
    try {
      const buf = await sharp(body, { limitInputPixels: 40_000_000, animated: false, failOn: "error" })
        .rotate()
        .resize(w, w, { fit: "cover" })
        .webp({ quality: 82, effort: 4 })
        .toBuffer();
      out = new Uint8Array(buf);
    } catch {
      return miss();
    }
    if (memo.size >= MEMO_MAX) memo.delete(memo.keys().next().value!);
    memo.set(key, out);
  }
  return new Response(out as BodyInit, {
    headers: {
      "content-type": "image/webp",
      "cache-control": `public, max-age=${WEEK}, stale-while-revalidate=${WEEK}`,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'",
    },
  });
}
