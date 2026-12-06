import { describe, expect, it, vi } from "vitest";
import { address, generateKeyPairSigner } from "@solana/kit";
import { DEFAULT_PARAMS } from "@thyris/core";
import { Alerter, webhookBody, webhookKind, webhookSender } from "../src/alerts";
import { isLocalUrl, loadConfig, maySend } from "../src/config";
import { PriorityFees, percentile, pickPriorityFee, setComputeUnitLimitIx, setComputeUnitPriceIx, txFeeLamports } from "../src/fees";
import { createLogger, txErrorDetail } from "../src/log";
import { conditions } from "../src/monitor";
import { TxSender, type BuiltTx, type SenderRpc } from "../src/sender";
import { retryHoldSlots, type Snapshot } from "../src/model";

const log = createLogger("silent");

describe("config", () => {
  it("defaults to mainnet reads in paper mode", () => {
    const c = loadConfig({});
    expect(c.cluster).toBe("mainnet-beta");
    expect(c.mode).toBe("paper");
    expect(c.minBalanceLamports).toBe(500_000_000n);
    expect(maySend(c)).toBe(false);
  });

  it("sends on mainnet only in live mode, on localnet always", () => {
    expect(maySend({ cluster: "mainnet-beta", mode: "paper" })).toBe(false);
    expect(maySend({ cluster: "mainnet-beta", mode: "live" })).toBe(true);
    expect(maySend({ cluster: "localnet", mode: "paper" })).toBe(true);
  });

  it("refuses a localnet cluster pointed at a remote RPC", () => {
    expect(() => loadConfig({ SOLANA_CLUSTER: "localnet", SOLANA_RPC_URL: "https://api.mainnet-beta.solana.com" })).toThrow(/this machine/);
    expect(() => loadConfig({ SOLANA_CLUSTER: "localnet", SOLANA_RPC_URL: "http://127.0.0.1:8899", SOLANA_WS_URL: "ws://127.0.0.1:8900" })).not.toThrow();
    expect(isLocalUrl("http://localhost:8899")).toBe(true);
    expect(isLocalUrl("http://10.0.0.5:8899")).toBe(false);
  });

  it("rejects a bad KEEPER_MODE", () => {
    expect(() => loadConfig({ KEEPER_MODE: "yolo" })).toThrow(/KEEPER_MODE/);
  });
});

describe("fees", () => {
  it("encodes compute budget instructions", () => {
    expect([...setComputeUnitLimitIx(200_000).data!]).toEqual([2, 0x40, 0x0d, 0x03, 0x00]);
    const p = setComputeUnitPriceIx(1_000_000n).data!;
    expect(p[0]).toBe(3);
    expect(new DataView(p.buffer).getBigUint64(1, true)).toBe(1_000_000n);
  });

  it("takes p75 of recent fees within floor and cap", () => {
    expect(percentile([1n, 2n, 3n, 4n], 75)).toBe(3n);
    expect(pickPriorityFee([], { floor: 1000n, cap: 10_000n })).toBe(1000n);
    expect(pickPriorityFee([5n, 50_000n, 90_000n, 100_000n], { floor: 1000n, cap: 60_000n })).toBe(60_000n);
    expect(txFeeLamports(1, 200_000, 100_000n)).toBe(5000n + 20_000n);
  });

  it("caches the fee per account set and survives RPC errors", async () => {
    const send = vi.fn().mockResolvedValue([{ prioritizationFee: 7000 }, { prioritizationFee: 9000 }]);
    const rpc = { getRecentPrioritizationFees: vi.fn(() => ({ send })) };
    const f = new PriorityFees(rpc, "auto", 500_000n);
    const a = address("11111111111111111111111111111111");
    expect(await f.get([a])).toBe(9000n);
    expect(await f.get([a])).toBe(9000n);
    expect(send).toHaveBeenCalledTimes(1);
    send.mockRejectedValueOnce(new Error("rpc down"));
    expect(await new PriorityFees(rpc, "auto", 500_000n).get([a])).toBe(1000n);
    expect(await new PriorityFees(rpc, 2_000_000n, 500_000n).get([a])).toBe(500_000n);
  });
});

