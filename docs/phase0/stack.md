# Phase 0: stack and external services (verified 2026-12-06)

| Item | Finding | Source |
|---|---|---|
| Node / pnpm | node 24.21, pnpm 12.14 (local) | local |
| Rust / Solana / Anchor | rustc 1.99, solana-cli 4.1.2 (Agave), anchor-cli 1.2.2, avm 1.2.1 | local |
| `anchor-lang` / `anchor-spl` | 1.2.2 (2026-11-14) | crates.io |
| Test harness | `litesvm` 0.18.3, `mollusk-svm` 0.18.1 | crates.io |
| Next.js | 16.5.0 (React 19.3.1) | npm |
| Tailwind | 4.3.5 (`@tailwindcss/postcss`) | npm |
| TypeScript | 7.0.2 is `latest` (native port, new API). Pinned to **6.0.3** for Next/tooling compatibility | npm |
| Solana JS | `@solana/kit` 8.6.0, `@solana/react` 8.6.0, `@solana/web3.js` 3.2.1, `@anchor-lang/core` 1.2.2 | npm |
| Wallets | `@wallet-standard/react` 1.0.3, `@solana/wallet-adapter-react` 0.15.40 | npm |
| IDL codegen | `codama` 1.11.0, `@codama/nodes-from-anchor` 1.5.6, `@codama/renderers-js` 2.9.1 | npm |
| Charts | `lightweight-charts` 5.3.0 | npm |
| WebGL | `ogl` 1.0.11 | npm |
| Keys in browser | `@noble/hashes` 2.4.0, `@scure/bip39` 2.4.0 | npm |
| Pyth SOL/USD feed id | `0xef0d8b6fda2ceba41da15d4095d1da392a0d2f8ed0c6c7bc0f4cfac8c280b56d` (Crypto.SOL/USD) | Hermes `/v2/price_feeds` |
| Pyth Hermes prices | **Changed:** `/v2/updates/price/latest` and `/api/latest_price_feeds` return `401 unauthorized` without a key | curl |
| Pyth on-chain SOL/USD | Push-oracle account `7UVimffxr9ow1uXYxsr4LHAcV58mLzhmwaeKvJ1pjLiE`, owner `rec5EKMGg6MxZYaMdyBfgwp4d5rB9T1VQH5pJv5LtFJ`, PriceUpdateV2 (134 bytes), fresh (~20 s). Read over RPC, free | `getAccountInfo` |
| Mainnet slot | ~478.24M on 2026-12-06 | `getSlot` |

**Decision:** the UI shows USD from the indexer, which decodes the Pyth push account over RPC. No Hermes key needed. CSP `connect-src` = own API/WS + Solana RPC only.
