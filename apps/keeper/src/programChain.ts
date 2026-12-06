import { AccountRole, createNoopSigner, getBase58Decoder, getBase64Encoder, type AccountMeta, type Address, type Instruction } from "@solana/kit";
import type { ProtocolParams } from "@thyris/core";
import { bufferHistory, bufferSamples, findConfig, findMarket, findPool, findPrices, perpsIx, programIds, sideName, statusName, type ProgramIds } from "@thyris/sdk";
import { fetchCandidates, type ChainAdapter } from "./chain";
import { errMsg, type Logger } from "./log";
import type { Action, KCandidate, KMarket, KPosition, KRequest, KTrigger, RequestKind, Snapshot } from "./model";
import { short } from "./monitor";
import { parsePool, readPool, type RawAccount } from "./pumpswap";
import type { BuiltTx } from "./sender";

/**
 * ChainAdapter over the deployed thyris-perps program (packages/sdk clients).
 *
 * snapshot(): one getMultipleAccounts for Clock + Config + Pool + keeper, three getProgramAccounts
 * (Market, Request, Position, filtered by discriminator and size), then one getMultipleAccounts per
 * 25 markets for PriceBuffer + PumpSwap pool + both vaults. Listing candidates come from the indexer
 * (cached, optional). build(): instructions only; TxSender adds compute budget and signs or simulates.
 * The keeper signer is left as a plain signer account meta: the sender's fee payer signs for that address.
 */

export const CLOCK_SYSVAR = "SysvarC1ock11111111111111111111111111111111" as Address;
const COMMITMENT = "processed" as const;
const MAX_MULTIPLE = 100;
const CANDIDATES_TTL_MS = 30_000;

/**
 * Compute units per instruction. Measured on solana-test-validator (scripts/localnet e2e, release build,
 * after the review fixes): crank_price 7,224 (8,164 with a history point before the fixes), fulfill 25,591 close /
 * 32,311-32,635 open (both read the PumpSwap pool), auto_close 26,596, liquidate 23,836, list_market 25,146,
 * update_market_status 9,545, cancel_expired 6,415 (docs/programs.md §5). About 1.5x headroom; the sender
 * sets the limit another 15% above.
 */
export const CU = {
  crankPrice: 12_000,
  updateMarketStatus: 20_000,
  fulfill: 48_000,
  cancelExpired: 12_000,
  liquidate: 35_000,
  autoClose: 40_000,
  listMarket: 40_000,
} as const;

type B64Data = readonly [string, string];
/** Account as returned by getMultipleAccounts / getProgramAccounts with base64 encoding. */
export interface RpcAccount {
  owner: string;
  lamports: bigint | number;
  data: B64Data;
}
type Filter = { memcmp: { offset: bigint; bytes: string; encoding: "base58" } } | { dataSize: bigint };
type Cfg = { encoding: "base64"; commitment: typeof COMMITMENT };

/** The RPC calls ProgramChain uses; the kit RPC satisfies this shape. */
export interface ProgramChainRpc {
  getMultipleAccounts(addrs: readonly Address[], cfg: Cfg): { send(): Promise<{ context: { slot: bigint }; value: readonly (RpcAccount | null)[] }> };
  getProgramAccounts(program: Address, cfg: Cfg & { filters: readonly Filter[] }): { send(): Promise<readonly { pubkey: Address; account: RpcAccount }[]> };
}

const b64 = getBase64Encoder();
const b58 = getBase58Decoder();

export function toRaw(a: RpcAccount | null | undefined): RawAccount | null {
  if (!a) return null;
  return { owner: a.owner, lamports: BigInt(a.lamports), data: new Uint8Array(b64.encode(a.data[0])) };
}

/** Decoded program state at one slot, before it is mapped to the keeper model. */
export interface ChainState {
  slot: bigint;
  nowSecs: bigint;
  config: perpsIx.Config | null;
  pool: perpsIx.Pool | null;
  markets: MarketAccounts[];
  requests: { address: string; account: perpsIx.Request }[];
  positions: { address: string; account: perpsIx.Position }[];
  candidates: KCandidate[];
  keeperBalance: bigint | null;
}

export interface MarketAccounts {
  address: string;
  market: perpsIx.Market;
  buffer: perpsIx.PriceBuffer | null;
  pumpPool: RawAccount | null;
  baseVault: RawAccount | null;
  quoteVault: RawAccount | null;
}

const REQUEST_KIND: Record<perpsIx.RequestKind, RequestKind | "limitOpen"> = {
  [perpsIx.RequestKind.Open]: "open",
  [perpsIx.RequestKind.Increase]: "increase",
  [perpsIx.RequestKind.Close]: "close",
  [perpsIx.RequestKind.Decrease]: "decrease",
  [perpsIx.RequestKind.LimitOpen]: "limitOpen",
};

