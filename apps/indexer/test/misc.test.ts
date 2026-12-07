import sharp from "sharp";
import { describe, expect, it } from "vitest";
import { Backfill } from "../src/backfill";
import { CandleBook, MemoryCandleRepo, aggregate } from "../src/candles";
import { GeckoClient, parseGtOhlcv, parseGtPools } from "../src/gecko";
import type { Logger } from "../src/log";
import { MarketState, MarketStore } from "../src/state";
import { nowSec } from "../src/util";
import { assertPublicHttps, ipfsToGateway, publicLookup, sniffImage, toThumbnail } from "../src/images";
import { cleanText, isOffensive } from "../src/offensive";
import { normalizeOwner } from "../src/util";
import { parseChannel } from "../src/bus";
import { Health } from "../src/health";
import { fixture, silentLog } from "./helpers";

describe("image proxy guards", () => {
  it("re-encodes png/jpeg/gif/webp to a 128x128 WebP and refuses SVG", async () => {
    const png = await sharp({ create: { width: 300, height: 200, channels: 3, background: "#4060a0" } }).png().toBuffer();
    expect(sniffImage(png)).toBe("png");
    const out = await toThumbnail(png);
    const meta = await sharp(out).metadata();
    expect(meta.format).toBe("webp");
    expect([meta.width, meta.height]).toEqual([128, 128]);
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    expect(sniffImage(svg)).toBeNull();
    await expect(toThumbnail(svg)).rejects.toThrow();
  });

  it("rewrites ipfs:// links to the gateway", () => {
    const g = "https://gw.example/ipfs/";
    expect(ipfsToGateway("ipfs://bafyabc/meta.json", g)).toBe("https://gw.example/ipfs/bafyabc/meta.json");
    expect(ipfsToGateway("ipfs://ipfs/bafyabc", g)).toBe("https://gw.example/ipfs/bafyabc");
    expect(ipfsToGateway("https://x.example/a.png", g)).toBe("https://x.example/a.png");
  });

  it("moves links on other IPFS gateways to ours (content is addressed by hash)", () => {
    const g = "https://gw.example/ipfs/";
    const v0 = "QmS5UmbgwGc1kLngYQRtg3CVv69USZK1he6KFjY6ApRb6a";
    const v1 = "bafkreiazow2ooni7wmovpozccvoebsugs7zxjf6c7v5sxk33hmctljqasy";
    expect(ipfsToGateway(`https://ipfs.io/ipfs/${v0}`, g)).toBe(`https://gw.example/ipfs/${v0}`);
    expect(ipfsToGateway(`https://pump.mypinata.cloud/ipfs/${v1}/img.png?x=1`, g)).toBe(`https://gw.example/ipfs/${v1}/img.png?x=1`);
    expect(ipfsToGateway(`https://${v1}.ipfs.dweb.link/`, g)).toBe(`https://gw.example/ipfs/${v1}`);
    // a path that only looks like IPFS is left alone
    expect(ipfsToGateway("https://x.example/ipfs/not-a-cid", g)).toBe("https://x.example/ipfs/not-a-cid");
  });

  it("only fetches https from public hosts", async () => {
    await expect(assertPublicHttps("http://example.com/a.png")).rejects.toThrow("not https");
    await expect(assertPublicHttps("https://localhost/a.png")).rejects.toThrow();
    await expect(assertPublicHttps("https://127.0.0.1/a.png")).rejects.toThrow("private");
    await expect(assertPublicHttps("https://10.1.2.3/a.png")).rejects.toThrow("private");
    await expect(assertPublicHttps("https://[::1]/a.png")).rejects.toThrow();
    await expect(assertPublicHttps("https://169.254.169.254/latest")).rejects.toThrow("private");
    await expect(assertPublicHttps("https://user:pw@8.8.8.8/x")).rejects.toThrow("credentials");
    // the connect-time lookup refuses private answers too (no DNS rebinding between check and connect)
    const viaLookup = (host: string, all: boolean) =>
      new Promise((res, rej) => publicLookup(host, { all }, (err: unknown, a: unknown) => (err ? rej(err) : res(a))));
    await expect(viaLookup("localhost", false)).rejects.toThrow("private address");
    await expect(viaLookup("localhost", true)).rejects.toThrow("private address");
  });
});

