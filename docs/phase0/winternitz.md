# Phase 0: Winternitz scheme for `thyris-vault` (verified 2026-12-06)

Scope: pick the one-time signature (OTS) scheme and crate for the PQ vault, specify it byte-for-byte for `packages/pq` (TS, browser) and `thyris-vault` (Rust, on-chain), measure CU and transaction size. No transactions were sent and no keys hold value. Everything marked **UNCONFIRMED** was not checked first-hand.

Test vector: [`winternitz-vector.json`](./winternitz-vector.json) (sha256 `431db419eac224a3fd04724525bb264dabaadb4acb4a33f6a1c567e7d10897c4`).

## 0. Decision

| Question | Answer |
|---|---|
| Scheme | DKKW25 target-sum Winternitz over Keccak-256, exactly as in **`solana-winternitz` 0.3.0** (byte-identical to 0.2.0). One-time key, leaf index 0. |
| How to consume it | **Vendor** the ~120-line verify path into `thyris-vault` (our own review, MIT attribution). Keep `solana-winternitz = "=0.3.0"` as a dev-dependency only, for differential tests. Reason: an open upstream PR for 0.4.0 changes every byte and says it will let older versions be yanked (§8). |
| Signature / public key | **849 B** signature, **41 B** public key (`leaf(23) ‖ P(18)`). |
| Verify cost (measured) | **35,100-35,112 CU**, constant for every signature (Thyris digest + verify: **35,337 CU**). That is 2.5% of 1.4M, far below the 1.2M split threshold. The default 200k per-instruction limit is enough. |
| Fits one tx? | **Yes** for the SOL vault: 1,183 B legacy / 1,185 B v0 out of 1,232 (47-49 B spare). Adding both `SetComputeUnitLimit` and `SetComputeUnitPrice` overflows by 3-5 B unless the discriminator is 1 byte. An SPL (USDC) vault would not fit without an ALT or the buffer path (§6). |
| TS ↔ Rust parity | **Passed.** Independent TS reference (`@noble/hashes` 2.4.0) reproduces the Rust/crate vector bit-for-bit (HKDF epoch key, chain starts, P, public key, digest, salt counter, salt, encoding, 849-B signature), plus 200/200 random cases, plus the crate's own upstream vectors. The crate authors' npm verifier accepts our signature. |
| Rejected | `solana-winternitz` 0.1.x (forgeable, §2.1). `winterwallet-core` 0.1.0: works, but verify cost is 10-30× higher and depends on the data (avg 387k CU, worst about 731k at N=22). It has no per-key tweaks and no TS signer. |

## 1. Sources

| Crate / repo | Version | Released (crates.io) | crates.io sha256 | Repo / commit | License | Author |
|---|---|---|---|---|---|---|
| `solana-winternitz` | 0.3.0 | 2026-11-14 05:43 UTC | `b06328ca…4e2032` | github.com/blueshift-gg/solana-winternitz @ `9f55ff1` | MIT | L0STE (Blueshift) |
| `solana-winternitz` | 0.2.0 | 2026-11-14 03:03 UTC | `ddc9cca1…30b659e` | same repo @ `3dfceb7` | MIT | L0STE |
| `solana-winternitz` | 0.1.1 / 0.1.0 | 2025-01-03 | n/a | (forbidden) | MIT | Dean Little |
| `winterwallet-core` (+`-common`, `-client`, CLI `winterwallet`) | 0.1.0 | 2026-04-27 | `9f6f76b0…bec624` | github.com/blueshift-gg/winterwallet @ `672fc67` (crates.io lists no repository; found via GitHub search; 3 commits, last push 2026-04-27) | MIT | Dean Little |
| npm `@blueshift-gg/solana-winternitz` | 0.3.0 | 2026-11-14 | n/a | `packages/winternitz` in the same repo, depends on `@noble/hashes ^2.4.0` | MIT | Blueshift |
| npm `@blueshift-gg/winterwallet` | n/a | **not published** (404) | n/a | `sdk/ts` in the repo: instruction builders only, no Winternitz signer found | MIT | n/a |

Note: `solana-winternitz` 0.2.0 and 0.3.0 ship identical one-time test vectors. Its `tests/vectors.json` public key and all 4 cases match byte-for-byte, so the two versions are wire-compatible. 0.2.0 also contains XMSS; 0.3.0 moved XMSS to `solana-xmss` 0.1.0.

## 2. Scheme comparison (task 1)