describe("sender guard", () => {
  const blockhash = { blockhash: "EETubP5AKHgjPAhzPAFcb8BAY1hMH639CWCFTqi3hq1k", lastValidBlockHeight: 100n };
  function fakeRpc() {
    const sendTransaction = vi.fn(() => ({ send: async () => "sig" }));
    const simulateTransaction = vi.fn(() => ({ send: async () => ({ value: { err: null, logs: ["ok"], unitsConsumed: 1234n } }) }));
    const rpc: SenderRpc = {
      getLatestBlockhash: () => ({ send: async () => ({ value: blockhash }) }),
      simulateTransaction,
      sendTransaction,
    };
    return { rpc, sendTransaction, simulateTransaction };
  }
  const fees = new PriorityFees({ getRecentPrioritizationFees: () => ({ send: async () => [] }) }, 10_000n, 500_000n);
  const tx = (): BuiltTx => ({
    label: "crank",
    instructions: [{ programAddress: address("11111111111111111111111111111111"), data: new Uint8Array([1]) }],
    computeUnits: 20_000,
    writable: [],
  });

  it("paper on mainnet simulates and never sends, even with the secret loaded", async () => {
    const signer = await generateKeyPairSigner();
    const { rpc, sendTransaction, simulateTransaction } = fakeRpc();
    const s = new TxSender(rpc, { mode: "paper", cluster: "mainnet-beta" }, { signer, address: signer.address }, fees, log);
    expect(s.sends).toBe(false);
    const r = await s.submit(tx());
    expect(r.status).toBe("simulated");
    expect(sendTransaction).not.toHaveBeenCalled();
    expect(simulateTransaction).toHaveBeenCalledTimes(1);
  });

  it("paper with only a public key simulates; with nothing it only plans", async () => {
    const signer = await generateKeyPairSigner();
    const { rpc, sendTransaction } = fakeRpc();
    const s = new TxSender(rpc, { mode: "paper", cluster: "mainnet-beta" }, { address: signer.address }, fees, log);
    expect((await s.submit(tx())).status).toBe("simulated");
    const none = new TxSender(rpc, { mode: "paper", cluster: "mainnet-beta" }, {}, fees, log);
    expect((await none.submit(tx())).status).toBe("planned");
    expect(sendTransaction).not.toHaveBeenCalled();
  });

  it("live sends a signed transaction", async () => {
    const signer = await generateKeyPairSigner();
    const { rpc, sendTransaction } = fakeRpc();
    const s = new TxSender(rpc, { mode: "live", cluster: "mainnet-beta" }, { signer }, fees, log);
    const r = await s.submit(tx());
    expect(r.status).toBe("sent");
    expect(sendTransaction).toHaveBeenCalledTimes(1);
  });

  it("live without a signer cannot send", async () => {
    const signer = await generateKeyPairSigner();
    const { rpc, sendTransaction } = fakeRpc();
    const s = new TxSender(rpc, { mode: "live", cluster: "mainnet-beta" }, { address: signer.address }, fees, log);
    expect(s.sends).toBe(false);
    await s.submit(tx());
    expect(sendTransaction).not.toHaveBeenCalled();
  });
});

describe("alerts", () => {
  it("detects webhook kinds and shapes bodies", () => {
    const tg = "https://api.telegram.org/bot123:abc/sendMessage?chat_id=-100";
    expect(webhookKind(tg)).toBe("telegram");
    expect(webhookBody("telegram", tg, "hi")).toMatchObject({ chat_id: "-100", text: "hi" });
    expect(webhookKind("https://discord.com/api/webhooks/1/x")).toBe("discord");
    expect(webhookBody("discord", "", "hi")).toMatchObject({ content: "hi" });
    expect(webhookKind("https://hooks.example.org/x")).toBe("generic");
  });

  it("posts JSON and reports HTTP errors", async () => {
    const f = vi.fn(async () => new Response("", { status: 500 }));
    const send = webhookSender("https://discord.com/api/webhooks/1/x", f as unknown as typeof fetch)!;
    await expect(send("x")).rejects.toThrow(/500/);
    expect(webhookSender(undefined)).toBeNull();
  });

  it("notifies on start, reminds, resolves, and rate limits", async () => {
    let t = 0;
    const sent: string[] = [];
    const a = new Alerter(async (x) => void sent.push(x), log, { source: "k", remindMs: 1000, maxPerMinute: 3, now: () => t });
    const c = { key: "util", severity: "warn" as const, text: "Pool utilization 90%" };
    await a.sync([c], "chain:");
    await a.sync([c], "chain:");
    expect(sent).toHaveLength(1);
    t = 1500;
    await a.sync([c], "chain:");
    expect(sent[1]).toMatch(/still/);
    await a.sync([], "chain:");
    expect(sent[2]).toMatch(/resolved/);
    await a.sync([{ key: "x", severity: "warn", text: "4th" }], "self:");
    expect(sent).toHaveLength(3); // 4th message inside the same minute is dropped
    t = 70_000;
    await a.event({ key: "e", severity: "critical", text: "later" });
    expect(sent[3]).toMatch(/1 more alert/);
  });

  it("scopes do not clear each other", async () => {
    const sent: string[] = [];
    const a = new Alerter(async (x) => void sent.push(x), log, { source: "k" });
    await a.sync([{ key: "down", severity: "critical", text: "down" }], "standby:");
    await a.sync([], "chain:");
    expect(a.activeCount).toBe(1);
  });
});

