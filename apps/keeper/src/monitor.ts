import { E9, SLOT_SECONDS_EST, utilizationE9, type ProtocolParams } from "@thyris/core";
import type { Action, Snapshot } from "./model";
import type { MarketView } from "./plan";

export type Severity = "warn" | "critical";

/** A condition that is true right now. The alerter notifies on start and on clear. */
export interface Condition {
  key: string;
  severity: Severity;
  text: string;
}

/** One-shot event (no "resolved" message), e.g. a liquidation that left bad debt. */
export interface AlertEvent {
  key: string;
  severity: Severity;
  text: string;
}

/** §6.3 thresholds. */
export const CRANK_STALE_SECS = 30;
export const POOL_UTIL_ALERT_E9 = (E9 * 85n) / 100n;

export const short = (a: string) => (a.length > 10 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a);
const sol = (l: bigint) => (Number(l) / 1e9).toFixed(3);

/**
 * Monitoring rules (§6.3), as conditions over a snapshot:
 *  - the crank has not updated a price for more than 30 s while the pool moved or requests wait;
 *  - a request outlived its TTL without a fill;
 *  - a market is Settling;
 *  - pool utilization above 85%;
 *  - keeper balance under the minimum (0.5 SOL).
 * "Keeper down" and bad debt are raised by the runner (heartbeat and liquidation results).
 */
export function conditions(
  s: Snapshot,
  views: ReadonlyMap<string, MarketView>,
  p: ProtocolParams,
  o: { minBalanceLamports: bigint; slotSeconds?: number },
): Condition[] {
  const out: Condition[] = [];
  const slotSecs = o.slotSeconds ?? SLOT_SECONDS_EST;
  const staleSlots = BigInt(Math.ceil(CRANK_STALE_SECS / slotSecs));
  const waiting = new Set(s.requests.map((r) => r.market));

  for (const v of views.values()) {
    const m = v.market;
    if (m.status === "delisted" || m.status === "settling" || !m.poolValid) {
      if (m.status === "settling") out.push({ key: `settling:${m.address}`, severity: "warn", text: `Market ${short(m.mint)} is Settling: open positions close at TWAP.` });
      continue;
    }
    const age = s.slot - v.latestSlot;
    const behind = m.poolChangedSlot > v.latestSlot || waiting.has(m.address);
    if (m.samples.length > 0 && behind && age > staleSlots) {
      const secs = Math.round(Number(age) * slotSecs);
      out.push({ key: `crank:${m.address}`, severity: "warn", text: `Price of ${short(m.mint)} not cranked for ${secs} s.` });
    }
  }

  const expired = s.requests.filter((r) => s.slot - r.createdSlot > p.requestTtlSlots);
  if (expired.length > 0)
    out.push({ key: "ttl", severity: "warn", text: `${expired.length} request(s) passed their TTL without a fill.` });

  const u = utilizationE9(s.pool.locked, s.pool.equity);
  if (u > POOL_UTIL_ALERT_E9)
    out.push({ key: "util", severity: "warn", text: `Pool utilization ${(Number(u) / 1e7).toFixed(1)}% (alert above 85%).` });

  if (s.keeperBalance !== null && s.keeperBalance < o.minBalanceLamports)
    out.push({ key: "balance", severity: "critical", text: `Keeper balance ${sol(s.keeperBalance)} SOL, below ${sol(o.minBalanceLamports)} SOL. Top it up.` });

  return out;
}

/** Events that follow from planned actions (sent or simulated). */
export function actionEvents(actions: Action[]): AlertEvent[] {
  const out: AlertEvent[] = [];
  for (const a of actions) {
    if (a.kind === "liquidate" && a.estBadDebt > 0n)
      out.push({ key: `baddebt:${a.position}`, severity: "critical", text: `Liquidation of ${short(a.position)} leaves ~${sol(a.estBadDebt)} SOL bad debt for the pool.` });
    if (a.kind === "updateStatus" && a.to === "settling")
      out.push({ key: `settle-start:${a.market}`, severity: "critical", text: `Market ${short(a.market)} goes to Settling (${a.reason}).` });
  }
  return out;
}
