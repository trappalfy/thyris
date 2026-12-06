import type { Redis } from "ioredis";
import type { Logger } from "./log";
import { errMsg } from "./util";

export const LEADER_KEY = "thyris:indexer:leader";
const TTL_MS = 15_000;
const RENEW_MS = 5_000;

const RENEW_LUA = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("pexpire", KEYS[1], ARGV[2]) else return 0 end`;
const RELEASE_LUA = `if redis.call("get", KEYS[1]) == ARGV[1] then return redis.call("del", KEYS[1]) else return 0 end`;

/**
 * Leader lock for the loops (prices, swaps, discovery, Test funds). Without Redis this instance is
 * always the leader. With Redis: SET NX PX, renewed every 5 s; a standby takes over within ~15 s.
 */
export class Leader {
  isLeader = false;
  lastErr: string | null = null;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private readonly redis: Redis | null,
    private readonly id: string,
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
      // When Redis returns, a failed renew (someone else holds the key) makes us step down.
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