| Property | `solana-winternitz` 0.2.0 / 0.3.0 | `winterwallet-core` 0.1.0 | `solana-winternitz` 0.1.x (for contrast) |
|---|---|---|---|
| Construction | DKKW25 (ePrint 2025/055) Construction 3/6: target-sum Winternitz with tweakable hash, following `b-wagn/hash-sig` | Classical W-OTS (no tweaks, no bitmasks), base-256 checksum, Merkle-compressed pubkey | Plain Winternitz, **no checksum** |
| Hash | Keccak-256, original padding (`sol_keccak256` on chain; `sha3::Keccak256` on host) | SHA-256 (`sol_sha256` via `solana-sha256-hasher` 3.1.0; `sha2` on host) | Keccak-256 |
| w / chain length | w = 4 bits: positions 0..15, **15 steps per chain** | w = 8 bits: positions 0..255, **255 steps** | 8 bits, 256 steps |
| Message chains | **36** (one per nibble of 18 hash bytes) | **N** (const generic, even, 16..=32; deployed program uses **N = 22**) | 32 |
| Checksum chains | **0**: the sum of the 36 digits must equal **T = 297** (target-sum rule) | **2**: C = Σ(255 − bᵢ) ≤ 8160, digits hi = C>>8, lo = C&0xff | 0 |
| Message digest | App passes a 32-B digest. Scheme hashes `keccak(salt(21) ‖ P(18) ‖ 0x02 ‖ u32le(leaf=0) ‖ digest(32))` and takes the first 18 bytes as 36 nibbles, low nibble first. **Salt** (21 B) is chosen by the signer, retried until the sum = 297, and stored as the first 21 B of the signature | `SHA-256(parts…)[0..N]`, truncated to N = 22 bytes in the deployed program. **No salt/nonce**. Domain separation only via caller-supplied parts | `keccak(message)`, all 32 bytes |
| Chain step | `keccak(P(18) ‖ 0x00 ‖ u32be(leaf) ‖ u8(chain) ‖ u8(pos) ‖ v(23))[0..23]`: per-key parameter, role, chain index and position in every call | `SHA-256(v(32))`: no tweak | `keccak(v)[0..28]` |
| Element size | 23 B (184 bit) | 32 B | 28 B (224 bit) |
| Public key → commitment | 36 chain ends → `leaf = keccak(P ‖ 0x01 0x00 ‖ u32be(0) ‖ ends(828))[0..23]`. **pk = leaf ‖ P = 41 B** (not 32) | (N+2)×32 B → Merkle root, leaf `SHA256(0x00‖pkᵢ)`, node `SHA256(0x01‖L‖R)`, odd-level rightmost duplication → **32 B root** | 32×28 B, `hash()` or `merklize()` → 32 B |
| Key derivation from seed | **None** in 0.2/0.3: 828 B chain starts + 18 B P come from a CSPRNG (`getrandom` or a `fill` callback). `OneTime::from_secrets` accepts external material (we use this) | BIP-39 → PBKDF2-HMAC-SHA512 (2048) → `HMAC-SHA512("Winternitz seed", seed)` → hardened path wallet'/parent'/child' → N+2 hardened children. SLIP-10-like, not BIP-32 | random |
| Signature size | **849 B** = 21 salt + 36×23 | (N+2)×32 = **768 B** (N=22), 1,088 B (N=32) | 896 B |
| Pubkey / root size | **41 B** | 32 B root ((N+2)×32 full pubkey) | 32 B |
| Public API | `VerifyingKey::{from_bytes, from_slice, ref_from_bytes, as_bytes, parameter, verify(&[u8;32], &Signature)}`, `Signature::{…}`; `primitives::leaf(P, leaf, salt, elements, digest) -> Option<[u8;23]>` (**recover-pubkey**), `primitives::node`. Feature `sign` (host only): `SigningKey::{create, open, sign, sign_with_rng, verifying_key, require_next_leaf_at_least}` (file-backed, locked, crash-safe), `hazmat::{SecretKey::{generate, sign_at, verifying_key}, OneTime::{from_secrets, sign_at_with_salt, …}, sample_salt, generate, sign_at, MAX_TRIALS=4096}` | `WinternitzKeypair::{from_mnemonic(_at), generate_mnemonic, seed(_with_passphrase), derive::<N>, sign_and_increment}`, `WinternitzPrivkey::{sign(&[&[u8]]), sign_prehashed, to_pubkey}` (host only); `WinternitzSignature::{verify(&[&[u8]], &root), verify_prehashed, recover_pubkey(_prehashed), hash}`, `WinternitzPubkey::merklize`, `WinternitzRoot` | n/a |
| Dependencies | On SBF: **none** (own `sol_keccak256` extern, static-syscall variant for SBPF v3+). Host: `sha3 0.10`; `sign` adds `getrandom 0.3`. **No `solana-program` / `pinocchio` dependency**, so no version conflicts with Anchor | `solana-sha256-hasher 3.1.0`. Host: `hmac 0.12`, `sha2 0.10`, `pbkdf2 0.12`, `zeroize 1.8`. Program: `pinocchio 0.11.1` | `solana-nostd-keccak`, `rand` |
| no_std | Yes (verify). Signer needs std | Yes, no alloc (verify). Keypair is host-only | partly |
| Edition / MSRV | 2024 / 1.89 | 2024 / not stated | 2021 |
| Builds for SBF with our toolchain | **Yes**: `cargo-build-sbf 4.1.0` (solana-cli 4.1.2, platform-tools v1.54 = rustc 1.89.0), `--arch v0` and `--arch v3` | **Yes** (same bench program) | not tried |
| Official TS | `@blueshift-gg/solana-winternitz@0.3.0` (browser verify, Bun file signer) | none published | n/a |
| Audit | **None** ("Unaudited"). Large test suite, parity with `hash-sig` (0.2.0 `tests/hash-sig.json`). Lean proofs are promised for 0.4.0 | **None** ("Not formally audited (yet)") | n/a |

