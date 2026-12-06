import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { AccountRole, address, getAddressDecoder, getBase64Decoder, type Address } from "@solana/kit";
import { DEFAULT_PARAMS, pumpswapReserves } from "@thyris/core";
import { findConfig, findPool, perpsIx, programIds } from "@thyris/sdk";
import { createLogger } from "../src/log";
import { plan } from "../src/plan";
import {
  CLOCK_SYSVAR,
  CU,
  ProgramChain,
  slId,
  tpId,
  toSnapshot,
  type ChainState,
  type ProgramChainRpc,
  type RpcAccount,
} from "../src/programChain";
import { parsePool, readPool, TOKEN_PROGRAM, vaultAmount, type RawAccount } from "../src/pumpswap";

// ---------------------------------------------------------------- fixtures

/** Three canonical WSOL PumpSwap pools read from mainnet (read-only), same file the program tests use. */
const FIX = JSON.parse(
  readFileSync(fileURLToPath(new URL("../../../programs/thyris-perps/tests/fixtures/pumpswap-pools.json", import.meta.url)), "utf8"),
) as {
  accounts: Record<string, { owner: string; lamports: number; data: string }>;
  pools: { pool: string; base_vault: string; quote_vault: string; base_mint: string }[];
};
const raw = (k: string): RawAccount => {
  const a = FIX.accounts[k]!;
  return { owner: a.owner, lamports: BigInt(a.lamports), data: new Uint8Array(Buffer.from(a.data, "base64")) };
};
const P0 = FIX.pools[0]!;
const MINT_PROGRAM = FIX.accounts[P0.base_mint]!.owner;

const IDS = programIds();
const PERPS = IDS.perps;
/** deterministic test addresses (32 bytes of `n`) */
const fake = (n: number) => getAddressDecoder().decode(new Uint8Array(32).fill(n));
const KEEPER = fake(1);
const VAULT_A = fake(2);
const OWNER_A = fake(3);
const MARKET_A = fake(4);
const BUFFER_A = fake(5);
const REQ_OPEN = fake(6);
const REQ_CLOSE = fake(7);
const REQ_LIMIT = fake(8);
const POS_LONG = fake(9);
const POS_SHORT = fake(10);

const SLOT = 400_000n;
const NOW = 1_800_000_000n;

/** spot the program would read from fixture pool 0 */
function fixtureSpot() {
  const v = parsePool(raw(P0.pool))!;
  const base = vaultAmount(raw(P0.base_vault), P0.base_mint, P0.pool, MINT_PROGRAM)!;
  const quote = vaultAmount(raw(P0.quote_vault), "So11111111111111111111111111111111111111112", P0.pool, TOKEN_PROGRAM)!;
  return pumpswapReserves({ quoteVault: quote, baseVault: base, virtualQuoteReserves: v.virtualQuoteReserves, protocolFees: v.protocolFees, creatorFees: v.creatorFees });
}

const marketArgs = (over: Partial<perpsIx.MarketArgs> = {}): perpsIx.MarketArgs => ({
  tokenMint: address(P0.base_mint),
  tokenProgram: address(MINT_PROGRAM),
  pumpPool: address(P0.pool),
  baseVault: address(P0.base_vault),
  quoteVault: address(P0.quote_vault),
  priceBuffer: BUFFER_A,
  decimals: 6,
  lMax: 5,
  status: perpsIx.MarketStatus.Active,
  adminReduceOnly: false,
  oiLong: 3_000_000_000n,
  oiShort: 1_000_000_000n,
  sizeLong: 0n,
  sizeShort: 0n,
  openPositions: 2,
  listedSlot: 1n,
  statusSlot: 1n,
  bump: 255,
  ...over,
});
const decodeMarket = (a: perpsIx.MarketArgs) => perpsIx.getMarketDecoder().decode(perpsIx.getMarketEncoder().encode(a));