/** Synthetic ids for a position's TP / SL triggers (the action builder closes `position`). */
export const tpId = (position: string) => `${position}#tp`;
export const slId = (position: string) => `${position}#sl`;

export function mapMarket(m: MarketAccounts, slot: bigint): KMarket {
  const samples = m.buffer ? bufferSamples(m.buffer) : [];
  const history = m.buffer ? bufferHistory(m.buffer) : [];
  const read = readPool(m.market, m.pumpPool, m.baseVault, m.quoteVault);
  const latest = samples[samples.length - 1];
  // the pool moved since the last sample: the next crank_price would write a different price
  const moved = read.spot !== undefined && latest !== undefined && read.spot.priceX18 !== latest.priceX18;
  return {
    address: m.address,
    mint: m.market.tokenMint,
    status: statusName(m.market.status),
    // update_market_status treats an unknown pool layout like the admin ReduceOnly flag
    adminReduceOnly: m.market.adminReduceOnly || read.unclear,
    lMax: BigInt(m.market.lMax),
    samples,
    history,
    poolValid: read.valid,
    // crank_price refuses an unknown layout (PoolLayoutUnclear)
    crankable: read.valid && !read.unclear,
    poolChangedSlot: moved ? slot : 0n,
    ...(read.spot ? { spotX18: read.spot.priceX18 } : {}),
    oiLong: m.market.oiLong,
    oiShort: m.market.oiShort,
  };
}

export function paramsOf(c: perpsIx.Config): ProtocolParams {
  return { ...c.params };
}

/** Pure mapping: decoded accounts -> keeper snapshot. */
export function toSnapshot(st: ChainState): Snapshot {
  const requests: KRequest[] = [];
  const triggers: KTrigger[] = [];
  for (const { address, account: r } of st.requests) {
    const kind = REQUEST_KIND[r.kind];
    if (kind === "limitOpen") triggers.push({ address, market: r.market, kind: "limitOpen", side: sideName(r.side), levelX18: r.priceX18 });
    else requests.push({ address, market: r.market, kind, side: sideName(r.side), createdSlot: r.createdSlot });
  }
  const positions: KPosition[] = [];
  for (const { address, account: p } of st.positions) {
    const side = sideName(p.side);
    positions.push({
      address,
      market: p.market,
      lMax: BigInt(p.lMax),
      state: {
        side,
        size: p.size,
        entryPriceX18: p.entryPriceX18,
        collateral: p.collateral,
        initialCollateral: p.initialCollateral,
        entryNotional: p.entryNotional,
        borrowIndexX18: p.borrowIndexX18,
      },
    });
    const setSlot = p.tpSlSlot;
    if (p.tpX18 > 0n) triggers.push({ address: tpId(address), market: p.market, kind: "takeProfit", side, levelX18: p.tpX18, position: address, setSlot });
    if (p.slX18 > 0n) triggers.push({ address: slId(address), market: p.market, kind: "stopLoss", side, levelX18: p.slX18, position: address, setSlot });
  }
  const cfg = st.config;
  const pool = st.pool;
  return {
    slot: st.slot,
    nowSecs: st.nowSecs,
    pool:
      cfg && pool
        ? {
            equity: pool.balance,
            locked: pool.lockedNotional,
            borrowIndexX18: pool.borrowIndexX18,
            lastAccrualSecs: pool.lastAccrualTs,
            pauseOpens: cfg.pauseOpens,
            pauseAll: cfg.pauseAll,
          }
        : { equity: 0n, locked: 0n, borrowIndexX18: 0n, lastAccrualSecs: st.nowSecs, pauseOpens: true, pauseAll: false },
    markets: st.markets.map((m) => mapMarket(m, st.slot)),
    requests,
    triggers,
    positions,
    candidates: st.candidates,
    keeperBalance: st.keeperBalance,
    ...(cfg ? { params: paramsOf(cfg) } : {}),
  };
}

/** Keep the role, drop any signer object: the sender's fee payer signs for the keeper address. */
function plain(ix: Instruction): Instruction {
  return { ...ix, accounts: (ix.accounts ?? []).map((a): AccountMeta => ({ address: a.address, role: a.role })) };
}

function writableOf(ixs: Instruction[], feePayer: Address): Address[] {
  const out = new Set<Address>();
  for (const ix of ixs)
    for (const a of ix.accounts ?? []) if ((a.role === AccountRole.WRITABLE || a.role === AccountRole.WRITABLE_SIGNER) && a.address !== feePayer) out.add(a.address);
  return [...out];
}

