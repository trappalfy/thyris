# Localnet harness

Both programs on a local `solana-test-validator` with real PumpSwap pools, the real keeper, and an end-to-end run.
Owner decision: no devnet stage, so this is where the programs and the keeper run against a real validator.

**Nothing here sends to mainnet.** Every transaction goes to `127.0.0.1` (`src/env.ts` refuses any other host,
and the keeper refuses a non-local RPC on `SOLANA_CLUSTER=localnet`). Mainnet is only *read*, once, by
`solana-test-validator --clone` when it builds the genesis (a `getMultipleAccounts` on 12 PumpSwap accounts).

## Run it

```bash
pnpm localnet:e2e                  # build, start the validator, set up, run the e2e, stop everything
SKIP_BUILD=1 pnpm localnet:e2e     # same, reusing the last build
```

Step by step (leaves the validator running for manual use):

```bash
pnpm localnet:up                   # build.sh + up.ts + setup.ts
pnpm --filter @thyris/localnet e2e:only
pnpm localnet:down                 # stops the keeper (if left) and the validator
```

Requirements: `anchor` 1.2.2, `solana-test-validator` (Agave 4.1.x), network access for the one-time clone.
A run takes about 4 minutes after the build (the TWAP window and the request TTL are 140 slots each).

## What each step does

| File | Does |
|---|---|
| `build.sh` | `anchor build` (default features, `target/deploy`, unchanged), then `thyris-vault` again with `--features localnet` into **`.localnet/target` → `.localnet/deploy/thyris_vault.so`**. Same tools version (v1.57) and arch (v3) as anchor. `target/` is never written by the second step, so the mainnet-cluster build that `cargo test` and a future deploy use stays intact. The keypair `cargo build-sbf` drops next to the `.so` is deleted (the validator loads the program at the Anchor.toml id). |
| `src/up.ts` | Generates throwaway keys in `.localnet/keys/` (mode 600, only public keys printed). Starts `solana-test-validator` detached with ledger `.localnet/ledger` (reset each start), RPC `127.0.0.1:18899`, WS `18900`, faucet `19900`, gossip `18001`, dynamic ports `18010-18060` (8899/8900 may belong to another local validator). Loads `thyris-perps` and `thyris-vault` with `--upgradeable-program` at their Anchor.toml ids, upgrade authority = `.localnet/keys/authority.json`. Clones pool + base vault + WSOL vault + mint of the three pools in `programs/thyris-perps/tests/fixtures/pumpswap-pools.json` (live mainnet state). The PumpSwap program is not needed: Thyris only reads those accounts. |
| `src/setup.ts` | Faucet airdrops, `init_config` signed by the upgrade authority (default params, `MAX_COLLATERAL_SOL = 0.5`, lister = the keeper key), `lp_deposit` 200 SOL, `list_market` for TOKEN_A and TOKEN_B, three rounds of `crank_price`. TOKEN_C is left for the keeper to list. Writes `.localnet/state.json`. |
| `src/e2e.ts` | The end-to-end run below. Starts `apps/keeper` (`src/main.ts`) with a clean environment: `SOLANA_CLUSTER=localnet`, `KEEPER_MODE=paper`, `PERPS_PROGRAM_ID`/`VAULT_PROGRAM_ID`, local RPC/WS, the keeper key from `.localnet/keys/keeper.json`, listings on with a stub indexer on `127.0.0.1:18787` (the real indexer on 8787 is not touched). Writes `.localnet/e2e-report.json`; keeper log in `.localnet/keeper.log`. |
| `src/down.ts` | Stops the keeper and the validator (only pids whose command line matches what we started). |

`.localnet/` is gitignored.

## End-to-end scenarios

1. Keeper starts on localnet in paper mode with `ProgramChain` (`/health`: `mode paper, cluster localnet, sends true`).
2. **Listing:** the keeper reads the stub indexer's trending tab and lists TOKEN_C (`list_market`).
3. Price oracles reach a full TWAP window (140 slots after listing).
4. **§4.5.1 Create vault:** 32-byte secret → 24 words → 3-word check → `open_vault` with the epoch-0 Winternitz key from `packages/pq`.
5. **§4.5.2 Deposit** 2 SOL.
6. **Trade cycle (TOKEN_A):** `transfer_to_perps` → `request_open` (escrow) → keeper `fulfill` (with `crank_price` when the sample is stale) → `request_close` → keeper `fulfill`. Vault balance checked before/after.
7. **§4.5.3 Withdraw** 0.5 SOL to the owner wallet, signed with `packages/pq` for cluster `localnet`: key rotates (epoch 0 → 1) and the wallet is paid; the replayed transaction is refused.
8. **§4.5.4 New device:** the 24 words derive the key the vault holds at its current epoch.
9. **§4.5.5 Lost key:** `recovery_start` (unlock in 14 days; `transfer_to_perps` refused with `RecoveryActive`), `recovery_cancel` signed with the vault key (epoch 1 → 2). `recovery_finish` needs 14 days of cluster time and stays covered by the LiteSVM tests.
10. **Price move (TOKEN_B):** a 3x long with TP at +4% and a 5x short are opened and filled. Then SOL is donated to the pool's WSOL vault and `SyncNative` is called (both permissionless on a cloned account), which raises `Q_eff` and the spot price by 20%. The keeper cranks, the TWAP follows: the long closes through **`auto_close` (take profit)** and the short through **`liquidate`**.
11. **Expiry and status (TOKEN_C):** one transaction creates an open request and sets the admin ReduceOnly flag (+ `update_market_status`). The keeper does not try to fill it, cancels it after the TTL (**`cancel_expired`**, escrow back to the vault), and after the flag is cleared moves the market back to Active (**`update_market_status`**).
12. `close_vault` with the epoch-2 key sweeps the balance above rent to the wallet; the vault stays as a rent-only tombstone (`closed`, key rotated to epoch 3).

The run fails (exit 1) if any step fails.

## Numbers from the last run (2026-12-06)

13/13 steps passed (after the internal review fixes: fills at the worse of live spot and TWAP, lister key, vault
tombstone). Fill latency: **3 slots** from `created_slot` to the keeper's fill for every market request (minimum is
`MIN_DELAY_SLOTS = 2`); TP closed 35 slots and the liquidation 69 slots after the +20 % move. CU per instruction as seen on the validator: `docs/programs.md` §5. Each run writes
`.localnet/e2e-report.json` (`fillLatencySlots`, `cuPerInstruction`, every transaction with slot, CU and size).

## Notes

- The validator's RPC listens on all interfaces (`solana-test-validator` has no RPC bind flag); everything else is on 127.0.0.1.
- The cloned pools carry live mainnet state, so prices and depths change between runs. A pool that rugged or migrated
  since the fixture was taken would fail `list_market` (pick another pool in the fixture file).
- Keys in `.localnet/keys/` are throwaway localnet keys; never fund them on a real cluster.