## 3. Security analysis (task 2)

### 3.1 Why 0.1.x is forgeable

0.1.x signs digest byte dᵢ as `H^(256−dᵢ)(skᵢ)`, and the verifier hashes dᵢ more times to reach `pkᵢ = H^256(skᵢ)`. Anyone holding one signature can hash any element k more times. That gives a valid element for d′ᵢ = dᵢ − k. So **every message whose keccak digest is bytewise ≤ the signed digest can be forged**, and with no checksum nothing stops it. The attacker grinds a free field of their own message, for example a fresh destination keypair. A random try succeeds with probability Π(dᵢ+1)/256. For a random signed digest E[log₂] = **−45.5 bits**, about 2^45 keccak calls (much less for lucky digests), which GPUs can do. Blueshift's `solana-winternitz-vault` example inherits this flaw.

### 3.2 Does each fixed scheme stop it?

| Scheme | Mechanism | Forgery needs |
|---|---|---|
| target-sum (0.2/0.3) | Every valid encoding has Σxᵢ = 297. If x′ ≠ x and both sum to 297, some x′ⱼ < xⱼ. A forger would have to walk chain j backwards, i.e. invert a P-keyed, position-tweaked 184-bit hash. | The **exact same** 36-digit vector x for a new (salt′, message′), a 144-bit preimage target: about 2^144 classical, about 2^72 Grover. |
| winterwallet checksum | Raising any bᵢ lowers C = Σ(255−bᵢ). With 2 base-256 digits, some checksum digit must go down, which needs inversion. | A second preimage of the truncated SHA-256 digest (N = 22 B → about 2^176 classical, about 2^88 Grover). |

**Both fix the 0.1.x forgery.**

### 3.3 Target-sum statistics and the salt

| Item | Value |
|---|---|
| P(36 uniform nibbles sum to 297) | **0.008979** (exact, by convolution) = 1 in **111.4** |
| Expected salt trials | 111.4 keccak calls (observed: max counter 637 over 200 cases) |
| Give-up bound | `MAX_TRIALS = 4096`. P(all miss) = **9.0 × 10⁻¹⁷** (2^−53.3) |
| Who picks the salt | **The signer.** It is bytes 0..21 of the signature and is hashed together with P, the leaf index and the digest. The verifier recomputes the encoding and rejects any sum ≠ 297 (this is the target-sum analogue of a bad checksum) |
| Crate behaviour | Random salt from `getrandom`. `SigningKey` persists `(message, salt)` so an exact retry reproduces the same signature. A failed sampling still spends the key |
| Thyris behaviour | **Deterministic salt** (HKDF of the epoch key, digest and counter, §4.4). Re-signing the same withdrawal in the browser yields a bit-identical signature, so no second signature can leak |
| Verifier work | Always Σ(15−xᵢ) = 540 − 297 = **243 chain steps** + 1 encode + 1 leaf hash = 245 keccak calls, independent of the message |
| Signer work | 540 steps keygen, 111 encodes + 297 steps per signature. TS (Node 24, noble): keygen 1.7 ms, sign 1.7 ms, verify 0.7 ms |

### 3.4 Other weaknesses

| Issue | `solana-winternitz` 0.3.0 | `winterwallet-core` 0.1.0 | Thyris mitigation |
|---|---|---|---|
| Key reuse (2 different digests) | Fatal. Two encodings reveal min(xᵢ, x′ᵢ) per chain, and the forger then grinds salts. This is practical | Fatal (classic W-OTS) | One digest per epoch key; "valid signature always rotates" (§7) |
| Re-signing the **same** digest | With a fresh random salt it gives a 2nd distinct signature, which is fatal | Deterministic, so safe | Deterministic salt (§4.4) |
| Hash truncation | Elements 184 bit, P 144 bit, salt 168 bit, digits 144 bit, chosen by DKKW25 eqs. (13)-(16). The crate test asserts the bounds for **kc = 128 classical / kq = 64 quantum** bits, L = 2^8 leaves, K = 2^12 trials. So the target is **64-bit PQ security** after proof losses (interpretation of kq **UNCONFIRMED** against the paper). No 20-byte truncation anywhere | Chain values full 256 bit. Digest truncated to N bytes (22 → 176 bit), with no randomizer | Accept for phase 1. Re-evaluate 0.4.0, which uses 32-B elements, before mainnet |
| Multi-target | Tweakable hash: P (per key), role, leaf, chain, position in every call, so no multi-target speed-up across keys or chains | No tweaks: preimage search over T published chain values gains a factor T (from 2^256, still ≥ 2^200 for any realistic T) | Unique P per (vault, epoch) via HKDF |
| Domain separation | Internal roles (chain 0, tree 1, message 2) and P. **App-level separation is the caller's job** (32-B digest in) | None internal. The caller passes tags | DST per action + program id + cluster + vault + epoch (§4.5) |
| Verify cost variance | Constant | Data-dependent (123 CU per step, see §5) | n/a |
| Malleability | A third party cannot make a 2nd valid signature on the same digest (needs inversion). The honest signer could with another salt | Unique | Never use signature bytes as an ID |
| Supply chain / churn | Unaudited, 3 weeks old. **0.4.0 PR (open) breaks all bytes and may yank 0.2/0.3** | Unaudited, dormant since 2026-04-27 | Vendor + shared vectors + differential tests |

