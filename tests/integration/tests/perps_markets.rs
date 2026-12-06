//! thyris-perps markets: listing checks, crank, TWAP, statuses (ReduceOnly, Settling on a
//! synthesized rug, Delisted), OI and net-exposure limits, pauses, LP, fees, admin.
use anchor_lang::error::ErrorCode as AE;
use thyris_integration::*;
use thyris_perps::events as ev;
use thyris_perps::state::{MarketStatus, Side};
use thyris_perps::PerpsError as PE;

#[test]
fn listing_accepts_canonical_pools_and_rejects_the_rest() {
    let mut env = Env::new(test_params());
    let pools = env.load_fixture("pumpswap-pools.json");
    for p in &pools {
        let m = env.list_market(p).unwrap();
        let ml = &events::<ev::MarketListed>(&m)[0];
        let mk = env.market(p);
        assert_eq!((mk.status, mk.pump_pool, mk.base_vault, mk.quote_vault, mk.l_max), (MarketStatus::Active, p.pool, p.base_vault, p.quote_vault, ml.l_max));
        assert_eq!(mk.token_program, thyris_perps::pumpswap::TOKEN_2022_PROGRAM_ID);
        println!("listed {} depth {} SOL l_max {}", p.mint, ml.depth / SOL, ml.l_max);
    }
    assert_eq!(env.market(&pools[0]).l_max, 5);
    assert_eq!(env.market(&pools[2]).l_max, 10);
    // twice: the market PDA exists
    expect_fail(env.list_market(&pools[0]));

    // mayhem-mode pool
    let mayhem = env.load_fixture("pumpswap-pool-mayhem.json");
    expect_err(env.list_market(&mayhem[0]), perr(PE::MayhemPool));

    // 300-byte SPL-token pool: decoded; listed only if liquid enough
    let spl = env.load_fixture("pumpswap-pool-spl.json");
    match env.list_market(&spl[0]) {
        Ok(_) => assert_eq!(env.market(&spl[0]).token_program, TOKEN),
        Err(f) => assert_eq!(custom_code(&f), Some(perr(PE::ListingLiquidityTooLow))),
    }

    // synthesized variants of a fresh copy of pool 0 under another mint key are not possible
    // (the market PDA is per mint), so mutate pool 1 before it is listed in a fresh env
    let mut env = Env::new(test_params());
    let pools = env.load_fixture("pumpswap-pools.json");
    let p = pools[1].clone();
    let orig_pool = env.account(&p.pool);

    // not owned by PumpSwap
    let mut a = orig_pool.clone();
    a.owner = Pubkey::new_unique();
    env.put(&p.pool, a);
    expect_err(env.list_market(&p), perr(PE::InvalidPool));
    // non-canonical (index != 0 changes the PDA)
    let mut a = orig_pool.clone();
    a.data[9] = 1;
    env.put(&p.pool, a);
    expect_err(env.list_market(&p), perr(PE::NotCanonicalPool));
    // unknown, longer layout
    let mut a = orig_pool.clone();
    a.data.resize(400, 0);
    env.put(&p.pool, a);
    expect_err(env.list_market(&p), perr(PE::PoolLayoutUnclear));
    // quote mint is not WSOL
    let mut a = orig_pool.clone();
    a.data[75] ^= 1;
    env.put(&p.pool, a);
    expect_err(env.list_market(&p), perr(PE::QuoteNotWsol));
    env.put(&p.pool, orig_pool.clone());
    // wrong vault account passed
    let mut wrong = p.clone();
    wrong.quote_vault = pools[0].quote_vault;
    expect_err(env.list_market(&wrong), perr(PE::InvalidPoolVault));
    // mint with a freeze authority
    let orig_mint = env.account(&p.mint);
    let mut a = orig_mint.clone();
    a.data[46] = 1;
    env.put(&p.mint, a);
    expect_err(env.list_market(&p), perr(PE::InvalidMint));
    env.put(&p.mint, orig_mint);
    // too little liquidity
    let q = fx::token_amount(&env.account(&p.quote_vault));
    env.set_quote(&p, 100 * SOL);
    expect_err(env.list_market(&p), perr(PE::ListingLiquidityTooLow));
    env.set_quote(&p, q);
    env.list_market(&p).unwrap();
}