/** ring of `n` samples one slot apart ending at `last`, written so that head wraps */
function bufferArgs(price: bigint, depth: bigint, last: bigint, n = 300): perpsIx.PriceBufferArgs {
  const cap = 256;
  const zero = { slot: 0n, depth: 0n, priceLo: 0n, priceHi: 0n };
  const samples: perpsIx.PriceSampleArgs[] = Array.from({ length: cap }, () => zero);
  let head = 0;
  for (let i = 0; i < n; i++) {
    const slot = last - BigInt(n - 1 - i);
    samples[head] = { slot, depth, priceLo: price & ((1n << 64n) - 1n), priceHi: price >> 64n };
    head = (head + 1) % cap;
  }
  const history = Array.from({ length: 16 }, () => zero);
  history[0] = { slot: last - 280n, depth, priceLo: price, priceHi: 0n };
  return { market: MARKET_A, head, count: Math.min(n, cap), histHead: 1, histCount: 1, lastHistorySlot: last - 280n, samples, history };
}
const decodeBuffer = (a: perpsIx.PriceBufferArgs) => perpsIx.getPriceBufferDecoder().decode(perpsIx.getPriceBufferEncoder().encode(a));

const requestArgs = (kind: perpsIx.RequestKind, over: Partial<perpsIx.RequestArgs> = {}): perpsIx.RequestArgs => ({
  vault: VAULT_A,
  ownerWallet: OWNER_A,
  market: MARKET_A,
  position: POS_LONG,
  requestId: 1n,
  kind,
  side: perpsIx.Side.Long,
  collateral: 500_000_000n,
  rentReserve: 2_000_000n,
  leverage: 3n,
  priceX18: 7n * 10n ** 17n,
  tpX18: 0n,
  slX18: 0n,
  fractionE9: 0n,
  createdSlot: SLOT - 5n,
  bump: 254,
  positionBump: 253,
  positionOpenedSlot: 0n,
  ...over,
});
const decodeRequest = (a: perpsIx.RequestArgs) => perpsIx.getRequestDecoder().decode(perpsIx.getRequestEncoder().encode(a));

const positionArgs = (over: Partial<perpsIx.PositionArgs> = {}): perpsIx.PositionArgs => ({
  vault: VAULT_A,
  ownerWallet: OWNER_A,
  market: MARKET_A,
  side: perpsIx.Side.Long,
  size: 10n ** 12n,
  entryPriceX18: 10n ** 18n,
  collateral: 490_000_000n,
  initialCollateral: 500_000_000n,
  entryNotional: 1_500_000_000n,
  borrowIndexX18: 7n,
  lMax: 3,
  tpX18: 0n,
  slX18: 0n,
  openedSlot: 10n,
  updatedSlot: 10n,
  bump: 252,
  tpSlSlot: 0n,
  ...over,
});
const decodePosition = (a: perpsIx.PositionArgs) => perpsIx.getPositionDecoder().decode(perpsIx.getPositionEncoder().encode(a));

const configArgs = (over: Partial<perpsIx.ConfigArgs> = {}): perpsIx.ConfigArgs => ({
  admin: OWNER_A,
  treasury: OWNER_A,
  lister: OWNER_A,
  pendingAdmin: "11111111111111111111111111111111" as Address,
  params: { ...DEFAULT_PARAMS, maxCollateralLamports: 500_000_000n },
  pauseOpens: false,
  pauseAll: true,
  bump: 250,
  ...over,
});
const poolArgs = (): perpsIx.PoolArgs => ({
  lpMint: OWNER_A,
  balance: 100_000_000_000n,
  treasuryAccrued: 5n,
  lockedNotional: 4_000_000_000n,
  absNetExposure: 2_000_000_000n,
  activeOiMarkets: 1,
  borrowIndexX18: 123n,
  lastAccrualTs: NOW - 60n,
  badDebtTotal: 0n,
  feesPoolTotal: 0n,
  feesTreasuryTotal: 0n,
  bump: 249,
  lpMintBump: 248,
});