## 4. Exact specification for `packages/pq` ↔ `thyris-vault` (task 3)

### 4.1 Constants

| Name | Value | Meaning |
|---|---|---|
| `H` | Keccak-256, original Keccak padding (`0x01`), **not** SHA3-256. `keccak("")` = `c5d24601…5d85a470` | all scheme hashes; noble `keccak_256`, Solana `sol_keccak256` |
| `CHAINS` (v) | 36 | chains, digits |
| `W_MAX` | 15 | top position (w = 4 bits) |
| `TARGET_SUM` (T) | 297 | required Σ digits |
| `N` | 23 | chain element / leaf bytes |
| `SALT_LEN` | 21 | |
| `P_LEN` | 18 | public parameter |
| `PK_LEN` | 41 | `leaf(23) ‖ P(18)` |
| `SIG_LEN` | 849 | `salt(21) ‖ σ₀(23) ‖ … ‖ σ₃₅(23)` |
| `MAX_TRIALS` | 4096 | salt search bound |
| leaf index | always 0 (one-time key) | appears as `u32be` in chain/tree tweaks and as `u32le` in the message tweak (inherited from hash-sig) |

### 4.2 Hash inputs (byte layouts)

| Hash | Input (concatenation) | Length | Output used |
|---|---|---|---|
| Encode | `salt(21) ‖ P(18) ‖ 0x02 ‖ 00 00 00 00 (u32le leaf 0) ‖ digest(32)` | 76 B | first 18 B → 36 digits |
| Chain step entering position k (1..15) of chain i (0..35) | `P(18) ‖ 0x00 ‖ 00 00 00 00 (u32be leaf 0) ‖ u8(i) ‖ u8(k) ‖ v(23)` | 48 B | `[0..23]` → new v |
| Leaf | `P(18) ‖ 0x01 ‖ 0x00 (level) ‖ 00 00 00 00 (u32be leaf 0) ‖ end₀(23) ‖ … ‖ end₃₅(23)` | 852 B | `[0..23]` → leaf |

Digit mapping: `xᵢ = (h[i >> 1] >> (4·(i & 1))) & 0x0F` for i = 0..35. Even i is the **low** nibble of byte i/2, odd i the high nibble. Accept iff Σxᵢ = 297.

### 4.3 Algorithms

```
walk(P, i, a, b, v):            for k in a+1 ..= b: v = H(P‖00‖00000000‖i‖k‖v)[0..23]; return v
keygen(chain_starts[36][23], P): endᵢ = walk(P, i, 0, 15, startᵢ); leaf = H(P‖01‖00‖00000000‖end₀‖…‖end₃₅)[0..23]; pk = leaf‖P
sign(digest):                   salt = first accepted (§4.4); x = encode(salt, P, digest);
                                σᵢ = walk(P, i, 0, xᵢ, startᵢ); sig = salt‖σ₀‖…‖σ₃₅
recover_leaf(P, sig, digest):   x = encode(sig[0..21], P, digest) or REJECT;
                                endᵢ = walk(P, i, xᵢ, 15, sig[21+23i .. 44+23i]); return leaf(ends)
verify(pk, digest, sig):        len(sig)==849 && len(pk)==41 && recover_leaf(pk[23..41], sig, digest) == pk[0..23]
```

### 4.4 Thyris key derivation (v1), aligned with the brief §4 `HKDF-SHA256(secret, "thyris/wots" ‖ vault ‖ i)`

| Value | Definition |
|---|---|
| `secret` | 32 random bytes from `crypto.getRandomValues`, the BIP-39 entropy of the 24 words. **Must not be derived from the ed25519 wallet key or a wallet signature**, or a quantum break of ed25519 recovers it |
| `epoch_key(e)` | `HKDF-SHA256(IKM = secret, salt = none (= 32 zero bytes), info = "thyris/wots" ‖ vault(32) ‖ u64le(e), L = 32)` |
| key material | `HKDF-Expand-SHA256(PRK = epoch_key, info = "thyris/wots/v1/key", L = 846)` = `chain_starts(36×23 = 828) ‖ P(18)`; chain i = bytes `[23i, 23i+23)` |
| `salt_c` | `HKDF-Expand-SHA256(PRK = epoch_key, info = "thyris/wots/v1/salt" ‖ digest(32) ‖ u32le(c), L = 21)`; use the smallest c in 0..4095 whose encoding sums to 297 |

