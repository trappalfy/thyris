//! One-time target-sum Winternitz verification, vendored from `solana-winternitz` 0.3.0
//! (`primitives::{encode, Chain::walk, leaf_hash}` + `VerifyingKey::verify`, leaf index 0).
//! Byte layouts: docs/phase0/winternitz.md §4. Differential-tested against the crate `=0.3.0`
//! (dev-dependency only) and the TS signer in packages/pq.
//!
//! Original work: https://github.com/blueshift-gg/solana-winternitz (commit 9f55ff1), MIT License,
//! Copyright (c) Blueshift (L0STE). The MIT notice:
//!
//! > Permission is hereby granted, free of charge, to any person obtaining a copy of this software
//! > and associated documentation files (the "Software"), to deal in the Software without
//! > restriction, including without limitation the rights to use, copy, modify, merge, publish,
//! > distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the
//! > Software is furnished to do so, subject to the following conditions: The above copyright
//! > notice and this permission notice shall be included in all copies or substantial portions of
//! > the Software. THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
//! > IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A
//! > PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE
//! > LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
//! > OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS
//! > IN THE SOFTWARE.
//!
//! Only the verify path is here; signing lives in the browser (packages/pq).

/// Message chains (one per nibble of 18 hash bytes).
pub const CHAINS: usize = 36;
/// Top chain position (w = 4 bits).
pub const W_MAX: u8 = 15;
/// Every valid encoding sums to this (target-sum rule, replaces the checksum).
pub const TARGET_SUM: u16 = 297;
/// Chain element / leaf length.
pub const N: usize = 23;
pub const SALT_LEN: usize = 21;
/// Public parameter P.
pub const P_LEN: usize = 18;
/// leaf(23) ‖ P(18)
pub const PK_LEN: usize = N + P_LEN;
/// salt(21) ‖ σ0(23) ‖ … ‖ σ35(23)
pub const SIG_LEN: usize = SALT_LEN + CHAINS * N;

const ROLE_CHAIN: u8 = 0;
const ROLE_TREE: u8 = 1;
const ROLE_MESSAGE: u8 = 2;

#[inline(always)]
fn hashv(parts: &[&[u8]]) -> [u8; 32] {
    solana_keccak_hasher::hashv(parts).to_bytes()
}

/// 36 low-nibble-first digits of keccak(salt ‖ P ‖ 0x02 ‖ u32le(0) ‖ digest), or None if they miss the target sum.
pub fn encode(salt: &[u8], p: &[u8], digest: &[u8; 32]) -> Option<[u8; CHAINS]> {
    let h = hashv(&[salt, p, &[ROLE_MESSAGE, 0, 0, 0, 0], digest]);
    let mut x = [0u8; CHAINS];
    let mut sum: u16 = 0;
    for (i, xi) in x.iter_mut().enumerate() {
        *xi = (h[i / 2] >> (4 * (i % 2))) & 0x0f;
        sum += *xi as u16;
    }
    (sum == TARGET_SUM).then_some(x)
}

/// Walk every chain from the signed position to the top and hash the 36 ends into the leaf.
fn recover_leaf(p: &[u8], sig: &[u8; SIG_LEN], x: &[u8; CHAINS]) -> [u8; 32] {
    // P(18) ‖ role 0x00 ‖ u32be(leaf 0) ‖ chain i ‖ position k ‖ value(23) = 48 bytes, one syscall slice per step
    let mut buf = [0u8; P_LEN + 7 + N];
    buf[..P_LEN].copy_from_slice(p);
    buf[P_LEN] = ROLE_CHAIN;
    let mut ends = [0u8; CHAINS * N];
    for i in 0..CHAINS {
        buf[P_LEN + 5] = i as u8;
        buf[P_LEN + 7..].copy_from_slice(&sig[SALT_LEN + i * N..SALT_LEN + (i + 1) * N]);
        let mut k = x[i];
        while k < W_MAX {
            buf[P_LEN + 6] = k + 1;
            let h = hashv(&[&buf]);
            buf[P_LEN + 7..].copy_from_slice(&h[..N]);
            k += 1;
        }
        ends[i * N..(i + 1) * N].copy_from_slice(&buf[P_LEN + 7..]);
    }
    // P ‖ role 0x01 ‖ level 0 ‖ u32be(leaf 0) ‖ ends
    hashv(&[p, &[ROLE_TREE, 0, 0, 0, 0, 0], &ends])
}

/// Verify a one-time signature over a 32-byte digest against `pk = leaf ‖ P`.
pub fn verify(pk: &[u8; PK_LEN], digest: &[u8; 32], sig: &[u8; SIG_LEN]) -> bool {
    let p = &pk[N..];
    let x = match encode(&sig[..SALT_LEN], p, digest) {
        Some(x) => x,
        None => return false,
    };
    let leaf = recover_leaf(p, sig, &x);
    let mut diff = 0u8;
    for i in 0..N {
        diff |= leaf[i] ^ pk[i];
    }
    diff == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sizes() {
        assert_eq!(PK_LEN, 41);
        assert_eq!(SIG_LEN, 849);
        assert_eq!(hex(&hashv(&[])), "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470");
    }

    fn hex(b: &[u8]) -> String {
        b.iter().map(|x| format!("{x:02x}")).collect()
    }
}
