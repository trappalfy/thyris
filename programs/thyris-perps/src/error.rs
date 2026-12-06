use anchor_lang::prelude::*;

#[error_code]
pub enum PerpsError {
    #[msg("Math overflow or invalid math input")]
    Math,
    #[msg("Protocol parameters failed validation")]
    InvalidParams,
    #[msg("Signer is not the program upgrade authority")]
    NotUpgradeAuthority,
    #[msg("Signer is not the config admin")]
    NotAdmin,
    #[msg("New positions are paused")]
    OpensPaused,
    #[msg("Protocol is paused: only closes work")]
    AllPaused,
    #[msg("PumpSwap pool account is invalid")]
    InvalidPool,
    #[msg("PumpSwap pool is not the canonical pool for this mint")]
    NotCanonicalPool,
    #[msg("PumpSwap pool quote mint is not WSOL")]
    QuoteNotWsol,
    #[msg("PumpSwap pool is a mayhem-mode pool")]
    MayhemPool,
    #[msg("PumpSwap pool layout is not understood (unknown size or non-zero tail)")]
    PoolLayoutUnclear,
    #[msg("Pool token account is invalid")]
    InvalidPoolVault,
    #[msg("Base mint is invalid or has a forbidden Token-2022 extension or authority")]
    InvalidMint,
    #[msg("Pool liquidity is below the listing threshold")]
    ListingLiquidityTooLow,
    #[msg("Account does not match the market")]
    MarketMismatch,
    #[msg("Market does not allow this action in its current status")]
    MarketStatus,
    #[msg("Price sample for this slot already exists")]
    SampleExists,
    #[msg("Not enough price history for a TWAP")]
    NoOracle,
    #[msg("Oracle is stale or spot deviates from TWAP: opens wait")]
    OracleNotReady,
    #[msg("Vault account is invalid")]
    InvalidVault,
    #[msg("Vault is in recovery: no new positions")]
    VaultInRecovery,
    #[msg("Signer is not the vault owner wallet")]
    NotOwner,
    #[msg("Collateral is out of bounds")]
    CollateralOutOfBounds,
    #[msg("Leverage is not allowed for this market")]
    LeverageTooHigh,
    #[msg("Open would exceed a pool limit (OI, side, or net exposure)")]
    LimitExceeded,
    #[msg("Position does not exist or does not match")]
    PositionMismatch,
    #[msg("Request kind does not allow this action")]
    WrongRequestKind,
    #[msg("Request cannot be fulfilled before MIN_DELAY_SLOTS")]
    TooEarly,
    #[msg("Request expired; use cancel_expired")]
    RequestExpired,
    #[msg("Request has not expired yet")]
    NotExpired,
    #[msg("Escrow does not hold the recorded collateral")]
    EscrowUnderfunded,
    #[msg("Trigger level not reached")]
    NotTriggered,
    #[msg("Position is not liquidatable")]
    NotLiquidatable,
    #[msg("Position is liquidatable: use liquidate")]
    UseLiquidate,
    #[msg("No auto-close condition holds")]
    NothingToClose,
    #[msg("Invalid fraction")]
    InvalidFraction,
    #[msg("Invalid price")]
    InvalidPrice,
    #[msg("Size is too small to open")]
    SizeTooSmall,
    #[msg("Pool cannot cover this payout")]
    PoolInsolvent,
    #[msg("Remaining accounts must list every market with open interest, sorted by key")]
    BadMarketList,
    #[msg("LP amount is zero or too small")]
    LpAmount,
    #[msg("LP withdrawal exceeds the unlocked part of the pool")]
    LpWithdrawLocked,
    #[msg("Nothing to collect")]
    NothingToCollect,
    #[msg("Destination does not match the stored address")]
    WrongDestination,
    #[msg("Signer is neither the lister nor the admin")]
    NotLister,
    #[msg("Signer is not the pending admin")]
    NotPendingAdmin,
    #[msg("Vault is closed")]
    VaultClosed,
    #[msg("TP/SL were set in this slot: auto_close waits for the next slot")]
    TriggerJustSet,
}
