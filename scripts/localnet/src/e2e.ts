/**
 * End-to-end run against the local validator (after up.ts + setup.ts):
 *
 *  §4.5 vault scenarios: create (24 words, 3-word check, open_vault with a packages/pq key), deposit,
 *  withdraw_pq signed with packages/pq for cluster "localnet" (rotates and pays; replay refused),
 *  new-device import, recovery_start (opens refused) and recovery_cancel with the vault key, close_vault.
 *
 *  Trade cycle with the real keeper (apps/keeper, SOLANA_CLUSTER=localnet, KEEPER_MODE=paper, PERPS_PROGRAM_ID set):
 *  transfer_to_perps -> request_open -> keeper fulfill; request_close -> keeper fulfill.
 *
 *  Listing: the keeper lists the last cloned pool from a candidate served by a stub indexer on 127.0.0.1.
 *  Expiry and status: an open on a market the admin flags ReduceOnly waits, the keeper cancels it after the TTL
 *  (cancel_expired) and moves the market back to Active (update_market_status) once the flag is cleared.
 *
 *  Price move: SOL donated to a cloned pool's WSOL vault + SyncNative (both permissionless) lifts the spot price;
 *  the keeper cranks, the TWAP follows, a long's take profit closes through auto_close and a 5x short is liquidated.
 *
 * Measures fill latency (request created_slot -> fill slot) and CU per instruction from the validator's logs.
 * Exit code 0 only if every step passed. Writes .localnet/e2e-report.json.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import path from "node:path";
import { getAddressEncoder, type Address } from "@solana/kit";
import { acceptablePrice, fillPriceX18, PriceBuffer, readOracle, spotForFill, type ProtocolParams } from "@thyris/core";
import { closeDigest, clusterId, deriveKey, equalBytes, newSecret, pickCheckPositions, recoveryCancelDigest, secretToWords, sign, withdrawDigest, wordsToSecret } from "@thyris/pq";
import { bufferSamples, findMarket, findPosition, findPrices, findRequest, findVault, perpsIx, programIds, vaultIx, type SideSeed } from "@thyris/sdk";
import {
  accountData,
  balance,
  LAMPORTS,
  landed,
  rpc,
  send,
  sendExpectFail,
  signaturesFor,
  sleep,
  slotNow,
  sol,
  waitFor,
  waitForSlot,
  type Landed,
} from "./chain";
import { KEEPER_HEALTH_PORT, KEEPER_LOG, KEEPER_PID, REPORT_FILE, ROOT, RPC_URL, STATE_FILE, WS_URL, assertLocal } from "./env";

import { keeperSecretBase58, signerOf } from "./keys";
import type { LocalnetMarket, LocalnetState } from "./setup";
import { syncNativeIx, transferIx } from "./spl";

const state = JSON.parse(readFileSync(STATE_FILE, "utf8")) as LocalnetState;
const ids = programIds(state.vault, state.perps);
const enc = getAddressEncoder();
const bytes = (a: Address) => new Uint8Array(enc.encode(a));
const VAULT_RENT = 1_649_520n; // rent-exempt minimum of a 109-byte Vault ((109 + 128) x 6,960)

// ---------------------------------------------------------------- reporting

interface StepResult {
  name: string;
  ok: boolean;
  ms: number;
  notes: string[];
  error?: string;
}
const steps: StepResult[] = [];
const cuSeen = new Map<string, number[]>();
const txs: { label: string; slot: string; cu: number; size: number; ix: string }[] = [];
const fills: { what: string; createdSlot: string; fillSlot: string; slots: number; withCrank: boolean }[] = [];

function noteTx(l: Landed) {
  for (const i of l.ix) {
    if (i.program !== state.perps && i.program !== state.vault) continue; // Thyris instructions only
    const list = cuSeen.get(i.name) ?? [];
    list.push(i.cu);
    cuSeen.set(i.name, list);
  }
  txs.push({ label: l.label, slot: l.slot.toString(), cu: l.cu, size: l.size, ix: l.ix.map((i) => `${i.name}=${i.cu}`).join(" ") });
}

async function sent(label: string, ...a: Parameters<typeof send> extends [string, ...infer R] ? R : never): Promise<Landed> {
  const l = await send(label, ...a);
  noteTx(l);
  return l;
}

let current: StepResult | null = null;
const note = (s: string) => {
  current?.notes.push(s);
  console.log(`    ${s}`);
};
function check(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(`check failed: ${msg}`);
}

async function step(name: string, fn: () => Promise<void>): Promise<boolean> {
  const r: StepResult = { name, ok: false, ms: 0, notes: [] };
  current = r;
  console.log(`\n▶ ${name}`);
  const t0 = Date.now();
  try {
    await fn();
    r.ok = true;
    console.log(`  ✓ ${name} (${((Date.now() - t0) / 1000).toFixed(1)} s)`);
  } catch (e) {
    r.error = e instanceof Error ? e.message : String(e);
    console.log(`  ✗ ${name}: ${r.error.slice(0, 2000)}`);
  }
  r.ms = Date.now() - t0;
  steps.push(r);
  current = null;
  return r.ok;
}

// ---------------------------------------------------------------- chain reads

async function params(): Promise<ProtocolParams> {
  const c = perpsIx.getConfigDecoder().decode((await accountData(state.config))!.data);
  return { ...c.params };
}

async function oracle(m: LocalnetMarket) {
  const p = await params();
  const slot = await slotNow();
  const buf = perpsIx.getPriceBufferDecoder().decode((await accountData(m.priceBuffer))!.data);
  return { slot, read: readOracle(PriceBuffer.from(bufferSamples(buf)), slot, p) };
}

async function vaultState(v: Address) {
  const a = await accountData(v);
  return a ? { ...vaultIx.getVaultDecoder().decode(a.data), lamports: a.lamports, free: a.lamports - VAULT_RENT } : null;
}

async function positionState(p: Address) {
  const a = await accountData(p);
  return a ? perpsIx.getPositionDecoder().decode(a.data) : null;
}

/** The fill transaction of a request: the newest successful one touching the request address. */
async function fillOf(request: Address, name: "Fulfill"): Promise<Landed> {
  return waitFor(`fill tx of ${request}`, async () => {
    for (const s of await signaturesFor(request)) {
      if (s.err) continue;
      const l = await landed(`keeper ${name}`, s.signature);
      if (l.ix.some((i) => i.name === name)) return l;
    }
    return undefined;
  });
}

