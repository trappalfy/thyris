# Thyris on-chain programs

Two Anchor 1.2.2 programs (`anchor-cli 1.2.2`, `solana-cli 4.1.2`, `cargo-build-sbf 4.1.0`, platform-tools v1.54):

| Program | Path | Program id (Anchor.toml, localnet + mainnet) | `.so` size |
|---|---|---|---:|
| `thyris-vault` | `programs/thyris-vault` | `ABG2Hc9LBKNARVyaBNE9kUjoz1HSXnHfjJvouxxy1njq` | 206,256 B |
| `thyris-perps` | `programs/thyris-perps` | `4XCP9brv5fcVPAZsnng6JrbhUCYVnMFDHuTSh7LyTgkF` | 573,824 B |

The ids come from the keypairs `anchor build` generated in `target/deploy/` (gitignored, mode 600). **[OWNER]** final mainnet keys: replace the keypairs, run `anchor keys sync`, update `VAULT_PROGRAM_ID` in `programs/thyris-perps/src/constants.rs` and both sections of `Anchor.toml` (the `consistency` test fails until they agree). Nothing has been deployed.

Deploy rent at these sizes, from `getMinimumBalanceForRentExemption` on mainnet (2026-12-06; ProgramData = 45 B header + program, no `--max-len` headroom): perps 2.92 SOL, vault 1.05 SOL, 3.96 SOL in all; 7.93 SOL with 2x room. The old (size + 128) × 6,960 lamports formula overstates it by about a third today. The CLI first funds a write buffer of the program's size and returns that rent at deploy, so keep a margin above these figures on the deployer key. `pnpm --filter @thyris/ops ops plan` prints the current figures. `opt-level = "s"` gives 467,560 / 197,160 B but costs about 30 % more CU everywhere, so the release profile stays at the default level.

Build and test:

```
anchor build          # .so in target/deploy, IDL in target/idl/*.json
cargo test            # from the repo root; loads target/deploy/*.so into LiteSVM
```

All tests run in-process (LiteSVM 0.18.3). No script sends anything to a cluster. `Anchor.toml` uses `cluster = "localnet"` and `[scripts] test = "cargo test"`.

All formulas come from `crates/thyris-math` (mirror of `packages/core`). Additions made for the programs (`pumpswap_reserves`, `read_oracle`, `compute_increase`, `compute_decrease`, `acceptable_price`, `status_allows`) mirror existing TS functions and are checked against `packages/core` with `crates/thyris-math/tests/extra-vectors.json` (generator: `crates/thyris-math/scripts/gen-extra-vectors.ts`). The internal security review fixes (`docs/security-review.md` §1.1) changed TS semantics in step with Rust: fill prices (`fill_price` / `fillPriceX18`, `trigger_fill` / `triggerFill`), the increase cap rule (`increased_cap_base` / `increasedCapBase`), TWAP depth in the status rule, and parameter bounds (`Params::MIN`/`MAX` / `PARAM_BOUNDS`), all covered by the shared vectors.

---

## 1. Accounts

### thyris-vault

| Account | Seeds | Size | Fields |
|---|---|---:|---|
| `Vault` | `["vault", owner_wallet, [index]]` | 109 | `owner_wallet` (8), `index` u8 (40), `bump` (41), `pq_pubkey [u8;41]` (42), `epoch` u64 (83), `recovery {active (91), started_at i64, unlock_at i64}`, `closed` bool (108) |

Balance = lamports − rent-exempt minimum (1,649,520 lamports). The field order is an interface: thyris-perps reads `owner_wallet`, `index`, `bump`, `recovery.active` and `closed` at the offsets in brackets (`programs/thyris-perps/src/vault_view.rs`, checked by `consistency.rs`).

### thyris-perps