Rust side: `hazmat::SecretKey::from_secrets(&chain_starts, P)` + `hazmat::sample_salt(P, 0, digest, fill)` with a counter-based `fill` + `sign_at_with_salt(0, digest, salt)`. This is exactly how the vector was produced.

### 4.5 Withdraw digest (32 B, input to the scheme)

```
digest = keccak256( "thyris/wots/v1/withdraw"        23 B ASCII
                  ‖ program_id                       32
                  ‖ cluster_id                       32  (compile-time constant per cluster, see §7)
                  ‖ vault                            32  (vault PDA)
                  ‖ u64le(epoch)                      8  (vault.epoch, read on chain, not from ix data)
                  ‖ u64le(amount)                     8  (lamports)
                  ‖ destination                      32
                  ‖ next_pq_pubkey                   41  (leaf‖P of key epoch+1)
                  ‖ u64le(expiry_slot) )              8   → preimage 216 B
```

Integers are little-endian u64. Other actions signed with the vault key (`close_vault`, `recovery_cancel`) must use their own tags (`"thyris/wots/v1/close"`, `"thyris/wots/v1/recovery_cancel"`) with the same field discipline.

### 4.6 Parity result

| Check | Result |
|---|---|
| Vector (Rust, `solana-winternitz =0.3.0`): epoch_key, chain_starts, P, pk, next pk, 216-B preimage, digest, salt counter (4), salt, x, 849-B signature | **all bit-for-bit equal** in TS |
| Negative cases (TS and Rust both reject): chain element flipped, altered message (amount+1), salt that misses the target sum (checksum analogue), foreign key (epoch+1 key, the same situation as a replay after rotation) | pass |
| 200 random (secret, vault, epoch, digest) cases generated in Rust | **200/200 identical** in TS |
| Upstream `tests/vectors.json` (4 cases) and `tests/sampled.json` + `winternitz.key` (OS-random key re-signed with the recorded salt) | pass |
| `@blueshift-gg/solana-winternitz@0.3.0` (`VerifyingKey.verify`) on our TS signature | accepts |
| On-chain: the vector verified inside the SBF program under mollusk | Ok, 35,337 CU |

Vector key values: pk `9e1c7867194a22c4936c7f5deb8b7d55a816bfc3c8a578d6c2dc40f3b9007758778e04f92430d5be91`, digest `274dacef…c13a734a`, salt `00db90f8b4abf9a892a0b39bcb75296c1c47ee4c07`. The `expiry_slot` 400,000,000 is test data and already in the past on mainnet (slot ~478M).

## 5. Compute units (task 4)

Setup: bench program built with `cargo-build-sbf 4.1.0` (default SBPF v0, also v3), run under `mollusk-svm 0.18.1` (Agave 4.4.2 runtime crates). The program does not use Anchor and takes no accounts.

| Instruction | CU (measured) | Notes |
|---|---:|---|
| noop baseline | 125 | entrypoint overhead |
| `solana-winternitz` 0.3.0 verify, 50 keys/digests | **35,100-35,112** (v0), 35,100-35,110 (v3) | constant by design |
| same, invalid signature | 35,111 | rejection costs the same |
| Thyris: keccak(216-B preimage) + verify (vector) | **35,337** | digest adds ~235 CU |
| `winterwallet-core` N = 22 verify, 50 msgs | min 260,624 / **avg 387,339** / max 480,179 | fit: 9,704 + 123·steps |
| `winterwallet-core` N = 32 verify, 50 msgs | min 421,818 / **avg 544,141** / max 672,738 | fit: 14,073 + 123·steps |
| winterwallet worst case (all digest bytes 0) | N=22: 5,865 steps → **~731k**; N=32: 8,415 steps → **~1.05M** | **estimate** from the exact linear fit |

Cross-check from syscall prices (Agave 4.4.2: keccak uses `sha256_base_cost` 85 + per slice `max(mem_op_base_cost 10, sha256_byte_cost 1 × ⌊len/2⌋)`):

| Hash | Slices | CU each | Count | Total |
|---|---|---:|---:|---:|
| chain step | 48 B | 85 + 24 = 109 | 243 | 26,487 |
| encode | 21, 18, 5, 32 B | 85 + 10+10+10+16 = 131 | 1 | 131 |
| leaf | 18, 6, 828 B | 85 + 10+10+414 = 519 | 1 | 519 |
| Thyris digest | 23, 193 B | 85 + 11 + 96 = 192 | 1 | 192 |
| **syscalls total** | | | | **27,329** |