/** The keeper transaction that closed a position (AutoClose / Liquidate / Fulfill). */
async function closeOf(position: Address, names: string[], timeoutMs = 150_000): Promise<Landed> {
  return waitFor(`close tx of ${position}`, async () => {
    if (await accountData(position)) return undefined; // still open
    for (const s of await signaturesFor(position)) {
      if (s.err) continue;
      const l = await landed("keeper close", s.signature);
      const hit = l.ix.find((i) => names.includes(i.name));
      if (hit) return { ...l, label: `keeper ${hit.name}` };
    }
    return undefined;
  }, timeoutMs, 500);
}

// ---------------------------------------------------------------- keeper process

let keeper: ChildProcess | null = null;
let indexer: Server | null = null;
const INDEXER_PORT = Number(process.env.LOCALNET_INDEXER_STUB_PORT ?? 18787);

/** Stub of the indexer's GET /markets?tab=trending, serving the pools setup left unlisted (not the real indexer). */
async function startIndexerStub() {
  const nowSecs = Math.floor(Date.now() / 1000);
  const items: Record<string, unknown>[] = [];
  for (const m of state.forKeeper) {
    const q = (await accountData(m.quoteVault))!;
    const quoteSol = Number(new DataView(q.data.buffer, q.data.byteOffset).getBigUint64(64, true)) / 1e9;
    items.push({ mint: m.mint, pool: m.pumpPool, listed: false, status: "active", liquiditySol: quoteSol, migratedAt: nowSecs - 7200, volume1hSol: 25 });
  }
  indexer = createServer((req, res) => {
    if (!req.url?.startsWith("/markets")) return void res.writeHead(404).end();
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({ tab: "trending", items, solUsd: 0, updatedAt: Date.now() }));
  });
  await new Promise<void>((r) => indexer!.listen(INDEXER_PORT, "127.0.0.1", () => r()));
}

function startKeeper() {
  assertLocal(RPC_URL);
  assertLocal(WS_URL);
  const dir = path.join(ROOT, "apps/keeper");
  const log = openSync(KEEPER_LOG, "w");
  // A clean environment: nothing from the caller's shell (or apps/keeper/.env) can switch mode or cluster.
  const env: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    HOME: process.env.HOME ?? "/tmp",
    SOLANA_CLUSTER: "localnet",
    SOLANA_RPC_URL: RPC_URL,
    SOLANA_WS_URL: WS_URL,
    KEEPER_MODE: "paper",
    PERPS_PROGRAM_ID: state.perps,
    VAULT_PROGRAM_ID: state.vault,
    KEEPER_KEYPAIR: keeperSecretBase58(),
    KEEPER_LIST_MARKETS: "true",
    INDEXER_PUBLIC_URL: `http://127.0.0.1:${INDEXER_PORT}`,
    KEEPER_HEALTH_HOST: "127.0.0.1",
    KEEPER_HEALTH_PORT: String(KEEPER_HEALTH_PORT),
    KEEPER_INSTANCE_ID: "localnet-e2e",
    KEEPER_LOG_LEVEL: "info",
  };
  keeper = spawn(path.join(dir, "node_modules/.bin/tsx"), ["src/main.ts"], { cwd: dir, env, stdio: ["ignore", log, log] });
  writeFileSync(KEEPER_PID, String(keeper.pid));
}