function i64At(d: Uint8Array, off: number): bigint {
  return new DataView(d.buffer, d.byteOffset, d.byteLength).getBigInt64(off, true);
}

const discFilter = (disc: Uint8Array | { length: number }, size: number): Filter[] => [
  { memcmp: { offset: 0n, bytes: b58.decode(disc as Uint8Array), encoding: "base58" } },
  { dataSize: BigInt(size) },
];

export interface ProgramChainOptions {
  perpsProgramId: string;
  vaultProgramId?: string | undefined;
  feePayer: Address | undefined;
  /** fetch listing candidates from the indexer (KEEPER_LIST_MARKETS) */
  listMarkets: boolean;
  indexerUrl: string;
  log: Logger;
  fetchFn?: typeof fetch;
}

export class ProgramChain implements ChainAdapter {
  readonly name: string;
  readonly ids: ProgramIds;
  private initialized = false;
  private singletons: { config: Address; pool: Address } | null = null;
  private markets = new Map<string, perpsIx.Market>();
  private requests = new Map<string, perpsIx.Request>();
  private positions = new Map<string, perpsIx.Position>();
  private candidates: { at: number; items: KCandidate[] } = { at: 0, items: [] };
  private indexerWarnedAt = 0;

  constructor(
    private readonly rpc: ProgramChainRpc,
    private readonly o: ProgramChainOptions,
  ) {
    this.ids = programIds(o.vaultProgramId, o.perpsProgramId);
    this.name = `thyris-perps ${short(this.ids.perps)}`;
  }

  /** true once the Config account exists (init_config ran); before that there is nothing to do */
  get ready(): boolean {
    return this.initialized;
  }

  private async pdas() {
    if (!this.singletons) this.singletons = { config: await findConfig(this.ids), pool: await findPool(this.ids) };
    return this.singletons;
  }

  private async multiple(addrs: Address[]): Promise<{ slot: bigint; accounts: (RawAccount | null)[] }> {
    let slot = 0n;
    const accounts: (RawAccount | null)[] = [];
    for (let i = 0; i < addrs.length; i += MAX_MULTIPLE) {
      const res = await this.rpc.getMultipleAccounts(addrs.slice(i, i + MAX_MULTIPLE), { encoding: "base64", commitment: COMMITMENT }).send();
      if (res.context.slot > slot) slot = res.context.slot;
      for (const a of res.value) accounts.push(toRaw(a));
    }
    return { slot, accounts };
  }

  private async programAccounts<T>(disc: Uint8Array | { length: number }, size: number, decode: (d: Uint8Array) => T) {
    const res = await this.rpc.getProgramAccounts(this.ids.perps, { encoding: "base64", commitment: COMMITMENT, filters: discFilter(disc, size) }).send();
    const out: { address: string; account: T }[] = [];
    for (const r of res) {
      try {
        out.push({ address: r.pubkey, account: decode(toRaw(r.account)!.data) });
      } catch (e) {
        this.o.log.warn({ account: r.pubkey, err: errMsg(e).slice(0, 120) }, "undecodable program account");
      }
    }
    return out;
  }

  private async listingCandidates(): Promise<KCandidate[]> {
    if (!this.o.listMarkets) return [];
    if (Date.now() - this.candidates.at < CANDIDATES_TTL_MS) return this.candidates.items;
    try {
      const items = await fetchCandidates(this.o.indexerUrl, this.o.fetchFn ?? fetch);
      this.candidates = { at: Date.now(), items };
    } catch (e) {
      // the indexer being down only pauses listings; keep the last list for one more TTL
      this.candidates = { at: Date.now(), items: this.candidates.items };
      if (Date.now() - this.indexerWarnedAt > 60_000) {
        this.indexerWarnedAt = Date.now();
        this.o.log.warn({ err: errMsg(e).slice(0, 120) }, "indexer unavailable, listings paused");
      }
    }
    return this.candidates.items;
  }

