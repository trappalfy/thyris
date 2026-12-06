# Thyris build progress

Source of truth for scope: `thyris-brief/THYRIS-BRIEF.md`.
Owner decisions on top of the brief (2026-12-06):
- **Mainnet only, no devnet stage.** Config defaults to `mainnet-beta`. Local tests (cargo, LiteSVM, vitest) still run on this machine.
  Any mainnet transaction, deploy or spend still needs the owner's explicit "yes" for that action (brief §0).
- **Phases run back to back** with a short report after each; owner reviews at the end.

## Status

| Phase | Scope | State |
|---|---|---|
| 0 | Verification (PumpSwap, Winternitz, stack, Pyth) + backtest + `docs/phase0-report.md` | done. Report: `docs/phase0-report.md`; backtest `docs/phase0/backtest.md`. Defaults kept in code; launch overrides (OI_DEPTH_FRAC, MAX_PROFIT_MULT) are an [OWNER] choice in `docs/launch.md` |
| 1 | Site: hero "The window", sections, Docs, `NEXT_PUBLIC_APP_LIVE=false` | done |
| 2 | App read-only + Test funds: indexer, markets, candles, ticket, paper trading | done, verified on mainnet data |
| 3 | Programs on localnet (mainnet clones): thyris-vault, thyris-perps, keeper | programs done (80 cargo tests after the review fixes); `packages/sdk` generated; app Real SOL mode wired (vault, open/close/limit/TP-SL/cancel; quotes use on-chain `Config.params`) and run end to end in a browser on localnet (vault create, deposit, long filled by keeper, TP/SL, limit placed and cancelled, close, Winternitz withdraw; and §4.5.4/§4.5.5: recovery start blocks the ticket before signing, recovery cancel with the vault key, import on a new device with wrong words refused, withdraw from the new device); keeper `ProgramChain` done (52 tests); localnet e2e `pnpm localnet:e2e` 13/13 with the real keeper |
| 4 | ~~Devnet beta~~ skipped by owner. Internal security review `docs/security-review.md` | done. Program findings H1, H2, M1, L1–L5, D9, I1 fixed with tests, I4 partly (rent fields in events left); client follow-ups: LP commands pass the open-interest markets, the app skips closed vaults, keeper retry backoff. Open items are [OWNER] decisions (see the review) |
| 5 | Mainnet deploy | owner only. Prepared, nothing sent: `scripts/mainnet` (`@thyris/ops`: status, plan, init-config, lp-seed, lp-withdraw, pause, market-flag, update-params, set-roles, accept-admin, set-lister, collect-fees, upgrade-authority; dry run by default, multisig export), `docs/launch.md` |
| 6 | Pool seed, first trades (0.5 SOL cap) | owner only |
| 7 | Polish: mobile, errors, alerts, perf, OG, `docs/runbook.md` | OG/X card done; alerts done (keeper); Lighthouse mobile 100 on site and app pages; `docs/runbook.md` done; vault diagram redrawn for phones; keeper heartbeat on `/status`; no horizontal scroll at 360 px on any page in Test funds and Real SOL builds (Docs grid fixed) |
| 8 | Launch checklist §14 | owner |

## Done so far
- Monorepo: pnpm workspace + turbo, `tsconfig.base.json`, `.gitignore` (secrets excluded), `.env.example` (§12, mainnet defaults).
- `packages/core`: integer math (fixed.ts, params.ts, price.ts, position.ts, limits.ts, status.ts, quote.ts, trend.ts, format.ts, errors.ts). 36 vitest tests incl. brief §3.9 to the lamport.
- `packages/core/vectors/*.json`: 1021 deterministic cases (`pnpm vectors`).
- `crates/thyris-math`: Rust mirror (no_std, no deps). Replays all vectors: identical results.
- `docs/phase0/stack.md`: versions; Pyth Hermes now needs a key, SOL/USD read from Pyth push account over RPC.

