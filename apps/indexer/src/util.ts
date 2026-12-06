import { isAddress } from "@solana/kit";

export const nowSec = (): number => Math.floor(Date.now() / 1000);

export function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) return resolve();
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}

/** base58 Solana address (32 bytes once decoded). */
export function isSolanaAddress(s: string): boolean {
  return typeof s === "string" && s.length >= 32 && s.length <= 44 && isAddress(s);
}

export const BASE58_RE = /^[1-9A-HJ-NP-Za-km-z]{32,44}$/;
export const ANON_OWNER_RE = /^anon-[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Test funds owner id: a wallet address or `anon-<uuid v4>`. Returns the normalized id or null. */
export function normalizeOwner(raw: string): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.trim();
  if (s.toLowerCase().startsWith("anon-")) {
    const l = s.toLowerCase();
    return ANON_OWNER_RE.test(l) ? l : null;
  }
  return BASE58_RE.test(s) && isAddress(s) ? s : null;
}

/** Token bucket with a global pause (used for 429 back-off). */
export class TokenBucket {
  private tokens: number;
  private last = Date.now();
  private pausedUntil = 0;
  private waiters: (() => void)[] = [];
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly ratePerSec: number,
    private readonly burst: number = Math.max(1, Math.ceil(ratePerSec)),
  ) {
    this.tokens = this.burst;
  }

  pause(ms: number) {
    this.pausedUntil = Math.max(this.pausedUntil, Date.now() + ms);
    this.tokens = 0;
  }

  get queued(): number {
    return this.waiters.length;
  }

  take(): Promise<void> {
    return new Promise((resolve) => {
      this.waiters.push(resolve);
      this.drain();
    });
  }

  private refill() {
    const now = Date.now();
    if (now < this.pausedUntil) {
      this.last = now;
      return;
    }
    const from = Math.max(this.last, this.pausedUntil);
    this.tokens = Math.min(this.burst, this.tokens + ((now - from) / 1000) * this.ratePerSec);
    this.last = now;
  }

  private drain() {
    this.refill();
    while (this.waiters.length > 0 && this.tokens >= 1) {
      this.tokens -= 1;
      this.waiters.shift()!();
    }
    if (this.waiters.length > 0 && !this.timer) {
      const pauseWait = Math.max(0, this.pausedUntil - Date.now());
      const tokenWait = ((1 - this.tokens) / this.ratePerSec) * 1000;
      this.timer = setTimeout(
        () => {
          this.timer = null;
          this.drain();
        },
        Math.max(5, pauseWait + tokenWait),
      );
    }
  }
}

/** Small LRU on top of Map insertion order. */
export class Lru<K, V> {
  private map = new Map<K, V>();
  constructor(private readonly max: number) {}
  get(k: K): V | undefined {
    const v = this.map.get(k);
    if (v !== undefined) {
      this.map.delete(k);
      this.map.set(k, v);
    }
    return v;
  }
  has(k: K): boolean {
    return this.map.has(k);
  }
  set(k: K, v: V) {
    if (this.map.has(k)) this.map.delete(k);
    this.map.set(k, v);
    while (this.map.size > this.max) this.map.delete(this.map.keys().next().value as K);
  }
  delete(k: K) {
    this.map.delete(k);
  }
  get size() {
    return this.map.size;
  }
}

export const readU64 = (b: Uint8Array, off: number): bigint =>
  new DataView(b.buffer, b.byteOffset, b.byteLength).getBigUint64(off, true);
export const readI64 = (b: Uint8Array, off: number): bigint =>
  new DataView(b.buffer, b.byteOffset, b.byteLength).getBigInt64(off, true);
export const readU16 = (b: Uint8Array, off: number): number =>
  new DataView(b.buffer, b.byteOffset, b.byteLength).getUint16(off, true);
export const readU32 = (b: Uint8Array, off: number): number =>
  new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(off, true);
export const readI32 = (b: Uint8Array, off: number): number =>
  new DataView(b.buffer, b.byteOffset, b.byteLength).getInt32(off, true);

/** signed little-endian i128 */
export function readI128(b: Uint8Array, off: number): bigint {
  const lo = readU64(b, off);
  const hi = readI64(b, off + 8);
  return (hi << 64n) + lo;
}

export const hex = (b: Uint8Array): string => Buffer.from(b.buffer, b.byteOffset, b.byteLength).toString("hex");

/** Parse a non-negative integer string (no sign, no decimals, bounded length) to bigint. */
export function parseUintString(s: unknown, maxDigits = 40): bigint | null {
  if (typeof s === "number" && Number.isSafeInteger(s) && s >= 0) return BigInt(s);
  if (typeof s !== "string" || s.length === 0 || s.length > maxDigits || !/^\d+$/.test(s)) return null;
  return BigInt(s);
}

export function errMsg(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}
