//! Shared helpers for the LiteSVM integration tests of thyris-vault + thyris-perps.
//! Everything runs in-process (LiteSVM); nothing touches a real cluster.
//! The programs are loaded from target/deploy (run `anchor build` first).
#![allow(clippy::too_many_arguments)]

pub mod fx;
pub mod pq;

pub use anchor_lang::prelude::Pubkey;
pub use anchor_lang::{AccountDeserialize, AnchorDeserialize, Discriminator, InstructionData, ToAccountMetas};
pub use litesvm::types::{FailedTransactionMetadata, TransactionMetadata};
pub use litesvm::LiteSVM;
pub use solana_account::Account;
pub use solana_instruction::{AccountMeta, Instruction};
pub use solana_keypair::Keypair;
pub use solana_signer::Signer;
pub use thyris_math as m;

use base64::Engine;
use solana_clock::Clock;
use solana_transaction::Transaction;
use thyris_perps::state as ps;

pub const ROOT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");
pub const SOL: u64 = 1_000_000_000;
pub const START_SLOT: u64 = 478_262_894;
pub const START_TS: i64 = 1_796_000_000;
pub const SYSTEM: Pubkey = Pubkey::new_from_array([0; 32]);
pub const TOKEN: Pubkey = thyris_perps::pumpswap::TOKEN_PROGRAM_ID;
pub const LOADER_UPGRADEABLE: Pubkey = anchor_lang::prelude::pubkey!("BPFLoaderUpgradeab1e11111111111111111111111");
pub const ERROR_OFFSET: u32 = 6000;

pub type TxResult = Result<TransactionMetadata, Box<FailedTransactionMetadata>>;

pub fn so_path(name: &str) -> String {
    let p = format!("{ROOT}/target/deploy/{name}.so");
    assert!(std::path::Path::new(&p).exists(), "{p} missing: run `anchor build` at the repo root first");
    p
}

// ------------------------------------------------------------------ PDAs

pub fn pda(seeds: &[&[u8]], program: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(seeds, program).0
}
pub fn config_pda() -> Pubkey {
    pda(&[b"config"], &thyris_perps::ID)
}
pub fn pool_pda() -> Pubkey {
    pda(&[b"pool"], &thyris_perps::ID)
}
pub fn lp_mint_pda() -> Pubkey {
    pda(&[b"lp_mint"], &thyris_perps::ID)
}
pub fn market_pda(mint: &Pubkey) -> Pubkey {
    pda(&[b"market", mint.as_ref()], &thyris_perps::ID)
}
pub fn prices_pda(market: &Pubkey) -> Pubkey {
    pda(&[b"prices", market.as_ref()], &thyris_perps::ID)
}
pub fn request_pda(vault: &Pubkey, id: u64) -> Pubkey {
    pda(&[b"request", vault.as_ref(), &id.to_le_bytes()], &thyris_perps::ID)
}
pub fn position_pda(vault: &Pubkey, market: &Pubkey, side: ps::Side) -> Pubkey {
    pda(&[b"position", vault.as_ref(), market.as_ref(), &[side.seed()]], &thyris_perps::ID)
}
pub fn vault_pda(owner: &Pubkey, index: u8) -> Pubkey {
    pda(&[b"vault", owner.as_ref(), &[index]], &thyris_vault::ID)
}

// ------------------------------------------------------------------ errors and events

pub fn custom_code(f: &FailedTransactionMetadata) -> Option<u32> {
    use solana_transaction_error_shim::*;
    custom_of(&f.err)
}

mod solana_transaction_error_shim {
    pub fn custom_of(e: &impl std::fmt::Debug) -> Option<u32> {
        // TransactionError::InstructionError(idx, InstructionError::Custom(code)) -> code
        let s = format!("{e:?}");
        let i = s.find("Custom(")?;
        s[i + 7..].split(')').next()?.parse().ok()
    }
}

pub fn perr(e: thyris_perps::PerpsError) -> u32 {
    ERROR_OFFSET + e as u32
}
pub fn verr(e: thyris_vault::VaultError) -> u32 {
    ERROR_OFFSET + e as u32
}
pub fn aerr(e: anchor_lang::error::ErrorCode) -> u32 {
    e as u32
}

#[track_caller]
pub fn expect_err(r: TxResult, code: u32) -> Box<FailedTransactionMetadata> {
    match r {
        Ok(m) => panic!("expected error {code}, got success. logs:\n{}", m.logs.join("\n")),
        Err(f) => {
            let got = custom_code(&f);
            assert_eq!(got, Some(code), "wrong error {:?} (want {code}); logs:\n{}", f.err, f.meta.logs.join("\n"));
            f
        }
    }
}

