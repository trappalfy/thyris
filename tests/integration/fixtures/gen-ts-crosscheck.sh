#!/usr/bin/env sh
# Regenerates ts-crosscheck.json with packages/pq (TypeScript). Inputs are fixed:
# secret 0x42*32, vault = PDA("vault", Keypair::new_from_array([0x11;32]).pubkey, [0]) of thyris-vault,
# mainnet-beta cluster id, epoch 0, amount 1.25 SOL, destination 0xd5*32, expiry slot 478300000.
set -e
cd "$(dirname "$0")/../../../packages/pq"
# tsx from the workspace (packages/core has it) or npx
TSX="../core/node_modules/.bin/tsx"
[ -x "$TSX" ] || TSX="npx tsx"
$TSX -e '
import { deriveKey, publicKey, sign, withdrawDigest, clusterId, hex, fromHex } from "./src/index.ts";
const secret = new Uint8Array(32).fill(0x42);
const vault = fromHex("b19aaa642ff5dcf6b02cd63fa042812c60923025ed39b1cfd5ab5c25dd6227b8");
const programId = fromHex("8859f9def76057ca4b8bbface796a977e557f0006a389ab0be83e7b6729dd7a8");
const cid = clusterId("mainnet-beta");
const destination = new Uint8Array(32).fill(0xd5);
const amount = 1_250_000_000n, expirySlot = 478_300_000n;
const k0 = deriveKey(secret, vault, 0n);
const pk1 = publicKey(secret, vault, 1n);
const digest = withdrawDigest({ programId, clusterId: cid, vault, epoch: 0n, amount, destination, nextPk: pk1, expirySlot });
const signature = sign(k0, digest);
console.log(JSON.stringify({
  generator: "packages/pq via tests/integration/fixtures/gen-ts-crosscheck.sh",
  program_id: hex(programId), cluster_id: hex(cid), vault: hex(vault), epoch: "0",
  amount: amount.toString(), destination: hex(destination), expiry_slot: expirySlot.toString(),
  pk_epoch0: hex(k0.pk), pk_epoch1: hex(pk1), digest: hex(digest), signature: hex(signature),
}, null, 1));
' > ../../tests/integration/fixtures/ts-crosscheck.json
echo "wrote tests/integration/fixtures/ts-crosscheck.json"