#[test]
fn crank_and_twap() {
    let mut env = Env::new(test_params());
    let pools = env.load_fixture("pumpswap-pools.json");
    let p = pools[0].clone();
    env.list_market(&p).unwrap();
    // listing wrote the first sample: a second crank in the same slot is a no-op success
    // (racing keepers must not fail), the buffer keeps one sample
    env.crank(&p).unwrap();
    assert_eq!(env.price_buffer(&market_pda(&p.mint)).count, 1);
    assert!(env.twap(&p).is_none());
    // wrong pool accounts are refused
    let mut wrong = p.clone();
    wrong.pool = pools[1].pool;
    env.advance(1);
    expect_err(env.crank(&wrong), aerr(AE::ConstraintHasOne));
    env.crank_for(std::slice::from_ref(&p), 150, 10);
    let spot = spot_x18(&env, &p);
    let tw = env.twap(&p).unwrap();
    assert_eq!(tw.price_x18, spot);
    let b = env.price_buffer(&market_pda(&p.mint));
    assert_eq!(b.count as u64, 1 + 15);
    assert_eq!(b.hist_count, 1, "one TWAP history point once the window is covered");

    // a one-slot spike barely moves the TWAP, and blocks opens (deviation) for a while
    env.scale_price(&p, 3, 1);
    env.advance(1);
    env.crank(&p).unwrap();
    env.scale_price(&p, 1, 3);
    let tw2 = env.twap(&p).unwrap().price_x18;
    assert!(tw2 > spot && tw2 < spot + spot * 3 / 140 + 1, "spike weight 1/140");
    let b = env.price_buffer(&market_pda(&p.mint));
    let o = m::read_oracle(b.iter_newest(), env.slot, &env.params).unwrap().unwrap();
    assert!(o.deviation && !o.open_ok());
}

fn status(env: &Env, p: &fx::PoolFx) -> MarketStatus {
    env.market(p).status
}

#[test]
fn reduce_only_blocks_opens_not_closes() {
    let mut w = world(test_params(), 1_000 * SOL, 1);
    let mut t = w.env.trader(10 * SOL);
    let pos = w.open_filled(&mut t, 0, Side::Long, SOL, 2);
    let p0 = w.pools[0].clone();
    let market = w.market(0);
    w.env.set_market_flags(&market, true);
    let m = w.env.update_status(&p0).unwrap();
    let sc = &events::<ev::MarketStatusChanged>(&m)[0];
    assert_eq!((sc.to, sc.reason), (MarketStatus::ReduceOnly, 6));
    let px = w.twap(0);
    let (_, r) = w.env.open(&mut t, &market, Side::Long, SOL, 2, px * 2);
    expect_err(r, perr(PE::MarketStatus));
    // a pending open hits ReduceOnly at fill time
    w.env.set_market_flags(&market, false);
    w.env.advance(1);
    w.env.update_status(&p0).unwrap();
    assert_eq!(status(&w.env, &p0), MarketStatus::Active);
    let (req, r) = w.env.open(&mut t, &market, Side::Short, SOL, 2, 1);
    r.unwrap();
    w.env.set_market_flags(&market, true);
    w.env.update_status(&p0).unwrap();
    w.env.advance(2);
    expect_err(w.env.fulfill(&req), perr(PE::MarketStatus));
    // close and decrease still work
    w.close_filled(&mut t, &pos, Some(300_000_000));
    w.close_filled(&mut t, &pos, None);
    // low liquidity also means ReduceOnly
    w.env.set_market_flags(&market, false);
    w.env.update_status(&p0).unwrap();
    assert_eq!(status(&w.env, &p0), MarketStatus::Active);
    w.env.set_quote(&p0, 50 * SOL);
    w.crank(160, 20);
    let m = w.env.update_status(&p0).unwrap();
    let sc = &events::<ev::MarketStatusChanged>(&m)[0];
    assert_eq!(sc.to, MarketStatus::Settling, "a 95% liquidity drop inside the window settles");
}

