# Runbook

What to do when something goes wrong in production. Commands assume `alias ops='pnpm --filter @thyris/ops ops'` (see `docs/launch.md`). Admin commands print a transaction for the Squads multisig: someone has to propose it and the members have to approve it. Allow for that delay.

Where to look first:

- `https://thyris.fun/status` (the indexer's `/health`): price feed, RPC, market data, Test funds, database, Redis, keeper heartbeat.
- The keeper's `/health` on `127.0.0.1:8788` (local to its machine): mode, leader or standby, last tick, actions by kind, fill delay.
- Alerts in the Telegram or Discord channel set in `ALERT_WEBHOOK_URL`.
- `ops status`: pause flags, params, pool capital, locked margin, fees owed to the treasury, bad debt.

## The two switches

| Command | Effect | Use when |
|---|---|---|
| `ops pause --opens on --all off` | No new positions: open requests and limit orders already waiting are not filled, and they refund after the TTL. Closes, TP/SL, liquidations, settling, refunds, LP deposits and withdrawals, and vault withdrawals all work. | Anything is uncertain: price data, a market, the keeper, a suspected bug. This is the default first move. |
| `ops pause --opens on --all on` | Only position closes (user, TP/SL, liquidation, settling), refunds and vault withdrawals. LP deposits and withdrawals, new listings and fee collection stop. | Suspected bug in a money-moving path. |
| `ops pause --opens off --all off` | Back to normal. | After the cause is understood and fixed. |

The vault program has no pause. A user can always withdraw with their vault key or recover with their wallet.

## Keeper down

Symptoms: the "Keeper" row on `/status` turns red (no heartbeat for 30 s), the standby alerts "keeper down", orders stay "Waiting for fill", crank alerts appear.

What happens without a keeper:

- New requests are not filled. After the TTL (140 slots, about 30 s) they can be refunded with `cancel_expired`. That call is permissionless, but somebody has to send it, so margin stays escrowed until a keeper runs again.
- Prices stop updating. After 47 slots without a crank, new opens are refused. Closes keep using the last TWAP.
- **Liquidations, TP/SL and settling wait.** This is the real risk: losses beyond the margin become bad debt for the pool.

Steps:

1. With Redis, the standby takes over within about 15 s. Check that the keeper `/health` on the standby says `leader`.
2. If no keeper is leading: check the process and its logs, the RPC (429s or timeouts), the keeper balance (`balance` alert), and Redis. Restart with `pnpm --filter @thyris/keeper start`.
3. If it can't be restarted within minutes: `ops pause --opens on --all off`, so no new risk comes in while liquidations wait.
4. Any machine can run a keeper: every keeper instruction is permissionless. On a spare machine, set `KEEPER_MODE=live`, a funded `KEEPER_KEYPAIR`, the RPC and the program ids. Without Redis it leads on its own. Never run two keepers on different Redis instances: they would race. That is harmless on chain but wastes fees.
5. After recovery, check the backlog in the keeper's `/health` and that expired requests were refunded.

## Rug or pool collapse

Automatic protection (§3.7): a market goes to `ReduceOnly` when its liquidity falls below the floor or its price data is older than 1,400 slots (about 5 minutes). It goes to `Settling` when the price falls more than the threshold within the window. In `Settling` the keeper closes every position at the last good TWAP (`auto_close`). Alerts: "goes to Settling" and "bad debt".

If you see trouble before the thresholds trip (a dev wallet dumping, liquidity being pulled):

1. `ops market-flag --mint <mint> --reduce-only on`: no new positions on that market. Existing ones can close.
2. Watch `ops status` for bad debt, and the pool's locked margin on that market.
3. Post on X and the status page. Use plain words, for example: "New positions on TOKEN_A are paused while its pool is unstable. Open positions can be closed."
4. To lift your own flag, run `--reduce-only off`. A market the program moved to `Delisted` cannot be listed again today. [OWNER: decide whether re-listing should exist.]

Bad debt is absorbed by the pool's LPs. There is no socialized-loss path for traders.

## Network congestion

Symptoms: fills slower than a few seconds (`fillDelaySlots` in the keeper's `/health`), "request passed TTL" alerts, users seeing "The network did not confirm the transaction in time".

1. The keeper's priority fee is the 75th percentile of recent fees on the accounts it writes, capped at `KEEPER_MAX_PRIORITY_FEE_MICROLAMPORTS` (500,000 by default). Raise the cap for the duration and restart the keeper. Watch its SOL balance.
2. Cranks are spaced by `KEEPER_CRANK_MIN_SLOTS`. Under heavy load, fills matter more than smooth prices: keep the spacing, and let fills and liquidations go first (the planner already orders them that way).
3. If the keeper still cannot land transactions: `ops pause --opens on --all off`. Expired requests refund.
4. The app sets its own priority fee per transaction (75th percentile, 1,000 to 200,000 micro-lamports per CU). If users keep timing out, raise the upper bound in `apps/web/src/lib/tx.ts` and redeploy the site.
5. Switching to a better RPC is often the fastest fix: `SOLANA_RPC_URL` for the keeper and the indexer, `NEXT_PUBLIC_SOLANA_RPC_URL` for the app.

## Lost or exposed keys

| Key | Impact | What to do |
|---|---|---|
| A user's 24 words lost, wallet still there | Funds safe. Only the 14-day path remains. | The user starts recovery in the app (Vault → "Lost your vault key?"). After 14 days, "Finish recovery" sends the balance to the wallet. Positions can still be closed in the meantime. |
| A user's wallet lost, 24 words still there | Funds safe. `withdraw_pq` needs only the vault key, and any wallet can pay the fee. | Today the vault screen finds the vault through the connected wallet, so the user cannot do this from the app yet. [OWNER: a support tool or a "withdraw for another vault" screen.] |
| A user's wallet key stolen | The thief can trade the vault's margin (wallet-signed opens and closes) and can start recovery, which would pay out to that wallet after 14 days. They cannot withdraw anywhere else. | Within the 14 days, the user cancels any recovery with the vault key and withdraws everything with the vault key to a new wallet, then opens a new vault from the new wallet. |
| Keeper key exposed | The fee SOL on it, and the right to list markets (the listing checks on pool size and layout still apply). No access to user or pool funds. | New key, move the remaining SOL, `ops set-lister --lister <new>` through the multisig, update `KEEPER_KEYPAIR`, restart. |
| Treasury key lost | Future fee collections would go to a dead address. | `ops set-roles --new-admin <same admin> --treasury <new>` through the multisig, before the next `collect-fees`. |
| A multisig member key lost | Threshold still holds. | Rotate the member in Squads. |
| Upgrade authority (multisig) compromised past threshold | Worst case: the programs can be replaced. | Out of band: warn users to withdraw with their vault keys at once. Vault withdrawals do not depend on perps. This is why the authority sits on a multisig. |

## Incident notes

For every incident, write down in `docs/incidents/YYYY-MM-DD.md`: what was seen, when, which switches were used, and when they were turned off.