async function keeperHealth(): Promise<Record<string, unknown> | undefined> {
  try {
    const r = await fetch(`http://127.0.0.1:${KEEPER_HEALTH_PORT}/health`, { signal: AbortSignal.timeout(2000) });
    return (await r.json()) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

async function stopKeeper() {
  indexer?.close();
  if (!keeper || keeper.exitCode !== null) return;
  keeper.kill("SIGTERM");
  for (let i = 0; i < 50 && keeper.exitCode === null; i++) await sleep(100);
  if (keeper.exitCode === null) keeper.kill("SIGKILL");
  rmSync(KEEPER_PID, { force: true });
}

// ---------------------------------------------------------------- scenario

async function main() {
  const trader = await signerOf("trader");
  const whale = await signerOf("whale");
  const [mA, mB] = state.markets as [LocalnetMarket, LocalnetMarket];
  const vault = await findVault(ids, trader.address, 0);
  const vaultBytes = bytes(vault);
  const programBytes = bytes(ids.vault);
  const cid = clusterId("localnet");
  let secret: Uint8Array = new Uint8Array(0);
  let words: string[] = [];
  let reqId = 0n;
  const nextReq = () => ++reqId;
  const p = await params();

  /** transfer_to_perps(open) and wait for the keeper to fill it. */
  async function openAndFill(m: LocalnetMarket, side: SideSeed, collateral: bigint, leverage: bigint, tpX18 = 0n, slX18 = 0n) {
    const o = await oracle(m);
    check(o.read, `${m.label} oracle has a TWAP`);
    const id = nextReq();
    const request = await findRequest(ids, vault, id);
    const position = await findPosition(ids, vault, m.market, side);
    const ix = vaultIx.getTransferToPerpsInstruction(
      {
        ownerWallet: trader,
        vault,
        perpsConfig: state.config,
        market: m.market,
        position,
        request,
        perpsProgram: ids.perps,
        action: vaultIx.PerpsAction.Open,
        requestId: id,
        side: side === "long" ? vaultIx.PerpsSide.Long : vaultIx.PerpsSide.Short,
        collateral,
        leverage,
        // 2% slippage from the expected fill: the worse of spot and TWAP (H2)
        priceX18: acceptablePrice(side, true, fillPriceX18(side, true, spotForFill(o.read), o.read.twap.priceX18), 20_000_000n),
        tpX18,
        slX18,
      },
      { programAddress: ids.vault },
    );
    const req = await sent(`transfer_to_perps ${m.label} ${side}`, [ix], trader);
    const r = perpsIx.getRequestDecoder().decode((await accountData(request))!.data);
    check(r.kind === perpsIx.RequestKind.Open && r.collateral === collateral, "escrow holds the collateral");
    note(`request ${id} created at slot ${r.createdSlot} (tx slot ${req.slot}, ${req.ix.map((i) => `${i.name} ${i.cu} CU`).join(", ")})`);
    await waitFor(`keeper fill of request ${id}`, async () => ((await accountData(request)) ? undefined : true), 90_000);
    const fill = await fillOf(request, "Fulfill");
    noteTx(fill);
    const withCrank = fill.ix.some((i) => i.name === "CrankPrice");
    fills.push({ what: `open ${m.label} ${side}`, createdSlot: r.createdSlot.toString(), fillSlot: fill.slot.toString(), slots: Number(fill.slot - r.createdSlot), withCrank });
    note(`filled by the keeper at slot ${fill.slot}: ${fill.slot - r.createdSlot} slots after creation (${fill.ix.map((i) => `${i.name} ${i.cu} CU`).join(", ")})`);
    const pos = await positionState(position);
    check(pos && pos.size > 0n, "position opened");
    note(`position ${side} size ${pos.size}, entry ${pos.entryPriceX18}, collateral ${sol(pos.collateral)} SOL, L_max ${pos.lMax}x`);
    return { position, pos };
  }

  /** request_close (owner wallet) and wait for the keeper to fill it. */
  async function closeAndFill(m: LocalnetMarket, side: SideSeed, position: Address) {
    const o = await oracle(m);
    check(o.read, "oracle");
    const id = nextReq();
    const request = await findRequest(ids, vault, id);
    const ix = perpsIx.getRequestCloseInstruction(
      { ownerWallet: trader, vault, market: m.market, position, request, requestId: id, acceptablePriceX18: acceptablePrice(side, false, fillPriceX18(side, false, spotForFill(o.read), o.read.twap.priceX18), 20_000_000n) },
      { programAddress: ids.perps },
    );
    await sent(`request_close ${m.label} ${side}`, [ix], trader);
    const r = perpsIx.getRequestDecoder().decode((await accountData(request))!.data);
    await waitFor(`keeper fill of close ${id}`, async () => ((await accountData(request)) ? undefined : true), 90_000);
    const fill = await fillOf(request, "Fulfill");
    noteTx(fill);
    const withCrank = fill.ix.some((i) => i.name === "CrankPrice");
    fills.push({ what: `close ${m.label} ${side}`, createdSlot: r.createdSlot.toString(), fillSlot: fill.slot.toString(), slots: Number(fill.slot - r.createdSlot), withCrank });
    note(`close filled at slot ${fill.slot}: ${fill.slot - r.createdSlot} slots after creation (${fill.ix.map((i) => `${i.name} ${i.cu} CU`).join(", ")})`);
    check(!(await accountData(position)), "position closed");
  }

  // ------------------------------------------------------------ keeper up, oracle ready
  if (
    !(await step("keeper starts (localnet, KEEPER_MODE=paper, ProgramChain)", async () => {
      await startIndexerStub();
      startKeeper();
      const h = await waitFor("keeper /health", async () => {
        const v = await keeperHealth();
        return v && v.slot !== "0" ? v : undefined;
      }, 60_000, 500);
      note(`health: mode ${h.mode}, cluster ${h.cluster}, sends ${h.sends}, chain "${h.chain}", slot ${h.slot}`);
      check(h.mode === "paper" && h.cluster === "localnet" && h.sends === true, "paper mode on localnet sends to 127.0.0.1");
      check(String(h.chain).startsWith("thyris-perps"), "ProgramChain selected by PERPS_PROGRAM_ID");
    }))
  )
    return;

  const listedByKeeper: LocalnetMarket[] = [];
  await step(`keeper lists ${state.forKeeper.map((m) => m.label).join(", ")} from an indexer candidate (list_market)`, async () => {
    for (const c of state.forKeeper) {
      const market = await findMarket(ids, c.mint);
      await waitFor(`market ${c.label}`, async () => ((await accountData(market)) ? true : undefined), 60_000, 500);
      const sig = (await signaturesFor(market)).find((x) => !x.err);
      check(sig, "listing transaction");
      const l = await landed("keeper ListMarket", sig.signature);
      noteTx(l);
      check(l.ix.some((i) => i.name === "ListMarket"), "list_market sent by the keeper");
      const m = perpsIx.getMarketDecoder().decode((await accountData(market))!.data);
      listedByKeeper.push({
        label: c.label,
        mint: c.mint,
        tokenProgram: m.tokenProgram,
        pumpPool: c.pumpPool,
        baseVault: c.baseVault,
        quoteVault: c.quoteVault,
        market,
        priceBuffer: await findPrices(ids, market),
        listedSlot: m.listedSlot.toString(),
      });
      note(`${c.label} listed by the keeper at slot ${l.slot}: L_max ${m.lMax}x, ${l.ix.find((i) => i.name === "ListMarket")?.cu} CU`);
    }
  });

  await step("price oracles cover the TWAP window", async () => {
    const listed = state.markets.reduce((mx, m) => (BigInt(m.listedSlot) > mx ? BigInt(m.listedSlot) : mx), 0n);
    const ready = listed + p.twapWindowSlots + 1n;
    note(`markets listed by slot ${listed}; TWAP window ${p.twapWindowSlots} slots -> ready at slot ${ready}`);
    await waitForSlot(ready, 180_000);
    for (const m of [mA, mB]) {
      const o = await oracle(m);
      check(o.read, `${m.label} TWAP available`);
      note(`${m.label}: TWAP ${o.read.twap.priceX18} (x1e18 lamports/raw unit), depth ${sol(o.read.depthSafe)} SOL`);
    }
  });

  // ------------------------------------------------------------ §4.5 vault scenarios
  const vaultOk = await step("§4.5.1 create vault: 24 words, 3-word check, open_vault with the epoch-0 pq key", async () => {
    secret = newSecret();
    words = secretToWords(secret);
    check(words.length === 24, "24 words");
    const checkPos = pickCheckPositions();
    const typed = checkPos.map((i) => words[i]!);
    check(checkPos.every((i, k) => typed[k] === words[i]), "3-word backup check");
    check(equalBytes(wordsToSecret(words), secret), "words round-trip to the secret");
    const k0 = deriveKey(secret, vaultBytes, 0n);
    const l = await sent("open_vault", [vaultIx.getOpenVaultInstruction({ ownerWallet: trader, vault, index: 0, pqPubkey: k0.pk }, { programAddress: ids.vault })], trader);
    const v = await vaultState(vault);
    check(v && v.ownerWallet === trader.address && v.epoch === 0n && equalBytes(new Uint8Array(v.pqPubkey), k0.pk), "vault holds the epoch-0 key");
    note(`vault ${vault} opened at slot ${l.slot}, epoch 0, ${l.cu} CU`);
  });
  if (!vaultOk) return;

  await step("§4.5.2 deposit 2 SOL from the wallet", async () => {
    await sent("deposit", [vaultIx.getDepositInstruction({ from: trader, vault, amount: 2n * LAMPORTS }, { programAddress: ids.vault })], trader);
    const v = await vaultState(vault);
    check(v && v.free === 2n * LAMPORTS, `free balance 2 SOL (got ${v && sol(v.free)})`);
    note(`vault free balance ${sol(v.free)} SOL`);
  });

  // ------------------------------------------------------------ trade cycle with the keeper
  let cycleOk = false;
  await step(`trade cycle ${mA.label}: transfer_to_perps -> keeper fulfill -> request_close -> keeper fulfill`, async () => {
    const before = (await vaultState(vault))!.free;
    const walletBefore = await balance(trader.address);
    const { position } = await openAndFill(mA, "long", LAMPORTS / 2n, 3n);
    const mid = (await vaultState(vault))!.free;
    note(`vault after open: ${sol(mid)} SOL (margin escrowed into the position)`);
    await closeAndFill(mA, "long", position);
    const after = (await vaultState(vault))!.free;
    const wallet = await balance(trader.address);
    note(`vault after close: ${sol(after)} SOL (${after >= before ? "+" : ""}${sol(after - before)}); fees and borrow paid, rents returned to the vault; wallet spent ${sol(walletBefore - wallet)} SOL on rents + tx fees`);
    check(after > before - LAMPORTS / 100n && after < before + LAMPORTS / 50n, "vault got the margin back minus fees, plus the rents");
    cycleOk = true;
  });

  // ------------------------------------------------------------ withdraw / import / recovery
  let epochKey = 0n;
  await step("§4.5.3 withdraw 0.5 SOL with a packages/pq signature (cluster localnet): rotates the key and pays", async () => {
    const v = (await vaultState(vault))!;
    check(v.epoch === 0n, "epoch 0");
    const k0 = deriveKey(secret, vaultBytes, 0n);
    const k1 = deriveKey(secret, vaultBytes, 1n);
    const amount = LAMPORTS / 2n;
    const expirySlot = (await slotNow()) + 150n;
    const digest = withdrawDigest({ programId: programBytes, clusterId: cid, vault: vaultBytes, epoch: 0n, amount, destination: bytes(trader.address), nextPk: k1.pk, expirySlot });
    const sig = sign(k0, digest);
    const ix = vaultIx.getWithdrawPqInstruction({ vault, destination: trader.address, amount, nextPk: k1.pk, expirySlot, sig: [sig] }, { programAddress: ids.vault });
    const walletBefore = await balance(trader.address);
    const l = await sent("withdraw_pq", [ix], whale, { legacy: true }); // anyone can pay the fee
    const after = (await vaultState(vault))!;
    check(after.epoch === 1n && equalBytes(new Uint8Array(after.pqPubkey), k1.pk), "rotated to the epoch-1 key");
    check(after.free === v.free - amount, "vault paid the amount");
    check((await balance(trader.address)) === walletBefore + amount, "wallet received the amount");
    note(`paid ${sol(amount)} SOL to the owner wallet; epoch 0 -> 1; legacy tx ${l.size} B; withdraw_pq ${l.ix[0]?.cu} CU`);
    epochKey = 1n;
    // replay: same signature after rotation (different fee payer, so not a duplicate transaction)
    // the replayed next key is now the current key, so it is refused before the signature check (any other
    // next key changes the digest and fails as InvalidSignature)
    const t = await sendExpectFail("withdraw_pq replay", [ix], trader, /SameKey|InvalidSignature|Error Number: 600[01]/, { legacy: true });
    note(`replay refused: ${t.match(/Error Code: \w+/)?.[0] ?? "refused"}`);
  });

  await step("§4.5.4 new device: the 24 words derive the key the vault holds now", async () => {
    const v = (await vaultState(vault))!;
    const imported = wordsToSecret(words.join(" "));
    check(equalBytes(deriveKey(imported, vaultBytes, v.epoch).pk, new Uint8Array(v.pqPubkey)), "imported key matches pq_pubkey of the current epoch");
    check(!equalBytes(deriveKey(newSecret(), vaultBytes, v.epoch).pk, new Uint8Array(v.pqPubkey)), "other words do not");
    note(`epoch ${v.epoch}: imported key matches`);
  });

  await step("§4.5.5 lost key: recovery_start (opens refused), recovery_cancel with the vault key", async () => {
    const l = await sent("recovery_start", [vaultIx.getRecoveryStartInstruction({ ownerWallet: trader, vault }, { programAddress: ids.vault })], trader);
    const v = (await vaultState(vault))!;
    check(v.recovery.active && v.recovery.unlockAt - v.recovery.startedAt === 14n * 24n * 3600n, "recovery running, unlock in 14 days");
    note(`recovery started at slot ${l.slot}, unlock_at ${new Date(Number(v.recovery.unlockAt) * 1000).toISOString()}`);
    // no new positions while a recovery runs
    const o = await oracle(mA);
    const id = nextReq();
    const t = await sendExpectFail(
      "transfer_to_perps during recovery",
      [
        vaultIx.getTransferToPerpsInstruction(
          {
            ownerWallet: trader,
            vault,
            perpsConfig: state.config,
            market: mA.market,
            position: await findPosition(ids, vault, mA.market, "long"),
            request: await findRequest(ids, vault, id),
            perpsProgram: ids.perps,
            action: vaultIx.PerpsAction.Open,
            requestId: id,
            side: vaultIx.PerpsSide.Long,
            collateral: LAMPORTS / 10n,
            leverage: 2n,
            priceX18: acceptablePrice("long", true, o.read!.twap.priceX18, 20_000_000n),
            tpX18: 0n,
            slX18: 0n,
          },
          { programAddress: ids.vault },
        ),
      ],
      trader,
      /RecoveryActive|Error Number: 6003/,
    );
    note(`open during recovery refused: ${t.match(/Error Code: \w+/)?.[0]}`);
    // cancel with the epoch-1 key, rotate to epoch 2
    const k1 = deriveKey(secret, vaultBytes, 1n);
    const k2 = deriveKey(secret, vaultBytes, 2n);
    const expirySlot = (await slotNow()) + 150n;
    const sig = sign(k1, recoveryCancelDigest({ programId: programBytes, clusterId: cid, vault: vaultBytes, epoch: 1n, nextPk: k2.pk, expirySlot }));
    const c = await sent(
      "recovery_cancel",
      [vaultIx.getRecoveryCancelInstruction({ vault, nextPk: k2.pk, expirySlot, sig: [sig] }, { programAddress: ids.vault })],
      whale,
      { legacy: true },
    );
    const after = (await vaultState(vault))!;
    check(!after.recovery.active && after.epoch === 2n && equalBytes(new Uint8Array(after.pqPubkey), k2.pk), "recovery cleared, key rotated to epoch 2");
    note(`recovery cancelled by the vault key, epoch 1 -> 2, ${c.ix[0]?.cu} CU (recovery_finish needs 14 days of clock: covered by the LiteSVM tests)`);
    epochKey = 2n;
  });

  // ------------------------------------------------------------ TP and liquidation after a pool move
  await step(`price move on ${mB.label}: long take profit via auto_close, 5x short liquidated`, async () => {
    check(cycleOk, "trade cycle passed first");
    const o = (await oracle(mB)).read!;
    const tp = (o.twap.priceX18 * 104n) / 100n;
    const long = await openAndFill(mB, "long", (LAMPORTS * 3n) / 10n, 3n, tp, 0n);
    const short = await openAndFill(mB, "short", (LAMPORTS * 3n) / 10n, 5n);
    note(`long TP at +4% (${tp}); short at 5x (maintenance margin ${(50 / Number(short.pos.lMax)).toFixed(0)}%)`);

    // donate SOL to the pool's WSOL vault and sync it: Q_eff and the spot price rise (no PumpSwap program needed)
    const pool = (await accountData(mB.pumpPool))!;
    const vqr = new DataView(pool.data.buffer, pool.data.byteOffset).getBigInt64(245, true); // low 64 bits suffice here
    const quote = (await accountData(mB.quoteVault))!;
    const quoteAmount = new DataView(quote.data.buffer, quote.data.byteOffset).getBigUint64(64, true);
    const qEff = quoteAmount + vqr;
    const donation = (qEff * 20n) / 100n;
    const balBefore = (await vaultState(vault))!.free;
    const pump = await sent(`pump ${mB.label} +20%`, [transferIx(whale, mB.quoteVault, donation), syncNativeIx(mB.quoteVault)], whale);
    note(`donated ${sol(donation)} SOL to the WSOL vault (Q_eff ${sol(qEff)} SOL) at slot ${pump.slot}: spot +20%`);

    const tpClose = await closeOf(long.position, ["AutoClose", "Liquidate"]);
    noteTx(tpClose);
    check(tpClose.label === "keeper AutoClose", `long closed by auto_close (got ${tpClose.label})`);
    check(tpClose.logs.some((x) => x.includes("Instruction: AutoClose")), "auto_close");
    note(`take profit: auto_close at slot ${tpClose.slot} (${tpClose.slot - pump.slot} slots after the move), ${tpClose.ix.find((i) => i.name === "AutoClose")?.cu} CU`);

    const liq = await closeOf(short.position, ["Liquidate", "AutoClose"]);
    noteTx(liq);
    check(liq.label === "keeper Liquidate", `short liquidated (got ${liq.label})`);
    note(`liquidation at slot ${liq.slot} (${liq.slot - pump.slot} slots after the move), ${liq.ix.find((i) => i.name === "Liquidate")?.cu} CU`);
    const balAfter = (await vaultState(vault))!.free;
    note(`vault ${sol(balBefore)} -> ${sol(balAfter)} SOL (TP profit and the short's position rent; the short's margin went to the pool)`);
    check(balAfter > balBefore, "vault received the take-profit payout");
  });

  await step("expiry and status: open on a ReduceOnly market -> keeper cancel_expired; flag cleared -> keeper update_market_status", async () => {
    const mC = listedByKeeper[0];
    check(mC, "a market listed by the keeper");
    const authority = await signerOf("authority");
    const id = nextReq();
    const request = await findRequest(ids, vault, id);
    const before = (await vaultState(vault))!.free;
    const fulfillFailedBefore = Number(((await keeperHealth())?.actions as Record<string, { failed: number }> | undefined)?.fulfill?.failed ?? 0);
    const statusIx = perpsIx.getUpdateMarketStatusInstruction(
      { config: state.config, market: mC.market, priceBuffer: mC.priceBuffer, pumpPool: mC.pumpPool, baseVault: mC.baseVault, quoteVault: mC.quoteVault },
      { programAddress: ids.perps },
    );
    const flag = (on: boolean) => perpsIx.getSetMarketFlagsInstruction({ admin: authority, config: state.config, market: mC.market, adminReduceOnly: on }, { programAddress: ids.perps });
    const lastSample = perpsIx.getPriceBufferDecoder().decode((await accountData(mC.priceBuffer))!.data);
    const ref = bufferSamples(lastSample).at(-1)!.priceX18;
    // one transaction: the request is created while the market is Active, then the admin flag takes effect
    const tx = await sent(
      `open ${mC.label} + admin ReduceOnly`,
      [
        vaultIx.getTransferToPerpsInstruction(
          {
            ownerWallet: trader,
            vault,
            perpsConfig: state.config,
            market: mC.market,
            position: await findPosition(ids, vault, mC.market, "long"),
            request,
            perpsProgram: ids.perps,
            action: vaultIx.PerpsAction.Open,
            requestId: id,
            side: vaultIx.PerpsSide.Long,
            collateral: LAMPORTS / 10n,
            leverage: 2n,
            priceX18: acceptablePrice("long", true, ref, 20_000_000n),
            tpX18: 0n,
            slX18: 0n,
          },
          { programAddress: ids.vault },
        ),
        flag(true),
        statusIx,
      ],
      trader,
    );
    const r = perpsIx.getRequestDecoder().decode((await accountData(request))!.data);
    const m = perpsIx.getMarketDecoder().decode((await accountData(mC.market))!.data);
    check(m.status === perpsIx.MarketStatus.ReduceOnly, "market ReduceOnly");
    note(`request ${id} at slot ${r.createdSlot}; ${mC.label} ReduceOnly in the same tx (${tx.ix.map((i) => `${i.name} ${i.cu}`).join(", ")})`);
    await waitFor("keeper cancel_expired", async () => ((await accountData(request)) ? undefined : true), (Number(p.requestTtlSlots) + 60) * 600, 500);
    const sigs = await signaturesFor(request);
    let cancel: Landed | undefined;
    for (const x of sigs) {
      if (x.err) continue;
      const l = await landed("keeper CancelExpired", x.signature);
      if (l.ix.some((i) => i.name === "CancelExpired")) cancel = l;
    }
    check(cancel, "cancel_expired by the keeper");
    const fulfillFailed = Number(((await keeperHealth())?.actions as Record<string, { failed: number }> | undefined)?.fulfill?.failed ?? 0);
    check(fulfillFailed === fulfillFailedBefore, "the keeper did not try to fill an open on a ReduceOnly market");
    noteTx(cancel);
    const after = (await vaultState(vault))!.free;
    note(`cancelled at slot ${cancel.slot} (${cancel.slot - r.createdSlot} slots, TTL ${p.requestTtlSlots}), ${cancel.ix[0]?.cu} CU; vault ${sol(before)} -> ${sol(after)} SOL (collateral back + request rents)`);
    check(after >= before, "the escrow went back to the vault");

    await sent(`clear ${mC.label} flag`, [flag(false)], authority);
    const upd = await waitFor(
      "keeper update_market_status",
      async () => {
        const mk = perpsIx.getMarketDecoder().decode((await accountData(mC.market))!.data);
        if (mk.status !== perpsIx.MarketStatus.Active) return undefined;
        for (const x of await signaturesFor(mC.market)) {
          if (x.err) continue;
          const l = await landed("keeper UpdateMarketStatus", x.signature);
          if (l.ix.length === 1 && l.ix[0]!.name === "UpdateMarketStatus") return l;
        }
        return undefined;
      },
      60_000,
      500,
    );
    noteTx(upd);
    note(`keeper moved ${mC.label} back to Active at slot ${upd.slot}, ${upd.ix[0]?.cu} CU`);
  });

  await step("close_vault with the epoch-2 key: balance to the wallet, a rent-only tombstone stays", async () => {
    const opened = await rpc
      .getProgramAccounts(ids.perps, { encoding: "base64", filters: [{ memcmp: { offset: 8n, bytes: vault as string as never, encoding: "base58" } }, { dataSize: BigInt(perpsIx.getPositionSize()) }] })
      .send();
    check(opened.length === 0, "no open positions left on this vault");
    const v = (await vaultState(vault))!;
    check(v.epoch === epochKey, `epoch ${epochKey}`);
    const k = deriveKey(secret, vaultBytes, epochKey);
    const kNext = deriveKey(secret, vaultBytes, epochKey + 1n);
    const expirySlot = (await slotNow()) + 150n;
    const sig = sign(k, closeDigest({ programId: programBytes, clusterId: cid, vault: vaultBytes, epoch: epochKey, destination: bytes(trader.address), nextPk: kNext.pk, expirySlot }));
    const before = await balance(trader.address);
    const l = await sent("close_vault", [vaultIx.getCloseVaultInstruction({ vault, destination: trader.address, nextPk: kNext.pk, expirySlot, sig: [sig] }, { programAddress: ids.vault })], whale, { legacy: true });
    const rent = await rpc.getMinimumBalanceForRentExemption(BigInt(vaultIx.getVaultSize())).send();
    check(rent === VAULT_RENT, `vault rent ${rent}`);
    const after = (await vaultState(vault))!;
    check(after.closed, "vault marked closed (tombstone)");
    check(after.lamports === rent, "only the rent stays in the tombstone");
    check(after.epoch === epochKey + 1n, "the key rotated");
    check((await balance(trader.address)) === before + v.lamports - rent, "everything above rent went to the wallet");
    note(`swept ${sol(v.lamports - rent)} SOL to the owner wallet, tombstone keeps ${sol(rent)} SOL rent, ${l.ix[0]?.cu} CU`);
  });

  // ------------------------------------------------------------ keeper-side numbers
  await step("keeper report: cranks seen on chain, health counters", async () => {
    for (const m of [mA, mB]) {
      for (const s of (await signaturesFor(m.priceBuffer)).slice(0, 25)) {
        if (s.err) continue;
        const l = await landed("crank", s.signature);
        if (l.ix.length === 1 && l.ix[0]!.name === "CrankPrice") noteTx({ ...l, label: `keeper crank ${m.label}` });
      }
    }
    const h = await keeperHealth();
    check(h, "keeper health answers");
    note(`keeper actions: ${JSON.stringify(h.actions)}`);
    note(`consecutive errors ${h.consecutiveErrors}`);
  });
}

function summary() {
  const stats = (v: number[]) => ({ n: v.length, min: Math.min(...v), max: Math.max(...v), median: [...v].sort((a, b) => a - b)[Math.floor(v.length / 2)]! });
  const cu = Object.fromEntries([...cuSeen.entries()].sort().map(([k, v]) => [k, stats(v)]));
  const report = {
    at: new Date().toISOString(),
    rpc: RPC_URL,
    programs: { perps: state.perps, vault: state.vault },
    passed: steps.filter((s) => s.ok).length,
    failed: steps.filter((s) => !s.ok).length,
    steps,
    fillLatencySlots: fills,
    cuPerInstruction: cu,
    setupCu: state.setupCu,
    transactions: txs,
  };
  writeFileSync(REPORT_FILE, JSON.stringify(report, null, 2));
  console.log("\n================ e2e summary");
  for (const s of steps) console.log(`${s.ok ? "PASS" : "FAIL"}  ${s.name}`);
  console.log(`\n${report.passed} passed, ${report.failed} failed`);
  if (fills.length) {
    console.log("\nfill latency (slots from request created_slot to the keeper's fill):");
    for (const f of fills) console.log(`  ${f.what.padEnd(22)} ${String(f.slots).padStart(3)} slots${f.withCrank ? " (crank_price in the same tx)" : ""}`);
  }
  console.log("\nCU per instruction (validator logs):");
  for (const [k, v] of Object.entries(cu)) console.log(`  ${k.padEnd(22)} n=${String(v.n).padStart(3)}  min ${v.min}  median ${v.median}  max ${v.max}`);
  console.log(`\nreport: ${path.relative(ROOT, REPORT_FILE)}, keeper log: ${path.relative(ROOT, KEEPER_LOG)}`);
  return report.failed === 0 && report.passed > 0;
}

let ok = false;
try {
  await main();
} catch (e) {
  steps.push({ name: "e2e runner", ok: false, ms: 0, notes: [], error: e instanceof Error ? e.message : String(e) });
} finally {
  await stopKeeper();
  ok = summary();
}
process.exit(ok ? 0 : 1);