#[track_caller]
pub fn expect_fail(r: TxResult) -> Box<FailedTransactionMetadata> {
    match r {
        Ok(m) => panic!("expected failure, got success. logs:\n{}", m.logs.join("\n")),
        Err(f) => f,
    }
}

/// Anchor `emit!` events of type E from the program logs.
pub fn events<E: anchor_lang::Event + AnchorDeserialize>(m: &TransactionMetadata) -> Vec<E> {
    let mut out = vec![];
    for l in &m.logs {
        if let Some(b) = l.strip_prefix("Program data: ") {
            if let Ok(d) = base64::engine::general_purpose::STANDARD.decode(b) {
                if d.len() >= 8 && &d[..8] == E::DISCRIMINATOR {
                    out.push(E::try_from_slice(&d[8..]).unwrap());
                }
            }
        }
    }
    out
}

// ------------------------------------------------------------------ environment

pub struct Env {
    pub svm: LiteSVM,
    pub admin: Keypair,
    pub treasury: Pubkey,
    pub keeper: Keypair,
    pub slot: u64,
    pub ts: i64,
    pub params: m::Params,
}

pub fn test_params() -> m::Params {
    m::Params::DEFAULT
}

impl Env {
    /// Programs loaded, clock set, admin = perps upgrade authority. No config yet.
    pub fn bare() -> Env {
        let mut svm = LiteSVM::new();
        svm.add_program_from_file(thyris_perps::ID, so_path("thyris_perps")).unwrap();
        svm.add_program_from_file(thyris_vault::ID, so_path("thyris_vault")).unwrap();
        let admin = Keypair::new();
        let keeper = Keypair::new();
        let mut env = Env { svm, admin, treasury: Pubkey::new_unique(), keeper, slot: START_SLOT, ts: START_TS, params: test_params() };
        env.set_clock(START_SLOT, START_TS);
        let a = env.admin.pubkey();
        env.set_upgrade_authority(&thyris_perps::ID, Some(&a));
        env.fund(&a, 100_000 * SOL);
        let k = env.keeper.pubkey();
        env.fund(&k, 10 * SOL);
        env
    }

    /// bare + init_config(params).
    pub fn new(params: m::Params) -> Env {
        let mut env = Env::bare();
        env.params = params;
        let ix = env.ix_init_config(&env.admin.pubkey(), params);
        let admin = env.admin.insecure_clone();
        env.ok(&[ix], &admin, &[]);
        env
    }

    pub fn set_clock(&mut self, slot: u64, ts: i64) {
        self.svm.warp_to_slot(slot);
        let mut c: Clock = self.svm.get_sysvar();
        c.slot = slot;
        c.unix_timestamp = ts;
        self.svm.set_sysvar(&c);
        self.slot = slot;
        self.ts = ts;
    }

    /// Advance `n` slots (400 ms each).
    pub fn advance(&mut self, n: u64) {
        let (s, t) = (self.slot + n, self.ts + (n as i64 * 2) / 5);
        self.set_clock(s, t);
    }

    pub fn advance_time(&mut self, secs: i64) {
        let (s, t) = (self.slot + (secs as u64) * 5 / 2, self.ts + secs);
        self.set_clock(s, t);
    }

    pub fn set_upgrade_authority(&mut self, program: &Pubkey, auth: Option<&Pubkey>) {
        let pd = pda(&[program.as_ref()], &LOADER_UPGRADEABLE);
        let mut a = self.svm.get_account(&pd).unwrap();
        match auth {
            Some(k) => {
                a.data[12] = 1;
                a.data[13..45].copy_from_slice(k.as_ref());
            }
            None => {
                a.data[12] = 0;
            }
        }
        self.svm.set_account(pd, a).unwrap();
    }

    pub fn fund(&mut self, who: &Pubkey, lamports: u64) {
        let mut a = self.svm.get_account(who).unwrap_or(Account { lamports: 0, data: vec![], owner: SYSTEM, executable: false, rent_epoch: 0 });
        a.lamports += lamports;
        self.svm.set_account(*who, a).unwrap();
    }

    pub fn funded(&mut self, lamports: u64) -> Keypair {
        let k = Keypair::new();
        self.fund(&k.pubkey(), lamports);
        k
    }

    pub fn send(&mut self, ixs: &[Instruction], payer: &Keypair, signers: &[&Keypair]) -> TxResult {
        self.svm.expire_blockhash();
        let mut all: Vec<&Keypair> = vec![payer];
        for s in signers {
            if s.pubkey() != payer.pubkey() {
                all.push(s);
            }
        }
        let tx = Transaction::new_signed_with_payer(ixs, Some(&payer.pubkey()), &all, self.svm.latest_blockhash());
        self.svm.send_transaction(tx).map_err(Box::new)
    }