function chainState(over: Partial<ChainState> = {}): ChainState {
  const spot = fixtureSpot();
  return {
    slot: SLOT,
    nowSecs: NOW,
    config: perpsIx.getConfigDecoder().decode(perpsIx.getConfigEncoder().encode(configArgs())),
    pool: perpsIx.getPoolDecoder().decode(perpsIx.getPoolEncoder().encode(poolArgs())),
    markets: [
      {
        address: MARKET_A,
        market: decodeMarket(marketArgs()),
        buffer: decodeBuffer(bufferArgs(spot.priceX18, spot.depth, SLOT - 1n)),
        pumpPool: raw(P0.pool),
        baseVault: raw(P0.base_vault),
        quoteVault: raw(P0.quote_vault),
      },
    ],
    requests: [
      { address: REQ_OPEN, account: decodeRequest(requestArgs(perpsIx.RequestKind.Open)) },
      { address: REQ_CLOSE, account: decodeRequest(requestArgs(perpsIx.RequestKind.Close, { requestId: 2n, side: perpsIx.Side.Short, position: POS_SHORT, createdSlot: SLOT - 1n })) },
      { address: REQ_LIMIT, account: decodeRequest(requestArgs(perpsIx.RequestKind.LimitOpen, { requestId: 3n, priceX18: 42n })) },
    ],
    positions: [
      { address: POS_LONG, account: decodePosition(positionArgs({ tpX18: 2n * 10n ** 18n })) },
      { address: POS_SHORT, account: decodePosition(positionArgs({ side: perpsIx.Side.Short, slX18: 3n * 10n ** 18n, lMax: 5 })) },
    ],
    candidates: [],
    keeperBalance: 2_000_000_000n,
    ...over,
  };
}

// ---------------------------------------------------------------- pumpswap reads

describe("pumpswap reads (real mainnet pool bytes)", () => {
  it("decodes the fixture pools the way the program does", () => {
    for (const p of FIX.pools) {
      const v = parsePool(raw(p.pool))!;
      expect(v).not.toBeNull();
      expect(v.baseVault).toBe(p.base_vault);
      expect(v.quoteVault).toBe(p.quote_vault);
      expect(v.baseMint).toBe(p.base_mint);
      expect(v.layoutClear).toBe(true);
      const r = readPool(
        { tokenMint: p.base_mint, tokenProgram: FIX.accounts[p.base_mint]!.owner, pumpPool: p.pool, baseVault: p.base_vault, quoteVault: p.quote_vault },
        raw(p.pool),
        raw(p.base_vault),
        raw(p.quote_vault),
      );
      expect(r.valid).toBe(true);
      expect(r.spot!.depth).toBeGreaterThan(120n * 10n ** 9n); // all three were listable
    }
  });

  it("refuses what update_market_status refuses", () => {
    const m = { tokenMint: P0.base_mint, tokenProgram: MINT_PROGRAM, pumpPool: P0.pool, baseVault: P0.base_vault, quoteVault: P0.quote_vault };
    const pool = raw(P0.pool);
    const base = raw(P0.base_vault);
    const quote = raw(P0.quote_vault);
    expect(readPool(m, null, base, quote).valid).toBe(false); // closed pool
    expect(readPool(m, { ...pool, owner: TOKEN_PROGRAM }, base, quote).valid).toBe(false); // reassigned
    expect(readPool({ ...m, baseVault: P0.quote_vault }, pool, base, quote).valid).toBe(false); // vault swapped
    expect(readPool(m, pool, { ...base, owner: TOKEN_PROGRAM }, quote).valid).toBe(false); // wrong token program
    const frozen = new Uint8Array(quote.data);
    frozen[108] = 2;
    expect(readPool(m, pool, base, { ...quote, data: frozen }).valid).toBe(false);
    const mayhem = new Uint8Array(pool.data);
    mayhem[243] = 1;
    expect(readPool(m, { ...pool, data: mayhem }, base, quote).valid).toBe(false);
    // unknown trailing bytes: still a valid pool, but unclear (ReduceOnly, no cranks)
    const longer = new Uint8Array(pool.data.length + 8);
    longer.set(pool.data);
    longer[longer.length - 1] = 9;
    expect(readPool(m, { ...pool, data: longer }, base, quote)).toMatchObject({ valid: true, unclear: true });
    // I1: still a PumpSwap account but the discriminator is not understood -> unclear, not invalid
    const strange = new Uint8Array(pool.data);
    strange[0] = strange[0]! ^ 0xff;
    expect(readPool(m, { ...pool, data: strange }, base, quote)).toEqual({ valid: true, unclear: true });
  });
});