describe("token text hygiene", () => {
  it("flags offensive names, including look-alikes, without false positives on common words", () => {
    expect(isOffensive("N1GGA coin")).toBe(true);
    expect(isOffensive("p0rnhub")).toBe(true);
    expect(isOffensive("SEX")).toBe(true);
    expect(isOffensive("Sussex Cocktail Document")).toBe(false);
    expect(isOffensive("TOKEN_A", "TOKEN_B")).toBe(false);
  });

  it("keeps names as plain text: strips markup, controls and bidi overrides", () => {
    expect(cleanText("<img src=x onerror=alert(1)>Moon", 64)).toBe("img src=x onerror=alert(1)Moon");
    expect(cleanText("A‮evil​\u0000B", 64)).toBe("AevilB");
    expect(cleanText("x".repeat(100), 16)).toHaveLength(16);
  });
});

describe("owners and channels", () => {
  it("accepts wallet addresses and anon-<uuid v4> only", () => {
    expect(normalizeOwner("So11111111111111111111111111111111111111112")).toBe("So11111111111111111111111111111111111111112");
    expect(normalizeOwner("ANON-11111111-2222-4333-8444-555555555555")).toBe("anon-11111111-2222-4333-8444-555555555555");
    expect(normalizeOwner("anon-11111111-2222-1333-8444-555555555555")).toBeNull(); // not v4
    expect(normalizeOwner("0x1234")).toBeNull();
    expect(normalizeOwner("O0Il".repeat(10))).toBeNull();
  });

  it("parses stream channels exactly as StreamChannel", () => {
    const mint = "ACJ7CMq4VdEMizikocBMVsxk48p6PZTarTszqs4npump";
    for (const ch of ["markets", "pool", "solUsd", `price:${mint}`, `candles:${mint}:15m`]) expect(parseChannel(ch)).toBe(ch);
    expect(parseChannel("account:ANON-11111111-2222-4333-8444-555555555555")).toBe("account:anon-11111111-2222-4333-8444-555555555555");
    for (const bad of ["prices", `candles:${mint}:2m`, "account:nobody", "price:xyz", 42]) expect(parseChannel(bad)).toBeNull();
  });
});

describe("GeckoTerminal parsing", () => {
  it("reads pools with their base token from `included`", () => {
    const pools = parseGtPools(fixture("gt-pools.json"));
    expect(pools).toHaveLength(3);
    const p = pools[0]!;
    expect(p.dex).toBe("pumpswap");
    expect(p.quoteMint).toBe("So11111111111111111111111111111111111111112");
    expect(p.baseMint).toBe("9xtn8md2dUVnbweTHaVGAD2TyNUayHDKHugv6H9npump");
    expect(p.symbol).toBe("QI");
    expect(p.imageUrl?.startsWith("https://")).toBe(true);
    expect(p.change1h).toBeCloseTo(0.30541, 5);
    expect(p.trades1h).toBe(7153 + 3793);
    expect(p.createdAt).toBe(Date.parse("2026-12-04T02:33:37Z") / 1000);
    expect(parseGtPools({ status: { error_code: 429 } })).toEqual([]);
  });

  it("reads OHLCV rows", () => {
    const r = parseGtOhlcv({
      data: { attributes: { ohlcv_list: [[1796574240, 0.0091988, 0.0092013, 0.0091528, 0.0092006, 6.1286], [1, 0, 0, 0, 0, 0]] } },
      meta: { base: { address: "ACJ7CMq4VdEMizikocBMVsxk48p6PZTarTszqs4npump" } },
    });
    expect(r.rows).toHaveLength(1);
    expect(r.baseMint).toBe("ACJ7CMq4VdEMizikocBMVsxk48p6PZTarTszqs4npump");
  });
});

describe("candles", () => {
  it("rolls buckets with open = previous close and adds swap volume", () => {
    const b = new CandleBook();
    b.onPrice(120, 1.0);
    b.onPrice(150, 1.2);
    b.onVolume(150, 2);
    b.onPrice(185, 0.9); // new 1m bucket at 180
    const c = b.current.get("1m")!;
    expect(c).toEqual({ t: 180, o: 1.2, h: 1.2, l: 0.9, c: 0.9, v: 0 });
    expect(b.current.get("5m")).toMatchObject({ t: 0, o: 1.0, h: 1.2, l: 0.9, v: 2 });
    const drained = b.drain();
    expect(drained.find((x) => x.tf === "1m" && x.candle.t === 120)!.candle).toMatchObject({ o: 1.0, h: 1.2, c: 1.2, v: 2 });
    // a swap that lands before the first tick of a new bucket rolls it over
    b.onVolume(245, 1);
    expect(b.current.get("1m")).toMatchObject({ t: 240, o: 0.9, c: 0.9, v: 1 });
  });

  it("aggregates 1m into 5m", () => {
    const out = aggregate(
      [0, 60, 120, 300].map((t, i) => ({ t, o: i + 1, h: i + 2, l: i, c: i + 1.5, v: 1 })),
      "5m",
    );
    expect(out).toEqual([
      { t: 0, o: 1, h: 4, l: 0, c: 3.5, v: 3 },
      { t: 300, o: 4, h: 5, l: 3, c: 4.5, v: 1 },
    ]);
  });
});

