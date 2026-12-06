import type { Address } from "@solana/kit";
import type { ProtocolParams } from "@thyris/core";
import type { Alerter } from "./alerts";
import type { ChainAdapter } from "./chain";
import type { Leader } from "./leader";
import { errMsg, type Logger } from "./log";
import { actionKey, retryHoldSlots, type Action, type ActionKind } from "./model";
import { actionEvents, conditions } from "./monitor";
import { plan, viewMarket, type MarketView } from "./plan";
import type { BuiltTx, SubmitResult, TxSender } from "./sender";

export interface KeeperOptions {
  params: ProtocolParams;
  crankMinSlots: bigint;
  crankBatch: number;
  listMarkets: boolean;
  maxMarkets: number;
  minBalanceLamports: bigint;
  mode: "paper" | "live";
  /** slots an action stays in flight before it may be retried (sent) */
  retrySlots?: bigint;
  /** same for paper mode, where nothing changes on chain and re-simulating every tick is noise */
  paperRetrySlots?: bigint;
  concurrency?: number;
}

type KindStats = { planned: number; sent: number; simulatedOk: number; simulatedErr: number; failed: number; plannedOnly: number };

export interface KeeperStats {
  ticks: number;
  lastTickAt: number;
  lastSlot: string;
  consecutiveErrors: number;
  lastError: string | null;
  byKind: Record<ActionKind, KindStats>;
  /** slots from request creation to the fulfill we sent: execution latency (§14 beta report) */
  fillDelaySlots: number[];
  lastErrors: { at: number; label: string; error: string }[];
}

const KINDS: ActionKind[] = ["liquidate", "settle", "updateStatus", "fulfill", "trigger", "profitCap", "cancelExpired", "crank", "list"];
const STANDBY_SILENT_MS = 30_000;
const ERROR_TICKS_ALERT = 25;

function emptyStats(): KeeperStats {
  const byKind = {} as Record<ActionKind, KindStats>;
  for (const k of KINDS) byKind[k] = { planned: 0, sent: 0, simulatedOk: 0, simulatedErr: 0, failed: 0, plannedOnly: 0 };
  return { ticks: 0, lastTickAt: 0, lastSlot: "0", consecutiveErrors: 0, lastError: null, byKind, fillDelaySlots: [], lastErrors: [] };
}

async function pool<T, R>(items: T[], n: number, fn: (t: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(n, items.length) }, async () => {
    while (i < items.length) {
      const k = i++;
      out[k] = await fn(items[k]!);
    }
  });
  await Promise.all(workers);
  return out;
}

/**
 * One keeper loop: snapshot -> plan -> alerts -> build -> send or simulate.
 * In-flight actions are not repeated until they land (the plan stops listing them) or time out.
 */
export class Keeper {
  readonly stats = emptyStats();
  private inflight = new Map<string, bigint>();
  /** failed attempts in a row per action, and the slot before which it is not retried */
  private failures = new Map<string, { n: number; until: bigint }>();
  private lastCrankSent = new Map<string, bigint>();
  private createdSlotOf = new Map<string, bigint>();

  constructor(
    private readonly chain: ChainAdapter,
    private readonly sender: TxSender,
    private readonly alerter: Alerter,
    private readonly leader: Leader,
    private readonly feePayer: Address | undefined,
    private readonly log: Logger,
    private readonly o: KeeperOptions,
  ) {}

  get ready() {
    return this.chain.ready;
  }

  async tick(): Promise<void> {
    if (!this.leader.isLeader) return this.standby();
    try {
      await this.leadTick();
      this.stats.consecutiveErrors = 0;
      await this.alerter.sync([], "self:");
    } catch (e) {
      this.stats.consecutiveErrors++;
      this.stats.lastError = errMsg(e).slice(0, 200);
      this.log.warn({ err: this.stats.lastError }, "tick failed");
      if (this.stats.consecutiveErrors >= ERROR_TICKS_ALERT)
        await this.alerter.sync([{ key: "errors", severity: "critical", text: `Keeper cannot complete a cycle (${this.stats.consecutiveErrors} in a row): ${this.stats.lastError}` }], "self:");
    }
  }

  private async standby(): Promise<void> {
    const beat = await this.leader.readBeat();
    const silent = beat ? Date.now() - beat.at : Infinity;
    const conds =
      beat && silent > STANDBY_SILENT_MS
        ? [{ key: "down", severity: "critical" as const, text: `Keeper leader silent for ${Math.round(silent / 1000)} s; standby takes over when the lock expires.` }]
        : [];
    await this.alerter.sync(conds, "standby:");
  }