- Site (`apps/web`, phase 1): hero "The window" (OGL WebGL, static SVG fallback, reduced motion, pause off screen),
  all §7.3 sections, FAQ + JSON-LD, Docs (9 pages, search, TOC), terms/privacy stubs [OWNER], /status, manifest, icons.
  Software-rendered WebGL (SwiftShader/llvmpipe) gets the static mark: `?webgl` forces the scene for visual checks.
  Lighthouse mobile on `/`: Performance 100, Accessibility 100, Best practices 96 (only the refused API connection
  while the indexer was off), SEO 100. OG and X cards are generated at build (`opengraph-image.tsx`).
- App (`/app`, phase 2): A1 layout. Header (Trade/Markets/Portfolio/Vault, `/` search with mint paste, balance chip
  with mode, Wallet Standard connect), markets column with tabs, token header, lightweight-charts chart
  (1m/5m/15m/1h, line/candles, USD/SOL, entry/liq/TP/SL lines), Positions/Open orders/Trades, right column with
  Test funds / Real SOL switch, ticket §8.2 (core `quoteOpen` + `ticketButton`, same math as the engine, params from
  `GET /params`), Your position, Account, bottom ticker. Phones: list, market screen, ticket in a bottom sheet,
  bottom tabs. Offline banner, status banners, test-funds plate with reset, hotkeys `/`, `L`, `S`, `Esc`.
  Pages: `/app/[mint]`, `/app/markets`, `/app/portfolio`, `/app/pool`, `/app/vault`.
- `packages/pq` (phase 3): target-sum WOTS (bit-identical to the Rust vector incl. 849-B signature), withdraw /
  close / recovery-cancel digests, 24-word backup, AES-GCM keystore under PBKDF2-SHA256 600k, one-digest-per-epoch
  guard, IndexedDB adapter. 19 vitest tests.
- Vault screen: create (key, 24 words, 3-word check, device password, open, add margin), withdraw with the vault key,
  import on a new device, recovery start / cancel / finish. Chain calls go through `packages/sdk`.
  A signed request that never landed (wallet closed, timeout) is kept with its signature and can be sent again;
  after expiry, sending it only rotates the key, so the one-message-per-key guard can never lock a vault.
- Programs (`programs/`, phase 3): thyris-vault and thyris-perps on Anchor 1.2.2, 55 LiteSVM/unit tests; author notes
  and deviations from the brief in `docs/programs.md`. `packages/sdk`: Codama clients from the IDLs + PDA helpers.
- App Real SOL mode: one trading interface for both modes (`src/lib/trade.ts`): Test funds go to the indexer engine,
  Real SOL builds wallet transactions (open/limit through thyris-vault `transfer_to_perps`, close/decrease, TP/SL,
  limit cancel). Positions and requests are read from chain by vault (`src/lib/perps.ts`) into the same shapes, so the
  ticket and tables are shared. Fill/refund notices, liquidation prices from the position's stored L_max, the first
  Real SOL order is confirmed once (§13 R12). Hidden until the program ids are set in env.

- Indexer (`apps/indexer`, phase 2): PumpSwap markets from GeckoTerminal discovery + on-chain pool reads, live prices
  from `getMultipleAccounts` every second, swap volume from `logsSubscribe`, candles 1m/5m/15m/1h (backfill + live),
  trending tabs (§6.2 score), Test funds engine on core math (TWAP fills after MIN_DELAY, TTL, limits, TP/SL,
  liquidation, borrow), REST + WS as typed in `packages/core/src/api.ts`, `/health`, `/params`, Redis leader lock.
  58 tests. Checked on mainnet: prices within ~0.6% (median) of GeckoTerminal/DexScreener, ticket quote equals the
  engine fill to the lamport (order value, margin, fees), open/close/TP/SL/limit/cancel/reset flows.
  GeckoTerminal stats are stored (`gt_stats`), so volume and 24h change survive a restart.
- App on live data: first trending list and the market header are rendered on the server (5 s / 2 s cache, 1.5 s cap),
  the server guesses phone vs desktop for the first render (Sec-CH-UA-Mobile, else UA). Lighthouse mobile:
  `/app`, `/app/<mint>`, `/app/markets`, `/app/portfolio`, `/app/pool`: 100/100/100/100; `/app/vault` SEO 63 only
  because robots.txt keeps the private vault page out of search (intended).
  Decision: inside the app `--text-3` is `#778a85` (brief `#6b7d78` reaches only 4.16:1 on `--panel`); site unchanged.
