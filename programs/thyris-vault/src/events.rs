use crate::wots::PK_LEN;
use anchor_lang::prelude::*;

/// Outcome codes of Winternitz-signed actions. A valid signature always rotates the key;
/// anything other than EXECUTED means no funds moved.
pub const OUTCOME_EXECUTED: u8 = 0;
pub const OUTCOME_EXPIRED: u8 = 1;
/// destination is the vault itself, executable, or not writable
pub const OUTCOME_BAD_DESTINATION: u8 = 2;
pub const OUTCOME_INSUFFICIENT_BALANCE: u8 = 3;
/// destination would not be rent-exempt after the transfer
pub const OUTCOME_DESTINATION_RENT: u8 = 4;
/// recovery_cancel when no recovery is running
pub const OUTCOME_NOTHING_TO_CANCEL: u8 = 5;

#[event]
pub struct VaultOpened {
    pub vault: Pubkey,
    pub owner_wallet: Pubkey,
    pub index: u8,
    pub pq_pubkey: [u8; PK_LEN],
}

#[event]
pub struct Deposited {
    pub vault: Pubkey,
    pub from: Pubkey,
    pub amount: u64,
    pub balance: u64,
}

/// action: 0 open, 1 increase, 2 limit open
#[event]
pub struct TransferredToPerps {
    pub vault: Pubkey,
    pub request: Pubkey,
    pub action: u8,
    pub amount: u64,
    pub balance: u64,
}

#[event]
pub struct PqWithdrawal {
    pub vault: Pubkey,
    pub destination: Pubkey,
    pub amount: u64,
    /// epoch whose key signed
    pub epoch: u64,
    pub new_epoch: u64,
    pub outcome: u8,
    pub balance: u64,
}

#[event]
pub struct VaultClosed {
    pub vault: Pubkey,
    pub destination: Pubkey,
    /// lamports sent (0 unless outcome == EXECUTED)
    pub amount: u64,
    pub epoch: u64,
    pub outcome: u8,
}

#[event]
pub struct RecoveryStarted {
    pub vault: Pubkey,
    pub started_at: i64,
    pub unlock_at: i64,
}

#[event]
pub struct RecoveryCancelled {
    pub vault: Pubkey,
    pub epoch: u64,
    pub new_epoch: u64,
    pub outcome: u8,
}

#[event]
pub struct RecoveryFinished {
    pub vault: Pubkey,
    pub owner_wallet: Pubkey,
    pub amount: u64,
}