    #[track_caller]
    pub fn ok(&mut self, ixs: &[Instruction], payer: &Keypair, signers: &[&Keypair]) -> TransactionMetadata {
        match self.send(ixs, payer, signers) {
            Ok(m) => m,
            Err(f) => panic!("tx failed: {:?}\n{}", f.err, f.meta.logs.join("\n")),
        }
    }

    pub fn lamports(&self, k: &Pubkey) -> u64 {
        self.svm.get_account(k).map(|a| a.lamports).unwrap_or(0)
    }

    pub fn exists(&self, k: &Pubkey) -> bool {
        self.svm.get_account(k).map(|a| a.lamports > 0).unwrap_or(false)
    }

    pub fn get<T: AccountDeserialize>(&self, k: &Pubkey) -> T {
        let a = self.svm.get_account(k).unwrap_or_else(|| panic!("account {k} missing"));
        T::try_deserialize(&mut &a.data[..]).unwrap()
    }

    pub fn rent(&self, len: usize) -> u64 {
        self.svm.minimum_balance_for_rent_exemption(len)
    }

    pub fn account(&self, k: &Pubkey) -> Account {
        self.svm.get_account(k).unwrap()
    }

    pub fn put(&mut self, k: &Pubkey, a: Account) {
        self.svm.set_account(*k, a).unwrap();
    }

    pub fn pool(&self) -> ps::Pool {
        self.get(&pool_pda())
    }

    pub fn config(&self) -> ps::Config {
        self.get(&config_pda())
    }

    pub fn price_buffer(&self, market: &Pubkey) -> ps::PriceBuffer {
        let a = self.account(&prices_pda(market));
        *bytemuck_from(&a.data[8..])
    }

    // -------------------------------------------------------------- perps admin

    pub fn ix_init_config(&self, authority: &Pubkey, params: m::Params) -> Instruction {
        Instruction {
            program_id: thyris_perps::ID,
            accounts: thyris_perps::accounts::InitConfig {
                authority: *authority,
                config: config_pda(),
                pool: pool_pda(),
                lp_mint: lp_mint_pda(),
                program_data: pda(&[thyris_perps::ID.as_ref()], &LOADER_UPGRADEABLE),
                token_program: TOKEN,
                system_program: SYSTEM,
            }
            .to_account_metas(None),
            data: thyris_perps::instruction::InitConfig { admin: self.admin.pubkey(), treasury: self.treasury, lister: self.keeper.pubkey(), params: params.into() }.data(),
        }
    }

    fn admin_accounts(&self) -> Vec<AccountMeta> {
        thyris_perps::accounts::AdminOnly { admin: self.admin.pubkey(), config: config_pda(), pool: pool_pda() }.to_account_metas(None)
    }

    pub fn update_params(&mut self, params: m::Params) -> TxResult {
        let ix = Instruction { program_id: thyris_perps::ID, accounts: self.admin_accounts(), data: thyris_perps::instruction::UpdateParams { params: params.into() }.data() };
        let admin = self.admin.insecure_clone();
        let r = self.send(&[ix], &admin, &[]);
        if r.is_ok() {
            self.params = params;
        }
        r
    }

    pub fn set_pause(&mut self, pause_opens: bool, pause_all: bool) {
        let ix = Instruction { program_id: thyris_perps::ID, accounts: self.admin_accounts(), data: thyris_perps::instruction::SetPause { pause_opens, pause_all }.data() };
        let admin = self.admin.insecure_clone();
        self.ok(&[ix], &admin, &[]);
    }

    pub fn set_market_flags(&mut self, market: &Pubkey, reduce_only: bool) {
        let ix = Instruction {
            program_id: thyris_perps::ID,
            accounts: thyris_perps::accounts::SetMarketFlags { admin: self.admin.pubkey(), config: config_pda(), market: *market }.to_account_metas(None),
            data: thyris_perps::instruction::SetMarketFlags { admin_reduce_only: reduce_only }.data(),
        };
        let admin = self.admin.insecure_clone();
        self.ok(&[ix], &admin, &[]);
    }

    pub fn collect_fees(&mut self) -> TxResult {
        let ix = Instruction {
            program_id: thyris_perps::ID,
            accounts: thyris_perps::accounts::CollectFees { config: config_pda(), pool: pool_pda(), treasury: self.treasury }.to_account_metas(None),
            data: thyris_perps::instruction::CollectFees {}.data(),
        };
        let k = self.keeper.insecure_clone();
        self.send(&[ix], &k, &[])
    }

    // -------------------------------------------------------------- LP

    /// Creates an initialized SPL token account for tLP owned by `owner`.
    pub fn lp_token_account(&mut self, owner: &Pubkey) -> Pubkey {
        let k = Pubkey::new_unique();
        let mut data = vec![0u8; 165];
        data[..32].copy_from_slice(lp_mint_pda().as_ref());
        data[32..64].copy_from_slice(owner.as_ref());
        data[108] = 1;
        let lamports = self.rent(165);
        self.put(&k, Account { lamports, data, owner: TOKEN, executable: false, rent_epoch: 0 });
        k
    }

