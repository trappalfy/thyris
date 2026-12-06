# @thyris/indexer

Read-only market indexer and Test funds (paper trading) engine for Thyris.

It finds PumpSwap markets, streams their live prices from mainnet, builds candles (1m/5m/15m/1h) and the
trending tabs, and runs the Test funds engine. It serves REST and WebSocket exactly as typed in
`packages/core/src/api.ts`, and it uses the core math (`@thyris/core`) for the oracle, limits, fees,
liquidation and borrow rates.

The service never sends a transaction and never creates or loads a key. It only reads accounts, subscribes
to logs, and calls GeckoTerminal's public API.

## Run

Requirements: Node 22+, pnpm, and PostgreSQL. Redis is optional.

```sh
cp ../../.env.example .env          # then edit DATABASE_URL etc. (.env is git-ignored)
pnpm --filter @thyris/indexer migrate    # optional: start also migrates
pnpm --filter @thyris/indexer start      # or `dev` (tsx watch)
pnpm --filter @thyris/indexer test       # vitest, offline (real mainnet fixtures in test/fixtures)
pnpm --filter @thyris/indexer typecheck
```

On first start the market list fills in 1–3 minutes, depending on GeckoTerminal rate limits. After a
restart, markets, positions and the pool are restored from Postgres right away. The oracle becomes
available after about 30 s, once the TWAP buffer refills; until then orders get "Price data is catching up. Try again in a few seconds."

Quick checks:

```sh
curl -s localhost:8787/health | jq
curl -s 'localhost:8787/markets?tab=trending&limit=5' | jq '.items[] | {symbol, priceSol, depthSol, status}'
curl -s 'localhost:8787/candles/<mint>?tf=1m&limit=5' | jq
websocat ws://localhost:8787/stream   # then: {"op":"subscribe","channels":["markets","price:<mint>"]}
```

## Environment

Every variable is optional except `DATABASE_URL`. Defaults are in `src/config.ts`.

| Variable | Default | Notes |
| --- | --- | --- |
| `DATABASE_URL` | (required) | Postgres. Migrations live in `src/db/migrations` and run under an advisory lock. |
| `REDIS_URL` | unset | Enables the leader lock and cross-instance pub/sub. All keys are prefixed with `thyris:`. |
| `SOLANA_RPC_URL` / `SOLANA_WS_URL` | public mainnet | HTTP for `getMultipleAccounts`, WS for `logsSubscribe`. |
| `PUMPSWAP_PROGRAM_ID` | `pAMMBay6…` | |
| `PYTH_SOL_USD_ACCOUNT` | `7UVimffx…` | Pyth push feed (PriceUpdateV2), used for USD display only. |
| `INDEXER_HOST` / `INDEXER_PORT` | `0.0.0.0` / `8787` | |
| `INDEXER_PUBLIC_URL` | `http://localhost:8787` | Base URL for `/img/...` links in market summaries. |
| `INDEXER_TRUST_PROXY` | `false` | Set this behind a reverse proxy so per-IP limits see the client IP. |
| `INDEXER_CORS_ORIGINS` | `http://localhost:3000` | Comma-separated. |
| `INDEXER_MAX_MARKETS` | `60` | Ceiling for tracked markets. |
| `INDEXER_MARKET_SOURCE` | `geckoterminal` | Only `geckoterminal` is implemented. Any other value logs a warning and falls back to it. |
| `INDEXER_RPC_RPS` | `4` | Total JSON-RPC budget in requests per second. |
| `INDEXER_GECKO_CALLS_PER_MIN` | `8` | Shared GeckoTerminal budget. |
| `INDEXER_PRICE_TICK_MS` | `1000` | Price loop period. |
| `INDEXER_DISCOVERY_MS` | `180000` | Discovery period. |
| `INDEXER_SWAP_STREAM` / `INDEXER_MAX_LOG_SUBS` | `true` / `100` | Swap volume via `logsSubscribe`, one subscription per pool. |
| `INDEXER_HIDE_OFFENSIVE` | `true` | Hides slur/porn names and their images. |
| `INDEXER_IMG_CACHE_DIR` | `.cache/img` | WebP thumbnail cache, relative to this package. |
| `INDEXER_LOG_LEVEL` | `info` | pino level. |
| `INDEXER_INSTANCE_ID` | random | Leader lock owner id. |
| `TEST_BALANCE_SOL` | `10` | Starting and reset balance for Test funds accounts. |
| `PAPER_POOL_EQUITY_SOL` | `1000` | Virtual LP equity backing paper OI and borrow. |
| `LP_OPEN` / `NEXT_PUBLIC_LP_OPEN` | `false` | Reported as `lpOpen` in `/pool`. |
| Protocol params (`MAX_LEVERAGE`, fees, ...) | core defaults | Read through `paramsFromEnv`. `GET /params` returns the effective values. |