  /** Read and decode everything the planner needs. */
  async state(): Promise<ChainState> {
    const { config: configAddr, pool: poolAddr } = await this.pdas();
    const payer = this.o.feePayer;
    const head = await this.multiple([CLOCK_SYSVAR, configAddr, poolAddr, ...(payer ? [payer] : [])]);
    const [clockAcc, cfgAcc, poolAcc, payerAcc] = head.accounts;
    const nowSecs = clockAcc && clockAcc.data.length >= 40 ? i64At(clockAcc.data, 32) : BigInt(Math.floor(Date.now() / 1000));
    const keeperBalance = payer ? (payerAcc?.lamports ?? 0n) : null;
    const owned = (a: RawAccount | null | undefined) => (a && a.owner === this.ids.perps ? a : null);
    const cfgRaw = owned(cfgAcc);
    const poolRaw = owned(poolAcc);
    const config = cfgRaw ? perpsIx.getConfigDecoder().decode(cfgRaw.data) : null;
    const pool = poolRaw ? perpsIx.getPoolDecoder().decode(poolRaw.data) : null;
    this.initialized = config !== null;
    const empty: ChainState = { slot: head.slot, nowSecs, config, pool, markets: [], requests: [], positions: [], candidates: [], keeperBalance };
    if (!config || !pool) return empty;

    const [markets, requests, positions, candidates] = await Promise.all([
      this.programAccounts(perpsIx.MARKET_DISCRIMINATOR, perpsIx.getMarketSize(), (d) => perpsIx.getMarketDecoder().decode(d)),
      this.programAccounts(perpsIx.REQUEST_DISCRIMINATOR, perpsIx.getRequestSize(), (d) => perpsIx.getRequestDecoder().decode(d)),
      this.programAccounts(perpsIx.POSITION_DISCRIMINATOR, perpsIx.getPositionSize(), (d) => perpsIx.getPositionDecoder().decode(d)),
      this.listingCandidates(),
    ]);

    // buffers and pools in one pass, read at the same slot so "pool moved" compares like with like
    const extra = markets.flatMap(({ account: m }) => [m.priceBuffer, m.pumpPool, m.baseVault, m.quoteVault]);
    const tail = extra.length > 0 ? await this.multiple(extra) : { slot: head.slot, accounts: [] };
    const marketAccounts: MarketAccounts[] = markets.map(({ address, account }, i) => {
      const [buf, pumpPool, baseVault, quoteVault] = tail.accounts.slice(i * 4, i * 4 + 4);
      const bufRaw = owned(buf);
      let buffer: perpsIx.PriceBuffer | null = null;
      if (bufRaw && bufRaw.data.length === perpsIx.getPriceBufferSize()) buffer = perpsIx.getPriceBufferDecoder().decode(bufRaw.data);
      return { address, market: account, buffer, pumpPool: pumpPool ?? null, baseVault: baseVault ?? null, quoteVault: quoteVault ?? null };
    });

    this.markets = new Map(markets.map((m) => [m.address, m.account]));
    this.requests = new Map(requests.map((r) => [r.address, r.account]));
    this.positions = new Map(positions.map((p) => [p.address, p.account]));
    return {
      slot: tail.slot > head.slot ? tail.slot : head.slot,
      nowSecs,
      config,
      pool,
      markets: marketAccounts,
      requests,
      positions,
      candidates,
      keeperBalance,
    };
  }

  async snapshot(): Promise<Snapshot> {
    return toSnapshot(await this.state());
  }

  private market(addr: string): perpsIx.Market {
    const m = this.markets.get(addr);
    if (!m) throw new Error(`unknown market ${addr}`);
    return m;
  }

  private crankIx(marketAddr: string, cfg: Address): Instruction {
    const m = this.market(marketAddr);
    return perpsIx.getCrankPriceInstruction(
      { config: cfg, market: marketAddr as Address, priceBuffer: m.priceBuffer, pumpPool: m.pumpPool, baseVault: m.baseVault, quoteVault: m.quoteVault },
      { programAddress: this.ids.perps },
    );
  }

  private fulfillIx(requestAddr: string, keeper: Address, s: { config: Address; pool: Address }): Instruction {
    const r = this.requests.get(requestAddr);
    if (!r) throw new Error(`unknown request ${requestAddr}`);
    const m = this.market(r.market);
    return perpsIx.getFulfillInstruction(
      {
        keeper: createNoopSigner(keeper),
        config: s.config,
        pool: s.pool,
        market: r.market,
        priceBuffer: m.priceBuffer,
        request: requestAddr as Address,
        position: r.position,
        vault: r.vault,
        // live spot for the fill price (H2)
        pumpPool: m.pumpPool,
        baseVault: m.baseVault,
        quoteVault: m.quoteVault,
      },
      { programAddress: this.ids.perps },
    );
  }