    pub fn token_balance(&self, k: &Pubkey) -> u64 {
        fx::token_amount(&self.account(k))
    }

    /// (market, price_buffer) pairs of every market with OI, sorted by key.
    pub fn oi_markets(&self, markets: &[Pubkey]) -> Vec<AccountMeta> {
        let mut ms: Vec<Pubkey> = markets.iter().copied().filter(|m| self.get::<ps::Market>(m).has_oi()).collect();
        ms.sort_by_key(|k| k.to_bytes());
        ms.iter().flat_map(|m| [AccountMeta::new_readonly(*m, false), AccountMeta::new_readonly(prices_pda(m), false)]).collect()
    }

    pub fn ix_lp(&self, lp: &Pubkey, lp_token: &Pubkey, remaining: Vec<AccountMeta>, deposit: Option<u64>, withdraw: Option<u64>) -> Instruction {
        let mut accounts = thyris_perps::accounts::Lp {
            lp: *lp,
            config: config_pda(),
            pool: pool_pda(),
            lp_mint: lp_mint_pda(),
            lp_token: *lp_token,
            token_program: TOKEN,
            system_program: SYSTEM,
        }
        .to_account_metas(None);
        accounts.extend(remaining);
        let data = match (deposit, withdraw) {
            (Some(amount), None) => thyris_perps::instruction::LpDeposit { amount }.data(),
            (None, Some(shares)) => thyris_perps::instruction::LpWithdraw { shares }.data(),
            _ => panic!("deposit xor withdraw"),
        };
        Instruction { program_id: thyris_perps::ID, accounts, data }
    }

    /// Seeds the pool with `amount` from a fresh LP. Returns (lp, lp_token).
    pub fn seed_pool(&mut self, amount: u64) -> (Keypair, Pubkey) {
        let lp = self.funded(amount + SOL);
        let tok = self.lp_token_account(&lp.pubkey());
        let ix = self.ix_lp(&lp.pubkey(), &tok, vec![], Some(amount), None);
        self.ok(&[ix], &lp, &[]);
        (lp, tok)
    }

    // -------------------------------------------------------------- markets

    pub fn load_fixture(&mut self, name: &str) -> Vec<fx::PoolFx> {
        let f = fx::load(name);
        for (k, a) in f.accounts {
            self.put(&k, a);
        }
        f.pools
    }

    pub fn ix_list_market(&self, payer: &Pubkey, p: &fx::PoolFx) -> Instruction {
        let market = market_pda(&p.mint);
        Instruction {
            program_id: thyris_perps::ID,
            accounts: thyris_perps::accounts::ListMarket {
                payer: *payer,
                config: config_pda(),
                token_mint: p.mint,
                market,
                price_buffer: prices_pda(&market),
                pump_pool: p.pool,
                base_vault: p.base_vault,
                quote_vault: p.quote_vault,
                system_program: SYSTEM,
            }
            .to_account_metas(None),
            data: thyris_perps::instruction::ListMarket {}.data(),
        }
    }

    pub fn list_market(&mut self, p: &fx::PoolFx) -> TxResult {
        let k = self.keeper.insecure_clone();
        let ix = self.ix_list_market(&k.pubkey(), p);
        self.send(&[ix], &k, &[])
    }

    pub fn ix_crank(&self, p: &fx::PoolFx) -> Instruction {
        let market = market_pda(&p.mint);
        Instruction {
            program_id: thyris_perps::ID,
            accounts: thyris_perps::accounts::CrankPrice {
                config: config_pda(),
                market,
                price_buffer: prices_pda(&market),
                pump_pool: p.pool,
                base_vault: p.base_vault,
                quote_vault: p.quote_vault,
            }
            .to_account_metas(None),
            data: thyris_perps::instruction::CrankPrice {}.data(),
        }
    }

    pub fn crank(&mut self, p: &fx::PoolFx) -> TxResult {
        let k = self.keeper.insecure_clone();
        let ix = self.ix_crank(p);
        self.send(&[ix], &k, &[])
    }

    /// Advance and crank every `step` slots for `slots` slots in total (all markets given).
    pub fn crank_for(&mut self, ps_: &[fx::PoolFx], slots: u64, step: u64) {
        let mut done = 0;
        while done < slots {
            let s = step.min(slots - done);
            self.advance(s);
            done += s;
            for p in ps_ {
                let r = self.crank(p);
                if let Err(f) = r {
                    panic!("crank failed: {:?}\n{}", f.err, f.meta.logs.join("\n"));
                }
            }
        }
    }

