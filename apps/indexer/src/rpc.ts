import type { Logger } from "./log";
import { TokenBucket, errMsg, nowSec, sleep } from "./util";

export interface RawAccount {
  owner: string;
  lamports: number;
  data: Buffer;
  executable: boolean;
}

export class RpcError extends Error {
  constructor(
    message: string,
    readonly code?: number,
    readonly httpStatus?: number,
  ) {
    super(message);
  }
}

export interface RpcStats {
  ok: number;
  fail: number;
  rateLimited: number;
  lastOkAt: number;
  lastErrAt: number;
  lastErr: string | null;
  lastLatencyMs: number;
  queued: number;
}

interface JsonRpcResponse<T> {
  result?: T;
  error?: { code: number; message: string };
}

/** JSON-RPC error codes worth retrying (node behind / slot skipped / transient). */
const RETRYABLE_CODES = new Set([-32005, -32004, -32007, -32014, -32603]);

/**
 * Minimal Solana JSON-RPC client: one shared token bucket for all calls (public mainnet RPC allows
 * ~10 req/s per IP; we default to 4), retries with exponential back-off, and a global pause on 429.
 * Read-only by construction: there is no method that sends a transaction.
 */
export class Rpc {
  readonly bucket: TokenBucket;
  readonly stats: RpcStats = {
    ok: 0,
    fail: 0,
    rateLimited: 0,
    lastOkAt: 0,
    lastErrAt: 0,
    lastErr: null,
    lastLatencyMs: 0,
    queued: 0,
  };
  private id = 0;
  private backoffMs = 1000;

  constructor(
    private readonly url: string,
    rps: number,
    private readonly log?: Logger,
  ) {
    this.bucket = new TokenBucket(rps, Math.max(1, Math.floor(rps)));
  }

  async call<T>(method: string, params: unknown[], opts: { retries?: number; timeoutMs?: number } = {}): Promise<T> {
    const retries = opts.retries ?? 3;
    let attempt = 0;
    for (;;) {
      await this.bucket.take();
      this.stats.queued = this.bucket.queued;
      const started = Date.now();
      try {
        const res = await fetch(this.url, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ jsonrpc: "2.0", id: ++this.id, method, params }),
          signal: AbortSignal.timeout(opts.timeoutMs ?? 10_000),
        });
        if (res.status === 429) {
          const ra = Number(res.headers.get("retry-after"));
          const wait = Number.isFinite(ra) && ra > 0 ? ra * 1000 : this.backoffMs;
          this.backoffMs = Math.min(30_000, this.backoffMs * 2);
          this.stats.rateLimited++;
          this.bucket.pause(wait);
          throw new RpcError("rate limited (429)", undefined, 429);
        }
        if (!res.ok) throw new RpcError(`HTTP ${res.status}`, undefined, res.status);
        const body = (await res.json()) as JsonRpcResponse<T>;
        if (body.error) throw new RpcError(body.error.message, body.error.code);
        this.backoffMs = 1000;
        this.stats.ok++;
        this.stats.lastOkAt = nowSec();
        this.stats.lastLatencyMs = Date.now() - started;
        return body.result as T;
      } catch (e) {
        const err = e instanceof RpcError ? e : new RpcError(errMsg(e));
        this.stats.fail++;
        this.stats.lastErrAt = nowSec();
        this.stats.lastErr = err.httpStatus ? `HTTP ${err.httpStatus}` : err.code ? `RPC ${err.code}` : "network";
        const retryable =
          err.httpStatus === 429 ||
          (err.httpStatus !== undefined && err.httpStatus >= 500) ||
          (err.code !== undefined && RETRYABLE_CODES.has(err.code)) ||
          (err.httpStatus === undefined && err.code === undefined);
        if (!retryable || attempt >= retries) throw err;
        attempt++;
        const delay = Math.min(8000, 300 * 2 ** attempt) + Math.floor(Math.random() * 200);
        this.log?.debug({ method, attempt, err: err.message }, "rpc retry");
        await sleep(delay);
      }
    }
  }

  /** getMultipleAccounts for up to 100 keys; returns the context slot of the read. */
  async getMultipleAccounts(
    keys: string[],
    commitment: "processed" | "confirmed" | "finalized" = "confirmed",
  ): Promise<{ slot: bigint; accounts: (RawAccount | null)[] }> {
    if (keys.length === 0) return { slot: 0n, accounts: [] };
    if (keys.length > 100) throw new Error("getMultipleAccounts: at most 100 keys");
    const r = await this.call<{
      context: { slot: number };
      value: ({ owner: string; lamports: number; data: [string, string]; executable: boolean } | null)[];
    }>("getMultipleAccounts", [keys, { encoding: "base64", commitment }]);
    return {
      slot: BigInt(r.context.slot),
      accounts: r.value.map((a) =>
        a ? { owner: a.owner, lamports: a.lamports, executable: a.executable, data: Buffer.from(a.data[0], "base64") } : null,
      ),
    };
  }

  /** Any number of keys, chunked by 100. Each account carries the slot of its chunk. */
  async getAccountsChunked(keys: string[]): Promise<{ slot: bigint; account: RawAccount | null }[]> {
    const out: { slot: bigint; account: RawAccount | null }[] = [];
    for (let i = 0; i < keys.length; i += 100) {
      const r = await this.getMultipleAccounts(keys.slice(i, i + 100));
      for (const a of r.accounts) out.push({ slot: r.slot, account: a });
    }
    return out;
  }

  async getAccountInfo(key: string): Promise<{ slot: bigint; account: RawAccount | null }> {
    const r = await this.getMultipleAccounts([key]);
    return { slot: r.slot, account: r.accounts[0] ?? null };
  }

  async getSlot(): Promise<bigint> {
    return BigInt(await this.call<number>("getSlot", [{ commitment: "confirmed" }]));
  }
}