The measured 35,337 means ≈8k CU of BPF copying and loop overhead. Versus limits: 35k is **2.5% of the 1.4M per-tx cap** and well under the brief's 1.2M split threshold, so **no multi-instruction verification is needed**. A full Anchor `withdraw_pq` (account checks, rotation write, System transfer CPI) should land at roughly 45-70k CU (**UNCONFIRMED**, not built). That is under the default 200k per-instruction budget, so `SetComputeUnitLimit` is optional.

## 6. Transaction size (task 5)

Sizes were computed with an exact wire-format calculator and cross-checked against `@solana/web3.js` `serialize()` on every case it could encode. Common parts: 1 ed25519 signature (fee payer), header 3, recent blockhash 32. Withdraw ix data = discriminator + 849 sig + 41 next pk + 8 amount + 8 expiry.

| Case (static keys) | ix data | Legacy B (spare) | v0 B (spare) | v0 + ALT{mint, token prog} |
|---|---:|---:|---:|---:|
| **SOL vault** (payer, vault, destination, system, program), Anchor 8-B disc, no CB ix | 914 | **1,183 (+49)** | **1,185 (+47)** | n/a |
| same, 32-B hashed root variant (+18 B P in data, §7.2) | 923 | 1,192 (+40) | 1,194 (+38) | n/a |
| SOL, + SetComputeUnitLimit | 914 | 1,223 (+9) | 1,225 (+7) | n/a |
| SOL, + SetComputeUnitPrice only | 914 | 1,227 (+5) | 1,229 (+3) | n/a |
| SOL, + both CB ix | 914 | 1,235 (**−3**) | 1,237 (**−5**) | n/a |
| SOL, + both CB ix, 1-B custom discriminator | 907 | 1,228 (+4) | 1,230 (+2) | n/a |
| SPL vault (vault, vault ATA, dest ATA, mint, token prog), no CB | 914 | 1,249 (−17) | 1,251 (−19) | 1,223 (+9) |
| SPL vault + SetComputeUnitPrice | 914 | 1,293 (−61) | 1,295 (−63) | 1,267 (−35) |

For comparison: `winterwallet` N=22 SOL withdraw is 1,093 B (fits), N=32 is 1,413 B (no). `solana-winternitz` 0.4.0 (1,177-B sig, 50-B pk) would be 1,520 B (no).

**Verdict:** the brief's SOL withdraw fits in one transaction, legacy or v0, with priority fee via `SetComputeUnitPrice` alone (1,227 B). There is no room for an extra account, a memo or both CB instructions with an 8-B discriminator. v0 is 2 B larger than legacy without ALTs and only helps with read-only, cluster-wide keys such as mint or token program. The program id and the destination (arbitrary per user) cannot go in a lookup table.

**Two-step `write_sig_chunk` fallback** (keep it in the design for SPL, larger messages, or 0.4.0):

| Step | Contents | Size |
|---|---|---|
| max chunk per write tx (buffer exists; keys payer, buffer, program; data 8 disc + u16 offset + chunk) | 1,018 B payload | 1,232 |
| max chunk when the same ix also creates the buffer (+system program) | 985 B payload | 1,232 |
| 0.3.0: tx1 `write_sig_chunk` create + write the whole 906-B payload (sig 849 + next pk 41 + amount + expiry) | **1 chunk** | 1,153 B |
| 0.3.0: tx2 `withdraw_pq` reads the buffer and closes it (SOL; data = 8-B disc) | | 309 B |
| 0.3.0: tx2 for an SPL vault + SetComputeUnitPrice | | 419 B |
| 0.4.0 (unreleased): 1,177 + 50 + 16 = 1,243 B payload | **2 chunks** (or 1 chunk + the tail inside the withdraw tx) | |

Buffer PDA suggestion: `["sig_buf", vault, epoch_le, payer]`. Binding the payer stops third parties from griefing the buffer. Contents need no access control because the signature authenticates them.

## 7. Recommendation and what Thyris adds (task 6)

### 7.1 Choice

Use the **`solana-winternitz` 0.3.0 one-time scheme**, frozen as specified in §4. Reasons:

- 849-B signature fits one SOL withdraw transaction.
- Constant ~35k CU.
- Tweakable-hash design from a peer-reviewed construction (DKKW25 / hash-sig).
- Zero on-chain dependencies.
- An official TS verifier exists for differential testing.

**Vendor** the verify path into `thyris-vault` (`primitives::{encode, Chain::walk, leaf_hash}` + `VerifyingKey::verify`, ≈120 LOC, MIT notice) and review it ourselves. Then `cargo-deny` can ban `solana-winternitz <0.2` outright, and an upstream yank or 0.4.0 cannot change our bytes. `packages/pq` is our own ~140-line implementation (like the scratch reference in Appendix A), depending only on `@noble/hashes` (keccak_256, sha256, hkdf).

