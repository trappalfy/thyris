#!/usr/bin/env bash
# Full localnet end-to-end: build -> validator (127.0.0.1) -> setup -> e2e with the real keeper -> stop everything.
# SKIP_BUILD=1 reuses the existing builds. Exit code = e2e result. Nothing is sent anywhere but 127.0.0.1;
# mainnet is only read once, by `solana-test-validator --clone` at genesis.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
TSX="$HERE/node_modules/.bin/tsx"
cd "$HERE"

cleanup() { "$TSX" src/down.ts || true; }
trap cleanup EXIT
trap 'exit 130' INT TERM

if [ "${SKIP_BUILD:-0}" != "1" ]; then bash "$HERE/build.sh"; fi
"$TSX" src/up.ts
"$TSX" src/setup.ts
"$TSX" src/e2e.ts