// ---------------------------------------------------------------- mapping

describe("toSnapshot (decoded accounts -> keeper model)", () => {
  it("maps config, pool, market, requests, limit opens and TP/SL", () => {
    const s = toSnapshot(chainState());
    expect(s.slot).toBe(SLOT);
    expect(s.nowSecs).toBe(NOW);
    expect(s.keeperBalance).toBe(2_000_000_000n);
    expect(s.pool).toEqual({ equity: 100_000_000_000n, locked: 4_000_000_000n, borrowIndexX18: 123n, lastAccrualSecs: NOW - 60n, pauseOpens: false, pauseAll: true });
    expect(s.params).toEqual({ ...DEFAULT_PARAMS, maxCollateralLamports: 500_000_000n });

    const m = s.markets[0]!;
    expect(m).toMatchObject({ address: MARKET_A, mint: P0.base_mint, status: "active", adminReduceOnly: false, lMax: 5n, poolValid: true, crankable: true, oiLong: 3_000_000_000n, oiShort: 1_000_000_000n });
    expect(m.samples).toHaveLength(256); // full ring, oldest first
    expect(m.samples[0]!.slot).toBe(SLOT - 256n);
    expect(m.samples[255]!.slot).toBe(SLOT - 1n);
    expect(m.history).toHaveLength(1);
    expect(m.poolChangedSlot).toBe(0n); // latest sample == current spot

    expect(s.requests).toEqual([
      { address: REQ_OPEN, market: MARKET_A, kind: "open", side: "long", createdSlot: SLOT - 5n },
      { address: REQ_CLOSE, market: MARKET_A, kind: "close", side: "short", createdSlot: SLOT - 1n },
    ]);
    expect(s.triggers).toEqual([
      { address: REQ_LIMIT, market: MARKET_A, kind: "limitOpen", side: "long", levelX18: 42n },
      { address: tpId(POS_LONG), market: MARKET_A, kind: "takeProfit", side: "long", levelX18: 2n * 10n ** 18n, position: POS_LONG, setSlot: 0n },
      { address: slId(POS_SHORT), market: MARKET_A, kind: "stopLoss", side: "short", levelX18: 3n * 10n ** 18n, position: POS_SHORT, setSlot: 0n },
    ]);
    expect(s.positions[0]).toEqual({
      address: POS_LONG,
      market: MARKET_A,
      lMax: 3n,
      state: { side: "long", size: 10n ** 12n, entryPriceX18: 10n ** 18n, collateral: 490_000_000n, initialCollateral: 500_000_000n, entryNotional: 1_500_000_000n, borrowIndexX18: 7n },
    });
    expect(s.positions[1]!.state.side).toBe("short");
  });

  it("flags a pool move against the latest sample and a broken or unclear pool", () => {
    const spot = fixtureSpot();
    const st = chainState();
    st.markets[0]!.buffer = decodeBuffer(bufferArgs(spot.priceX18 + 1n, spot.depth, SLOT - 3n));
    expect(toSnapshot(st).markets[0]!.poolChangedSlot).toBe(SLOT);

    const gone = chainState();
    gone.markets[0]!.pumpPool = null;
    expect(toSnapshot(gone).markets[0]).toMatchObject({ poolValid: false, crankable: false, poolChangedSlot: 0n });

    const unclear = chainState();
    const long = new Uint8Array(unclear.markets[0]!.pumpPool!.data.length + 20);
    long.set(unclear.markets[0]!.pumpPool!.data);
    long[long.length - 1] = 1;
    unclear.markets[0]!.pumpPool = { ...unclear.markets[0]!.pumpPool!, data: long };
    expect(toSnapshot(unclear).markets[0]).toMatchObject({ poolValid: true, crankable: false, adminReduceOnly: true });
  });

  it("maps statuses and an uninitialized program", () => {
    const st = chainState();
    st.markets[0]!.market = decodeMarket(marketArgs({ status: perpsIx.MarketStatus.Settling, adminReduceOnly: true }));
    expect(toSnapshot(st).markets[0]).toMatchObject({ status: "settling", adminReduceOnly: true });
    const none = toSnapshot(chainState({ config: null, pool: null, markets: [], requests: [], positions: [] }));
    expect(none.pool.pauseOpens).toBe(true);
    expect(none.params).toBeUndefined();
  });

  it("feeds the planner: fills, and liquidation by the L_max stored on the position", () => {
    const spot = fixtureSpot();
    const st = chainState();
    // long entered 10% above the current price with c = N/5. E ~ 0.109 N.
    // mmr x notional: 0.5/3 x 0.909 N = 0.152 N (position opened at L_max 3 -> liquidatable),
    //                 0.5/5 x 0.909 N = 0.091 N (the market's L_max today -> not liquidatable)
    const entry = (spot.priceX18 * 110n) / 100n;
    const size = 10n ** 12n;
    const notional = (size * entry) / 10n ** 18n;
    const pos = (lMax: number) =>
      decodePosition(positionArgs({ size, entryPriceX18: entry, entryNotional: notional, collateral: notional / 5n, initialCollateral: notional / 5n, borrowIndexX18: 0n, lMax }));
    st.pool = perpsIx.getPoolDecoder().decode(perpsIx.getPoolEncoder().encode({ ...poolArgs(), borrowIndexX18: 0n, lastAccrualTs: NOW }));
    st.config = perpsIx.getConfigDecoder().decode(perpsIx.getConfigEncoder().encode(configArgs({ pauseAll: false })));
    const opts = { crankMinSlots: 10n, lastCrankSent: new Map(), listMarkets: false, maxMarkets: 60, maxListingsPerTick: 1 };

    st.positions = [{ address: POS_LONG, account: pos(5) }];
    const s1 = toSnapshot(st);
    expect(s1.markets[0]!.lMax).toBe(5n);
    const a1 = plan(s1, s1.params!, opts);
    expect(a1.find((a) => a.kind === "liquidate")).toBeUndefined();
    expect(a1.filter((a) => a.kind === "fulfill").map((a) => (a as { request: string }).request)).toEqual([REQ_OPEN]); // the close is 1 slot old

    st.positions = [{ address: POS_LONG, account: pos(3) }];
    const s2 = toSnapshot(st);
    expect(plan(s2, s2.params!, opts).find((a) => a.kind === "liquidate")).toMatchObject({ position: POS_LONG });
  });
});