## API

The types are in `packages/core/src/api.ts`. All timestamps are unix seconds, and all lamport, X18 and
E9 values are decimal strings.

- `GET /markets?tab=trending|gainers|volume|new&limit≤200` returns `MarketsResponse`. Delisted markets and
  markets without a price are hidden.
- `GET /markets/:mint` returns `MarketDetail`, including the oracle (TWAP/spot/slot/depth) and `oi`
  (Test funds open interest).
- `GET /candles/:mint?tf=1m|5m|15m|1h&limit≤1000` returns `CandlesResponse`. Candles are stored, with the
  live candle overlaid.
- `GET /pool` returns `PoolStats`. `paper` carries the Test funds pool fields: equity, locked,
  absNetExposure, borrowIndexX18, borrowRateHE9.
- `GET /params` returns `paramsToJson(params)`.
- `GET /health` returns `HealthResponse` (`ok` plus named checks). It always answers 200, so read `ok`.
- `GET /img/:mint.webp` returns a 96×96 WebP thumbnail.
- `GET /paper/:owner`, and `GET /account/:wallet` as an alias, return `PaperAccount`. `owner` is a
  wallet address or `anon-<uuid v4>`.
- `POST /paper/order` takes `{owner, mint, side, kind: market|limit, collateral, leverage, slippageE9?,
  limitX18?, tpX18?, slX18?}`.
- `POST /paper/close` takes `{owner, positionId, fractionE9?}`. Omitting `fractionE9` closes the whole
  position.
- `POST /paper/cancel` takes `{owner, orderId}` and cancels pending limit orders only.
- `POST /paper/trigger` takes `{owner, positionId, tpX18?, slX18?}`. `null` clears a trigger and an omitted
  field keeps it.
- `POST /paper/reset` takes `{owner}`.
- `WS /stream` sends `hello` (with slot and solUsd) on connect, then accepts
  `{op:"subscribe"|"unsubscribe", channels}` and `{op:"ping"}`. Channels: `markets`, `pool`, `solUsd`,
  `price:<mint>`, `candles:<mint>:<tf>`, `account:<owner>`. Each new channel gets a snapshot first.
  `price` messages carry the slot.

Errors are returned as `{error}`, and Test funds errors use the `ERROR_COPY` texts.

## Architecture

```
GeckoTerminal ──► discovery ──► canonical PDA check ──► getMultipleAccounts ──► validatePool ──► MarketStore
(lists, stats,        (every 3 min, ranked by trend score, evicts the weakest/delisted, pins markets with paper OI)
 OHLCV backfill)
Solana RPC ──► prices (1 s: pool+vaults for 33 markets per call) ──► PriceBuffer/readOracle ──► status, lMax
           │                                                     ├─► candles (1m/5m/15m/1h, flushed every 5 s)
           │                                                     └─► paper.tick(slot)  (fills, TP/SL, liquidation, borrow)
Solana WS ──► swaps (logsSubscribe per pool, decode Buy/Sell events) ──► volume, trades ──► trends
Pyth ──► solusd (every 5 s)
                            StreamHub ──► WS clients (via Redis `thyris:stream` when Redis is set)
```

