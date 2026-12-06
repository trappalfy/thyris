import { describe, expect, it } from "vitest";
import { BUY_EVENT_DISC, decodeSwapEvent, swapsFromLogs } from "../src/events";
import { decodePriceUpdateV2, SOL_USD_FEED_ID } from "../src/solusd";
import { fixture } from "./helpers";

interface TxFixture {
  signature: string;
  slot: number;
  logs: string[];
  preTokenBalances: { accountIndex: number; mint: string; owner: string; uiTokenAmount: { amount: string } }[];
  postTokenBalances: { accountIndex: number; mint: string; owner: string; uiTokenAmount: { amount: string } }[];
}

const POOL = "GrgDKWHSkkzpF1Y3jBV5FFNEG82jSiF5iSPsU38KQ9vD";
const WSOL = "So11111111111111111111111111111111111111112";

function vaultDelta(tx: TxFixture, owner: string, mintIs: (m: string) => boolean): bigint {
  const post = tx.postTokenBalances.find((b) => b.owner === owner && mintIs(b.mint))!;
  const pre = tx.preTokenBalances.find((b) => b.accountIndex === post.accountIndex)!;
  return BigInt(post.uiTokenAmount.amount) - BigInt(pre.uiTokenAmount.amount);
}

describe("swap events from real transaction logs", () => {
  it("decodes a BuyEvent: base out matches the pool base vault change", () => {
    const tx = fixture<TxFixture>("tx-buy.json");
    const evs = swapsFromLogs(tx.logs);
    expect(evs).toHaveLength(1);
    const ev = evs[0]!;
    expect(ev.kind).toBe("buy");
    expect(ev.pool).toBe(POOL);
    expect(ev.boost).toBe(false);
    expect(ev.lpFeeBps + ev.protocolFeeBps + ev.coinCreatorFeeBps).toBeGreaterThan(0n);
    expect(vaultDelta(tx, POOL, (m) => m !== WSOL)).toBe(-ev.baseAmount);
    // the quote vault grows by at most what the user paid
    const quoteIn = vaultDelta(tx, POOL, (m) => m === WSOL);
    expect(quoteIn).toBeGreaterThan(0n);
    expect(quoteIn).toBeLessThanOrEqual(ev.quoteVolume);
    expect(Number(quoteIn) / Number(ev.quoteVolume)).toBeGreaterThan(0.95);
    expect(ev.timestamp).toBeGreaterThan(1_700_000_000);
  });

  it("decodes a SellEvent: base in matches the pool base vault change", () => {
    const tx = fixture<TxFixture>("tx-sell.json");
    const evs = swapsFromLogs(tx.logs);
    expect(evs).toHaveLength(1);
    const ev = evs[0]!;
    expect(ev.kind).toBe("sell");
    expect(ev.pool).toBe(POOL);
    expect(vaultDelta(tx, POOL, (m) => m !== WSOL)).toBe(ev.baseAmount);
    const quoteOut = -vaultDelta(tx, POOL, (m) => m === WSOL);
    expect(quoteOut).toBeGreaterThan(0n);
    expect(quoteOut).toBeLessThanOrEqual(ev.quoteVolume);
  });

  it("tags boost buy-and-burn so it is excluded from volume", () => {
    const tx = fixture<TxFixture>("tx-boost.json");
    const evs = swapsFromLogs(tx.logs);
    expect(evs).toHaveLength(1);
    expect(evs[0]!.kind).toBe("buy");
    expect(evs[0]!.boost).toBe(true);
    expect(evs[0]!.lpFeeBps).toBe(0n);
  });

  it("ignores look-alike event bytes logged by another program", () => {
    const tx = fixture<TxFixture>("tx-buy.json");
    const data = tx.logs.find((l) => l.startsWith("Program data: ") && Buffer.from(l.slice(14), "base64").subarray(0, 8).toString("hex") === BUY_EVENT_DISC)!;
    const fake = ["Program Fake1111111111111111111111111111111111 invoke [1]", data, "Program Fake1111111111111111111111111111111111 success"];
    expect(swapsFromLogs(fake)).toHaveLength(0);
  });

  it("returns null for other or truncated payloads", () => {
    expect(decodeSwapEvent(Buffer.alloc(4))).toBeNull();
    expect(decodeSwapEvent(Buffer.from(BUY_EVENT_DISC + "00".repeat(100), "hex"))).toBeNull();
  });
});

describe("Pyth SOL/USD push account", () => {
  it("decodes PriceUpdateV2", () => {
    const f = fixture<{ owner: string; data: string }>("pyth-solusd.json");
    const p = decodePriceUpdateV2(Buffer.from(f.data, "base64"));
    expect(p.feedId).toBe(SOL_USD_FEED_ID);
    expect(p.exponent).toBe(-8);
    expect(p.value).toBeGreaterThan(10);
    expect(p.value).toBeLessThan(1000);
    expect(p.publishTime).toBeGreaterThan(1_700_000_000);
  });
});