// ---------------------------------------------------------------- RPC + builders

const b64d = getBase64Decoder();
const enc = (owner: string, data: Uint8Array, lamports = 1_000_000n): RpcAccount => ({ owner, lamports, data: [b64d.decode(data), "base64"] });

interface Calls {
  multiple: Address[][];
  gpa: { program: Address; filters: unknown }[];
}

async function fakeRpc(st: ChainState, opts: { withConfig?: boolean } = {}): Promise<{ rpc: ProgramChainRpc; calls: Calls }> {
  const withConfig = opts.withConfig ?? true;
  const cfg = await findConfig(IDS);
  const pool = await findPool(IDS);
  const clock = new Uint8Array(40);
  new DataView(clock.buffer).setBigInt64(32, NOW, true);
  const accounts = new Map<string, RpcAccount>();
  accounts.set(CLOCK_SYSVAR, enc("Sysvar1111111111111111111111111111111111111", clock));
  if (withConfig) {
    accounts.set(cfg, enc(PERPS, perpsIx.getConfigEncoder().encode(configArgs()) as Uint8Array));
    accounts.set(pool, enc(PERPS, perpsIx.getPoolEncoder().encode(poolArgs()) as Uint8Array));
  }
  accounts.set(KEEPER, enc("11111111111111111111111111111111", new Uint8Array(), 2_000_000_000n));
  const spot = fixtureSpot();
  accounts.set(BUFFER_A, enc(PERPS, perpsIx.getPriceBufferEncoder().encode(bufferArgs(spot.priceX18, spot.depth, SLOT - 1n)) as Uint8Array));
  for (const k of [P0.pool, P0.base_vault, P0.quote_vault]) {
    const r = raw(k);
    accounts.set(k, enc(r.owner, r.data, r.lamports));
  }
  const gpaData: Record<string, { pubkey: Address; account: RpcAccount }[]> = {
    [perpsIx.getMarketSize()]: [{ pubkey: MARKET_A, account: enc(PERPS, perpsIx.getMarketEncoder().encode(marketArgs()) as Uint8Array) }],
    [perpsIx.getRequestSize()]: st.requests.map((r) => ({ pubkey: r.address as Address, account: enc(PERPS, perpsIx.getRequestEncoder().encode(r.account) as Uint8Array) })),
    [perpsIx.getPositionSize()]: st.positions.map((p) => ({ pubkey: p.address as Address, account: enc(PERPS, perpsIx.getPositionEncoder().encode(p.account) as Uint8Array) })),
  };
  const calls: Calls = { multiple: [], gpa: [] };
  const rpc: ProgramChainRpc = {
    getMultipleAccounts: (addrs) => ({
      send: async () => {
        calls.multiple.push([...addrs]);
        return { context: { slot: SLOT }, value: addrs.map((a) => accounts.get(a) ?? null) };
      },
    }),
    getProgramAccounts: (program, cfg) => ({
      send: async () => {
        calls.gpa.push({ program, filters: cfg.filters });
        const size = cfg.filters.find((f): f is { dataSize: bigint } => "dataSize" in f)!.dataSize;
        return gpaData[Number(size)] ?? [];
      },
    }),
  };
  return { rpc, calls };
}

