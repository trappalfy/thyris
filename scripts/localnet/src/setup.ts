/**
 * Localnet setup, against the validator started by up.ts (127.0.0.1 only):
 * airdrops to throwaway keys, init_config (signed by the upgrade authority), LP deposit, list_market for the
 * cloned PumpSwap pools, a few crank_price calls. Writes .localnet/state.json for e2e.ts.
 */
import { writeFileSync } from "node:fs";
import { address, type Address } from "@solana/kit";
import { DEFAULT_PARAMS, solToLamports } from "@thyris/core";
import { findConfig, findLpMint, findMarket, findPool, findPrices, perpsIx, programIds } from "@thyris/sdk";
import { accountData, airdrop, errText, LAMPORTS, send, sleep, slotNow, waitForSlot, type Landed } from "./chain";
import { fixturePools, POOL_LABELS, programIdsFromAnchorToml, STATE_FILE } from "./env";
import { ensureKeys, pubkeyOf, signerOf } from "./keys";
import { createAtaIdempotentIx, findAta, findProgramData, TOKEN_PROGRAM } from "./spl";

/** Launch parameters: defaults (.env.example) with the 0.5 SOL collateral cap planned for the first weeks. */
export const LOCALNET_PARAMS = { ...DEFAULT_PARAMS, maxCollateralLamports: solToLamports("0.5") };
export const LP_DEPOSIT = 200n * LAMPORTS;

export interface LocalnetMarket {
  label: string;
  mint: Address;
  tokenProgram: Address;
  pumpPool: Address;
  baseVault: Address;
  quoteVault: Address;
  market: Address;
  priceBuffer: Address;
  listedSlot: string;
}

export interface LocalnetState {
  perps: Address;
  vault: Address;
  config: Address;
  pool: Address;
  lpMint: Address;
  markets: LocalnetMarket[];
  /** cloned pools not listed by setup: the e2e keeper lists them from an indexer candidate */
  forKeeper: { label: string; mint: Address; pumpPool: Address; baseVault: Address; quoteVault: Address }[];
  setupCu: { label: string; cu: number; ix: { name: string; cu: number }[] }[];
}

async function main() {
  ensureKeys();
  const anchorIds = programIdsFromAnchorToml();
  const ids = programIds(anchorIds.vault, anchorIds.perps);
  const authority = await signerOf("authority");
  const lp = await signerOf("lp");
  const cu: LocalnetState["setupCu"] = [];
  const record = (l: Landed) => {
    cu.push({ label: l.label, cu: l.cu, ix: l.ix.map((i) => ({ name: i.name, cu: i.cu })) });
    console.log(`  ${l.label.padEnd(28)} slot ${l.slot}  ${l.cu} CU  ${l.ix.map((i) => `${i.name}=${i.cu}`).join(" ")}`);
    return l;
  };

  console.log("airdrops (localnet faucet)");
  const funds: [Parameters<typeof pubkeyOf>[0], bigint][] = [
    ["authority", 50n],
    ["lp", 500n],
    ["trader", 50n],
    ["keeper", 20n],
    ["whale", 1000n],
  ];
  for (const [role, amount] of funds) await airdrop(pubkeyOf(role), amount * LAMPORTS);

  const config = await findConfig(ids);
  const pool = await findPool(ids);
  const lpMint = await findLpMint(ids);

  console.log("init_config");
  if (await accountData(config)) console.log("  config exists, skipped");
  else
    record(
      await send(
        "init_config",
        [
          perpsIx.getInitConfigInstruction(
            {
              authority,
              config,
              pool,
              lpMint,
              programData: await findProgramData(ids.perps),
              admin: authority.address,
              treasury: pubkeyOf("treasury"),
              // the keeper lists the last pool in e2e; the admin (authority) lists the others here
              lister: pubkeyOf("keeper"),
              params: LOCALNET_PARAMS,
            },
            { programAddress: ids.perps },
          ),
        ],
        authority,
      ),
    );

  console.log(`lp_deposit ${LP_DEPOSIT / LAMPORTS} SOL`);
  const lpToken = await findAta(lp.address, lpMint);
  const poolBalance = perpsIx.getPoolDecoder().decode((await accountData(pool))!.data).balance;
  if (poolBalance > 0n) console.log(`  pool already holds ${poolBalance / LAMPORTS} SOL, skipped`);
  else record(
    await send(
      "lp_deposit",
      [
        createAtaIdempotentIx(lp, lpToken, lp.address, lpMint),
        perpsIx.getLpDepositInstruction({ lp, config, pool, lpMint, lpToken, tokenProgram: TOKEN_PROGRAM, amount: LP_DEPOSIT }, { programAddress: ids.perps }),
      ],
      lp,
    ),
  );

  // The first pools are listed here; the last one is left for the keeper to list from an indexer candidate (e2e).
  const all = fixturePools();
  const listHere = all.slice(0, Math.max(1, all.length - 1));
  const forKeeper = all.slice(listHere.length).map((p, k) => ({
    label: POOL_LABELS[listHere.length + k]!,
    mint: address(p.base_mint),
    pumpPool: address(p.pool),
    baseVault: address(p.base_vault),
    quoteVault: address(p.quote_vault),
  }));
  console.log(`list_market (${listHere.length} pools; ${forKeeper.map((m) => m.label).join(", ")} left for the keeper)`);
  const markets: LocalnetMarket[] = [];
  for (const [i, p] of listHere.entries()) {
    const mint = address(p.base_mint);
    const market = await findMarket(ids, mint);
    const priceBuffer = await findPrices(ids, market);
    const mintAcc = await accountData(mint);
    if (!(await accountData(market)))
      record(
        await send(
          `list_market ${POOL_LABELS[i]}`,
          [
            perpsIx.getListMarketInstruction(
              { payer: authority, config, tokenMint: mint, market, priceBuffer, pumpPool: address(p.pool), baseVault: address(p.base_vault), quoteVault: address(p.quote_vault) },
              { programAddress: ids.perps },
            ),
          ],
          authority,
        ),
      );
    const m = perpsIx.getMarketDecoder().decode((await accountData(market))!.data);
    markets.push({
      label: POOL_LABELS[i]!,
      mint,
      tokenProgram: address(mintAcc!.owner),
      pumpPool: address(p.pool),
      baseVault: address(p.base_vault),
      quoteVault: address(p.quote_vault),
      market,
      priceBuffer,
      listedSlot: m.listedSlot.toString(),
    });
    console.log(`  ${POOL_LABELS[i]} market ${market} L_max ${m.lMax}x`);
  }

  console.log("crank_price x3 per market");
  await waitForSlot((await slotNow()) + 2n); // one sample per slot: never in the listing slot
  for (let round = 0; round < 3; round++) {
    const ixs = markets.map((m) =>
      perpsIx.getCrankPriceInstruction(
        { config, market: m.market, priceBuffer: m.priceBuffer, pumpPool: m.pumpPool, baseVault: m.baseVault, quoteVault: m.quoteVault },
        { programAddress: ids.perps },
      ),
    );
    record(await send(`crank_price x${ixs.length}`, ixs, authority));
    await waitForSlot((await slotNow()) + 2n);
    await sleep(100);
  }

  const state: LocalnetState = { perps: ids.perps, vault: ids.vault, config, pool, lpMint, markets, forKeeper, setupCu: cu };
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
  console.log(`state written to .localnet/state.json (slot ${await slotNow()})`);
}

main().catch((e) => {
  console.error(errText(e));
  process.exit(1);
});