#[test]
fn rug_settles_closes_at_twap_then_delists() {
    let mut w = world(test_params(), 1_000 * SOL, 2);
    let mut a = w.env.trader(10 * SOL);
    let mut b = w.env.trader(10 * SOL);
    let long = w.open_filled(&mut a, 0, Side::Long, SOL, 3);
    let short = w.open_filled(&mut b, 0, Side::Short, SOL, 3);
    let market = w.market(0);
    let px = w.twap(0);
    // a resting limit open (no TTL) that will meet the Settling market
    let (pending, r) = w.env.open_kind(&mut a, &market, Side::Long, SOL / 2, 2, px / 2, thyris_vault::PerpsAction::LimitOpen, 0, 0);
    r.unwrap();
    let p0 = w.pools[0].clone();

    // the creator pulls the liquidity: quote vault drained to 0.5 SOL
    w.env.set_quote(&p0, SOL / 2);
    w.env.advance(2);
    w.env.crank(&p0).unwrap();
    // one sample cannot settle (L5: the collapse checks read the TWAP); the thin spot means ReduceOnly
    let m = w.env.update_status(&p0).unwrap();
    let sc = &events::<ev::MarketStatusChanged>(&m)[0];
    assert_eq!((sc.to, sc.reason), (MarketStatus::ReduceOnly, 4));
    // once the TWAP has followed (about one window), the market settles
    let w_slots = w.env.params.twap_window_slots;
    w.crank(w_slots, 20);
    let m = w.env.update_status(&p0).unwrap();
    let sc = &events::<ev::MarketStatusChanged>(&m)[0];
    assert_eq!(sc.to, MarketStatus::Settling);
    assert!(sc.reason == 2 || sc.reason == 3, "price or liquidity collapse, got {}", sc.reason);

    // no opens; the pending open is refunded at fill
    let (_, r) = w.env.open(&mut a, &market, Side::Long, SOL, 2, px * 2);
    expect_err(r, perr(PE::MarketStatus));
    let m = w.env.fulfill(&pending).unwrap();
    assert_eq!(events::<ev::RequestRefunded>(&m)[0].reason, 2);

    // keepers settle every position at the TWAP
    let tw = w.twap(0);
    let m = w.env.auto_close(&long).unwrap();
    let pc = &events::<ev::PositionClosed>(&m)[0];
    assert_eq!((pc.reason, pc.price_x18), (5, tw));
    let m = w.env.auto_close(&short).unwrap();
    assert_eq!(events::<ev::PositionClosed>(&m)[0].reason, 5);
    let m = w.env.update_status(&p0).unwrap();
    let sc = &events::<ev::MarketStatusChanged>(&m)[0];
    assert_eq!((sc.to, sc.reason), (MarketStatus::Delisted, 8));
    assert_eq!(w.env.pool().active_oi_markets, 0);
    w.env.advance(1);
    expect_err(w.env.crank(&p0), perr(PE::MarketStatus));

    // second market: the pool account disappears -> Settling (pool invalid)
    let p1 = w.pools[1].clone();
    w.env.put(&p1.pool, Account { lamports: 0, data: vec![], owner: SYSTEM, executable: false, rent_epoch: 0 });
    let m = w.env.update_status(&p1).unwrap();
    let sc = &events::<ev::MarketStatusChanged>(&m)[0];
    assert_eq!((sc.to, sc.reason), (MarketStatus::Settling, 1));
}

#[test]
fn oi_and_net_exposure_limits() {
    // pool 100 SOL: OI per side <= min(3% depth, 5% pool) = 5 SOL notional
    let mut w = world(test_params(), 100 * SOL, 2);
    let mut t = w.env.trader(20 * SOL);
    w.open_filled(&mut t, 0, Side::Long, SOL, 4);
    let market = w.market(0);
    let px = w.twap(0);
    let (req, r) = w.env.open(&mut t, &market, Side::Long, SOL, 3, px * 2);
    r.unwrap();
    w.env.advance(2);
    expect_err(w.env.fulfill(&req), perr(PE::LimitExceeded));
    let mk = w.env.market(&w.pools[0]);
    let lim = m::check_open_limits(m::Side::Long, SOL, 3, 5, 900 * SOL, 100 * SOL as i128, mk.oi_long, mk.oi_short, w.env.pool().abs_net_exposure, &w.env.params).unwrap();
    assert_eq!(lim.error, Some(m::LimitError::SideFull));
    // the other side still has room
    w.open_filled(&mut t, 0, Side::Short, SOL / 10, 3);

    // net exposure: 2% of a 1000 SOL pool = 20 SOL across markets
    let mut p = test_params();
    p.max_net_exposure_e9 = 20_000_000;
    let mut w = world(p, 1_000 * SOL, 2);
    let mut t = w.env.trader(20 * SOL);
    w.open_filled(&mut t, 0, Side::Long, 4 * SOL, 4);
    let market1 = w.market(1);
    let px = w.twap(1);
    let (req, r) = w.env.open(&mut t, &market1, Side::Long, 2 * SOL, 3, px * 2);
    r.unwrap();
    w.env.advance(2);
    expect_err(w.env.fulfill(&req), perr(PE::LimitExceeded));
    let lim = m::check_open_limits(m::Side::Long, 2 * SOL, 3, 5, 500 * SOL, 1_000 * SOL as i128, 0, 0, w.env.pool().abs_net_exposure, &w.env.params).unwrap();
    assert_eq!(lim.error, Some(m::LimitError::NetExposure));
    // net exposure is per market |long - short| summed: a short on market 0 reduces it, so it fits,
    // and afterwards the market-1 long fits too
    w.open_filled(&mut t, 0, Side::Short, 2 * SOL, 3);
    w.open_filled(&mut t, 1, Side::Long, SOL, 3);

    // collateral bounds and leverage are checked when the request is made
    let market0 = w.market(0);
    let (_, r) = w.env.open(&mut t, &market0, Side::Short, 5 * SOL + 1, 2, 1);
    expect_err(r, perr(PE::CollateralOutOfBounds));
    let (_, r) = w.env.open(&mut t, &market0, Side::Short, SOL / 100, 2, 1);
    expect_err(r, perr(PE::CollateralOutOfBounds));
    let (_, r) = w.env.open(&mut t, &market0, Side::Short, SOL, 6, 1);
    expect_err(r, perr(PE::LeverageTooHigh));
}

