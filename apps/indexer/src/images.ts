/**
 * Token image proxy (§10): GET /img/:mint.webp. Source URLs come from our own market data, never
 * from the client. The token's Metaplex metadata (uri -> JSON -> image) is tried first, then the
 * GeckoTerminal image. ipfs:// links are rewritten to the configured https gateway.
 * https only, private/loopback hosts refused, 5 s timeout, 3 MB cap,
 * png/jpeg/webp/gif by magic bytes (never SVG), re-encoded by sharp to a 128x128 WebP.
 * Disk cache in apps/indexer/.cache/img plus an in-memory LRU.
 */
import dns from "node:dns";
import { lookup } from "node:dns/promises";
import https from "node:https";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import net from "node:net";
import path from "node:path";
import sharp from "sharp";
import type { Logger } from "./log";
import { Lru, errMsg } from "./util";

export const IMG_SIZE = 128;
export const MAX_IMAGE_BYTES = 3 * 1024 * 1024;
const MAX_JSON_BYTES = 64 * 1024;
const TIMEOUT_MS = 5000;
const FAIL_TTL_MS = 30 * 60 * 1000;

export interface ImageSource {
  imageUrl: string | null;
  metadataUri: string | null;
}

/** ipfs://CID/path (or ipfs://ipfs/CID/path) -> {gateway}CID/path; other links unchanged. */
export function ipfsToGateway(u: string, gateway: string): string {
  if (!u.startsWith("ipfs://")) return u;
  const rest = u.slice("ipfs://".length).replace(/^ipfs\//, "");
  return `${gateway.endsWith("/") ? gateway : `${gateway}/`}${rest}`;
}

export type ImageKind = "png" | "jpeg" | "gif" | "webp";

export function sniffImage(b: Uint8Array): ImageKind | null {
  if (b.length >= 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b.length >= 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return "gif";
  if (
    b.length >= 12 &&
    b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 &&
    b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50
  )
    return "webp";
  return null;
}

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split(".").map(Number) as [number, number];
    return (
      a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224
    );
  }
  const l = ip.toLowerCase();
  if (l === "::1" || l === "::") return true;
  if (l.startsWith("::ffff:")) return isPrivateIp(l.slice(7));
  return l.startsWith("fc") || l.startsWith("fd") || l.startsWith("fe8") || l.startsWith("fe9") || l.startsWith("fea") || l.startsWith("feb");
}

/** https URL whose host resolves to public addresses only. */
export async function assertPublicHttps(raw: string): Promise<URL> {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    throw new Error("bad url");
  }
  if (u.protocol !== "https:") throw new Error("not https");
  if (u.username || u.password) throw new Error("credentials in url");
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) throw new Error("private host");
  const addrs = net.isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (addrs.length === 0 || addrs.some((a) => isPrivateIp(a.address))) throw new Error("private address");
  return u;
}

/**
 * DNS lookup for outgoing image requests: refuses private addresses, and the socket connects to exactly
 * the address returned here, so a host cannot pass the check and then rebind to an internal address.
 */
export const publicLookup: typeof dns.lookup = ((hostname: string, options: dns.LookupOptions, cb: (...a: unknown[]) => void) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addrs) => {
    if (err) return cb(err);
    const list = addrs as unknown as dns.LookupAddress[];
    if (!list.length || list.some((a) => isPrivateIp(a.address))) return cb(Object.assign(new Error("private address"), { code: "EPRIVATE" }));
    if (options.all) return cb(null, list);
    cb(null, list[0]!.address, list[0]!.family);
  });
}) as typeof dns.lookup;

interface Fetched {
  status: number;
  location: string | null;
  type: string;
  body: Buffer;
}

function getOnce(u: URL, maxBytes: number, accept: string, signal: AbortSignal): Promise<Fetched> {
  return new Promise((resolve, reject) => {
    const req = https.get(u, { lookup: publicLookup, signal, headers: { accept, "user-agent": "thyris-image-proxy/0.1" } }, (res) => {
      const status = res.statusCode ?? 0;
      const type = String(res.headers["content-type"] ?? "");
      if (status >= 300 && status < 400) {
        res.resume();
        return resolve({ status, location: res.headers.location ?? null, type, body: Buffer.alloc(0) });
      }
      if (status < 200 || status >= 300) {
        res.resume();
        return reject(new Error(`HTTP ${status}`));
      }
      const len = Number(res.headers["content-length"]);
      if (Number.isFinite(len) && len > maxBytes) {
        res.destroy();
        return reject(new Error("too large"));
      }
      const chunks: Buffer[] = [];
      let total = 0;
      res.on("data", (c: Buffer) => {
        total += c.byteLength;
        if (total > maxBytes) {
          res.destroy();
          reject(new Error("too large"));
          return;
        }
        chunks.push(c);
      });
      res.on("end", () => resolve({ status, location: null, type, body: Buffer.concat(chunks) }));
      res.on("error", reject);
    });
    req.on("error", reject);
  });
}