Revisit before mainnet: if 0.4.0 ships (32-B elements, T = 388, ~24k CU, Lean-proven verifier, but a 1,177-B signature that forces the buffer path and ~2^20 salt trials, about 2.8 s in JS per our keccak timing), decide between staying on the frozen 0.3 bytes or migrating with an epoch-boundary key switch.

### 7.2 Thyris must add on top

| # | Requirement | Why |
|---|---|---|
| 1 | Withdraw digest exactly as §4.5: DST `thyris/wots/v1/withdraw`, program id, cluster id, vault, epoch (from account state), amount, destination, next pubkey, expiry_slot. One DST per action (`close`, `recovery_cancel`) | The scheme signs an opaque 32-B digest. Binding stops cross-action, cross-vault, cross-epoch and cross-deployment replay |
| 2 | `cluster_id`: programs cannot read the genesis hash, so either bake a per-cluster constant into the build (feature flag) or guarantee distinct program ids per cluster | A devnet signature must never be valid on mainnet if the same secret is reused |
| 3 | Store **`pq_pubkey: [u8; 41]`** (leaf‖P) in the vault; `next_pq_pubkey` is 41 B. Deviation from the brief's "hash of the public key": a 32-B `pq_root = keccak("thyris/wots/v1/pkroot" ‖ pk)` also works but costs +9 B of ix data (P must be supplied) and +1 hash | Smallest tx, uses the crate API directly |
| 4 | Rotate `pq_pubkey := next`, `epoch += 1` **in the same instruction, before any transfer/CPI**. Reject `next == current` and wrong lengths. Require exact ix data length | Brief R4; one key, one signature |
| 5 | **"A valid signature always consumes the key"**: if the signature verifies but the action cannot run (expired, insufficient free margin), still rotate and return `Ok` without moving funds (emit an event), rather than erroring (an error reverts the rotation) | Otherwise a leaked-but-unlanded signature would force the user to sign a different message under the same key, which is forgeable (§3.4) |
| 6 | Browser: deterministic salt (§4.4). Persist "epoch e signed digest D" in IndexedDB and refuse a different digest for epoch e until the chain shows epoch > e. The UI re-submits the same signature to burn an expired one | Same digest gives an identical signature, which is safe; a different digest under the same key is fatal |
| 7 | Secret is independent of the ed25519 wallet (random 32 B / BIP-39, per brief). Never derive it from `signMessage` | PQ property |
| 8 | Parse the 849-B signature zero-copy from ix data (`ref_from_bytes`-style), not via Borsh into a stack array | 4 KiB SBF stack frame, CU |
| 9 | Shared tests in both CI pipelines: `winternitz-vector.json` + upstream `vectors.json` (Rust `cargo test`, TS vitest), plus a differential fuzz (vendored verifier vs crate `=0.3.0` vs TS vs `@blueshift-gg/solana-winternitz@0.3.0`). Negative tests: altered message, foreign key, replay after rotation, target-sum miss | Brief §4 parity requirement |
| 10 | Optional: 1-byte custom Anchor discriminator for `withdraw_pq` (**UNCONFIRMED** in anchor 1.2.2), or drop `SetComputeUnitLimit` | Tx headroom |

## 8. Open / unconfirmed

| Item | Status |
|---|---|
| `solana-winternitz` 0.4.0 | **Open PR #5** (created 2026-12-04, pushed 2026-12-06), unreleased: 32-B elements, T = 388 (152 verify steps), 1,177-B signature, ~24k CU, seed-derived keys (`"solana-winternitz/derive"`), Lean-proven verifier, "lets every older version be yanked". Details from the PR text only. **UNCONFIRMED** until released |
| kq = 64 meaning | The crate's parameter test uses kc = 128, kq = 64. Mapping to DKKW25's quantum security claim not re-derived from the paper. **UNCONFIRMED** |
| Anchor 1.2.2 build with the vendored or crate verifier | Not built. Plain `cargo build-sbf` works and the crate has no Solana deps, so low risk. **UNCONFIRMED** |
| Full `withdraw_pq` CU | 45-70k estimate. **UNCONFIRMED** |
| SBPF v3 on mainnet | Measured both; v0 numbers are the baseline. Mainnet v3 deployability **UNCONFIRMED** |
| Future syscall repricing (keccak) | Would scale the 26.5k syscall part linearly |
| Upstream issue #1 | mollusk-svm bump for Agave 4.3 crates. Irrelevant to us; we used mollusk 0.18.1 |

## 9. Reproduce (scratchpad, not in repo)

| Path (scratchpad `/private/tmp/claude-501/s/035023177965/scratchpad/`) | What |
|---|---|
| `dl/` | crate tarballs (0.1.1, 0.2.0, 0.3.0, winterwallet*), GitHub clones |
| `wots-bench/program/src/lib.rs` | SBF bench program (tags: noop, raw verify, Thyris digest+verify, winterwallet N=32/N=22) |
| `wots-bench/host/src/main.rs` | `wots_host vector <out>`, `batch <out>`, `bench <elf>` (mollusk) |
| `wots-bench/ts/thyris-wots.ts`, `parity.ts`, `batch.ts`, `perf.ts`, `txcalc.ts`, `buf.ts` | TS reference, parity checks, timings, tx sizes |