    pub fn update_status(&mut self, p: &fx::PoolFx) -> TxResult {
        let market = market_pda(&p.mint);
        let ix = Instruction {
            program_id: thyris_perps::ID,
            accounts: thyris_perps::accounts::UpdateMarketStatus {
                config: config_pda(),
                market,
                price_buffer: prices_pda(&market),
                pump_pool: p.pool,
                base_vault: p.base_vault,
                quote_vault: p.quote_vault,
            }
            .to_account_metas(None),
            data: thyris_perps::instruction::UpdateMarketStatus {}.data(),
        };
        let k = self.keeper.insecure_clone();
        self.send(&[ix], &k, &[])
    }

    pub fn market(&self, p: &fx::PoolFx) -> ps::Market {
        self.get(&market_pda(&p.mint))
    }

    /// Scale the PumpSwap price by num/den by changing the base reserve (depth unchanged).
    pub fn scale_price(&mut self, p: &fx::PoolFx, num: u64, den: u64) {
        let mut a = self.account(&p.base_vault);
        let base = fx::token_amount(&a);
        fx::set_token_amount(&mut a, (base as u128 * den as u128 / num as u128) as u64);
        self.put(&p.base_vault, a);
    }

    /// Set the WSOL quote vault balance (synthesized rug when small).
    pub fn set_quote(&mut self, p: &fx::PoolFx, lamports: u64) {
        let mut a = self.account(&p.quote_vault);
        fx::set_token_amount(&mut a, lamports);
        a.lamports = lamports + self.rent(165);
        self.put(&p.quote_vault, a);
    }

    /// Current TWAP as the program computes it.
    pub fn twap(&self, p: &fx::PoolFx) -> Option<m::Twap> {
        let b = self.price_buffer(&market_pda(&p.mint));
        m::twap(b.iter_newest(), self.slot, self.params.twap_window_slots).unwrap()
    }

    /// List the market and crank until the TWAP window is covered.
    pub fn list_and_warm(&mut self, p: &fx::PoolFx) {
        if let Err(f) = self.list_market(p) {
            panic!("list failed: {:?}\n{}", f.err, f.meta.logs.join("\n"));
        }
        let w = self.params.twap_window_slots;
        self.crank_for(std::slice::from_ref(p), w + 10, 20);
    }

    // -------------------------------------------------------------- vault

    pub fn ix_open_vault(owner: &Pubkey, index: u8, pk: [u8; 41]) -> Instruction {
        Instruction {
            program_id: thyris_vault::ID,
            accounts: thyris_vault::accounts::OpenVault { owner_wallet: *owner, vault: vault_pda(owner, index), system_program: SYSTEM }.to_account_metas(None),
            data: thyris_vault::instruction::OpenVault { index, pq_pubkey: pk }.data(),
        }
    }

    pub fn ix_deposit(from: &Pubkey, vault: &Pubkey, amount: u64) -> Instruction {
        Instruction {
            program_id: thyris_vault::ID,
            accounts: thyris_vault::accounts::Deposit { from: *from, vault: *vault, system_program: SYSTEM }.to_account_metas(None),
            data: thyris_vault::instruction::Deposit { amount }.data(),
        }
    }

    /// A trader with a funded wallet and a vault holding `deposit` lamports.
    pub fn trader(&mut self, deposit: u64) -> Trader {
        let wallet = self.funded(deposit + 10 * SOL);
        let mut secret = [0u8; 32];
        secret.copy_from_slice(&Keypair::new().to_bytes()[..32]);
        let vault = vault_pda(&wallet.pubkey(), 0);
        let pk = pq::public_key(&secret, &vault.to_bytes(), 0);
        let ixs = [Env::ix_open_vault(&wallet.pubkey(), 0, pk), Env::ix_deposit(&wallet.pubkey(), &vault, deposit)];
        self.ok(&ixs, &wallet, &[]);
        Trader { wallet, vault, secret, next_request: 1 }
    }

    pub fn vault(&self, t: &Trader) -> thyris_vault::Vault {
        self.get(&t.vault)
    }

    pub fn vault_free(&self, vault: &Pubkey) -> u64 {
        self.lamports(vault) - self.rent(thyris_vault::VAULT_SPACE)
    }

    pub fn ix_transfer_to_perps(&self, t: &Trader, market: &Pubkey, action: thyris_vault::PerpsAction, args: thyris_vault::PerpsRequestArgs) -> Instruction {
        let side = match args.side {
            thyris_vault::PerpsSide::Long => ps::Side::Long,
            thyris_vault::PerpsSide::Short => ps::Side::Short,
        };
        Instruction {
            program_id: thyris_vault::ID,
            accounts: thyris_vault::accounts::TransferToPerps {
                owner_wallet: t.wallet.pubkey(),
                vault: t.vault,
                perps_config: config_pda(),
                market: *market,
                position: position_pda(&t.vault, market, side),
                request: request_pda(&t.vault, args.request_id),
                perps_program: thyris_perps::ID,
                system_program: SYSTEM,
            }
            .to_account_metas(None),
            data: thyris_vault::instruction::TransferToPerps { action, args }.data(),
        }
    }

