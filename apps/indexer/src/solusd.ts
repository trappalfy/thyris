/**
 * SOL/USD for display (USD fields = SOL x solUsd). Read from the Pyth push-oracle account over RPC
 * (docs/phase0/stack.md: Hermes needs a key now). Layout of PriceUpdateV2:
 * disc 8 | write_authority 32 | verification_level (Partial = [0, n], Full = [1]) |
 * feed_id 32 | price i64 | conf u64 | exponent i32 | publish_time i64 | prev_publish_time i64 |
 * ema_price i64 | ema_conf u64 | posted_slot u64
 */
import type { Logger } from "./log";
import type { Rpc } from "./rpc";
import { errMsg, hex, nowSec, readI32, readI64, readU64 } from "./util";

export const PYTH_RECEIVER_PROGRAM = "rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ";
export const SOL_USD_FEED_ID = "ef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d";

export interface PythPrice {
  feedId: string;
  price: bigint;
  conf: bigint;
  exponent: number;
  publishTime: number;
  postedSlot: bigint;
  /** price * 10^exponent as a float */
  value: number;
}

export function decodePriceUpdateV2(data: Uint8Array): PythPrice {
  if (data.length < 8 + 32 + 1 + 32 + 8 + 8 + 4 + 8) throw new Error("PriceUpdateV2 too short");
  const level = data[40];
  let off: number;
  if (level === 0) off = 42; // Partial { num_signatures: u8 }
  else if (level === 1) off = 41; // Full
  else throw new Error(`unknown verification level ${level}`);
  const feedId = hex(data.subarray(off, off + 32));
  off += 32;
  const price = readI64(data, off);
  const conf = readU64(data, off + 8);
  const exponent = readI32(data, off + 16);
  const publishTime = Number(readI64(data, off + 20));
  const postedSlotOff = off + 20 + 8 + 8 + 8 + 8;
  const postedSlot = data.length >= postedSlotOff + 8 ? readU64(data, postedSlotOff) : 0n;
  return { feedId, price, conf, exponent, publishTime, postedSlot, value: Number(price) * 10 ** exponent };
}

export class SolUsdFeed {
  price = 0;
  publishTime = 0;
  lastOkAt = 0;
  lastErr: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(
    private readonly rpc: Rpc,
    private readonly account: string,
    private readonly log: Logger,
    private readonly onChange: (price: number) => void,
    private readonly intervalMs = 5000,
  ) {}

  start() {
    if (this.running) return;
    this.running = true;
    const loop = async () => {
      if (!this.running) return;
      await this.refresh();
      if (this.running) this.timer = setTimeout(loop, this.intervalMs);
    };
    void loop();
  }

  stop() {
    this.running = false;
    if (this.timer) clearTimeout(this.timer);
  }

  /** seconds since the Pyth publish time */
  age(): number {
    return this.publishTime ? nowSec() - this.publishTime : Infinity;
  }

  async refresh() {
    try {
      const { account } = await this.rpc.getAccountInfo(this.account);
      if (!account) throw new Error("account not found");
      if (account.owner !== PYTH_RECEIVER_PROGRAM) throw new Error("unexpected owner");
      const p = decodePriceUpdateV2(account.data);
      if (p.feedId !== SOL_USD_FEED_ID) throw new Error("unexpected feed id");
      if (!(p.value > 0) || !Number.isFinite(p.value)) throw new Error("non-positive price");
      this.lastOkAt = nowSec();
      this.lastErr = null;
      if (p.publishTime >= this.publishTime) {
        const changed = p.value !== this.price;
        this.price = p.value;
        this.publishTime = p.publishTime;
        if (changed) this.onChange(p.value);
      }
    } catch (e) {
      this.lastErr = errMsg(e);
      this.log.warn({ err: this.lastErr }, "sol/usd refresh failed");
    }
  }
}