```
cargo build-sbf --manifest-path wots-bench/program/Cargo.toml        # v0 (add --arch v3)
cargo run --release -p wots_host -- vector vector.json && … batch batch.json && … bench target/deploy/wots_bench
node wots-bench/ts/parity.ts vector.json <crate>/tests/vectors.json <crate>/tests/winternitz.key <crate>/tests/sampled.json
node wots-bench/ts/batch.ts batch.json
```

## Appendix A: TS reference (verified against the vector)

```ts
import { keccak_256 } from '@noble/hashes/sha3.js';
import { sha256 } from '@noble/hashes/sha2.js';
import { hkdf, expand } from '@noble/hashes/hkdf.js';

const CHAINS = 36, W_MAX = 15, TARGET_SUM = 297, N = 23, SALT_LEN = 21, P_LEN = 18, PK_LEN = 41, SIG_LEN = 849, MAX_TRIALS = 4096;
const te = new TextEncoder();
const INFO_EPOCH = te.encode('thyris/wots'), INFO_KEY = te.encode('thyris/wots/v1/key'), INFO_SALT = te.encode('thyris/wots/v1/salt');
const cat = (...p: Uint8Array[]) => { const o = new Uint8Array(p.reduce((n, x) => n + x.length, 0)); let i = 0; for (const x of p) { o.set(x, i); i += x.length; } return o; };
const u32le = (n: number) => { const b = new Uint8Array(4); new DataView(b.buffer).setUint32(0, n, true); return b; };
const u64le = (n: bigint) => { const b = new Uint8Array(8); new DataView(b.buffer).setBigUint64(0, n, true); return b; };

export function encode(salt: Uint8Array, P: Uint8Array, digest: Uint8Array) {
  const d = keccak_256(cat(salt, P, Uint8Array.of(2, 0, 0, 0, 0), digest));
  const x = new Uint8Array(CHAINS); let sum = 0;
  for (let i = 0; i < CHAINS; i++) { x[i] = (d[i >> 1]! >> ((i & 1) * 4)) & 15; sum += x[i]!; }
  return sum === TARGET_SUM ? x : undefined;
}
export function walk(P: Uint8Array, i: number, from: number, to: number, v: Uint8Array) {
  const buf = new Uint8Array(48); buf.set(P, 0); buf[23] = i; buf.set(v, 25);   // [18]=0x00 role, [19..23)=u32be 0
  for (let j = from; j < to; j++) { buf[24] = j + 1; buf.set(keccak_256(buf).subarray(0, N), 25); }
  return buf.slice(25);
}
export const leafHash = (P: Uint8Array, ends: Uint8Array[]) => keccak_256(cat(P, Uint8Array.of(1, 0, 0, 0, 0, 0), ...ends)).slice(0, N);
export function verify(pk: Uint8Array, digest: Uint8Array, sig: Uint8Array): boolean {
  if (pk.length !== PK_LEN || sig.length !== SIG_LEN || digest.length !== 32) return false;
  const P = pk.subarray(N), x = encode(sig.subarray(0, SALT_LEN), P, digest);
  if (!x) return false;
  const ends = Array.from({ length: CHAINS }, (_, i) => walk(P, i, x[i]!, W_MAX, sig.subarray(SALT_LEN + i * N, SALT_LEN + (i + 1) * N)));
  const leaf = leafHash(P, ends); let d = 0; for (let i = 0; i < N; i++) d |= leaf[i]! ^ pk[i]!; return d === 0;
}
export function deriveKey(secret: Uint8Array, vault: Uint8Array, epoch: bigint) {
  const epochKey = hkdf(sha256, secret, undefined, cat(INFO_EPOCH, vault, u64le(epoch)), 32);
  const okm = expand(sha256, epochKey, INFO_KEY, CHAINS * N + P_LEN);
  const starts = okm.slice(0, CHAINS * N), P = okm.slice(CHAINS * N);
  const ends = Array.from({ length: CHAINS }, (_, i) => walk(P, i, 0, W_MAX, starts.subarray(i * N, (i + 1) * N)));
  return { epochKey, starts, P, pk: cat(leafHash(P, ends), P) };
}
export function sign(key: ReturnType<typeof deriveKey>, digest: Uint8Array): Uint8Array {
  for (let c = 0; c < MAX_TRIALS; c++) {
    const salt = expand(sha256, key.epochKey, cat(INFO_SALT, digest, u32le(c)), SALT_LEN);
    const x = encode(salt, key.P, digest);
    if (x) return cat(salt, ...Array.from({ length: CHAINS }, (_, i) => walk(key.P, i, 0, x[i]!, key.starts.subarray(i * N, (i + 1) * N))));
  }
  throw new Error('salt search exhausted');
}
```