describe("monitor rules", () => {
  const base = (): Snapshot => ({
    slot: 10_000n,
    nowSecs: 0n,
    pool: { equity: 100n, locked: 90n, borrowIndexX18: 0n, lastAccrualSecs: 0n, pauseOpens: false, pauseAll: false },
    markets: [],
    requests: [{ address: "R", market: "M", kind: "open", side: "long", createdSlot: 10_000n - 200n }],
    triggers: [],
    positions: [],
    candidates: [],
    keeperBalance: 100_000_000n,
  });

  it("raises utilization, expired requests and low balance", () => {
    const keys = conditions(base(), new Map(), DEFAULT_PARAMS, { minBalanceLamports: 500_000_000n }).map((c) => c.key);
    expect(keys).toEqual(["ttl", "util", "balance"]);
  });

  it("raises a stale crank only when the pool moved or a request waits", () => {
    const view = (changed: bigint, latest: bigint) =>
      new Map([
        [
          "M",
          {
            market: {
              address: "M",
              mint: "TOKEN_A",
              status: "active" as const,
              adminReduceOnly: false,
              lMax: 3n,
              samples: [{ slot: latest, priceX18: 1n, depth: 1n }],
              history: [],
              poolValid: true,
              poolChangedSlot: changed,
              oiLong: 0n,
              oiShort: 0n,
            },
            oracle: undefined,
            latestSlot: latest,
          },
        ],
      ]);
    const s = { ...base(), requests: [] };
    const p = DEFAULT_PARAMS;
    const o = { minBalanceLamports: 0n };
    expect(conditions(s, view(0n, 9000n), p, o).some((c) => c.key.startsWith("crank:"))).toBe(false);
    expect(conditions(s, view(9500n, 9000n), p, o).some((c) => c.key.startsWith("crank:"))).toBe(true);
    expect(conditions(s, view(9500n, 9950n), p, o).some((c) => c.key.startsWith("crank:"))).toBe(false);
  });
});

describe("retries and failure detail", () => {
  it("backs off a failing action, but never long for risk-reducing ones", () => {
    expect([1, 2, 3, 4, 5, 9].map((n) => retryHoldSlots("fulfill", n))).toEqual([0n, 2n, 4n, 8n, 8n, 8n]);
    for (const k of ["liquidate", "trigger", "profitCap", "settle"] as const) expect([1, 2, 6].map((n) => retryHoldSlots(k, n))).toEqual([0n, 2n, 2n]);
  });

  it("names the program error from the preflight logs", () => {
    const e = Object.assign(new Error("Transaction simulation failed"), {
      cause: new Error("The instruction at index 2 failed: custom program error #6012"),
      context: { logs: ["Program 4XCP… invoke [1]", "Program log: AnchorError occurred. Error Code: OracleNotReady. Error Number: 6012. Error Message: x.", "Program 4XCP… failed"] },
    });
    const d = txErrorDetail(e);
    expect(d).toContain("Transaction simulation failed");
    expect(d).toContain("custom program error #6012");
    expect(d).toContain("Error Code: OracleNotReady");
    expect(txErrorDetail("plain")).toBe("plain");
  });
});
