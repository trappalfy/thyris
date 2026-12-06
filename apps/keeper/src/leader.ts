import type { Redis } from "ioredis";
import { errMsg, type Logger } from "./log";

export const LEADER_KEY = "thyris:keeper:leader";
export const HEARTBEAT_KEY = "thyris:keeper:heartbeat";
const TTL_MS = 15_000;
const RENEW_MS = 5_000;

const RENEW_LUA = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("pexpire", KEYS[1], ARGV[2]) else return 0 end`;
const RELEASE_LUA = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;

export interface Heartbeat {
  id: string;
  /** unix ms */
  at: number;
  slot: string;
  mode: string;
}

/**
 * Leader + standby (§6.1). Without Redis this instance always leads. With Redis: SET NX PX,
 * renewed every 5 s; a standby takes over within ~15 s. The leader also writes a heartbeat the
 * standby and the indexer status check read ("keeper down" alert, §6.3).
 */
export class Leader {
  isLeader = false;
  lastErr: string | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly redis: Redis | null,
    readonly id: string,
    private readonly log: Logger,
    private readonly onChange: (leader: boolean) => void | Promise<void>,
  ) {}

  async start() {
    if (!this.redis) {
      this.set(true);
      return;
    }
    await this.step();
    this.timer = setInterval(() => void this.step(), RENEW_MS);
  }

  async stop() {
    if (this.timer) clearInterval(this.timer);
    if (this.redis && this.isLeader) await this.redis.eval(RELEASE_LUA, 1, LEADER_KEY, this.id).catch(() => {});
    this.isLeader = false;
  }

  async beat(h: Heartbeat): Promise<void> {
    if (!this.redis || !this.isLeader) return;
    await this.redis.set(HEARTBEAT_KEY, JSON.stringify(h), "PX", 10 * 60_000).catch(() => {});
  }

  async readBeat(): Promise<Heartbeat | null> {
    if (!this.redis) return null;
    try {
      const raw = await this.redis.get(HEARTBEAT_KEY);
      return raw ? (JSON.parse(raw) as Heartbeat) : null;
    } catch {
      return null;
    }
  }

  private async step() {
    const r = this.redis!;
    try {
      if (this.isLeader) {
        const ok = await r.eval(RENEW_LUA, 1, LEADER_KEY, this.id, String(TTL_MS));
        if (ok !== 1) this.set(false);
      } else {
        const ok = await r.set(LEADER_KEY, this.id, "PX", TTL_MS, "NX");
        if (ok === "OK") this.set(true);
      }
      this.lastErr = null;
    } catch (e) {
      // Redis unreachable: nobody else can take the lock either, so keep the current role.
      this.lastErr = errMsg(e);
    }
  }

  private set(v: boolean) {
    if (v === this.isLeader) return;
    this.isLeader = v;
    this.log.info({ leader: v }, v ? "became leader" : "lost leadership");
    void this.onChange(v);
  }
}