#[test]
fn pauses() {
    let mut w = world(test_params(), 1_000 * SOL, 1);
    let mut t = w.env.trader(10 * SOL);
    let pos = w.open_filled(&mut t, 0, Side::Long, SOL, 2);
    let market = w.market(0);
    let px = w.twap(0);
    let (pending, r) = w.env.open(&mut t, &market, Side::Short, SOL, 2, 1);
    r.unwrap();
    w.env.set_pause(true, false);
    let (_, r) = w.env.open(&mut t, &market, Side::Long, SOL, 2, px * 2);
    expect_err(r, perr(PE::OpensPaused));
    w.env.advance(2);
    expect_err(w.env.fulfill(&pending), perr(PE::OpensPaused));
    w.env.set_pause(true, true);
    expect_err(w.env.collect_fees(), perr(PE::AllPaused));
    let lp = w.lp.insecure_clone();
    let rem = w.env.oi_markets(&[market]);
    let ix = w.env.ix_lp(&lp.pubkey(), &w.lp_token, rem, Some(SOL), None);
    expect_err(w.env.send(&[ix], &lp, &[]), perr(PE::AllPaused));
    // closes still work
    w.close_filled(&mut t, &pos, None);
    w.env.set_pause(false, false);
    w.env.fulfill(&pending).ok();
}

