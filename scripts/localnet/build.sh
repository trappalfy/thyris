#!/usr/bin/env bash
# Build both programs for the localnet harness.
#
# 1. `anchor build` as usual: target/deploy/*.so + target/idl/*.json, default (mainnet) cluster id.
#    These artifacts are what `cargo test` and a future mainnet deploy use; this script does not touch them otherwise.
# 2. thyris-vault again with `--features localnet` (signature digests bound to keccak("thyris/cluster/localnet")),
#    in a separate cargo target dir (.localnet/target) with the same tools version and arch as anchor, output in
#    .localnet/deploy/thyris_vault.so. target/ is never written by this step, so the mainnet build stays intact.
#
# thyris-perps has no cluster feature: the validator loads target/deploy/thyris_perps.so directly.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$ROOT"

TOOLS_VERSION="${ANCHOR_TOOLS_VERSION:-v1.57}" # anchor-cli 1.2.2 DEFAULT_TOOLS_VERSION
ARCH="${ANCHOR_BUILD_ARCH:-v3}"                # anchor-cli 1.2.2 DEFAULT_BUILD_ARCH

if [ "${SKIP_ANCHOR_BUILD:-0}" != "1" ]; then
  echo "==> anchor build (default features, target/deploy)"
  anchor build
fi

echo "==> thyris-vault --features localnet (.localnet/target -> .localnet/deploy)"
mkdir -p .localnet/deploy
CARGO_TARGET_DIR="$ROOT/.localnet/target" cargo build-sbf \
  --tools-version "$TOOLS_VERSION" --arch "$ARCH" \
  --manifest-path programs/thyris-vault/Cargo.toml \
  --features localnet \
  --sbf-out-dir "$ROOT/.localnet/deploy"

# cargo-build-sbf drops a fresh program keypair next to the .so when none exists. The validator loads the
# program at the Anchor.toml id instead, so that file is unused; remove it rather than leave a stray key.
rm -f .localnet/deploy/thyris_vault-keypair.json

ls -l target/deploy/thyris_perps.so target/deploy/thyris_vault.so .localnet/deploy/thyris_vault.so | awk '{print $5, $9}'
