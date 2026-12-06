use anchor_lang::prelude::*;

#[error_code]
pub enum VaultError {
    #[msg("Winternitz signature does not verify against the vault key and this message")]
    InvalidSignature,
    #[msg("next_pq_pubkey must differ from the current key")]
    SameKey,
    #[msg("Public key is empty")]
    InvalidPqKey,
    #[msg("Recovery is active: no new positions")]
    RecoveryActive,
    #[msg("Recovery is not active")]
    RecoveryNotActive,
    #[msg("Recovery delay has not passed")]
    RecoveryLocked,
    #[msg("Amount exceeds the vault's free balance")]
    InsufficientBalance,
    #[msg("Amount must be positive")]
    ZeroAmount,
    #[msg("The perps escrow does not match this transfer")]
    InvalidEscrow,
    #[msg("Vault is closed")]
    VaultClosed,
}