    /// Market open through the vault. Returns (request, tx result).
    pub fn open(&mut self, t: &mut Trader, market: &Pubkey, side: ps::Side, collateral: u64, leverage: u64, acceptable: u128) -> (Pubkey, TxResult) {
        self.open_kind(t, market, side, collateral, leverage, acceptable, thyris_vault::PerpsAction::Open, 0, 0)
    }

    pub fn open_kind(
        &mut self,
        t: &mut Trader,
        market: &Pubkey,
        side: ps::Side,
        collateral: u64,
        leverage: u64,
        price: u128,
        action: thyris_vault::PerpsAction,
        tp: u128,
        sl: u128,
    ) -> (Pubkey, TxResult) {
        let id = t.next_request;
        t.next_request += 1;
        let args = thyris_vault::PerpsRequestArgs {
            request_id: id,
            side: match side {
                ps::Side::Long => thyris_vault::PerpsSide::Long,
                ps::Side::Short => thyris_vault::PerpsSide::Short,
            },
            collateral,
            leverage,
            price_x18: price,
            tp_x18: tp,
            sl_x18: sl,
        };
        let ix = self.ix_transfer_to_perps(t, market, action, args);
        let w = t.wallet.insecure_clone();
        (request_pda(&t.vault, id), self.send(&[ix], &w, &[]))
    }

    pub fn ix_fulfill(&self, request: &Pubkey) -> Instruction {
        let r: ps::Request = self.get(request);
        let mk: ps::Market = self.get(&r.market);
        Instruction {
            program_id: thyris_perps::ID,
            accounts: thyris_perps::accounts::Fulfill {
                keeper: self.keeper.pubkey(),
                config: config_pda(),
                pool: pool_pda(),
                market: r.market,
                price_buffer: prices_pda(&r.market),
                request: *request,
                position: r.position,
                vault: r.vault,
                system_program: SYSTEM,
                pump_pool: mk.pump_pool,
                base_vault: mk.base_vault,
                quote_vault: mk.quote_vault,
            }
            .to_account_metas(None),
            data: thyris_perps::instruction::Fulfill {}.data(),
        }
    }

    pub fn fulfill(&mut self, request: &Pubkey) -> TxResult {
        let ix = self.ix_fulfill(request);
        let k = self.keeper.insecure_clone();
        self.send(&[ix], &k, &[])
    }

    pub fn owner_request(&mut self, t: &mut Trader, position: &Pubkey, fraction_e9: Option<u64>, acceptable: u128) -> (Pubkey, TxResult) {
        let pos: ps::Position = self.get(position);
        let id = t.next_request;
        t.next_request += 1;
        let req = request_pda(&t.vault, id);
        let data = match fraction_e9 {
            None => thyris_perps::instruction::RequestClose { request_id: id, acceptable_price_x18: acceptable }.data(),
            Some(f) => thyris_perps::instruction::RequestDecrease { request_id: id, fraction_e9: f, acceptable_price_x18: acceptable }.data(),
        };
        let ix = Instruction {
            program_id: thyris_perps::ID,
            accounts: thyris_perps::accounts::OwnerRequest {
                owner_wallet: t.wallet.pubkey(),
                vault: t.vault,
                market: pos.market,
                position: *position,
                request: req,
                system_program: SYSTEM,
            }
            .to_account_metas(None),
            data,
        };
        let w = t.wallet.insecure_clone();
        (req, self.send(&[ix], &w, &[]))
    }

    /// liquidate: KeeperPosition (7 accounts). auto_close: AutoClose = the same 7 + the market's
    /// pump_pool, base_vault, quote_vault.
    pub fn keeper_ix(&self, position: &Pubkey, liquidate: bool) -> Instruction {
        let pos: ps::Position = self.get(position);
        let mk: ps::Market = self.get(&pos.market);
        let accounts = if liquidate {
            thyris_perps::accounts::KeeperPosition {
                keeper: self.keeper.pubkey(),
                config: config_pda(),
                pool: pool_pda(),
                market: pos.market,
                price_buffer: prices_pda(&pos.market),
                position: *position,
                vault: pos.vault,
            }
            .to_account_metas(None)
        } else {
            thyris_perps::accounts::AutoClose {
                keeper: self.keeper.pubkey(),
                config: config_pda(),
                pool: pool_pda(),
                market: pos.market,
                price_buffer: prices_pda(&pos.market),
                position: *position,
                vault: pos.vault,
                pump_pool: mk.pump_pool,
                base_vault: mk.base_vault,
                quote_vault: mk.quote_vault,
            }
            .to_account_metas(None)
        };
        Instruction {
            program_id: thyris_perps::ID,
            accounts,
            data: if liquidate { thyris_perps::instruction::Liquidate {}.data() } else { thyris_perps::instruction::AutoClose {}.data() },
        }
    }