async function fetchLimited(url: string, maxBytes: number, accept: string): Promise<{ body: Buffer; type: string }> {
  const signal = AbortSignal.timeout(TIMEOUT_MS);
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    const u = await assertPublicHttps(current);
    const res = await getOnce(u, maxBytes, accept, signal);
    if (res.status >= 300 && res.status < 400) {
      if (!res.location) throw new Error("redirect without location");
      current = new URL(res.location, u).toString();
      continue;
    }
    return { body: res.body, type: res.type };
  }
  throw new Error("too many redirects");
}

/** Re-encode any accepted image to a 128x128 WebP (first frame only for animations). */
export async function toThumbnail(input: Buffer): Promise<Buffer> {
  const kind = sniffImage(input);
  if (!kind) throw new Error("unsupported image type");
  return sharp(input, { limitInputPixels: 40_000_000, animated: false, failOn: "error" })
    .rotate()
    .resize(IMG_SIZE, IMG_SIZE, { fit: "cover" })
    .webp({ quality: 80, effort: 4 })
    .toBuffer();
}

export class ImageProxy {
  private mem = new Lru<string, Buffer>(400);
  private failed = new Lru<string, number>(5000);
  private inflight = new Map<string, Promise<Buffer | null>>();
  private ready: Promise<void>;
  served = 0;

  constructor(
    private readonly dir: string,
    private readonly log: Logger,
    private readonly ipfsGateway: string,
    private readonly sourceFor: (mint: string) => ImageSource | null,
  ) {
    this.ready = mkdir(dir, { recursive: true }).then(() => undefined);
  }

  private file(mint: string) {
    // the size is part of the name so a size change never serves stale thumbnails
    return path.join(this.dir, `${mint}.${IMG_SIZE}.webp`);
  }

  /** WebP bytes for a mint, or null when there is no usable image. */
  async get(mint: string): Promise<Buffer | null> {
    const m = this.mem.get(mint);
    if (m) return m;
    const fly = this.inflight.get(mint);
    if (fly) return fly;
    const p = this.load(mint).finally(() => this.inflight.delete(mint));
    this.inflight.set(mint, p);
    return p;
  }

  private async load(mint: string): Promise<Buffer | null> {
    await this.ready;
    try {
      const disk = await readFile(this.file(mint));
      this.mem.set(mint, disk);
      return disk;
    } catch {
      /* not cached */
    }
    const until = this.failed.get(mint);
    if (until && until > Date.now()) return null;
    const src = this.sourceFor(mint);
    if (!src) return null;
    try {
      let out: Buffer | null = null;
      if (src.metadataUri) {
        out = await this.imageFromMetadata(src.metadataUri)
          .then((url) => (url ? this.fetchImage(url) : null))
          .catch((e: unknown) => (this.log.debug({ mint, err: errMsg(e) }, "metadata image failed"), null));
      }
      if (!out && src.imageUrl) out = await this.fetchImage(src.imageUrl);
      if (!out) throw new Error("no image");
      const tmp = `${this.file(mint)}.${process.pid}.tmp`;
      await writeFile(tmp, out);
      await rename(tmp, this.file(mint));
      this.mem.set(mint, out);
      return out;
    } catch (e) {
      this.failed.set(mint, Date.now() + FAIL_TTL_MS);
      this.log.debug({ mint, err: errMsg(e) }, "image unavailable");
      return null;
    }
  }

  private async fetchImage(url: string): Promise<Buffer> {
    const { body } = await fetchLimited(url, MAX_IMAGE_BYTES, "image/png,image/jpeg,image/webp,image/gif");
    return toThumbnail(body);
  }

  private async imageFromMetadata(uri: string): Promise<string | null> {
    const { body } = await fetchLimited(ipfsToGateway(uri, this.ipfsGateway), MAX_JSON_BYTES, "application/json");
    const j = JSON.parse(body.toString("utf8")) as { image?: unknown };
    if (typeof j.image !== "string") return null;
    const image = ipfsToGateway(j.image.trim(), this.ipfsGateway);
    return image.startsWith("https://") ? image : null;
  }
}
