# Redo notes (THYRIS-REDO)

Findings the redo spec asks to write down (§4.5, §4.6). The visual layer of `apps/web` was rebuilt on branch `redo`; packages, API routes and data hooks were kept.

## Chart: "The price history did not load" (§4.5)

Checked in the order the spec gives, against the running mainnet indexer:

| Check | Result |
|---|---|
| Candles endpoint `/candles/:mint?tf=1m\|5m\|15m\|1h` | Answers 200 for every timeframe. A bad mint or timeframe is a 400 with `{"error": ...}`. |
| CORS | `access-control-allow-origin` is sent for origins in `INDEXER_CORS_ORIGINS` (default `http://localhost:3000`, `.env.example` adds `https://thyris.fun`). Any other origin (www, a preview domain) is refused by the browser. |
| Time format | Unix seconds, oldest first: what Lightweight Charts expects as `UTCTimestamp`. |
| Empty markets | 0 of 51 trending markets had no 15m candles; 1 had fewer than 3. History starts when the indexer first sees a pool, topped up from GeckoTerminal. |

**Cause.** The old chart fetched the history once, with an 8 s timeout, and kept the error on screen until the trader changed timeframe. Any short gap made it permanent: an indexer restart or leader change, a slow answer, or a site origin missing from `INDEXER_CORS_ORIGINS`.

**Fix** (`apps/web/src/term/trade/Chart.tsx`):
- Automatic retries after 5, 15 and 45 s, plus a `Try again` button. The text is "Couldn't load the price history."
- A market with no candles draws the pool's current price as a line. Live price ticks then build candles client-side, and the note reads "No trades in this market yet."
- Skeleton for at most 600 ms, then "Loading price history…".

**Deploy note.** Every origin the site is served from must be listed in `INDEXER_CORS_ORIGINS`, including `www.` if it serves pages.

## Test account: "Your test account did not load" (§4.6)

**Cause.** `requirePaper()` in the indexer answers 503 "Test funds are starting up. Try again in a few seconds." while the instance is not the leader or the test engine is not ready. Network errors are the other source. The old session kept only a boolean, did not retry, and the UI had no action, so the error was a dead end.

**Fix** (`apps/web/src/lib/session.tsx`): `paperError` now holds the server's message and retries after 2, 5 and 10 s, then on the 15 s poll. The ticket, the account card and the positions area show the message with a `Try again` action. `GET /paper/:owner` creates the default account, so no separate "create" step is needed.

## Licences

- Lightweight Charts (TradingView), Apache-2.0. The in-chart logo is turned off and the chart's foot line links "Chart by TradingView" instead, as the library's attribution note allows.
