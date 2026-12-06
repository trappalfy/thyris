/**
 * Thyris launch and admin commands (brief §15 phases 5–6, §10 switches).
 *
 *   pnpm --filter @thyris/ops ops <command> [options]
 *
 * Every command reads mainnet and simulates by default; nothing is sent. Only the owner adds `--send` and a keypair
 * file, and confirms by typing "send to mainnet". Actions the Squads multisig signs (after the handover) print an
 * unsigned transaction for the multisig instead. See docs/launch.md for the order of steps.
 */
import { statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { AccountRole, address, getAddressEncoder, getBase58Decoder, getBase64Encoder, getProgramDerivedAddress, type AccountMeta, type Address, type Instruction } from "@solana/kit";
import { lamportsToSol, solToLamports, type ProtocolParams } from "@thyris/core";
import { findConfig, findLpMint, findMarket, findPool, perpsIx, programIds } from "@thyris/sdk";
import { LAUNCH_PARAMS, PARAM_KEYS, applySets, assertValidParams, describe, diffParams } from "./params";
import { execute, exportForMultisig, rpcFor, signerFrom, type Ctx, type Plan } from "./tx";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const BPF_UPGRADEABLE = address("BPFLoaderUpgradeab1e11111111111111111111111");
const TOKEN_PROGRAM = address("TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA");
const ATA_PROGRAM = address("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const SYSTEM_PROGRAM = address("11111111111111111111111111111111");

const HELP = `Thyris ops. Dry run by default: reads and simulations only. --send is for the owner, with their own keys.

  status                                   programs, upgrade authorities, config, pool, markets (read only)
  plan                                     the launch steps in order, with rent from the built .so files
  init-config  --admin <multisig> --treasury <addr> --lister <keeper key> (--authority <pubkey> | --authority-keypair <file>) [--set k=v ...]
  lp-seed      --amount <SOL> (--lp <pubkey> | --lp-keypair <file>)
  lp-withdraw  --shares <LP tokens | all> (--lp <pubkey> | --lp-keypair <file>)
  pause        --opens on|off --all on|off    [--admin-keypair <file>]
  market-flag  --mint <mint> --reduce-only on|off [--admin-keypair <file>]
  update-params --set k=v [--set k=v ...]  [--admin-keypair <file>]
  set-roles    --new-admin <addr> --treasury <addr> [--admin-keypair <file>]   treasury now; the new admin must accept-admin
  accept-admin (--pending-admin <pubkey> | --pending-admin-keypair <file>)   the proposed admin takes over
  set-lister   --lister <keeper key> [--admin-keypair <file>]   the key allowed to list markets (besides the admin)
  collect-fees (--payer <pubkey> | --payer-keypair <file>)
  upgrade-authority --to <multisig vault>  prints the solana CLI commands (the multisig cannot co-sign them)

Admin commands without --admin-keypair print an unsigned transaction for the Squads multisig.

Common: --rpc <url> (default SOLANA_RPC_URL or public mainnet) --cluster mainnet-beta|localnet
        --perps <id> --vault <id> (default env PERPS_/VAULT_PROGRAM_ID, else the ids in declare_id!)
        --priority <micro-lamports per CU> (default 50000) --send (owner only)
Parameter values: raw integers; E9 keys also take decimals (maxDevE9=0.03); Lamports keys take SOL (0.5sol).`;

const onOff = (v: string | undefined, name: string): boolean => {
  if (v === "on" || v === "true") return true;
  if (v === "off" || v === "false") return false;
  throw new Error(`--${name} on|off`);
};

async function programData(program: Address): Promise<Address> {
  const [a] = await getProgramDerivedAddress({ programAddress: BPF_UPGRADEABLE, seeds: [getAddressEncoder().encode(program)] });
  return a;
}

async function ata(owner: Address, mint: Address): Promise<Address> {
  const enc = getAddressEncoder();
  const [a] = await getProgramDerivedAddress({ programAddress: ATA_PROGRAM, seeds: [enc.encode(owner), enc.encode(TOKEN_PROGRAM), enc.encode(mint)] });
  return a;
}

function decimalToUnits(v: string, decimals: number): bigint {
  const m = /^(\d+)(?:\.(\d+))?$/.exec(v.trim());
  if (!m) throw new Error(`"${v}" is not an amount`);
  const frac = (m[2] ?? "").padEnd(decimals, "0");
  if (frac.length > decimals) throw new Error(`"${v}" has more than ${decimals} decimals`);
  return BigInt(m[1]!) * 10n ** BigInt(decimals) + BigInt(frac || "0");
}

function createAtaIdempotent(payer: Plan["feePayer"], account: Address, owner: Address, mint: Address) {
  return {
    programAddress: ATA_PROGRAM,
    accounts: [
      { address: payer.address, role: 3, signer: payer },
      { address: account, role: 1 },
      { address: owner, role: 0 },
      { address: mint, role: 0 },
      { address: SYSTEM_PROGRAM, role: 0 },
      { address: TOKEN_PROGRAM, role: 0 },
    ],
    data: Uint8Array.of(1),
  } as never;
}

/** Upgrade authority from a ProgramData account: [u32 tag=3][u64 slot][u8 some][32 authority]. */
async function upgradeAuthority(ctx: Ctx, program: Address): Promise<string> {
  const { value } = await ctx.rpc.getAccountInfo(await programData(program), { encoding: "base64", dataSlice: { offset: 0, length: 45 } }).send();
  if (!value) return "no ProgramData (not deployed as upgradeable)";
  const b = new Uint8Array(getBase64Encoder().encode(value.data[0]));
  if (b[12] !== 1) return "none (immutable)";
  const { getAddressDecoder } = await import("@solana/kit");
  return getAddressDecoder().decode(b.slice(13, 45));
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === "help" || cmd === "--help") return console.log(HELP);
  const { values: o } = parseArgs({
    args: rest,
    strict: true,
    options: {
      rpc: { type: "string" },
      cluster: { type: "string" },
      perps: { type: "string" },
      vault: { type: "string" },
      priority: { type: "string" },
      send: { type: "boolean", default: false },
      admin: { type: "string" },
      treasury: { type: "string" },
      lister: { type: "string" },
      "pending-admin": { type: "string" },
      "pending-admin-keypair": { type: "string" },
      authority: { type: "string" },
      "authority-keypair": { type: "string" },
      amount: { type: "string" },
      lp: { type: "string" },
      "lp-keypair": { type: "string" },
      shares: { type: "string" },
      opens: { type: "string" },
      all: { type: "string" },
      mint: { type: "string" },
      "reduce-only": { type: "string" },
      set: { type: "string", multiple: true },
      "new-admin": { type: "string" },
      "admin-keypair": { type: "string" },
      payer: { type: "string" },
      "payer-keypair": { type: "string" },
      to: { type: "string" },
    },
  });

  const cluster = (o.cluster ?? process.env.SOLANA_CLUSTER ?? "mainnet-beta") as Ctx["cluster"];
  if (cluster !== "mainnet-beta" && cluster !== "localnet") throw new Error("--cluster mainnet-beta|localnet");
  const rpcUrl = o.rpc ?? (cluster === "localnet" ? "http://127.0.0.1:8899" : (process.env.SOLANA_RPC_URL ?? "https://api.mainnet-beta.solana.com"));
  const ctx: Ctx = { cluster, rpcUrl, rpc: rpcFor(rpcUrl), send: o.send ?? false, priorityMicroLamports: BigInt(o.priority ?? "50000") };
  const ids = programIds(
    o.vault ?? process.env.VAULT_PROGRAM_ID ?? process.env.NEXT_PUBLIC_VAULT_PROGRAM_ID ?? null,
    o.perps ?? process.env.PERPS_PROGRAM_ID ?? process.env.NEXT_PUBLIC_PERPS_PROGRAM_ID ?? null,
  );
  const P = { programAddress: ids.perps };
  const config = await findConfig(ids);
  const pool = await findPool(ids);
  const lpMint = await findLpMint(ids);

  /** Admin actions: sign with the admin key while it is still a plain key, otherwise export for the multisig. */
  const admin = async (build: (signer: Plan["feePayer"]) => Plan) => {
    const cfg = await perpsIx.fetchMaybeConfig(ctx.rpc, config, { commitment: "confirmed" });
    if (!cfg.exists) throw new Error("Config is not initialised yet (init-config first).");
    if (o["admin-keypair"]) {
      const s = await signerFrom({ keypair: o["admin-keypair"] }, "admin");
      if (s.address !== cfg.data.admin) throw new Error(`that key is ${s.address}, but the admin is ${cfg.data.admin}`);
      return execute(ctx, build(s));
    }
    const s = await signerFrom({ pubkey: cfg.data.admin }, "admin");
    return exportForMultisig(ctx, build(s));
  };

  /**
   * lp_deposit and lp_withdraw value the pool with every market that has open interest: (market, price buffer)
   * pairs as remaining accounts, sorted by market key, exactly `pool.active_oi_markets` of them (H1).
   */
  const withOiMarkets = async (ix: Instruction): Promise<Instruction> => {
    const res = await ctx.rpc
      .getProgramAccounts(ids.perps, {
        encoding: "base64",
        commitment: "confirmed",
        filters: [{ memcmp: { offset: 0n, bytes: getBase58Decoder().decode(perpsIx.MARKET_DISCRIMINATOR) as never, encoding: "base58" } }],
      })
      .send();
    const enc = getAddressEncoder();
    const key = (a: Address) => enc.encode(a);
    const cmp = (a: Address, b: Address) => {
      const x = key(a), y = key(b);
      for (let i = 0; i < 32; i++) if (x[i] !== y[i]) return x[i]! - y[i]!;
      return 0;
    };
    const active = res
      .map((r) => ({ address: r.pubkey as Address, m: perpsIx.getMarketDecoder().decode(getBase64Encoder().encode(r.account.data[0])) }))
      .filter(({ m }) => m.oiLong > 0n || m.oiShort > 0n || m.openPositions > 0)
      .sort((a, b) => cmp(a.address, b.address));
    const pl = await perpsIx.fetchMaybePool(ctx.rpc, pool, { commitment: "confirmed" });
    if (pl.exists && pl.data.activeOiMarkets !== active.length)
      console.log(`  note: the pool counts ${pl.data.activeOiMarkets} markets with open interest, ${active.length} found; positions may be moving, run it again if the simulation fails`);
    if (active.length) console.log(`  markets with open interest passed to the program: ${active.length}`);
    const metas: AccountMeta[] = active.flatMap(({ address: a, m }) => [
      { address: a, role: AccountRole.READONLY },
      { address: m.priceBuffer, role: AccountRole.READONLY },
    ]);
    return { ...ix, accounts: [...(ix.accounts ?? []), ...metas] };
  };

  switch (cmd) {
    case "status": {
      console.log(`cluster ${cluster}, rpc ${rpcUrl.replace(/(api[-_]?key=)[^&]+/i, "$1***")}`);
      for (const [name, id] of [["thyris-perps", ids.perps], ["thyris-vault", ids.vault]] as const) {
        const { value } = await ctx.rpc.getAccountInfo(id, { encoding: "base64", dataSlice: { offset: 0, length: 0 } }).send();
        console.log(`${name} ${id}: ${value ? `deployed, upgrade authority ${await upgradeAuthority(ctx, id)}` : "not deployed"}`);
      }
      const cfg = await perpsIx.fetchMaybeConfig(ctx.rpc, config, { commitment: "confirmed" });
      if (!cfg.exists) return console.log("config: not initialised");
      const c = cfg.data;
      console.log(`config ${config}: admin ${c.admin}, treasury ${c.treasury}, lister ${c.lister}, pause_opens ${c.pauseOpens}, pause_all ${c.pauseAll}`);
      if (c.pendingAdmin !== SYSTEM_PROGRAM) console.log(`  admin change pending: ${c.pendingAdmin} (takes over on accept-admin)`);
      const diff = diffParams(LAUNCH_PARAMS, c.params as ProtocolParams);
      console.log(diff.length ? "params differ from the launch set:" : "params: the launch set");
      for (const d of diff) console.log(`  ${d.key}: ${describe(d.key, d.to)} (launch ${describe(d.key, d.from)})`);
      const pl = await perpsIx.fetchMaybePool(ctx.rpc, pool, { commitment: "confirmed" });
      if (pl.exists)
        console.log(
          `pool ${pool}: ${lamportsToSol(pl.data.balance)} SOL LP capital, ${lamportsToSol(pl.data.lockedNotional)} SOL locked, ${lamportsToSol(pl.data.treasuryAccrued)} SOL fees for the treasury, bad debt ${lamportsToSol(pl.data.badDebtTotal)} SOL`,
        );
      const markets = await ctx.rpc
        .getProgramAccounts(ids.perps, {
          encoding: "base64",
          dataSlice: { offset: 0, length: 0 },
          filters: [{ memcmp: { offset: 0n, bytes: Buffer.from(perpsIx.MARKET_DISCRIMINATOR).toString("base64") as never, encoding: "base64" } }],
        })
        .send();
      console.log(`markets: ${markets.length}`);
      return;
    }

    case "plan": {
      const sizes = (["thyris_perps", "thyris_vault"] as const).map((n) => {
        const f = path.join(ROOT, "target/deploy", `${n}.so`);
        return { n, size: statSync(f).size };
      });
      // upgradeable program: ProgramData = 45-byte header + program bytes. Exact size is cheapest; `solana program extend`
      // adds room before an upgrade that needs it. --max-len 2x reserves the room up front instead.
      let exact = 0n;
      let doubled = 0n;
      console.log("Launch steps (brief §15, phases 5–6). Each step that sends needs the owner's explicit yes.\n");
      console.log("1. Deploy both programs from the owner's machine (deployer key = upgrade authority for now):");
      for (const { n, size } of sizes) {
        const r1 = await ctx.rpc.getMinimumBalanceForRentExemption(BigInt(45 + size)).send();
        const r2 = await ctx.rpc.getMinimumBalanceForRentExemption(BigInt(45 + size * 2)).send();
        exact += r1;
        doubled += r2;
        console.log(`   solana program deploy target/deploy/${n}.so --program-id <${n}-keypair.json> \\`);
        console.log(`     --with-compute-unit-price 50000 --max-sign-attempts 50 --use-rpc -u <rpc>`);
        console.log(`   rent: ${lamportsToSol(r1)} SOL at exact size (${size} B); ${lamportsToSol(r2)} SOL with --max-len ${size * 2}`);
      }
      const writes = Math.ceil((sizes[0]!.size + sizes[1]!.size) / 1000);
      console.log(`   total rent: ${lamportsToSol(exact)} SOL at exact size, ${lamportsToSol(doubled)} SOL with 2x room [OWNER: choose]`);
      console.log(`   later upgrades that need room: solana program extend <program id> <extra bytes> (rent for the extra bytes only)`);
      console.log(`   write fees: ~${writes} transactions, ~${((writes * (5000 + 50_000 * 3_000 / 1_000_000)) / 1e9).toFixed(4)} SOL at 50,000 micro-lamports/CU`);
      console.log("   The CLI first funds a write buffer of the program's size and returns that rent at deploy: keep a margin");
      console.log("   above these figures on the deployer key. Program rent comes back only if a program is closed.");
      console.log("2. init-config, signed by the upgrade authority, with admin = the Squads vault, lister = the keeper key and the launch params (0.5 SOL cap).");
      console.log("3. upgrade-authority --to <Squads vault>: hand both programs to the multisig.");
      console.log("4. lp-seed --amount <SOL>: the owner seeds the pool.");
      console.log("5. Keeper: KEEPER_MODE=paper first, then live (owner). It lists markets and cranks prices.");
      console.log("6. First trades: one long and one short at 0.5 SOL max, a close, a vault withdrawal (owner, §14).");
      console.log("7. NEXT_PUBLIC_*_PROGRAM_ID and NEXT_PUBLIC_APP_LIVE=true on the site (owner).");
      return;
    }

    case "init-config": {
      if (!o.admin || !o.treasury || !o.lister)
        throw new Error("--admin <multisig vault>, --treasury <address> and --lister <keeper key> are required");
      const authority = await signerFrom({ keypair: o["authority-keypair"], pubkey: o.authority }, "authority");
      const params = applySets(LAUNCH_PARAMS, o.set ?? []);
      console.log("params (launch set with overrides):");
      for (const k of PARAM_KEYS) console.log(`  ${k.padEnd(24)} ${describe(k, params[k])}`);
      assertValidParams(params);
      return execute(ctx, {
        action: `init_config: admin ${o.admin}, treasury ${o.treasury}, lister ${o.lister}`,
        instructions: [
          perpsIx.getInitConfigInstruction(
            {
              authority,
              config,
              pool,
              lpMint,
              programData: await programData(ids.perps),
              admin: address(o.admin),
              treasury: address(o.treasury),
              lister: address(o.lister),
              params,
            },
            P,
          ),
        ],
        feePayer: authority,
        signers: [authority],
        moves: "rent for config, pool and LP mint only",
      });
    }

    case "lp-seed": {
      if (!o.amount) throw new Error("--amount <SOL> is required");
      const amount = solToLamports(o.amount);
      const lp = await signerFrom({ keypair: o["lp-keypair"], pubkey: o.lp }, "lp");
      const lpToken = await ata(lp.address, lpMint);
      return execute(ctx, {
        action: `lp_deposit ${o.amount} SOL from ${lp.address}`,
        instructions: [
          // the ATA instruction only when the LP account is missing: with it, 11 markets fit one transaction instead of 12
          ...((await ctx.rpc.getAccountInfo(lpToken, { encoding: "base64", dataSlice: { offset: 0, length: 0 } }).send()).value ? [] : [createAtaIdempotent(lp, lpToken, lp.address, lpMint)]),
          await withOiMarkets(perpsIx.getLpDepositInstruction({ lp, config, pool, lpMint, lpToken, amount }, P)),
        ],
        feePayer: lp,
        signers: [lp],
        moves: `${o.amount} SOL into the pool (LP tokens back)`,
      });
    }

    case "lp-withdraw": {
      if (!o.shares) throw new Error("--shares <LP tokens | all> is required");
      const lp = await signerFrom({ keypair: o["lp-keypair"], pubkey: o.lp }, "lp");
      const lpToken = await ata(lp.address, lpMint);
      const { value: bal } = await ctx.rpc.getTokenAccountBalance(lpToken, { commitment: "confirmed" }).send();
      const held = BigInt(bal.amount);
      const shares = o.shares === "all" ? held : decimalToUnits(o.shares, bal.decimals);
      if (shares <= 0n || shares > held) throw new Error(`${lp.address} holds ${bal.uiAmountString} LP tokens; asked for ${o.shares}`);
      return execute(ctx, {
        action: `lp_withdraw ${o.shares === "all" ? "all" : o.shares} LP tokens from ${lp.address}`,
        instructions: [await withOiMarkets(perpsIx.getLpWithdrawInstruction({ lp, config, pool, lpMint, lpToken, shares }, P))],
        feePayer: lp,
        signers: [lp],
        moves: "LP tokens burnt, their share of the pool back to the LP wallet",
      });
    }

    case "pause": {
      const opens = onOff(o.opens, "opens");
      const all = onOff(o.all, "all");
      return admin((s) => ({
        action: `set_pause: pause_opens ${opens}, pause_all ${all}`,
        instructions: [perpsIx.getSetPauseInstruction({ admin: s, config, pool, pauseOpens: opens, pauseAll: all }, P)],
        feePayer: s,
        signers: [s],
      }));
    }

    case "market-flag": {
      if (!o.mint) throw new Error("--mint is required");
      const ro = onOff(o["reduce-only"], "reduce-only");
      const market = await findMarket(ids, address(o.mint));
      return admin((s) => ({
        action: `set_market_flags ${o.mint}: admin_reduce_only ${ro}`,
        instructions: [perpsIx.getSetMarketFlagsInstruction({ admin: s, config, market, adminReduceOnly: ro }, P)],
        feePayer: s,
        signers: [s],
      }));
    }

    case "update-params": {
      if (!o.set?.length) throw new Error("--set key=value (one or more)");
      const cfg = await perpsIx.fetchMaybeConfig(ctx.rpc, config, { commitment: "confirmed" });
      if (!cfg.exists) throw new Error("Config is not initialised yet.");
      const current = cfg.data.params as ProtocolParams;
      const next = applySets(current, o.set);
      for (const d of diffParams(current, next)) console.log(`  ${d.key}: ${describe(d.key, d.from)} -> ${describe(d.key, d.to)}`);
      assertValidParams(next);
      return admin((s) => ({
        action: "update_params",
        instructions: [perpsIx.getUpdateParamsInstruction({ admin: s, config, pool, params: next }, P)],
        feePayer: s,
        signers: [s],
      }));
    }

    case "set-roles": {
      if (!o["new-admin"] || !o.treasury) throw new Error("--new-admin and --treasury are required");
      return admin((s) => ({
        action: `set_roles: propose admin ${o["new-admin"]} (takes over on accept-admin), treasury -> ${o.treasury}`,
        instructions: [perpsIx.getSetRolesInstruction({ admin: s, config, pool, adminArg: address(o["new-admin"]!), treasury: address(o.treasury!) }, P)],
        feePayer: s,
        signers: [s],
      }));
    }

    case "accept-admin": {
      const cfg = await perpsIx.fetchMaybeConfig(ctx.rpc, config, { commitment: "confirmed" });
      if (!cfg.exists) throw new Error("Config is not initialised yet.");
      if (cfg.data.pendingAdmin === SYSTEM_PROGRAM) throw new Error("No admin change is pending (set-roles first).");
      const pending = await signerFrom({ keypair: o["pending-admin-keypair"], pubkey: o["pending-admin"] ?? cfg.data.pendingAdmin }, "pending admin");
      if (pending.address !== cfg.data.pendingAdmin) throw new Error(`that key is ${pending.address}, but the proposed admin is ${cfg.data.pendingAdmin}`);
      const plan: Plan = {
        action: `accept_admin: ${pending.address} becomes the admin (was ${cfg.data.admin})`,
        instructions: [perpsIx.getAcceptAdminInstruction({ pendingAdmin: pending, config }, P)],
        feePayer: pending,
        signers: [pending],
      };
      // the proposed admin is normally the Squads vault: export unless its own key file is given
      return o["pending-admin-keypair"] ? execute(ctx, plan) : exportForMultisig(ctx, plan);
    }

    case "set-lister": {
      if (!o.lister) throw new Error("--lister <keeper key> is required");
      return admin((s) => ({
        action: `set_lister: ${o.lister} may list markets`,
        instructions: [perpsIx.getSetListerInstruction({ admin: s, config, pool, lister: address(o.lister!) }, P)],
        feePayer: s,
        signers: [s],
      }));
    }

    case "collect-fees": {
      const payer = await signerFrom({ keypair: o["payer-keypair"], pubkey: o.payer }, "payer");
      const cfg = await perpsIx.fetchMaybeConfig(ctx.rpc, config, { commitment: "confirmed" });
      if (!cfg.exists) throw new Error("Config is not initialised yet.");
      return execute(ctx, {
        action: `collect_fees to the treasury ${cfg.data.treasury}`,
        instructions: [perpsIx.getCollectFeesInstruction({ config, pool, treasury: cfg.data.treasury }, P)],
        feePayer: payer,
        signers: [payer],
      });
    }

    case "upgrade-authority": {
      if (!o.to) throw new Error("--to <Squads vault address> is required");
      console.log("Run from the machine with the current upgrade authority key (owner). The multisig cannot sign here,");
      console.log("so the new-authority signer check is skipped; double-check the address first.\n");
      for (const id of [ids.perps, ids.vault]) {
        console.log(`solana program set-upgrade-authority ${id} --new-upgrade-authority ${address(o.to)} --skip-new-upgrade-authority-signer-check -u <rpc>`);
      }
      console.log("\nThen `status` shows the new authority for both programs.");
      return;
    }

    default:
      console.log(HELP);
      process.exitCode = 1;
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});