  private positionIx(kind: "liquidate" | "autoClose", positionAddr: string, keeper: Address, s: { config: Address; pool: Address }): Instruction {
    const p = this.positions.get(positionAddr);
    if (!p) throw new Error(`unknown position ${positionAddr}`);
    const m = this.market(p.market);
    const input = {
      keeper: createNoopSigner(keeper),
      config: s.config,
      pool: s.pool,
      market: p.market,
      priceBuffer: m.priceBuffer,
      position: positionAddr as Address,
      vault: p.vault,
    };
    const cfg = { programAddress: this.ids.perps };
    return kind === "liquidate"
      ? perpsIx.getLiquidateInstruction(input, cfg)
      : perpsIx.getAutoCloseInstruction({ ...input, pumpPool: m.pumpPool, baseVault: m.baseVault, quoteVault: m.quoteVault }, cfg);
  }

  private async listIx(mint: string, poolAddr: string, payer: Address, cfg: Address): Promise<Instruction> {
    const { accounts } = await this.multiple([poolAddr as Address]);
    const v = parsePool(accounts[0] ?? null);
    if (!v) throw new Error(`not a PumpSwap pool: ${poolAddr}`);
    const market = await findMarket(this.ids, mint as Address);
    return perpsIx.getListMarketInstruction(
      {
        payer: createNoopSigner(payer),
        config: cfg,
        tokenMint: mint as Address,
        market,
        priceBuffer: await findPrices(this.ids, market),
        pumpPool: poolAddr as Address,
        baseVault: v.baseVault as Address,
        quoteVault: v.quoteVault as Address,
      },
      { programAddress: this.ids.perps },
    );
  }

  private tx(label: string, ixs: Instruction[], computeUnits: number, feePayer: Address): BuiltTx {
    const instructions = ixs.map(plain);
    return { label, instructions, computeUnits, writable: writableOf(instructions, feePayer) };
  }

  async build(a: Action, feePayer: Address): Promise<BuiltTx> {
    const s = await this.pdas();
    switch (a.kind) {
      case "crank":
        return this.buildCranks([a.market], feePayer);
      case "fulfill": {
        const ixs = [...(a.withCrank ? [this.crankIx(a.market, s.config)] : []), this.fulfillIx(a.request, feePayer, s)];
        return this.tx(`fulfill ${short(a.request)}${a.withCrank ? " +crank" : ""}`, ixs, CU.fulfill + (a.withCrank ? CU.crankPrice : 0), feePayer);
      }
      case "trigger": {
        if (a.triggerKind === "limitOpen") {
          const ixs = [...(a.withCrank ? [this.crankIx(a.market, s.config)] : []), this.fulfillIx(a.trigger, feePayer, s)];
          return this.tx(`limit ${short(a.trigger)}${a.withCrank ? " +crank" : ""}`, ixs, CU.fulfill + (a.withCrank ? CU.crankPrice : 0), feePayer);
        }
        if (!a.position) throw new Error(`trigger ${a.trigger} has no position`);
        return this.tx(`${a.triggerKind} ${short(a.position)}`, [this.positionIx("autoClose", a.position, feePayer, s)], CU.autoClose, feePayer);
      }
      case "profitCap":
      case "settle":
        return this.tx(`${a.kind} ${short(a.position)}`, [this.positionIx("autoClose", a.position, feePayer, s)], CU.autoClose, feePayer);
      case "liquidate":
        return this.tx(`liquidate ${short(a.position)}`, [this.positionIx("liquidate", a.position, feePayer, s)], CU.liquidate, feePayer);
      case "cancelExpired": {
        const r = this.requests.get(a.request);
        if (!r) throw new Error(`unknown request ${a.request}`);
        const ix = perpsIx.getCancelExpiredInstruction({ config: s.config, market: r.market, vault: r.vault, request: a.request as Address }, { programAddress: this.ids.perps });
        return this.tx(`cancel ${short(a.request)}`, [ix], CU.cancelExpired, feePayer);
      }
      case "updateStatus": {
        const m = this.market(a.market);
        const ix = perpsIx.getUpdateMarketStatusInstruction(
          { config: s.config, market: a.market as Address, priceBuffer: m.priceBuffer, pumpPool: m.pumpPool, baseVault: m.baseVault, quoteVault: m.quoteVault },
          { programAddress: this.ids.perps },
        );
        return this.tx(`status ${short(a.market)} ${a.from}->${a.to}`, [ix], CU.updateMarketStatus, feePayer);
      }
      case "list":
        return this.tx(`list ${short(a.mint)}`, [await this.listIx(a.mint, a.pool, feePayer, s.config)], CU.listMarket, feePayer);
    }
  }

  async buildCranks(markets: string[], feePayer: Address): Promise<BuiltTx> {
    const s = await this.pdas();
    const ixs = markets.map((m) => this.crankIx(m, s.config));
    return this.tx(markets.length === 1 ? `crank ${short(markets[0]!)}` : `crank x${markets.length}`, ixs, CU.crankPrice * markets.length, feePayer);
  }
}
