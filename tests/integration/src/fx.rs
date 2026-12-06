//! Mainnet PumpSwap fixtures (read-only getMultipleAccounts snapshots) and synthesized variants.
use anchor_lang::prelude::Pubkey;
use base64::Engine;
use solana_account::Account;
use std::str::FromStr;

pub const FIXTURES: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../programs/thyris-perps/tests/fixtures");

#[derive(Clone, Debug)]
pub struct PoolFx {
    pub pool: Pubkey,
    pub base_vault: Pubkey,
    pub quote_vault: Pubkey,
    pub mint: Pubkey,
}

pub struct FixtureFile {
    pub accounts: Vec<(Pubkey, Account)>,
    pub pools: Vec<PoolFx>,
}

pub fn pk(s: &str) -> Pubkey {
    Pubkey::from_str(s).unwrap()
}

pub fn load(name: &str) -> FixtureFile {
    let path = format!("{FIXTURES}/{name}");
    let v: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(&path).expect("fixture")).unwrap();
    let mut accounts = vec![];
    for (k, a) in v["accounts"].as_object().unwrap() {
        let data = base64::engine::general_purpose::STANDARD.decode(a["data"].as_str().unwrap()).unwrap();
        accounts.push((
            pk(k),
            Account {
                lamports: a["lamports"].as_u64().unwrap(),
                data,
                owner: pk(a["owner"].as_str().unwrap()),
                executable: a["executable"].as_bool().unwrap_or(false),
                rent_epoch: 0,
            },
        ));
    }
    let pools = match v.get("pools") {
        Some(ps) => ps
            .as_array()
            .unwrap()
            .iter()
            .map(|p| PoolFx {
                pool: pk(p["pool"].as_str().unwrap()),
                base_vault: pk(p["base_vault"].as_str().unwrap()),
                quote_vault: pk(p["quote_vault"].as_str().unwrap()),
                mint: pk(p["base_mint"].as_str().unwrap()),
            })
            .collect(),
        None => {
            // single-pool files: decode pool -> vaults -> mint from the pool account itself
            let pool = accounts.iter().find(|(_, a)| a.owner == thyris_perps::pumpswap::PUMPSWAP_PROGRAM_ID).unwrap();
            let d = &pool.1.data;
            let key = |o: usize| Pubkey::new_from_array(d[o..o + 32].try_into().unwrap());
            vec![PoolFx { pool: pool.0, base_vault: key(139), quote_vault: key(171), mint: key(43) }]
        }
    };
    FixtureFile { accounts, pools }
}

pub fn token_amount(a: &Account) -> u64 {
    u64::from_le_bytes(a.data[64..72].try_into().unwrap())
}

pub fn set_token_amount(a: &mut Account, amount: u64) {
    a.data[64..72].copy_from_slice(&amount.to_le_bytes());
}
