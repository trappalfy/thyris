import type { HealthCheck, HealthResponse } from "@thyris/core";
import type { Redis } from "ioredis";
import type { Db } from "./db";
import { errMsg, nowSec } from "./util";

/** Anything that contributes a public health line. Details never include URLs, keys, wallets or IPs. */
export type CheckFn = () => { ok: boolean; detail: string; at?: number | undefined };

const ago = (t: number, now: number) => (t ? `${Math.max(0, now - t)} s ago` : "never");

export const KEEPER_HEARTBEAT_KEY = "thyris:keeper:heartbeat";

export class Health {
  private checks: { name: string; fn: CheckFn }[] = [];
  private dbState = { ok: false, detail: "not checked", at: 0 };
  private redisState = { ok: true, detail: "not configured (single instance)", at: 0 };
  private keeperState: { ok: boolean; detail: string; at: number } | null = null;
  /** set when thyris-perps is live: the keeper's heartbeat (written by apps/keeper to Redis) becomes a status row */
  keeperWatch = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly db: Db | null,
    private readonly redis: Redis | null,
    private readonly role: () => string,
  ) {}

  add(name: string, fn: CheckFn) {
    this.checks.push({ name, fn });
  }

  /** DB and Redis are probed in the background so /health stays cheap under load. */
  start(everyMs = 10_000) {
    void this.probe();
    this.timer = setInterval(() => void this.probe(), everyMs);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
  }

  private async probe() {
    const now = nowSec();
    if (this.db) {
      const t0 = Date.now();
      try {
        await this.db.query("SELECT 1");
        this.dbState = { ok: true, detail: `ok, ${Date.now() - t0} ms`, at: now };
      } catch (e) {
        this.dbState = { ok: false, detail: `unreachable (${errMsg(e).slice(0, 60)})`, at: now };
      }
    } else this.dbState = { ok: false, detail: "not configured", at: now };
    if (this.redis) {
      try {
        await this.redis.ping();
        this.redisState = { ok: true, detail: `ok, ${this.role()}`, at: now };
      } catch {
        this.redisState = { ok: false, detail: `unreachable, ${this.role()}`, at: now };
      }
    }
    if (this.keeperWatch) this.keeperState = await this.keeperBeat(now);
  }

  /** Keeper liveness (§13 R7, public status): the leader writes thyris:keeper:heartbeat every tick. */
  private async keeperBeat(now: number): Promise<{ ok: boolean; detail: string; at: number }> {
    if (!this.redis) return { ok: true, detail: "not visible without Redis", at: now };
    try {
      const raw = await this.redis.get(KEEPER_HEARTBEAT_KEY);
      if (!raw) return { ok: false, detail: "no heartbeat", at: now };
      const h = JSON.parse(raw) as { at?: number; mode?: string };
      const at = Math.floor(Number(h.at ?? 0) / 1000);
      const age = now - at;
      const mode = h.mode === "live" ? "live" : "paper";
      return { ok: age <= 30, detail: `${mode}, last beat ${ago(at, now)}`, at };
    } catch {
      return { ok: false, detail: "heartbeat unreadable", at: now };
    }
  }

  report(): HealthResponse {
    const now = nowSec();
    const checks: HealthCheck[] = [];
    for (const c of this.checks) {
      try {
        const r = c.fn();
        checks.push({ name: c.name, ok: r.ok, detail: r.detail, at: r.at ?? now });
      } catch (e) {
        checks.push({ name: c.name, ok: false, detail: errMsg(e).slice(0, 80), at: now });
      }
    }
    checks.push({ name: "Database", ...this.dbState, at: this.dbState.at || now });
    checks.push({ name: "Redis", ...this.redisState, at: this.redisState.at || now });
    if (this.keeperWatch) checks.push({ name: "Keeper", ...(this.keeperState ?? { ok: false, detail: "checking", at: now }) });
    else checks.push({ name: "Keeper", ok: true, detail: "starts at launch", at: now });
    return { ok: checks.every((c) => c.ok), checks, updatedAt: now };
  }
}

export { ago };