- Keeper (`apps/keeper`): pure planner over core math (fills after MIN_DELAY, cancel after TTL, triggers on TWAP,
  liquidations with bad-debt estimate, Settling closes, profit cap, status transitions, cranks on pool moves with
  min spacing + heartbeat before the 5-minute staleness, listings by §3.8), priority fee = p75 of recent fees on the
  written accounts (capped), crank batching, leader/standby via Redis with heartbeat, `/health`, alerts §6.3 to a
  Telegram/Discord webhook (crank stale > 30 s, request past TTL, keeper down, bad debt, Settling, utilization > 85%,
  balance < 0.5 SOL). `KEEPER_MODE=paper` on mainnet simulates and never sends; one guarded `sendTransaction`.
  36 tests. The chain adapter (decode accounts, build instructions) is added with the program SDK.

- Keeper on the programs (phase 3): `apps/keeper/src/programChain.ts` reads Clock/Config/Pool/keeper in one
  `getMultipleAccounts`, Market/Request/Position by discriminator, price buffers + PumpSwap pool and vaults per market
  (5 RPC calls per tick for up to 25 markets), maps them to the planner model (limit opens and TP/SL as triggers,
  pool validity and "pool moved" decided like `update_market_status`/`crank_price`), and builds every keeper
  instruction from `@thyris/sdk`. Used when `PERPS_PROGRAM_ID` is set; idle until `init_config` exists. On-chain
  `Config.params` override the env params. Planner fixes: liquidation uses the L_max stored on the position (the
  program's rule), no cranks on pools `crank_price` would refuse, no fill attempts for opens the program would refuse
  (paused / ReduceOnly; they wait for the status or `cancel_expired`). 48 keeper tests.
- Localnet harness (`scripts/localnet`, README there): validator on 127.0.0.1 with both programs (vault built with
  `--features localnet` into `.localnet/`, `target/` untouched) and three PumpSwap pools cloned read-only from mainnet;
  setup (init_config by the upgrade authority, LP 200 SOL, listings, cranks); e2e with the real keeper: §4.5 vault
  scenarios, open/close via the keeper, TP via `auto_close` and a liquidation after a +20% pool move (SOL donated to
  the WSOL vault + `SyncNative`), keeper listing, `cancel_expired`, `update_market_status`, `close_vault`.
  Fill latency 3 slots; CU in `docs/programs.md` §5.

## Phase 0 findings (details in docs/phase0/)
- Winternitz (`docs/phase0/winternitz.md`): scheme of `solana-winternitz` 0.3.0 (target-sum WOTS, Keccak-256).
  Sig 849 B, pubkey 41 B (store all 41), verify ~35.1k CU measured (no split needed), withdraw tx 1183 B legacy (fits).
  Decisions: vendor the ~120-line verify into thyris-vault (upstream 0.4.0 PR changes every byte); crate only in tests.
  Any valid signature rotates the key even if the withdraw cannot execute (expired / underfunded): rotate, move nothing.
  Deterministic salt from key+message. Message binds program id, cluster tag, vault, epoch, amount, destination, next key, expiry.
  Tx budget: priority-fee ix + withdraw ix fits; skip SetComputeUnitLimit or use a 1-byte discriminator.
  TS parity proven: `docs/phase0/winternitz-vector.json`.

## Conventions
- Prices: lamports per raw token unit x 1e18 (`X18`). Fractions: x 1e9 (`E9`). SOL: lamports.
- Rounding always in favour of the pool (fees up, PnL toward -inf, sizes down).
- Fees (open, close, impact, borrow) split 70/30 pool/treasury.
- Utilization `U = locked / pool`, locked = sum of open entry notionals.
- Net exposure = sum over markets of |long - short| entry notional.
- Position collateral is escrowed in the Position account; pool custody holds LP capital + realized PnL.