    pub fn liquidate(&mut self, position: &Pubkey) -> TxResult {
        let ix = self.keeper_ix(position, true);
        let k = self.keeper.insecure_clone();
        self.send(&[ix], &k, &[])
    }

    pub fn auto_close(&mut self, position: &Pubkey) -> TxResult {
        let ix = self.keeper_ix(position, false);
        let k = self.keeper.insecure_clone();
        self.send(&[ix], &k, &[])
    }

    pub fn set_tp_sl(&mut self, t: &Trader, position: &Pubkey, tp: u128, sl: u128) -> TxResult {
        let ix = Instruction {
            program_id: thyris_perps::ID,
            accounts: thyris_perps::accounts::SetTpSl { owner_wallet: t.wallet.pubkey(), vault: t.vault, position: *position }.to_account_metas(None),
            data: thyris_perps::instruction::SetTpSl { tp_x18: tp, sl_x18: sl }.data(),
        };
        let w = t.wallet.insecure_clone();
        self.send(&[ix], &w, &[])
    }

    pub fn cancel_trigger(&mut self, t: &Trader, request: &Pubkey) -> TxResult {
        let ix = Instruction {
            program_id: thyris_perps::ID,
            accounts: thyris_perps::accounts::CancelTrigger { owner_wallet: t.wallet.pubkey(), vault: t.vault, request: *request }.to_account_metas(None),
            data: thyris_perps::instruction::CancelTrigger {}.data(),
        };
        let w = t.wallet.insecure_clone();
        self.send(&[ix], &w, &[])
    }

    pub fn cancel_expired(&mut self, request: &Pubkey) -> TxResult {
        let r: ps::Request = self.get(request);
        let ix = Instruction {
            program_id: thyris_perps::ID,
            accounts: thyris_perps::accounts::CancelExpired { config: config_pda(), market: r.market, vault: r.vault, request: *request }.to_account_metas(None),
            data: thyris_perps::instruction::CancelExpired {}.data(),
        };
        let k = self.keeper.insecure_clone();
        self.send(&[ix], &k, &[])
    }

    // -------------------------------------------------------------- Winternitz actions

    pub fn sign_withdraw(&self, t: &Trader, amount: u64, dest: &Pubkey, expiry: u64) -> ([u8; 41], [u8; 849]) {
        let v = self.vault(t);
        let vb = t.vault.to_bytes();
        let next = pq::public_key(&t.secret, &vb, v.epoch + 1);
        let d = thyris_vault::digest::withdraw_digest(&thyris_vault::ID.to_bytes(), &thyris_vault::digest::CLUSTER_ID, &vb, v.epoch, amount, &dest.to_bytes(), &next, expiry);
        let key = pq::derive_key(&t.secret, &vb, v.epoch);
        (next, pq::sign(&key, &d))
    }

    pub fn ix_withdraw_pq(vault: &Pubkey, dest: &Pubkey, amount: u64, next_pk: [u8; 41], expiry: u64, sig: &[u8; 849]) -> Instruction {
        Instruction {
            program_id: thyris_vault::ID,
            accounts: thyris_vault::accounts::WithdrawPq { vault: *vault, destination: *dest }.to_account_metas(None),
            data: thyris_vault::instruction::WithdrawPq { amount, next_pk, expiry_slot: expiry, sig: thyris_vault::WotsSignature::from_bytes(sig) }.data(),
        }
    }
}

/// Copy a zero-copy struct out of account data (alignment-safe).
fn bytemuck_from<T: Copy>(d: &[u8]) -> Box<T> {
    let n = std::mem::size_of::<T>();
    assert!(d.len() >= n);
    let mut b = Box::<std::mem::MaybeUninit<T>>::new(std::mem::MaybeUninit::uninit());
    unsafe {
        std::ptr::copy_nonoverlapping(d.as_ptr(), b.as_mut_ptr() as *mut u8, n);
        Box::from_raw(Box::into_raw(b) as *mut T)
    }
}

pub struct Trader {
    pub wallet: Keypair,
    pub vault: Pubkey,
    pub secret: [u8; 32],
    pub next_request: u64,
}