| File | Role |
| --- | --- |
| `config.ts`, `log.ts` | zod env schema and pino. Logs redact IPs, URLs, headers and owners. |
| `rpc.ts` | Token-bucket JSON-RPC client: `getMultipleAccounts` with at most 100 keys, retries, 429 backoff. No send methods. |
| `pumpswap.ts` | Pool, token account and mint decoders, Token-2022 extension checks, canonical pool PDA, `validatePool`. |
| `events.ts` | Decodes Buy/Sell `Program data:` events. Only counts events emitted while pAMM is the active program, and skips boost buys. |
| `gecko.ts` | GeckoTerminal client: one priority queue, cache, in-flight dedupe, adaptive backoff. |
| `discovery.ts` | Candidates, validation, admission and eviction, stats refresh, restore from DB. |
| `prices.ts` | Hot loop: reserves, oracle, status (`nextMarketStatus`), `lMax`, candles, price publishing, paper tick. |
| `swaps.ts` | Swap stream with reconnect and keepalive. Tolerates gaps up to 60 s before resetting volume coverage. |
| `backfill.ts` | OHLCV backfill (1m×1000 → 1m+5m, 15m×1000 → 15m+1h). Runs for markets never backfilled or after downtime. |
| `trends.ts` | change1h/24h from stored candles, volume/trades from own stream once it covers the window (else GeckoTerminal), `trendScore`. |
| `candles.ts`, `candleService.ts` | Candle book, aggregation, Postgres repo. |
| `paper.ts`, `paperStore.ts` | Test funds engine (core math) with write-through Postgres persistence. |
| `images.ts`, `offensive.ts` | Image proxy (https only, public IPs, 3 MB cap, sniffed raster formats only, re-encoded with sharp) and name hygiene. |
| `api.ts`, `bus.ts` | Fastify REST and WS, channel parsing, per-client limits, backpressure. |
| `leader.ts`, `health.ts`, `main.ts` | Redis leader lock, health checks, wiring and graceful shutdown. |

How market data is computed:

- **Price.** The price is `Q_eff / base`, with `Q_eff = quote vault + virtual quote reserve`. Depth is
  `quote vault − protocol fees − creator fees` (core `pumpswapReserves`). Depth drives limits, `lMax` and
  status.
- **Accepted markets.** Only canonical pools are accepted. A canonical pool is the PDA of
  `["pool", 0u16, pool_authority(base), base, WSOL]`.
- **Mint checks.** Mints with transfer fee, transfer hook, non-transferable, permanent delegate, pausable,
  scaled UI amount, interest-bearing or default-account-state extensions are rejected.
- **Unclear layout.** If the pool layout looks unclear (too long, or unknown non-zero tail bytes), the market
  is Reduce-only.

### Leader and standby

With Redis set, one instance holds `thyris:indexer:leader` (15 s TTL, renewed every 5 s) and runs every loop
and the Test funds engine.

Other instances serve market reads from the leader's stream. They answer 503 on `/paper/*` until they become
leader. If the leader loses the lock, it exits with code 1 so the supervisor restarts it as a standby. Without
Redis, the instance is always the leader.

## Rate limits (public endpoints)

- **Solana RPC.** At most 4 req/s by default, shared by every caller through one token bucket. The price loop
  makes one `getMultipleAccounts` per 33 markets (pool + 2 vaults each) per second.
  - On a 429, the whole client pauses with exponential backoff.
  - Discovery validates candidates in batches, and checks the canonical PDA offline first so wrong pools cost
    no RPC call.
- **Solana WS.** The public endpoint drops connections every 30–90 s (code 1006). The stream reconnects in
  about 1 s and resubscribes at 4 subscriptions per second. Gaps under 60 s keep the volume window, and longer
  gaps restart it, with GeckoTerminal volume filling in meanwhile.
- **GeckoTerminal.** The public tier allows about 10 calls/min per IP and often answers 429 early.
  - Every call goes through one queue at 8/min with priorities: discovery, then stats, then 1m backfill, then
    15m backfill.
  - On a 429 the queue pauses for 30 s, doubling up to 5 min, and the interval widens by up to 4× before
    decaying back.
  - Backfilling 60 markets therefore takes tens of minutes. Candles start from live data immediately in the
    meantime.
- **This API.** 300 req/min per IP, POST 60/min, `/img` 1200/min, 20 WS connections per IP, 300 channels per
  client, and 16 KB bodies and frames.

## Known gaps

- **Prices on thin pools.** Spot is the reserve price (`Q_eff / base`). On thin pools it can differ from
  "last trade" prices on aggregators by about the swap fee (1–2%). On liquid pools the two match within about
  0.1%.
- **Oracle after restart.** The oracle is empty for about 30 s after a restart. Fills wait, and nothing is
  filled at a stale price.
- **Standby instances** do not run Test funds. They return 503 on `/paper/*`.
- **Image proxy.** It checks DNS before fetching, but a DNS rebinding race between the check and the connect
  is still possible. Responses are capped and only raster formats are re-encoded.
- **Market sources.** `dexpaprika` and `rpc` (getProgramAccounts) are not implemented.
