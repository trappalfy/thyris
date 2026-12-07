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

## Performance (R5)

Lighthouse 13.6, production build (`next build && next start`), live mainnet indexer behind it, default simulated throttling.

| Page | Mobile | Desktop | CLS |
|---|---|---|---|
| `/` | 95-96 (HTTP/2), 86-91 (HTTP/1.1) | 100 | 0 |
| `/docs`, `/docs/vault` | 100 | 100 | 0 |
| `/app`, `/app/[mint]`, `/app/markets` | 100 | 100 | ≤ 0.021 |

Accessibility, Best practices and SEO are 100 on every page measured.

**Protocol.** `next start` serves HTTP/1.1. Lighthouse's simulation then charges a round trip to each of the ~30 requests the home makes before its largest paint, so the home score moves between 86 and 91 from run to run. Production hosting serves HTTP/2, and the same build behind a local HTTP/2 proxy scores 95-96 with LCP 2.9 s on every run. The HTTP/2 number is the one that matches the live site.

**Changes that got the home from 78 to 95:**
- Newsreader trimmed to the axes the site uses: weight 300-400 upright, 300 italic, optical size 18-72. 279 KB became 107 KB.
- Film grain is a 128 px WebP tile (63 KB PNG became 7 KB).
- The hero photo is the LCP image. It is now preloaded with `fetchpriority="high"`, and phones get a 1080 px file instead of 1920 px.
- Terminal styles load only under `/app` (`styles/term-all.css`), so the site's CSS is about half the size.
- The home snapshot sends only open markets, with numbers rounded to six significant digits. The HTML went from 47 KB to 39 KB gzipped.

## Fonts (R6)

The owner chose variant F1 from `/fonts`:

| Role | Font | Licence | Shipped |
|---|---|---|---|
| Headings | Zodiak Light, Light Italic, Regular | ITF Free Font License 2.0 | 70 KB |
| Text | Switzer (variable) | ITF Free Font License 2.0 | 43 KB |
| Numbers | JetBrains Mono, Latin, weights 400-600 | OFL | 29 KB |
| Greek (θυρίς) | Noto Serif Display Italic, five letters | OFL | 1.5 KB |

The Greek face is loaded only on pages that show Greek. Lighthouse with F1, on the same setup as the R5 table above:
- Home on mobile scores 96 on every run over HTTP/2, with LCP 2.7 to 2.9 s.
- Every other page scores 100.
- CLS is at most 0.021.

**Fontshare licence.** The ITF Free Font License allows self-hosting on our own site. It does not allow changing the files (subsetting or format conversion included). It does not allow redistributing them, a public repository included. The rules that follow from this:
- Zodiak and Switzer are not in git. `apps/web/src/fonts/fontshare/` is in `.gitignore`.
- `apps/web/scripts/fetch-fonts.mjs` downloads the official archives from `api.fontshare.com` before `dev` and `build`. It takes the `.woff2` files out unchanged, together with the licence text.
- Each file is pinned by SHA-256. If Fontshare republishes a file, the build stops and says so: review the release, then update the pin.
- `pnpm --filter @thyris/web fonts` runs the download on its own.
- The build host needs outbound HTTPS to `api.fontshare.com`.

## Licences

- Lightweight Charts (TradingView), Apache-2.0. The in-chart logo is turned off and the chart's foot line links "Chart by TradingView" instead, as the library's attribution note allows.
- Zodiak, Switzer (Indian Type Foundry, Fontshare), ITF Free Font License 2.0. Fetched at build time and not redistributed, as above.
- JetBrains Mono, Noto Serif Display, SIL Open Font License 1.1. The licence texts are next to the files in `apps/web/src/fonts/`.