const silent = createLogger("silent");

describe("ProgramChain over RPC", () => {
  it("reads everything in 5 RPC calls and decodes it", async () => {
    const { rpc, calls } = await fakeRpc(chainState());
    const chain = new ProgramChain(rpc, { perpsProgramId: PERPS, feePayer: KEEPER, listMarkets: false, indexerUrl: "http://127.0.0.1:9", log: silent });
    expect(chain.ready).toBe(false);
    const s = await chain.snapshot();
    expect(chain.ready).toBe(true);
    expect(calls.multiple).toHaveLength(2);
    expect(calls.multiple[0]![0]).toBe(CLOCK_SYSVAR);
    expect(calls.multiple[1]).toEqual([BUFFER_A, P0.pool, P0.base_vault, P0.quote_vault]);
    expect(calls.gpa).toHaveLength(3);
    expect(calls.gpa.every((c) => c.program === PERPS)).toBe(true);
    expect(s.nowSecs).toBe(NOW);
    expect(s.keeperBalance).toBe(2_000_000_000n);
    expect(s.markets[0]).toMatchObject({ address: MARKET_A, poolValid: true, poolChangedSlot: 0n });
    expect(s.requests.map((r) => r.kind)).toEqual(["open", "close"]);
    expect(s.triggers.map((t) => t.kind)).toEqual(["limitOpen", "takeProfit", "stopLoss"]);
    expect(s.positions).toHaveLength(2);
  });

  it("stays idle and skips program scans before init_config", async () => {
    const { rpc, calls } = await fakeRpc(chainState(), { withConfig: false });
    const chain = new ProgramChain(rpc, { perpsProgramId: PERPS, feePayer: undefined, listMarkets: false, indexerUrl: "http://127.0.0.1:9", log: silent });
    const s = await chain.snapshot();
    expect(chain.ready).toBe(false);
    expect(calls.gpa).toHaveLength(0);
    expect(s.markets).toEqual([]);
    expect(s.keeperBalance).toBeNull();
  });

  it("tolerates the indexer being down", async () => {
    const { rpc } = await fakeRpc(chainState());
    const down = (() => Promise.reject(new Error("ECONNREFUSED"))) as unknown as typeof fetch;
    const chain = new ProgramChain(rpc, { perpsProgramId: PERPS, feePayer: KEEPER, listMarkets: true, indexerUrl: "http://127.0.0.1:9", log: silent, fetchFn: down });
    const s = await chain.snapshot();
    expect(s.candidates).toEqual([]);
    expect(s.markets).toHaveLength(1);
  });

  it("builds every keeper instruction with the right program, accounts and roles", async () => {
    const { rpc } = await fakeRpc(chainState());
    const chain = new ProgramChain(rpc, { perpsProgramId: PERPS, feePayer: KEEPER, listMarkets: false, indexerUrl: "", log: silent });
    await chain.snapshot();
    const cfg = await findConfig(IDS);
    const pool = await findPool(IDS);
    const disc = (ix: { data?: ArrayLike<number> }) => Array.from(ix.data ?? []).slice(0, 8);
    const ro = AccountRole.READONLY;
    const w = AccountRole.WRITABLE;

    const crank = await chain.buildCranks([MARKET_A, MARKET_A], KEEPER);
    expect(crank.instructions).toHaveLength(2);
    expect(crank.computeUnits).toBe(2 * CU.crankPrice);
    expect(disc(crank.instructions[0]!)).toEqual([...perpsIx.CRANK_PRICE_DISCRIMINATOR]);
    expect(crank.instructions[0]!.accounts).toEqual([
      { address: cfg, role: ro },
      { address: MARKET_A, role: ro },
      { address: BUFFER_A, role: w },
      { address: P0.pool, role: ro },
      { address: P0.base_vault, role: ro },
      { address: P0.quote_vault, role: ro },
    ]);
    expect(crank.writable).toEqual([BUFFER_A]);

    const fill = await chain.build({ kind: "fulfill", market: MARKET_A, request: REQ_OPEN, withCrank: true }, KEEPER);
    expect(fill.instructions.map((i) => i.programAddress)).toEqual([PERPS, PERPS]);
    expect(disc(fill.instructions[1]!)).toEqual([...perpsIx.FULFILL_DISCRIMINATOR]);
    // the market's PumpSwap accounts follow: fulfill reads the live spot (H2), read-only
    expect(fill.instructions[1]!.accounts!.map((a) => a.address)).toEqual([
      KEEPER, cfg, pool, MARKET_A, BUFFER_A, REQ_OPEN, POS_LONG, VAULT_A, "11111111111111111111111111111111", P0.pool, P0.base_vault, P0.quote_vault,
    ]);
    expect(fill.instructions[1]!.accounts!.slice(9).every((a) => a.role === ro)).toBe(true);
    // signer role without a signer object: the sender's fee payer signs for the keeper address
    expect(fill.instructions[1]!.accounts![0]).toEqual({ address: KEEPER, role: AccountRole.READONLY_SIGNER });
    expect(fill.computeUnits).toBe(CU.fulfill + CU.crankPrice);
    expect(new Set(fill.writable)).toEqual(new Set([BUFFER_A, pool, MARKET_A, REQ_OPEN, POS_LONG, VAULT_A]));

    const limit = await chain.build({ kind: "trigger", market: MARKET_A, trigger: REQ_LIMIT, triggerKind: "limitOpen", withCrank: false }, KEEPER);
    expect(limit.instructions).toHaveLength(1);
    expect(disc(limit.instructions[0]!)).toEqual([...perpsIx.FULFILL_DISCRIMINATOR]);
    expect(limit.instructions[0]!.accounts![5]!.address).toBe(REQ_LIMIT);

    const tp = await chain.build({ kind: "trigger", market: MARKET_A, trigger: tpId(POS_LONG), triggerKind: "takeProfit", position: POS_LONG, withCrank: false }, KEEPER);
    expect(disc(tp.instructions[0]!)).toEqual([...perpsIx.AUTO_CLOSE_DISCRIMINATOR]);
    expect(tp.instructions[0]!.accounts!.map((a) => a.address)).toEqual([KEEPER, cfg, pool, MARKET_A, BUFFER_A, POS_LONG, VAULT_A, P0.pool, P0.base_vault, P0.quote_vault]);
    expect(tp.instructions[0]!.accounts![0]!.role).toBe(AccountRole.WRITABLE_SIGNER);

    for (const kind of ["settle", "profitCap"] as const) {
      const t = await chain.build({ kind, market: MARKET_A, position: POS_SHORT }, KEEPER);
      expect(disc(t.instructions[0]!)).toEqual([...perpsIx.AUTO_CLOSE_DISCRIMINATOR]);
      expect(t.instructions[0]!.accounts![5]!.address).toBe(POS_SHORT);
    }

    const liq = await chain.build({ kind: "liquidate", market: MARKET_A, position: POS_SHORT, estBadDebt: 0n, estReward: 0n }, KEEPER);
    expect(disc(liq.instructions[0]!)).toEqual([...perpsIx.LIQUIDATE_DISCRIMINATOR]);
    // liquidation stays on the TWAP: no pool accounts
    expect(liq.instructions[0]!.accounts).toHaveLength(7);
    expect(liq.computeUnits).toBe(CU.liquidate);

    const cancel = await chain.build({ kind: "cancelExpired", market: MARKET_A, request: REQ_CLOSE }, KEEPER);
    expect(disc(cancel.instructions[0]!)).toEqual([...perpsIx.CANCEL_EXPIRED_DISCRIMINATOR]);
    expect(cancel.instructions[0]!.accounts!.map((a) => a.address)).toEqual([cfg, MARKET_A, VAULT_A, REQ_CLOSE]);

    const status = await chain.build({ kind: "updateStatus", market: MARKET_A, from: "active", to: "reduceOnly", reason: "lowLiquidity" }, KEEPER);
    expect(disc(status.instructions[0]!)).toEqual([...perpsIx.UPDATE_MARKET_STATUS_DISCRIMINATOR]);
    expect(status.writable).toEqual([MARKET_A]);

    const list = await chain.build({ kind: "list", mint: P0.base_mint, pool: P0.pool }, KEEPER);
    expect(disc(list.instructions[0]!)).toEqual([...perpsIx.LIST_MARKET_DISCRIMINATOR]);
    const la = list.instructions[0]!.accounts!.map((a) => a.address);
    expect(la[0]).toBe(KEEPER);
    expect(la.slice(5, 8)).toEqual([P0.pool, P0.base_vault, P0.quote_vault]);

    await expect(chain.build({ kind: "fulfill", market: MARKET_A, request: "11111111111111111111111111111112", withCrank: false }, KEEPER)).rejects.toThrow(/unknown request/);
  });
});
