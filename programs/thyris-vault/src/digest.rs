//! Messages signed with the vault key (docs/phase0/winternitz.md §4.5). Byte-identical to
//! packages/pq/src/digest.ts. Every digest binds the action tag, program id, cluster id, vault and
//! the vault's current epoch (read from the account, never from instruction data).

use crate::wots::PK_LEN;

pub const TAG_WITHDRAW: &[u8] = b"thyris/wots/v1/withdraw";
pub const TAG_CLOSE: &[u8] = b"thyris/wots/v1/close";
pub const TAG_RECOVERY_CANCEL: &[u8] = b"thyris/wots/v1/recovery_cancel";

/// keccak256("thyris/cluster/mainnet-beta"), the default build.
pub const CLUSTER_ID_MAINNET: [u8; 32] = hex32(b"5cb6b68d514a15449df3514690f69ac81b9e0312b1ec7894e36fa09ff2f8dbde");
/// keccak256("thyris/cluster/localnet"), with `--features localnet`.
pub const CLUSTER_ID_LOCALNET: [u8; 32] = hex32(b"909e09ea9e60cad16f12c4e94a0e84e2bab89177e90ee9616daee31024559a2a");

/// Compiled-in cluster id. Programs cannot read the genesis hash, so a per-cluster build constant
/// keeps a signature for one deployment from being valid on another (winternitz.md §7.2 #2).
#[cfg(not(feature = "localnet"))]
pub const CLUSTER_ID: [u8; 32] = CLUSTER_ID_MAINNET;
#[cfg(feature = "localnet")]
pub const CLUSTER_ID: [u8; 32] = CLUSTER_ID_LOCALNET;

const fn hex32(s: &[u8; 64]) -> [u8; 32] {
    const fn nib(c: u8) -> u8 {
        match c {
            b'0'..=b'9' => c - b'0',
            b'a'..=b'f' => c - b'a' + 10,
            _ => panic!("bad hex"),
        }
    }
    let mut out = [0u8; 32];
    let mut i = 0;
    while i < 32 {
        out[i] = (nib(s[2 * i]) << 4) | nib(s[2 * i + 1]);
        i += 1;
    }
    out
}

#[inline(always)]
fn keccak(parts: &[&[u8]]) -> [u8; 32] {
    solana_keccak_hasher::hashv(parts).to_bytes()
}

/// tag ‖ program_id ‖ cluster_id ‖ vault ‖ u64le(epoch) ‖ u64le(amount) ‖ destination ‖ next_pk(41) ‖ u64le(expiry_slot)
#[allow(clippy::too_many_arguments)]
pub fn withdraw_digest(
    program_id: &[u8; 32],
    cluster_id: &[u8; 32],
    vault: &[u8; 32],
    epoch: u64,
    amount: u64,
    destination: &[u8; 32],
    next_pk: &[u8; PK_LEN],
    expiry_slot: u64,
) -> [u8; 32] {
    keccak(&[
        TAG_WITHDRAW,
        program_id,
        cluster_id,
        vault,
        &epoch.to_le_bytes(),
        &amount.to_le_bytes(),
        destination,
        next_pk,
        &expiry_slot.to_le_bytes(),
    ])
}

/// tag ‖ program_id ‖ cluster_id ‖ vault ‖ u64le(epoch) ‖ destination ‖ next_pk(41) ‖ u64le(expiry_slot)
pub fn close_digest(
    program_id: &[u8; 32],
    cluster_id: &[u8; 32],
    vault: &[u8; 32],
    epoch: u64,
    destination: &[u8; 32],
    next_pk: &[u8; PK_LEN],
    expiry_slot: u64,
) -> [u8; 32] {
    keccak(&[TAG_CLOSE, program_id, cluster_id, vault, &epoch.to_le_bytes(), destination, next_pk, &expiry_slot.to_le_bytes()])
}

/// tag ‖ program_id ‖ cluster_id ‖ vault ‖ u64le(epoch) ‖ next_pk(41) ‖ u64le(expiry_slot)
pub fn recovery_cancel_digest(
    program_id: &[u8; 32],
    cluster_id: &[u8; 32],
    vault: &[u8; 32],
    epoch: u64,
    next_pk: &[u8; PK_LEN],
    expiry_slot: u64,
) -> [u8; 32] {
    keccak(&[TAG_RECOVERY_CANCEL, program_id, cluster_id, vault, &epoch.to_le_bytes(), next_pk, &expiry_slot.to_le_bytes()])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn cluster_ids_are_keccak_of_names() {
        assert_eq!(keccak(&[b"thyris/cluster/mainnet-beta"]), CLUSTER_ID_MAINNET);
        assert_eq!(keccak(&[b"thyris/cluster/localnet"]), CLUSTER_ID_LOCALNET);
        #[cfg(not(feature = "localnet"))]
        assert_eq!(CLUSTER_ID, CLUSTER_ID_MAINNET);
    }
}