describe("backfill scheduling", () => {
  const mk = (mint: string) =>
    new MarketState(
      {
        mint,
        pool: mint.replace("Token", "Poolx"),
        baseVault: mint,
        quoteVault: mint,
        baseTokenProgram: "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
        decimals: 6,
        supply: 1n,
        symbol: "T",
        name: "T",
        imageSource: null,
        metadataUri: null,
        imageHidden: false,
        migratedAt: 0,
        addedAt: 0,
      },
      "active",
    );

  it("backfills markets that were never backfilled even if live 1m candles are fresh", async () => {
    const log = silentLog as unknown as Logger;
    // never started: jobs stay queued, so `pending` shows what was scheduled
    const gecko = new GeckoClient(8, log, "https://example.invalid", (() => Promise.reject(new Error("offline"))) as typeof fetch);
    const repo = new MemoryCandleRepo();
    const store = new MarketStore();
    const fresh = mk("TokenFreshNeverBackfilled11111111111111111");
    const done = mk("TokenFreshBackfilled1111111111111111111111");
    const stale = mk("TokenStaleBackfilled1111111111111111111111");
    done.backfilledAt = stale.backfilledAt = nowSec() - 86_400;
    for (const m of [fresh, done, stale]) store.add(m);
    const t = Math.floor(nowSec() / 60) * 60;
    await repo.upsertLive([fresh, done].map((m) => ({ mint: m.mint, tf: "1m" as const, candle: { t, o: 1, h: 1, l: 1, c: 1, v: 0 } })));
    await repo.upsertLive([{ mint: stale.mint, tf: "1m", candle: { t: t - 3600, o: 1, h: 1, l: 1, c: 1, v: 0 } }]);

    const bf = new Backfill(gecko, repo, null, store, log);
    for (const m of [fresh, done, stale]) await bf.maybeQueue(m.mint);
    expect(bf.pending).toBe(2);
    expect(gecko.pending()).toBe(2);
    bf.stop();
    gecko.stop();
  });
});

describe("gt stats persistence", () => {
  it("keeps a well-formed blob and drops anything else", async () => {
    const { parseGt } = await import("../src/marketRepo");
    const ok = { priceSol: 0.01, volume1hUsd: 5, volume24hUsd: 90, trades1h: 3, trades24h: 40, change1h: 0.1, change24h: -0.2, quoteUsd: 62, at: 1 };
    expect(parseGt(ok)).toEqual(ok);
    expect(parseGt({ ...ok, extra: "x" })).toEqual(ok);
    expect(parseGt({ ...ok, volume24hUsd: "90" })).toBeNull();
    expect(parseGt({ ...ok, change1h: Number.NaN })).toBeNull();
    expect(parseGt(null)).toBeNull();
    expect(parseGt("{}")).toBeNull();
  });
});

describe("keeper status row", () => {
  const fakeRedis = (value: string | null) => ({ ping: async () => "PONG", get: async () => value }) as unknown as import("ioredis").Redis;
  const row = async (h: Health) => {
    await (h as unknown as { probe(): Promise<void> }).probe();
    return h.report().checks.find((c) => c.name === "Keeper")!;
  };
  it("says the keeper starts at launch until thyris-perps is configured", async () => {
    const r = await row(new Health(null, fakeRedis(null), () => "leader"));
    expect(r).toMatchObject({ ok: true, detail: "starts at launch" });
  });
  it("reads the heartbeat once live", async () => {
    const fresh = new Health(null, fakeRedis(JSON.stringify({ id: "k1", at: Date.now() - 3000, slot: "1", mode: "paper" })), () => "leader");
    fresh.keeperWatch = true;
    expect(await row(fresh)).toMatchObject({ ok: true });
    expect((await row(fresh)).detail).toMatch(/^paper, last beat \d+ s ago$/);
    const stale = new Health(null, fakeRedis(JSON.stringify({ id: "k1", at: Date.now() - 120_000, slot: "1", mode: "live" })), () => "leader");
    stale.keeperWatch = true;
    expect(await row(stale)).toMatchObject({ ok: false });
    const none = new Health(null, fakeRedis(null), () => "leader");
    none.keeperWatch = true;
    expect(await row(none)).toMatchObject({ ok: false, detail: "no heartbeat" });
  });
});
