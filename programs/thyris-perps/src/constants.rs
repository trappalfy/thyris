use anchor_lang::prelude::*;

pub const CONFIG_SEED: &[u8] = b"config";
pub const POOL_SEED: &[u8] = b"pool";
pub const LP_MINT_SEED: &[u8] = b"lp_mint";
pub const MARKET_SEED: &[u8] = b"market";
pub const PRICES_SEED: &[u8] = b"prices";
pub const REQUEST_SEED: &[u8] = b"request";
pub const POSITION_SEED: &[u8] = b"position";

/// thyris-vault program id. Must equal `thyris_vault::ID` (checked by the integration tests).
/// thyris-perps never CPIs into the vault; it only reads vault accounts and credits lamports to them.
pub const VAULT_PROGRAM_ID: Pubkey = pubkey!("ABG2Hc9LBKNARVyaBNE9kUjoz1HSXnHfjJvouxxy1njq");
/// Seed thyris-vault uses for vault PDAs: ["vault", owner_wallet, [index]].
pub const VAULT_SEED: &[u8] = b"vault";

/// tLP decimals (1 share = 1 lamport at the first deposit).
pub const LP_DECIMALS: u8 = 9;

/// E9 fraction for a full close.
pub const FULL_E9: u64 = 1_000_000_000;