  private async leadTick(): Promise<void> {
    const s = await this.chain.snapshot();
    this.stats.ticks++;
    this.stats.lastTickAt = Date.now();
    this.stats.lastSlot = s.slot.toString();
    for (const r of s.requests) this.createdSlotOf.set(r.address, r.createdSlot);

    // on-chain Config.params when the adapter reads them, else the env defaults
    const p = s.params ?? this.o.params;
    const views = new Map<string, MarketView>();
    for (const m of s.markets) views.set(m.address, viewMarket(m, s.slot, p));
    await this.alerter.sync(conditions(s, views, p, { minBalanceLamports: this.o.minBalanceLamports }), "chain:");
    await this.leader.beat({ id: this.leader.id, at: Date.now(), slot: s.slot.toString(), mode: this.o.mode });

    if (!this.chain.ready) return;

    const actions = plan(s, p, {
      crankMinSlots: this.o.crankMinSlots,
      lastCrankSent: this.lastCrankSent,
      listMarkets: this.o.listMarkets,
      maxMarkets: this.o.maxMarkets,
      maxListingsPerTick: 1,
    });
    for (const e of actionEvents(actions)) await this.alerter.event(e);

    // forget in-flight entries that timed out, or whose target is gone from the plan
    const retry = this.sender.sends ? (this.o.retrySlots ?? 20n) : (this.o.paperRetrySlots ?? 300n);
    const planned = new Set(actions.map(actionKey));
    for (const [k, at] of this.inflight) if (s.slot - at > retry || !planned.has(k)) this.inflight.delete(k);
    for (const k of this.failures.keys()) if (!planned.has(k)) this.failures.delete(k);

    const todo = actions.filter((a) => {
      const k = actionKey(a);
      return !this.inflight.has(k) && !((this.failures.get(k)?.until ?? 0n) > s.slot);
    });
    if (todo.length === 0) return;
    for (const a of todo) this.stats.byKind[a.kind].planned++;

    const payer = this.feePayer;
    if (!payer) {
      for (const a of todo) {
        this.stats.byKind[a.kind].plannedOnly++;
        this.inflight.set(actionKey(a), s.slot);
      }
      this.log.debug({ n: todo.length }, "planned (no fee payer to simulate with)");
      return;
    }

    const cranks = todo.filter((a): a is Extract<Action, { kind: "crank" }> => a.kind === "crank");
    const others = todo.filter((a) => a.kind !== "crank");
    const jobs: { actions: Action[]; build: () => Promise<BuiltTx> }[] = others.map((a) => ({ actions: [a], build: () => this.chain.build(a, payer) }));
    for (let i = 0; i < cranks.length; i += this.o.crankBatch) {
      const chunk = cranks.slice(i, i + this.o.crankBatch);
      jobs.push({ actions: chunk, build: () => this.chain.buildCranks(chunk.map((c) => c.market), payer) });
    }

    await pool(jobs, this.o.concurrency ?? 6, async (j) => {
      for (const a of j.actions) this.inflight.set(actionKey(a), s.slot);
      let res: SubmitResult;
      let label = j.actions.map((a) => a.kind).join("+");
      try {
        const tx = await j.build();
        label = tx.label;
        res = await this.sender.submit(tx);
      } catch (e) {
        res = { status: "failed", error: errMsg(e) };
      }
      this.record(j.actions, res, s.slot, label);
    });
  }

  private record(actions: Action[], res: SubmitResult, slot: bigint, label: string) {
    for (const a of actions) {
      const st = this.stats.byKind[a.kind];
      if (res.status === "sent") st.sent++;
      else if (res.status === "simulated") res.ok ? st.simulatedOk++ : st.simulatedErr++;
      else if (res.status === "planned") st.plannedOnly++;
      else {
        st.failed++;
        const k = actionKey(a);
        this.inflight.delete(k);
        const n = (this.failures.get(k)?.n ?? 0) + 1;
        this.failures.set(k, { n, until: slot + retryHoldSlots(a.kind, n) }); // retry after a short, growing pause
      }
      if (res.status === "sent" || (res.status === "simulated" && res.ok)) this.failures.delete(actionKey(a));
      const landedOrTried = res.status === "sent" || res.status === "simulated";
      if (landedOrTried && (a.kind === "crank" || ((a.kind === "fulfill" || a.kind === "trigger") && a.withCrank))) this.lastCrankSent.set(a.market, slot);
      if (landedOrTried && a.kind === "fulfill") {
        const created = this.createdSlotOf.get(a.request);
        if (created !== undefined) {
          this.stats.fillDelaySlots.push(Number(slot - created));
          if (this.stats.fillDelaySlots.length > 1000) this.stats.fillDelaySlots.splice(0, 500);
        }
      }
    }
    const err = res.status === "failed" ? res.error : res.status === "simulated" && !res.ok ? res.error : null;
    if (err) {
      this.stats.lastErrors.push({ at: Date.now(), label, error: err.slice(0, 200) });
      if (this.stats.lastErrors.length > 50) this.stats.lastErrors.shift();
    }
    if (this.createdSlotOf.size > 10_000) this.createdSlotOf.clear();
  }
}