/// Price X18 of a fixture pool right now (what crank_price samples).
pub fn spot_x18(env: &Env, p: &fx::PoolFx) -> u128 {
    let pool = env.account(&p.pool);
    let v = thyris_perps::pumpswap::parse_pool_data(&pool.data).unwrap();
    let base = fx::token_amount(&env.account(&p.base_vault));
    let quote = fx::token_amount(&env.account(&p.quote_vault));
    m::pumpswap_reserves(quote, base, v.virtual_quote_reserves, v.protocol_fees, v.creator_fees).unwrap().price_x18
}

/// Acceptable price with slippage (E9) for an open/close at `ref_x18`.
pub fn acceptable(side: ps::Side, is_open: bool, ref_x18: u128, slip_e9: u128) -> u128 {
    m::acceptable_price(side.into(), is_open, ref_x18, slip_e9).unwrap()
}

pub const SLIP_1PCT: u128 = 10_000_000;

/// Config + pool seeded by an LP + the first `n` mainnet fixture markets listed and warmed.
pub struct World {
    pub env: Env,
    pub pools: Vec<fx::PoolFx>,
    pub lp: Keypair,
    pub lp_token: Pubkey,
}

pub fn world(params: m::Params, lp_amount: u64, n: usize) -> World {
    let mut env = Env::new(params);
    let (lp, lp_token) = env.seed_pool(lp_amount);
    let all = env.load_fixture("pumpswap-pools.json");
    let pools: Vec<fx::PoolFx> = all.into_iter().take(n).collect();
    for p in &pools {
        if let Err(f) = env.list_market(p) {
            panic!("list failed: {:?}\n{}", f.err, f.meta.logs.join("\n"));
        }
    }
    let w = env.params.twap_window_slots;
    env.crank_for(&pools, w + 10, 20);
    World { env, pools, lp, lp_token }
}

impl World {
    pub fn market(&self, i: usize) -> Pubkey {
        market_pda(&self.pools[i].mint)
    }

    /// Crank all markets for `slots` slots (every `step`).
    pub fn crank(&mut self, slots: u64, step: u64) {
        let pools = self.pools.clone();
        self.env.crank_for(&pools, slots, step);
    }

    /// Move the pool price of market i by num/den and crank a full TWAP window so the TWAP follows.
    pub fn move_price(&mut self, i: usize, num: u64, den: u64) {
        let p = self.pools[i].clone();
        self.env.scale_price(&p, num, den);
        let w = self.env.params.twap_window_slots;
        self.crank(w + 25, 20);
    }

    pub fn twap(&self, i: usize) -> u128 {
        self.env.twap(&self.pools[i]).unwrap().price_x18
    }

    /// Open through the vault and fulfill. Returns the position key.
    #[track_caller]
    pub fn open_filled(&mut self, t: &mut Trader, i: usize, side: thyris_perps::state::Side, collateral: u64, leverage: u64) -> Pubkey {
        let market = self.market(i);
        let px = self.twap(i);
        let (req, r) = self.env.open(t, &market, side, collateral, leverage, acceptable(side, true, px, 50_000_000));
        if let Err(f) = r {
            panic!("open failed: {:?}\n{}", f.err, f.meta.logs.join("\n"));
        }
        self.env.advance(2);
        let p = self.pools[i].clone();
        self.env.crank(&p).unwrap();
        if let Err(f) = self.env.fulfill(&req) {
            panic!("fulfill failed: {:?}\n{}", f.err, f.meta.logs.join("\n"));
        }
        position_pda(&t.vault, &market, side)
    }

    /// Close through the owner wallet and fulfill.
    #[track_caller]
    pub fn close_filled(&mut self, t: &mut Trader, position: &Pubkey, fraction: Option<u64>) -> TransactionMetadata {
        let pos: thyris_perps::state::Position = self.env.get(position);
        let i = self.pools.iter().position(|p| market_pda(&p.mint) == pos.market).unwrap();
        let px = self.twap(i);
        let (req, r) = self.env.owner_request(t, position, fraction, acceptable(pos.side, false, px, 50_000_000));
        if let Err(f) = r {
            panic!("close request failed: {:?}\n{}", f.err, f.meta.logs.join("\n"));
        }
        self.env.advance(2);
        let p = self.pools[i].clone();
        self.env.crank(&p).unwrap();
        match self.env.fulfill(&req) {
            Ok(m) => m,
            Err(f) => panic!("close fulfill failed: {:?}\n{}", f.err, f.meta.logs.join("\n")),
        }
    }

    /// Lamports held by the protocol accounts plus the given vaults (for conservation checks).
    pub fn total(&self, extra: &[Pubkey]) -> u64 {
        let mut s = self.env.lamports(&pool_pda()) + self.env.lamports(&self.env.treasury) + self.env.lamports(&self.env.keeper.pubkey());
        for k in extra {
            s += self.env.lamports(k);
        }
        s
    }
}
