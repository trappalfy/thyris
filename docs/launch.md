# Launch on mainnet

The owner runs every step below on their own machine with their own keys. Each step that sends a transaction needs the owner's explicit yes for that step: what it does, from which key, how much SOL. Nothing here has been sent.

All commands are in `scripts/mainnet` (`@thyris/ops`). By default a command reads mainnet and simulates; it sends nothing. To send, the owner adds `--send` and a keypair file, and types `send to mainnet` when asked. Run `pnpm --filter @thyris/ops ops help` for the full list.

```sh
alias ops='pnpm --filter @thyris/ops ops'
export SOLANA_RPC_URL=<a paid mainnet RPC>   # the public endpoint rate-limits deploys
```

## Before the first step [OWNER]

- **Program keys.** Generate the two program keypairs on your machine, or grind vanity ids. Put them in `target/deploy/`, run `anchor keys sync`, update `VAULT_PROGRAM_ID` in `programs/thyris-perps/src/constants.rs`, rebuild with `anchor build`, then run `cargo test`. Keep the keypairs offline afterwards.
- **Squads multisig.** Create it at app.squads.so and note the vault address (not the multisig account). It becomes the program upgrade authority and `Config.admin`.
- **Treasury** address for the 30 % fee share.
- **Deployer key** with the deploy rent plus a margin. `ops plan` prints the current figures: about 3.96 SOL for both programs at exact size, about 7.93 SOL with 2x room for upgrades (mainnet RPC on 2026-12-06, sizes after the review fixes).
- **Keeper key**: a fresh key holding only fee SOL (`KEEPER_MIN_BALANCE_SOL` alerts below 0.5 SOL).

## Steps

| # | Step | Command | Who signs | Check |
|---|---|---|---|---|
| 1 | Deploy thyris-perps and thyris-vault | `ops plan` prints both `solana program deploy` lines | deployer | `ops status`: both deployed, authority = deployer |
| 2 | Initialise the config: admin = Squads vault, lister = keeper key, launch params (0.5 SOL margin cap) | `ops init-config --admin <squads vault> --treasury <addr> --lister <keeper pubkey> --authority-keypair <deployer.json> --send` | deployer (current upgrade authority) | `ops status`: config, admin, lister, "params: the launch set" |
| 3 | Hand both programs to the multisig | `ops upgrade-authority --to <squads vault>` prints the two commands | deployer | `ops status`: authority = Squads vault for both |
| 4 | Seed the pool | `ops lp-seed --amount <SOL> --lp-keypair <owner.json> --send` | owner | `ops status`: pool LP capital |
| 5 | Keeper in paper mode against mainnet | `KEEPER_MODE=paper`, program ids set, `pnpm --filter @thyris/keeper start` | none (simulates only) | keeper `/health`; the site's `/status` shows "Keeper: paper" |
| 6 | Keeper live | `KEEPER_MODE=live`, `KEEPER_KEYPAIR` set | keeper key, fees only | markets listed (`ops status`: markets > 0), prices cranked |
| 7 | App: Real SOL on | `NEXT_PUBLIC_PERPS_PROGRAM_ID`, `NEXT_PUBLIC_VAULT_PROGRAM_ID`, `NEXT_PUBLIC_APP_LIVE=true`, rebuild the site | none | "Real SOL" works in the app |
| 8 | First real operations (§14), each one only after the owner's yes | in the app: create a vault, deposit, one long, one short (≤ 0.5 SOL margin), close both, withdraw with the vault key | owner wallet | fills within seconds, balances reconcile, the vault epoch moves after the withdrawal |

The indexer needs `PERPS_PROGRAM_ID` (or the `NEXT_PUBLIC_` one) to show the keeper row on `/status`.

## Risk parameters at launch [OWNER]

Step 2 writes `LAUNCH_PARAMS`: the brief's defaults with a 0.5 SOL margin cap. The Phase 0 backtest (`docs/phase0-report.md`) found two of those defaults too loose. To apply its recommendations, add `--set` flags to step 2. `ops plan` and `ops status` print every value that differs from the defaults.

```sh
# recommended by the backtest; pick the OI_DEPTH_FRAC option in docs/phase0-report.md §3
ops init-config --admin <squads vault> --treasury <addr> --lister <keeper pubkey> \
  --set oiDepthFracE9=0.003 \
  --set maxProfitMult=5 \
  --authority-keypair <deployer.json> --send
```

- `oiDepthFracE9=0.003` (0.3%) or `0.00075` (0.075%) instead of the default 3%. At 3%, pushing a pool's price for 30 s pays the attacker at every tier.
- `maxProfitMult=5` instead of 9.
- Leave `twapWindowSlots`, `maxDevE9` and the tier thresholds as they are.

`init-config` and `update-params` refuse values outside the program's bounds (`PARAM_BOUNDS` in `@thyris/core`, the same as `Params::validate`) before anything is signed. `maxActiveOiMarkets` (default 10, at most 12) caps how many markets can hold open positions at once, so that `lp_deposit` / `lp_withdraw`, which list every such market, stay inside one transaction.

Values can be changed later with `ops update-params --set …` through the multisig. The web app reads `Config.params` from the program in Real SOL mode, so quotes follow each change within a minute.

## Admin changes after step 3

The multisig signs these. Each command prints an unsigned transaction (base58 and base64, fee payer = the Squads vault, no compute-budget instructions) and every instruction. To propose it in Squads:

1. Open **Developers → TX Builder** (older layouts: the **TX Builder** tab) and click **Create transaction**.
2. Choose **Import base58 encoded tx** (or **Add instruction → Import base58 encoded tx** in the draft), paste the base58 line, click **Next**, check the decoded instructions against the ones the command printed, and click **Add instruction**.
3. Click **Run Simulation**. It must succeed.
4. Click **Initiate Transaction**. The other members approve it under **Transactions**, then one of them executes it.

These labels come from the Squads docs and Hyperlane's Squads guide (checked 2026-12-07), not from the live app, so they may have moved. Squads imports base58 only; the base64 line is for explorers and `solana` CLI tools.

```sh
ops pause --opens on --all off            # stop new positions; closes and withdrawals keep working
ops pause --opens on --all on             # only closes, liquidations, settling, refunds and vault withdrawals
ops market-flag --mint <mint> --reduce-only on
ops update-params --set maxCollateralLamports=1sol   # raising limits after launch (owner decision)
ops set-roles --new-admin <addr> --treasury <addr>   # treasury at once; the admin only proposes
ops accept-admin                                     # the proposed admin (multisig) takes over
ops set-lister --lister <new keeper pubkey>          # after a keeper key rotation
```

Only the lister (the keeper key) or the admin can list markets. A new keeper key needs `set-lister` before it can list.

## Pool capital after launch

LP deposits and withdrawals are signed by the LP's own key, not the multisig:

```sh
ops lp-seed --amount <SOL> --lp-keypair <lp.json> --send       # add capital
ops lp-withdraw --shares <LP tokens|all> --lp-keypair <lp.json> --send
```

Both find every market that has open positions and pass it to the program, which values the pool at current prices (`docs/programs.md`, "Active market cap"). With many such markets the transaction needs up to about 620k CU; the command sets the limit from the simulation. A withdrawal cannot take capital that backs open positions (locked notional).

Before step 3, the same commands sign directly with `--admin-keypair <file> --send` if the admin is still a plain key.