#[test]
fn lp_deposit_withdraw_and_fees() {
    let mut w = world(test_params(), 1_000 * SOL, 2);
    let mut t = w.env.trader(10 * SOL);
    let pos = w.open_filled(&mut t, 0, Side::Long, SOL, 5);
    let markets = [w.market(0), w.market(1)];
    assert_eq!(w.env.pool().active_oi_markets, 1);

    // a second LP must pass every market with OI
    let lp2 = w.env.funded(200 * SOL);
    let tok2 = w.env.lp_token_account(&lp2.pubkey());
    let ix = w.env.ix_lp(&lp2.pubkey(), &tok2, vec![], Some(100 * SOL), None);
    expect_err(w.env.send(&[ix], &lp2, &[]), perr(PE::BadMarketList));
    let mut wrong = w.env.oi_markets(&markets);
    wrong[1].pubkey = prices_pda(&markets[1]);
    let ix = w.env.ix_lp(&lp2.pubkey(), &tok2, wrong, Some(100 * SOL), None);
    expect_err(w.env.send(&[ix], &lp2, &[]), perr(PE::BadMarketList));
    let pool_before = w.env.pool();
    let supply_before: u64 = w.env.get::<anchor_spl::token::Mint>(&lp_mint_pda()).supply;
    let ix = w.env.ix_lp(&lp2.pubkey(), &tok2, w.env.oi_markets(&markets), Some(100 * SOL), None);
    let m = w.env.ok(&[ix], &lp2, &[]);
    let d = &events::<ev::LpDeposited>(&m)[0];
    // shares = amount * supply / equity (rounded down); equity = balance - unrealized trader PnL
    assert_eq!(d.shares as u128, 100 * SOL as u128 * supply_before as u128 / d.equity as u128);
    assert_eq!(w.env.pool().balance, pool_before.balance + 100 * SOL);
    assert_eq!(w.env.token_balance(&tok2), d.shares);

    // withdraw: rounded down, limited to the unlocked part
    let ix = w.env.ix_lp(&lp2.pubkey(), &tok2, w.env.oi_markets(&markets), None, Some(d.shares));
    let before = w.env.lamports(&lp2.pubkey());
    let m = w.env.ok(&[ix], &lp2, &[]);
    let wd = &events::<ev::LpWithdrawn>(&m)[0];
    assert!(wd.amount <= 100 * SOL && wd.amount >= 100 * SOL - 1_000);
    assert_eq!(w.env.lamports(&lp2.pubkey()), before + wd.amount - 5_000);
    assert_eq!(w.env.token_balance(&tok2), 0);

    // the seed LP cannot pull the locked part
    let lp = w.lp.insecure_clone();
    let all = w.env.token_balance(&w.lp_token);
    let ix = w.env.ix_lp(&lp.pubkey(), &w.lp_token, w.env.oi_markets(&markets), None, Some(all));
    let r = w.env.send(&[ix], &lp, &[]);
    let pool = w.env.pool();
    if pool.locked_notional > 0 {
        expect_err(r, perr(PE::LpWithdrawLocked));
    }

    // fees: 30% accrues to the treasury, collect is permissionless and pays config.treasury only
    w.close_filled(&mut t, &pos, None);
    let acc = w.env.pool().treasury_accrued;
    assert!(acc > 0);
    let m = w.env.collect_fees().unwrap();
    assert_eq!(events::<ev::FeesCollected>(&m)[0].amount, acc);
    assert_eq!(w.env.lamports(&w.env.treasury), acc);
    expect_err(w.env.collect_fees(), perr(PE::NothingToCollect));
    let p = w.env.pool();
    assert_eq!(p.fees_treasury_total, acc);
    assert!(p.fees_pool_total >= acc * 2);
}

#[test]
fn admin_and_init_checks() {
    // init_config only by the upgrade authority
    let mut env = Env::bare();
    let mallory = env.funded(10 * SOL);
    let ix = env.ix_init_config(&mallory.pubkey(), test_params());
    expect_err(env.send(&[ix], &mallory, &[]), perr(PE::NotUpgradeAuthority));
    let admin = env.admin.insecure_clone();
    let mut bad = test_params();
    bad.fee_bps_x10 = 5_000;
    let ix = env.ix_init_config(&admin.pubkey(), bad);
    expect_err(env.send(&[ix], &admin, &[]), perr(PE::InvalidParams));
    // immutable program (no upgrade authority): nobody can init
    env.set_upgrade_authority(&thyris_perps::ID, None);
    let ix = env.ix_init_config(&admin.pubkey(), test_params());
    expect_err(env.send(&[ix], &admin, &[]), perr(PE::NotUpgradeAuthority));
    let a = admin.pubkey();
    env.set_upgrade_authority(&thyris_perps::ID, Some(&a));
    let mut p = test_params();
    p.max_collateral_lamports = SOL / 2; // owner's launch value [OWNER]
    let ix = env.ix_init_config(&admin.pubkey(), p);
    env.ok(&[ix], &admin, &[]);
    assert_eq!(env.config().params.max_collateral_lamports, SOL / 2);
    let ix = env.ix_init_config(&admin.pubkey(), p);
    expect_fail(env.send(&[ix], &admin, &[]));

    // update_params: admin only, validated
    expect_err(env.update_params(bad), perr(PE::InvalidParams));
    let mut p2 = p;
    p2.max_collateral_lamports = 5 * SOL;
    env.update_params(p2).unwrap();
    assert_eq!(env.config().params.max_collateral_lamports, 5 * SOL);
    let stranger = env.funded(SOL);
    let ix = Instruction {
        program_id: thyris_perps::ID,
        accounts: thyris_perps::accounts::AdminOnly { admin: stranger.pubkey(), config: config_pda(), pool: pool_pda() }.to_account_metas(None),
        data: thyris_perps::instruction::SetPause { pause_opens: true, pause_all: true }.data(),
    };
    expect_err(env.send(&[ix], &stranger, &[]), perr(PE::NotAdmin));
}