| Account | Seeds | Size | Purpose |
|---|---|---:|---|
| `Config` | `["config"]` | 355 | `admin`, `treasury`, `lister` (may list markets besides the admin), `pending_admin` (proposed by `set_roles`, default key = none), `params` (27 u64, same as `thyris_math::Params`), `pause_opens`, `pause_all` |
| `Pool` | `["pool"]` | 142 | SOL custody itself: lamports = rent + `balance` + `treasury_accrued`. Also `lp_mint`, `locked_notional`, `abs_net_exposure`, `active_oi_markets`, `borrow_index_x18`, `last_accrual_ts`, totals of fees and bad debt |
| tLP mint | `["lp_mint"]` | 82 | SPL Token mint, 9 decimals, authority = `Pool` PDA |
| `Market` | `["market", token_mint]` | 289 | token mint + token program, PumpSwap pool and both vaults (copied at listing, never taken from args later), `price_buffer`, `l_max`, `status`, `admin_reduce_only`, OI and size per side, `open_positions` |
| `PriceBuffer` (zero-copy) | `["prices", market]` | 8,768 | ring of 256 spot samples (`slot`, `depth = Q_real`, price X18), plus 16 TWAP history points one per 280 slots for the Settling checks |
| `Request` (escrow) | `["request", vault, u64le(request_id)]` | 236 | `vault`, `owner_wallet`, `market`, `position`, `kind` (Open, Increase, Close, Decrease, LimitOpen), side, `collateral`, `rent_reserve`, leverage, price/level, TP, SL, `fraction_e9`, `created_slot`, `position_opened_slot` (Close/Decrease: the position's `opened_slot` when requested). Lamports = rent + rent_reserve + collateral |
| `Position` | `["position", vault, market, [side]]` | 243 | `vault`, `owner_wallet`, `market`, side, `size`, `entry_price_x18`, `collateral` (c), `initial_collateral` (c0, the profit-cap base), `entry_notional`, `borrow_index_x18`, `l_max` at open, TP, SL, `opened_slot`, `tp_sl_slot` (slot TP/SL were last set; they fire only after it). Lamports = rent + collateral |

One position per (vault, market, side). An open on an existing position adds to it.

---

## 2. Instructions

`*` = signer, `(w)` = writable. Every instruction that moves lamports emits an event (`emit!`, program logs).

### thyris-vault

| Instruction | Accounts | Effect | Event |
|---|---|---|---|
| `open_vault(index, pq_pubkey[41])` | owner_wallet*(w), vault(w), system | creates the vault, epoch 0; all-zero key refused | `VaultOpened` |
| `deposit(amount)` | from*(w), vault(w), system | plain transfer, anyone; refused on a closed vault | `Deposited` |
| `transfer_to_perps(action, args)` | owner_wallet*(w), vault(w), perps_config, market, position, request(w), perps_program, system | refused during recovery and on a closed vault; CPI `request_open` / `request_increase` / `place_trigger` with the vault PDA as `invoke_signed` signer; **after** the CPI verifies the escrow and moves exactly `args.collateral` vault → request | `TransferredToPerps` |
| `withdraw_pq(amount, next_pk[41], expiry_slot, sig[849])` — discriminator `[1]` | vault(w), destination(w) | verify Winternitz signature over the withdraw digest, rotate, then pay if possible | `PqWithdrawal{outcome}` |
| `close_vault(next_pk, expiry_slot, sig)` | vault(w), destination(w) | same rule; on success the balance above rent goes to `destination` and the vault becomes a tombstone (`closed = true`, rotated key kept). `open_vault` on it fails (the account exists); `deposit` and `transfer_to_perps` refuse it (`VaultClosed`); `withdraw_pq`, recovery and perps payouts keep working, so anything that arrives later is withdrawable with the vault key | `VaultClosed{outcome, amount}` |
| `recovery_start` | owner_wallet*(w), vault(w) | `unlock_at = now + 14 days` (vault constant) | `RecoveryStarted` |
| `recovery_cancel(next_pk, expiry_slot, sig)` | vault(w) | Winternitz signature over the cancel digest; rotates; clears a running recovery if not expired | `RecoveryCancelled{outcome}` |
| `recovery_finish` | owner_wallet*(w), vault(w) | after `unlock_at`: free balance → owner wallet; recovery resets, vault stays | `RecoveryFinished` |

Digests (byte-identical to `packages/pq/src/digest.ts`), `epoch` read from the account:

```
withdraw:        keccak("thyris/wots/v1/withdraw"        ‖ program ‖ cluster ‖ vault ‖ u64le epoch ‖ u64le amount ‖ destination ‖ next_pk ‖ u64le expiry)
close:           keccak("thyris/wots/v1/close"           ‖ program ‖ cluster ‖ vault ‖ u64le epoch ‖ destination ‖ next_pk ‖ u64le expiry)
recovery_cancel: keccak("thyris/wots/v1/recovery_cancel" ‖ program ‖ cluster ‖ vault ‖ u64le epoch ‖ next_pk ‖ u64le expiry)
```

`cluster` is a build constant: `keccak("thyris/cluster/mainnet-beta")` by default, `keccak("thyris/cluster/localnet")` with `--features localnet`. The tests run against the default (mainnet) build and check that a localnet-bound signature is refused.

**Signature rules.** `next_pk == pq_pubkey` → `SameKey`; all-zero `next_pk` → `InvalidPqKey`; bad signature → `InvalidSignature` (nothing changes). A valid signature always rotates (`pq_pubkey := next_pk`, `epoch += 1`) and the instruction returns `Ok`. Funds move only with outcome `0`. Other outcomes keep the rotation and move nothing: `1` expired, `2` destination is the vault / executable / not writable, `3` amount above the free balance, `4` destination would not be rent-exempt, `5` (cancel) no recovery running. `amount = 0` is a pure key rotation. The signature is parsed into one heap buffer (no 849-byte Borsh array on the stack). It must end the instruction data, so a trailing or missing byte fails with `InstructionDidNotDeserialize`.

### thyris-perps

| Instruction | Signer / accounts | Effect | Events |
|---|---|---|---|
| `init_config(admin, treasury, lister, params)` | authority*(w) = program upgrade authority (checked through ProgramData), config, pool, lp_mint, program_data, token, system | one time; `params.validate()` (bounds below) | `ConfigInitialized` |
| `update_params(params)` | admin*, config, pool | accrues borrow at the old rates, then sets validated params | `ParamsUpdated` |
| `set_pause(opens, all)` | admin* | `pause_opens`: no new positions. `pause_all`: also no LP, no fee collection, no listing; closes, TP/SL, liquidations, settling and refunds still run | `PauseSet` |
| `set_roles(admin, treasury)` | admin*, config(w), pool | treasury at once; `admin` only becomes `pending_admin` (passing the current admin cancels a proposal) | `RolesUpdated` |
| `accept_admin` | pending_admin*, config(w) | the proposed admin takes over (`NotPendingAdmin` otherwise) | `RolesUpdated` |
| `set_lister(lister)` | admin*, config(w), pool | key allowed to call `list_market` besides the admin (the keeper) | `ListerSet` |
| `set_market_flags(reduce_only)` | admin*, config, market(w) | manual ReduceOnly flag, applied by the next status update | `MarketFlagsSet` |
| `collect_fees` | anyone; config, pool(w), treasury(w) = `config.treasury` | sends `treasury_accrued` (30 % of fees) | `FeesCollected` |
| `list_market` | payer*(w) = `config.lister` or `config.admin` (`NotLister`), config, token_mint, market(w), price_buffer(w), pump_pool, base_vault, quote_vault, system | pool owned by PumpSwap, known layout (≤ 301 B, nothing past 287), WSOL quote, not mayhem, canonical PDA (`["pool", [0,0], pool_authority(mint), mint, WSOL]`), vaults match the pool, mint without mint/freeze authority and only metadata/group Token-2022 extensions, `Q_real ≥ LIST_MIN_QUOTE`; writes the first sample | `MarketListed` |
| `crank_price` | anyone; config, market, price_buffer(w), pool + vaults (`has_one` from Market) | one sample per slot; a second crank in the same slot succeeds and writes nothing; a TWAP history point every 280 slots | — |
| `update_market_status` | anyone; same accounts | re-derives the §3.7 status on chain (`next_market_status`). A PumpSwap-owned pool that cannot be parsed or has an unclear layout = ReduceOnly; a pool that is gone, changed owner, or no longer matches the market's vaults/mints = Settling. The liquidity-collapse rule uses TWAP depth (a one-sample dip is ReduceOnly at most). Never Delisted while positions are open | `MarketStatusChanged{reason}` |
| `request_open(params)` / `request_increase(params)` / `place_trigger(params)` | **CPI only**: vault* (thyris-vault PDA), owner_wallet*(w), config, market, position (PDA), request(w) init, system | checks vault PDA + owner, no recovery, no pause, market Active, collateral bounds, leverage ≤ `L_max`; owner wallet pays the request rent and prepays the position rent into the escrow | `RequestCreated` |
| `request_close(id, acceptable)` / `request_decrease(id, fraction_e9, acceptable)` | owner_wallet*(w), vault, market, position, request(w), system | owner wallet signs directly (no vault CPI); allowed during recovery and pauses | `RequestCreated` |
| `cancel_trigger` | owner_wallet*, vault(w), request(w) | cancels a limit open; every lamport back to the vault | `RequestRefunded{3}` |
| `set_tp_sl(tp, sl)` | owner_wallet*, vault, position(w) | 0 clears; records `tp_sl_slot` | `TpSlSet` |
| `cancel_expired` | anyone; config, market, vault(w), request(w) | market request past TTL, or a limit open on a Settling/Delisted market → refund | `RequestRefunded{1}` |
| `fulfill` | keeper*; config, pool(w), market(w), price_buffer, request(w), position(w), vault(w) = `request.vault`, system, pump_pool, base_vault, quote_vault (`has_one` from Market) | MIN_DELAY ≤ age ≤ TTL (no TTL for limit opens); escrow must hold rent + collateral + rent reserve. Prices: see "Fill prices" below. Open needs a readable pool, a fresh buffer (newest sample within `stale_slots`) and a live spot within MAX_DEV of the TWAP (OI depth = min(live depth, TWAP depth)), and passes `check_open_limits`. Refunds: slippage (0), market status (2), vault in recovery (4), position gone or replaced since a Close/Decrease was made (5), a new market past `max_active_oi_markets` (6), closed vault (7), increase of a position at its profit cap (8). New position: allocate/assign the PDA, fund rent from the escrow | `PositionOpened`, `PositionClosed{0,1}`, `RequestRefunded{0,2,4,5,6,7,8}` |
| `liquidate` | keeper*(w); config, pool(w), market(w), price_buffer, position(w), vault(w) = `position.vault` | `E < mmr·notional` at the TWAP; reward 0.5 % of exit notional to the caller (collateral first, pool covers the rest); remaining collateral → pool; shortfall = bad debt; position rent → vault | `PositionLiquidated` |
| `auto_close` | keeper*(w); the `liquidate` accounts + pump_pool, base_vault, quote_vault (`has_one` from Market) | Settling/Delisted: close at the TWAP (last sample if the window is not covered); profit cap (`PnL ≥ 9·c0` at the TWAP, filled at the close price below); stop loss; take profit. TP/SL never in the slot they were set (`TriggerJustSet`). Liquidatable → `UseLiquidate` | `PositionClosed{5,4,3,2}` |
| `lp_deposit(amount)` / `lp_withdraw(shares)` | lp*(w), config, pool(w), lp_mint(w), lp_token(w), token, system; remaining = `(market, price_buffer)` for **every** market with OI, sorted by key, count = `2 × active_oi_markets` (≤ `max_active_oi_markets`) | borrow accrues first; deposit equity = balance − Σ trader uPnL; withdraw equity = balance − Σ max(uPnL,0) per market; shares/amount rounded down; withdraw ≤ balance − locked notional; first deposit ≥ 0.01 SOL | `LpDeposited`, `LpWithdrawn` |

**Fill prices (review H2).** `fulfill` and `auto_close` read the live spot from the market's PumpSwap pool (same validation as the crank). Market opens and voluntary closes fill at the worse of live spot and TWAP for the trader: `max` when the trader buys (long open, short close), `min` when they sell. Without a readable pool a close fills at the TWAP (brief R10); an open is refused. Limit opens and take profits fire when that worse price reaches the level and fill at the level. Stop losses fire on the TWAP and fill at the worse price. Liquidation and the profit-cap check stay on the TWAP. Same functions in `packages/core` (`fillPriceX18`, `triggerFill`) drive the ticket quote, the keeper planner and the Test funds engine.

**Increase and the profit cap (review L2).** Rule chosen: no cap room for the old piece. At the fill price, an increase of a position whose capped PnL is already at the cap is refunded (reason 8). Otherwise the merged `initial_collateral` = min(c0_old + c0_add, (cap_old + room·size_add/size_old) / MULT), where cap_old = MULT·c0_old and room = cap_old − PnL_old (≥ 0). From flat or at a loss this is the plain sum; with profit on the books the old piece's realised headroom does not grow. `increased_cap_base` in `thyris-math`, `increasedCapBase` in `packages/core`; the property test checks the merged capped PnL never exceeds old capped + new uncapped at any later price.

**Active market cap (review H1).** `max_active_oi_markets` (default 10, at most 12): a fill that would give OI to a market while that many already have OI is refunded (reason 6). 12 is the most for which `lp_withdraw` and `lp_deposit` without the ATA instruction fit a legacy transaction (1,232 B, arithmetic at `MAX_ACTIVE_OI_MARKETS_LIMIT`); with the ATA instruction 11 fit; 10 leaves 94 B for a wallet-added instruction. At 12 markets an LP transaction needs ~620k CU (set the compute limit). **[OWNER]** the value: it is how many markets can hold open interest at once.

**Parameter bounds (review L1).** `Params::validate` = every field within `Params::MIN..=Params::MAX` plus: `stale_slots < twap_window_slots ≤ 255`, `min_delay_slots < request_ttl_slots`, `reduce_only_quote ≤ list_min_quote ≤ tier_5x ≤ tier_10x`, `stale_slots ≤ reduce_only_stale_slots`, `min_collateral ≤ max_collateral`. The table is `PARAM_BOUNDS` in `packages/core` (checked against Rust by `vectors/bounds.json`); `ops` refuses an invalid set before signing.

**Money in perps.** `Pool.balance` is explicit accounting; donations to the pool account are never counted. Fees split 70/30 (`settle_pool`); the treasury share sits in `treasury_accrued` until `collect_fees`. Rounding: fees and impact round up, payouts and shares round down. All arithmetic is integer (u128 / i128), no floats.

---

## 3. Vault ↔ perps escrow flow

```
owner wallet ──signs──> thyris-vault.transfer_to_perps(action, args)
   1. vault: seeds + has_one(owner_wallet); recovery inactive; args.collateral ≤ free balance
   2. CPI thyris-perps.request_open / request_increase / place_trigger
         signer seeds ["vault", owner_wallet, [index], [bump]]
         perps: vault is a thyris-vault PDA with this owner (owner program, discriminator, create_program_address)
                creates Request ["request", vault, id] (owner wallet pays rent + prepaid position rent)
   3. vault, after the CPI: Request owned by perps, deserializes, vault/owner/collateral/id/kind match,
      key == PDA(["request", vault, id, bump], perps)  → move exactly `collateral` vault → Request
keeper ──> thyris-perps.fulfill   (escrow re-checked: lamports ≥ rent + collateral + rent reserve)
   escrow → pool (fees), escrow → Position (margin), escrow rest → vault; Request closed to the vault
owner wallet ──signs──> request_close / request_decrease ──> keeper fulfill
   Position → vault (payout), pool → vault (profit), Position/Request rents → vault
```

Perps never CPIs into the vault. Every lamport perps releases (payouts, refunds, account rents) goes to `request.vault` / `position.vault`, enforced by `address` / `has_one` constraints (`WrongDestination`). The only other recipients are the pool, the liquidator's reward and `config.treasury`. Funding the same request id twice fails (the escrow already exists).

---

## 4. Errors

**thyris-vault** (6000+): 6000 InvalidSignature, 6001 SameKey, 6002 InvalidPqKey, 6003 RecoveryActive, 6004 RecoveryNotActive, 6005 RecoveryLocked, 6006 InsufficientBalance, 6007 ZeroAmount, 6008 InvalidEscrow, 6009 VaultClosed.

**thyris-perps** (6000+): 6000 Math, 6001 InvalidParams, 6002 NotUpgradeAuthority, 6003 NotAdmin, 6004 OpensPaused, 6005 AllPaused, 6006 InvalidPool, 6007 NotCanonicalPool, 6008 QuoteNotWsol, 6009 MayhemPool, 6010 PoolLayoutUnclear, 6011 InvalidPoolVault, 6012 InvalidMint, 6013 ListingLiquidityTooLow, 6014 MarketMismatch, 6015 MarketStatus, 6016 SampleExists, 6017 NoOracle, 6018 OracleNotReady, 6019 InvalidVault, 6020 VaultInRecovery, 6021 NotOwner, 6022 CollateralOutOfBounds, 6023 LeverageTooHigh, 6024 LimitExceeded (side OI, pool OI or net exposure), 6025 PositionMismatch, 6026 WrongRequestKind, 6027 TooEarly, 6028 RequestExpired, 6029 NotExpired, 6030 EscrowUnderfunded, 6031 NotTriggered, 6032 NotLiquidatable, 6033 UseLiquidate, 6034 NothingToClose, 6035 InvalidFraction, 6036 InvalidPrice, 6037 SizeTooSmall, 6038 PoolInsolvent, 6039 BadMarketList, 6040 LpAmount, 6041 LpWithdrawLocked, 6042 NothingToCollect, 6043 WrongDestination, 6044 NotLister, 6045 NotPendingAdmin, 6046 VaultClosed, 6047 TriggerJustSet. 6016 SampleExists is no longer raised (a same-slot crank is a no-op).

Anchor's own codes also appear (2001 ConstraintHasOne, 2006 ConstraintSeeds, 3008 InvalidProgramId, 102 InstructionDidNotDeserialize).

---

## 5. Compute units and transaction size (release build)

LiteSVM from `cargo test`; solana-test-validator from the localnet e2e (`scripts/localnet`, Agave 4.1.2, cloned mainnet pools, transactions sent by the real keeper where marked *keeper*).

| Instruction | CU LiteSVM | CU solana-test-validator | Δ validator vs before the review fixes |
|---|---:|---:|---:|
| `init_config` | – | 24,436 | +855 |
| `lp_deposit` (first deposit, borrow accrued first) | – | 14,525 | +123 – +569 |
| `lp_deposit` / `lp_withdraw` with 12 active markets | 616,722 / 615,375 | – | new (H1 bound) |
| `list_market` (setup / *keeper*) | – | 23,651 – 26,649 (*keeper* 25,146) | +100 |
| `crank_price` (*keeper*) | 7,226 | 7,224 – 7,226 | +87 |
| `update_market_status` (*keeper*) | 12,274 | 9,526 – 9,545 | +77 |
| `set_market_flags` (now with `MarketFlagsSet`) | – | 5,744 – 5,746 | +385 |
| `open_vault` | – | 8,516 | +119 |
| `deposit` | – | 5,018 | +120 |
| `transfer_to_perps` → `request_open` (vault CPI, incl. request init) | 30,830 | 32,330 – 33,830 | +286 |
| `request_close` | – | 15,708 | +74 |
| `fulfill` (open, new position; reads the PumpSwap pool) (*keeper*) | 35,083 | 32,311 – 32,635 | +2,972 |
| `fulfill` (close; reads the PumpSwap pool) (*keeper*) | 27,574 | 25,591 | +2,377 |
| `auto_close` (take profit; reads the PumpSwap pool) (*keeper*) | 28,437 | 26,596 | +2,335 |
| `liquidate` (*keeper*) | 25,780 | 23,836 | +97 |
| `cancel_expired` (*keeper*) | – | 6,415 | +95 |
| `withdraw_pq` | 40,468 (40,768 with two compute-budget ix) | 40,472 | +117 |
| `recovery_start` | – | 2,773 | +107 |
| `recovery_cancel` | – | 37,804 | +124 |
| `close_vault` (tombstone) | – | 39,925 | +1,500 |

All single-position instructions are far under the 200k default. LP transactions grow by about 50k CU per active market (each one is a full oracle read), so with many markets the LP client must set the compute limit (12 markets ≈ 620k of the 1.4M per transaction). The keeper's per-instruction budgets (`apps/keeper/src/programChain.ts`, `CU`: fulfill 48k, auto_close 40k after the fixes) are about 1.5x these numbers; the sender sets the limit another 15 % higher.

**Fill latency on localnet** (request `created_slot` → keeper fill slot, keeper tick 400 ms): 3 slots for every market request (open and close), the minimum being `MIN_DELAY_SLOTS = 2`. Opens on a stale oracle carry `crank_price` in the same transaction. After a +20 % pool move a TP at +4 % closed 35 slots later (now only once both the live spot and the TWAP were past the level) and a 5x short was liquidated 69 slots later (the TWAP window is 140 slots).

**LP transactions (H1):** legacy, no lookup table, `SetComputeUnitLimit` + `SetComputeUnitPrice`: 436 + 66·n B without the LP token ATA instruction, 478 + 66·n B with it. Measured: 1,228 B at 12 markets without, 1,138 / 1,204 / 1,270 B at 10 / 11 / 12 with it. Hence `max_active_oi_markets` ≤ 12, default 10.

**withdraw_pq transaction:** legacy, fee payer + vault + destination + program + ComputeBudget, with `SetComputeUnitLimit` and `SetComputeUnitPrice`: **1,195 B** (limit 1,232). Data = 1-byte discriminator + 8 + 41 + 8 + 849 = 907 B. No system program is needed (the vault owns its lamports). The single-transaction path fits, so `write_sig_chunk` is **not implemented**. Keep it in mind for SPL vaults or `solana-winternitz` 0.4.0 (1,177-B signatures), see `docs/phase0/winternitz.md` §6.

---

## 6. Tests (`cargo test` from the repo root)

| Suite | Count | Covers |
|---|---:|---|
| `crates/thyris-math` vectors + extra vectors | 14 | Rust math == `packages/core` (incl. fill prices, trigger fills, TWAP-depth status, parameter bounds) |
| `crates/thyris-math/tests/review_fixes.rs` | 11 | review math: worse-of-spot-and-TWAP fills, TP/SL/limit trigger fills, live spot in the oracle read, the L2 increase rule (with a 3,000-case property test), parameter bounds and dangerous values, one-sample depth dip |
| `programs/thyris-vault` unit + `tests/wots_vector.rs` | 6 | `winternitz-vector.json` recomputed (digest, HKDF keys, salt, signature) with the on-chain digest code and vendored verifier; its negative cases; 200-case seeded differential vs `solana-winternitz =0.3.0`; digest field binding; cluster ids |
| `tests/integration/tests/vault.rs` | 8 | open/deposit; valid withdraw rotates + pays; altered amount/destination/expiry/next key, foreign key, future key, other cluster, broken target sum, flipped chain element, replay after rotation, `next == current`, ±1 data byte; valid-but-unexecutable outcomes; tx size; close leaves a tombstone; tombstone refuses re-open and deposits, late payout withdrawable; recovery start/cancel/finish with a warped clock |
| `escrow.rs` | 3 | funds leave only into the perps escrow: wrong program, wrong escrow, wrong signer, amount checks, fake vault signer, double funding; payouts only to the originating vault; recovery blocks opens but not closes |
| `perps_trading.rs` | 9 | exact lamport accounting of open/close, increase/decrease, slippage + TTL refunds, limit opens, TP/SL, liquidation, bad debt, profit cap, CU |
| `perps_markets.rs` | 8 | listing of real mainnet pools + mayhem, SPL, non-canonical, wrong owner, unclear layout, non-WSOL quote, wrong vault, freeze authority, low liquidity; crank + TWAP + spike + same-slot no-op; ReduceOnly; synthesized rug (drained quote vault) → ReduceOnly → Settling once the TWAP depth follows → settle at TWAP → Delisted; pool closed → Settling; OI side and net-exposure limits; pauses; LP + fees; init/admin checks |
| `review_fixes.rs` | 12 | one test per review fix: H1 cap refund and LP tx size at the cap, H2 fills / closes without a pool / TP rules, M1 refund into a closed vault, L2, L3, L4, D9 lister, I1 unreadable layout, I4 two-step admin and flag event |
| `fuzz.rs` | 2 | 20,000-case seeded math invariants; 60-step random trading on LiteSVM checking pool custody, position custody and OI bookkeeping after every step |
| `ts_crosscheck.rs` | 2 | a withdrawal signed by `packages/pq` (fixture from `tests/integration/fixtures/gen-ts-crosscheck.sh`) matches the Rust derivation byte for byte and is accepted on chain |
| `consistency.rs`, `smoke.rs` | 5 | vault id/discriminator/offsets (incl. `closed`) seen by perps, 1-byte discriminator uniqueness, Anchor.toml ids, params round trip, account sizes |

80 tests in all.

Fixtures: `programs/thyris-perps/tests/fixtures/pumpswap-pools.json` (three canonical WSOL pools, quote 932 / 569 / 14,182 SOL, read-only `getMultipleAccounts` at slot 478,262,894) plus the mayhem and SPL pools from `apps/indexer/test/fixtures`. The rug is synthesized by setting the quote vault balance in the snapshot.

---

## 7. Deviations from the brief (and why)

1. **`pq_pubkey: [u8; 41]`** instead of a 32-B hash: the smallest transaction, and the crate's verifier is used directly (winternitz.md §7.2 #3).
2. **`withdraw_pq`**: destination is an account bound by the digest. No system program, 1-byte discriminator `[1]`, `sig` last and exact length. The tx fits in one transaction, so there is no `write_sig_chunk`.
3. **TP/SL live on the Position** with a permissionless `auto_close`, instead of separate trigger accounts. `place_trigger` = escrowed limit open (a Request of kind LimitOpen, no TTL). `cancel_trigger` cancels it and `set_tp_sl` edits TP/SL. Added instructions: `auto_close`, `set_tp_sl`, `set_roles` + `accept_admin`, `set_lister`, `set_market_flags`. TP/SL set in slot s fire from slot s+1 (`tp_sl_slot`), and they fill by the H2 rule above.
4. **Rent policy**: the owner wallet pays the request rent and prepays the position rent. When perps closes an account, every lamport (rents included) goes to the vault, never to the wallet. Perps pays nobody else.
5. **`close_vault` sweeps the balance** above rent to the signed destination instead of requiring an empty vault, and keeps the account as a tombstone (`closed`, rotated key). One signature is enough, a dust deposit cannot block the close, and payouts that arrive later stay behind the vault key (review M1). The rent (~0.00165 SOL) stays locked; a new vault takes the next `index`.
6. **`recovery_finish`** moves the free balance to the owner wallet and keeps the vault (old key) open. **[OWNER]** decide whether it should also install a new key or close the vault.
7. **LP equity**: deposits use balance − Σ uPnL; withdrawals use balance − Σ max(uPnL, 0) per market. Unrealized borrow is not counted. Open limits use `pool.balance` as "pool equity". "Unlocked" = balance − locked notional (the utilization numerator). First deposit ≥ 0.01 SOL.
8. **Settling price**: the TWAP, or the last sample when the window is not covered. A market never becomes Delisted while any position is open (dust positions can have zero notional). A delisted market cannot be listed again (PDA per mint) **[OWNER]**.
9. **Listing**: only `config.lister` (the keeper key) or the admin can list (review D9). The "30 min after migration" and "volume in the last hour" rules are checked off chain by the keeper; everything visible on chain is checked by the program.
10. **PriceBuffer = 256 samples** (task spec; the brief says 128).
11. Events use `emit!` (program logs), not `emit_cpi!`. That is cheaper, but logs can be truncated.

---

## 8. [OWNER] / unverified / open risks

- **Internal review only.** No external review of either program; findings and fixes in `docs/security-review.md`.
- [OWNER] final program keypairs, upgrade authority, `admin` / `treasury` (Squads), launch params (`init_config` with `max_collateral_lamports = 0.5 SOL`; tests use the 5 SOL default and check that 0.5 SOL can be set).
- Deploy cost ≈ 3.96 SOL of program rent at current sizes (perps 574 KB, vault 206 KB), 7.93 SOL with 2x room. Needs owner permission; nothing was deployed.
- PumpSwap layout changes: pools > 301 B or with non-zero bytes past 287 count as "unclear". `crank_price` refuses them, and the market goes ReduceOnly on the next status update. Closes then fill at the frozen TWAP (no live spot); opens are refused.
- Pool insolvency (`PoolInsolvent`) would block profitable closes. It is bounded by the OI caps (3 % depth / 5 % pool per side, 30 % net) and the 9× profit cap, but there is no socialized-loss path.
- A stolen owner wallet cannot take funds out except through recovery (14 days, cancellable with the vault key). It can open positions (funds stay in escrow, positions and vault) and close them.
- If a vault is closed while positions or limit opens are pending, perps payouts and refunds still land in the tombstone and are withdrawable with the vault key (`withdraw_pq` works on a closed vault). New opens from it are refused.
- Keeper liveness (cranks, fills, liquidations, settling) is off chain.
- `solana-winternitz` 0.3.0 bytes are frozen here; a 0.4.0 migration needs an epoch-boundary key switch and the buffered signature path.
- `cluster_id` is a build feature: a localnet deployment must be built with `--features localnet` for thyris-vault, or signatures must use the mainnet id.
