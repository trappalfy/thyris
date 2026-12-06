//! Fixes from the internal security review (docs/security-review.md §1.1), one test per finding.
//! Each test fails on the code before the fix.
use thyris_integration::*;
use thyris_perps::events as ev;
use thyris_perps::state::{self as ps, MarketStatus, Side};
use thyris_perps::PerpsError as PE;
use thyris_vault::digest::{self, CLUSTER_ID};
use thyris_vault::{PerpsAction, VaultError as VE};

const COMPUTE_BUDGET: Pubkey = anchor_lang::prelude::pubkey!("ComputeBudget111111111111111111111111111111");
const ATA_PROGRAM: Pubkey = anchor_lang::prelude::pubkey!("ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL");
const WIDE: u128 = 500_000_000; // 50 % slippage: tests that are not about slippage

fn refund_reason(m: &TransactionMetadata) -> u8 {
    events::<ev::RequestRefunded>(m)[0].reason
}

fn opened_at(m: &TransactionMetadata) -> u128 {
    events::<ev::PositionOpened>(m)[0].price_x18
}

/// Copy a fixture PumpSwap pool under a fresh mint at its canonical PDA (same reserves), so a test
/// can list more markets than the fixture file has.
fn clone_pool(env: &mut Env, src: &fx::PoolFx) -> fx::PoolFx {
    use thyris_perps::pumpswap::{PUMPSWAP_PROGRAM_ID, PUMP_PROGRAM_ID, WSOL_MINT};
    let mint = Pubkey::new_unique();
    let authority = pda(&[b"pool-authority", mint.as_ref()], &PUMP_PROGRAM_ID);
    let (pool, bump) = Pubkey::find_program_address(&[b"pool", &[0, 0], authority.as_ref(), mint.as_ref(), WSOL_MINT.as_ref()], &PUMPSWAP_PROGRAM_ID);
    let (base_vault, quote_vault) = (Pubkey::new_unique(), Pubkey::new_unique());
    let mut a = env.account(&src.pool);
    a.data[8] = bump;
    a.data[11..43].copy_from_slice(authority.as_ref());
    a.data[43..75].copy_from_slice(mint.as_ref());
    a.data[139..171].copy_from_slice(base_vault.as_ref());
    a.data[171..203].copy_from_slice(quote_vault.as_ref());
    env.put(&pool, a);
    let mut b = env.account(&src.base_vault);
    b.data[..32].copy_from_slice(mint.as_ref());
    b.data[32..64].copy_from_slice(pool.as_ref());
    env.put(&base_vault, b);
    let mut q = env.account(&src.quote_vault);
    q.data[32..64].copy_from_slice(pool.as_ref());
    env.put(&quote_vault, q);
    let m = env.account(&src.mint);
    env.put(&mint, m);
    fx::PoolFx { pool, base_vault, quote_vault, mint }
}

fn cb_ixs(limit: u32) -> Vec<Instruction> {
    let mut l = vec![2u8];
    l.extend_from_slice(&limit.to_le_bytes());
    let mut p = vec![3u8];
    p.extend_from_slice(&50_000u64.to_le_bytes());
    vec![Instruction { program_id: COMPUTE_BUDGET, accounts: vec![], data: l }, Instruction { program_id: COMPUTE_BUDGET, accounts: vec![], data: p }]
}

/// create_idempotent of the LP token account (what the ops tool and a web LP flow prepend).
fn ata_ix(lp: &Pubkey, lp_token: &Pubkey) -> Instruction {
    Instruction {
        program_id: ATA_PROGRAM,
        accounts: vec![
            AccountMeta::new(*lp, true),
            AccountMeta::new(*lp_token, false),
            AccountMeta::new_readonly(*lp, false),
            AccountMeta::new_readonly(lp_mint_pda(), false),
            AccountMeta::new_readonly(SYSTEM, false),
            AccountMeta::new_readonly(TOKEN, false),
        ],
        data: vec![1],
    }
}

fn tx_size(ixs: &[Instruction], payer: &Pubkey) -> usize {
    1 + 64 + solana_message::Message::new(ixs, Some(payer)).serialize().len()
}

// ---------------------------------------------------------------- H1

/// At the cap, an open that would make one more market carry OI is refunded; markets that already
/// carry OI keep trading; a resting limit open is not refunded before it triggers.
#[test]
fn h1_new_market_refunded_at_cap() {
    let params = m::Params { max_active_oi_markets: 2, ..test_params() };
    let mut w = world(params, 1_000 * SOL, 3);
    let mut t = w.env.trader(10 * SOL);
    let p0 = w.open_filled(&mut t, 0, Side::Long, SOL, 2);
    w.open_filled(&mut t, 1, Side::Short, SOL, 2);
    assert_eq!(w.env.pool().active_oi_markets, 2);

    // third market: refunded with reason 6, the vault gets everything back
    let m2 = w.market(2);
    let px = w.twap(2);
    let before = w.env.lamports(&t.vault);
    let (req, r) = w.env.open(&mut t, &m2, Side::Long, SOL, 2, acceptable(Side::Long, true, px, SLIP_1PCT));
    r.unwrap();
    w.env.advance(2);
    let m = w.env.fulfill(&req).unwrap();
    assert_eq!(refund_reason(&m), 6);
    assert!(!w.env.exists(&req) && !w.env.exists(&position_pda(&t.vault, &m2, Side::Long)));
    // margin back, plus the request and position rents the wallet prepaid
    let rents = w.env.rent(ps::REQUEST_SPACE) + w.env.rent(ps::POSITION_SPACE);
    assert_eq!(w.env.lamports(&t.vault), before + rents);
    assert_eq!(w.env.pool().active_oi_markets, 2);

    // an untriggered limit open on that market cannot be cancelled through the cap
    let (lim, r) = w.env.open_kind(&mut t, &m2, Side::Long, SOL, 2, px / 2, PerpsAction::LimitOpen, 0, 0);
    r.unwrap();
    w.env.advance(2);
    expect_err(w.env.fulfill(&lim), perr(PE::NotTriggered));

    // markets with OI still take opens and increases
    w.open_filled(&mut t, 0, Side::Short, SOL, 2);
    w.open_filled(&mut t, 0, Side::Long, SOL, 2);
    // once a market is flat again, the third market opens
    w.close_filled(&mut t, &p0, None);
    let sh = position_pda(&t.vault, &w.market(0), Side::Short);
    w.close_filled(&mut t, &sh, None);
    assert_eq!(w.env.pool().active_oi_markets, 1);
    w.open_filled(&mut t, 2, Side::Long, SOL, 2);
    assert_eq!(w.env.pool().active_oi_markets, 2);
}

/// With the cap at its limit (12), an LP deposit and withdrawal listing every market still fit one
/// legacy transaction (with compute budget instructions); the default (10) leaves room for the LP
/// token account creation. The 13th market is refused. Worst-case CU: every slot cranked.
#[test]
fn h1_lp_transactions_fit_at_the_cap() {
    let cap = m::MAX_ACTIVE_OI_MARKETS_LIMIT as usize;
    let params = m::Params { max_active_oi_markets: cap as u64, ..test_params() };
    let mut env = Env::new(params);
    let (lp, lp_token) = env.seed_pool(2_000 * SOL);
    let src = env.load_fixture("pumpswap-pools.json")[0].clone();
    let pools: Vec<fx::PoolFx> = (0..=cap).map(|_| clone_pool(&mut env, &src)).collect();
    for p in &pools {
        env.list_market(p).unwrap();
    }
    let wslots = env.params.twap_window_slots;
    env.crank_for(&pools, wslots + 10, 20);
    let mut w = World { env, pools, lp, lp_token };
    let mut t = w.env.trader(20 * SOL);
    for i in 0..cap {
        w.open_filled(&mut t, i, Side::Long, SOL / 10, 1);
    }
    assert_eq!(w.env.pool().active_oi_markets as usize, cap);
    // market 13: refunded
    let m13 = w.market(cap);
    let px = w.twap(cap);
    let (req, r) = w.env.open(&mut t, &m13, Side::Long, SOL / 10, 1, acceptable(Side::Long, true, px, SLIP_1PCT));
    r.unwrap();
    w.env.advance(2);
    assert_eq!(refund_reason(&w.env.fulfill(&req).unwrap()), 6);

    // worst case for the TWAP loops: a sample in every slot of the window on every market
    let active: Vec<fx::PoolFx> = w.pools[..cap].to_vec();
    w.env.crank_for(&active, wslots + 1, 1);
    let markets: Vec<Pubkey> = (0..cap).map(|i| w.market(i)).collect();
    let remaining = w.env.oi_markets(&markets);
    assert_eq!(remaining.len(), 2 * cap);
    let lp_key = w.lp.pubkey();
    let mut ixs = cb_ixs(1_400_000);
    ixs.push(w.env.ix_lp(&lp_key, &w.lp_token, remaining.clone(), Some(SOL / 2), None));
    let size = tx_size(&ixs, &lp_key);
    let lp_kp = w.lp.insecure_clone();
    let dep = w.env.ok(&ixs, &lp_kp, &[]).compute_units_consumed;
    let mut wixs = cb_ixs(1_400_000);
    wixs.push(w.env.ix_lp(&lp_key, &w.lp_token, remaining.clone(), None, Some(SOL / 4)));
    let wd = w.env.ok(&wixs, &lp_kp, &[]).compute_units_consumed;
    println!("H1: lp_deposit with {cap} markets: {size} B, {dep} CU; lp_withdraw {wd} CU");
    assert!(size <= 1232, "deposit tx {size} B");

    // the same transaction with the LP token account creation, at the default cap and above it
    let at = |n: usize| {
        let mut ixs = cb_ixs(1_400_000);
        ixs.push(ata_ix(&lp_key, &w.lp_token));
        ixs.push(w.env.ix_lp(&lp_key, &w.lp_token, remaining[..2 * n].to_vec(), Some(SOL), None));
        tx_size(&ixs, &lp_key)
    };
    let default_cap = m::Params::DEFAULT.max_active_oi_markets as usize;
    println!("H1: with ATA create: {} B at {default_cap} markets, {} B at 11, {} B at 12", at(default_cap), at(11), at(12));
    assert!(at(default_cap) <= 1232 && at(11) <= 1232 && at(12) > 1232);
    assert!(dep < 1_400_000 && wd < 1_400_000);
}

// ---------------------------------------------------------------- H2

/// Market opens fill at the worse of the pool's live spot and the TWAP; the spot is read from the
/// PumpSwap accounts inside fulfill, not from the buffer.
#[test]
fn h2_opens_and_closes_fill_at_worse_of_spot_and_twap() {
    let mut w = world(test_params(), 1_000 * SOL, 1);
    let mut a = w.env.trader(10 * SOL);
    let mut b = w.env.trader(10 * SOL);
    let p0 = w.pools[0].clone();
    let market = w.market(0);
    // spot +1.5 %, one crank: the TWAP still sits at the old price
    w.env.scale_price(&p0, 1015, 1000);
    w.env.advance(1);
    w.env.crank(&p0).unwrap();
    let spot = spot_x18(&w.env, &p0);
    let (ra, r) = w.env.open(&mut a, &market, Side::Long, SOL, 2, acceptable(Side::Long, true, spot, WIDE));
    r.unwrap();
    let (rb, r) = w.env.open(&mut b, &market, Side::Short, SOL, 2, acceptable(Side::Short, true, spot, WIDE));
    r.unwrap();
    w.env.advance(2);
    let twap = w.twap(0);
    assert!(spot > twap);
    // long buys: spot (above the lagging TWAP); short sells: TWAP (below spot)
    assert_eq!(opened_at(&w.env.fulfill(&ra).unwrap()), spot);
    assert_eq!(opened_at(&w.env.fulfill(&rb).unwrap()), twap);

    // the live pool counts, not the newest buffer sample: move spot again without a crank
    w.env.scale_price(&p0, 1010, 1000);
    let live = spot_x18(&w.env, &p0);
    let mut c = w.env.trader(10 * SOL);
    let (rc, r) = w.env.open(&mut c, &market, Side::Long, SOL, 2, acceptable(Side::Long, true, live, WIDE));
    r.unwrap();
    w.env.advance(2);
    assert_eq!(opened_at(&w.env.fulfill(&rc).unwrap()), live);

    // closes: the long sells at the lower TWAP, the short buys back at the higher spot
    let la = position_pda(&a.vault, &market, Side::Long);
    let sb = position_pda(&b.vault, &market, Side::Short);
    let (ca, r) = w.env.owner_request(&mut a, &la, None, acceptable(Side::Long, false, live, WIDE));
    r.unwrap();
    let (cb, r) = w.env.owner_request(&mut b, &sb, None, acceptable(Side::Short, false, live, WIDE));
    r.unwrap();
    w.env.advance(2);
    let twap = w.twap(0);
    assert_eq!(events::<ev::PositionClosed>(&w.env.fulfill(&ca).unwrap())[0].price_x18, twap);
    assert_eq!(events::<ev::PositionClosed>(&w.env.fulfill(&cb).unwrap())[0].price_x18, live);
}

/// Without a readable pool, opens wait and closes still fill at the TWAP (brief R10).
#[test]
fn h2_closes_work_without_a_readable_pool() {
    let mut w = world(test_params(), 1_000 * SOL, 1);
    let mut t = w.env.trader(10 * SOL);
    let pos = w.open_filled(&mut t, 0, Side::Long, SOL, 2);
    let p0 = w.pools[0].clone();
    let market = w.market(0);
    let px = w.twap(0);
    let (open_req, r) = w.env.open(&mut t, &market, Side::Short, SOL, 2, acceptable(Side::Short, true, px, WIDE));
    r.unwrap();
    let (close_req, r) = w.env.owner_request(&mut t, &pos, None, acceptable(Side::Long, false, px, WIDE));
    r.unwrap();
    // the base vault stops parsing (wrong state byte): the pool is unreadable inside the instruction
    let mut a = w.env.account(&p0.base_vault);
    a.data[108] = 0;
    w.env.put(&p0.base_vault, a);
    w.env.advance(2);
    expect_err(w.env.fulfill(&open_req), perr(PE::OracleNotReady));
    let tw = w.twap(0);
    let m = w.env.fulfill(&close_req).unwrap();
    assert_eq!(events::<ev::PositionClosed>(&m)[0].price_x18, tw);
}

/// TP/SL set in a slot cannot be executed by auto_close in that slot; a take profit needs spot and
/// TWAP at the level (a TWAP lagging above a fallen spot does not pay it).
#[test]
fn h2_take_profit_rules() {
    let mut w = world(test_params(), 1_000 * SOL, 1);
    let mut t = w.env.trader(10 * SOL);
    let px = w.twap(0);
    let pos = w.open_filled(&mut t, 0, Side::Long, SOL, 3);
    w.move_price(0, 115, 100);
    let tp = px * 110 / 100;
    // set + auto_close in one transaction (one slot): refused
    let set = Instruction {
        program_id: thyris_perps::ID,
        accounts: thyris_perps::accounts::SetTpSl { owner_wallet: t.wallet.pubkey(), vault: t.vault, position: pos }.to_account_metas(None),
        data: thyris_perps::instruction::SetTpSl { tp_x18: tp, sl_x18: 0 }.data(),
    };
    let close = w.env.keeper_ix(&pos, false);
    let k = w.env.keeper.insecure_clone();
    let wl = t.wallet.insecure_clone();
    expect_err(w.env.send(&[set.clone(), close.clone()], &k, &[&wl]), perr(PE::TriggerJustSet));
    w.env.send(&[set], &k, &[&wl]).unwrap();
    expect_err(w.env.auto_close(&pos), perr(PE::TriggerJustSet));

    // spot falls back under the level while the TWAP still lags above it: no take profit
    let p0 = w.pools[0].clone();
    w.env.scale_price(&p0, 90, 100);
    w.env.advance(1);
    w.env.crank(&p0).unwrap();
    assert!(w.twap(0) > tp && spot_x18(&w.env, &p0) < tp);
    expect_err(w.env.auto_close(&pos), perr(PE::NothingToClose));
    // spot back above the level: fills at the level
    w.env.scale_price(&p0, 100, 90);
    w.env.advance(1);
    let m = w.env.auto_close(&pos).unwrap();
    let pc = &events::<ev::PositionClosed>(&m)[0];
    assert_eq!((pc.reason, pc.price_x18), (2, tp));
}

// ---------------------------------------------------------------- M1

/// A resting limit open of a vault that was closed is refunded into the closed vault (reason 7) and
/// stays withdrawable with the vault key; the closed vault cannot open positions.
#[test]
fn m1_refund_to_closed_vault_is_withdrawable() {
    let mut w = world(test_params(), 1_000 * SOL, 1);
    let mut t = w.env.trader(5 * SOL);
    let market = w.market(0);
    let px = w.twap(0);
    let (lim, r) = w.env.open_kind(&mut t, &market, Side::Long, SOL, 2, px * 2, PerpsAction::LimitOpen, 0, 0);
    r.unwrap();
    // close the vault with its post-quantum key
    let dest = Pubkey::new_unique();
    let vb = t.vault.to_bytes();
    let v = w.env.vault(&t);
    let next = pq::public_key(&t.secret, &vb, v.epoch + 1);
    let expiry = w.env.slot + 10;
    let d = digest::close_digest(&thyris_vault::ID.to_bytes(), &CLUSTER_ID, &vb, v.epoch, &dest.to_bytes(), &next, expiry);
    let sig = pq::sign(&pq::derive_key(&t.secret, &vb, v.epoch), &d);
    let ix = Instruction {
        program_id: thyris_vault::ID,
        accounts: thyris_vault::accounts::ClosePq { vault: t.vault, destination: dest }.to_account_metas(None),
        data: thyris_vault::instruction::CloseVault { next_pk: next, expiry_slot: expiry, sig: thyris_vault::WotsSignature::from_bytes(&sig) }.data(),
    };
    let k = w.env.keeper.insecure_clone();
    w.env.ok(&[ix], &k, &[]);
    assert!(w.env.vault(&t).closed);
    // no new positions from a closed vault
    let (_, r) = w.env.open(&mut t, &market, Side::Long, SOL / 10, 2, acceptable(Side::Long, true, px, WIDE));
    expect_err(r, verr(VE::VaultClosed));
    // the limit open triggers: refunded into the closed vault
    let escrow = w.env.lamports(&lim);
    let before = w.env.lamports(&t.vault);
    w.env.advance(2);
    let m = w.env.fulfill(&lim).unwrap();
    assert_eq!(refund_reason(&m), 7);
    assert_eq!(w.env.lamports(&t.vault), before + escrow);
    // and only the vault key takes it out
    let free = w.env.vault_free(&t.vault);
    let expiry = w.env.slot + 10;
    let (n2, wsig) = w.env.sign_withdraw(&t, free, &dest, expiry);
    let ix = Env::ix_withdraw_pq(&t.vault, &dest, free, n2, expiry, &wsig);
    w.env.ok(&[ix], &k, &[]);
    assert_eq!(w.env.vault_free(&t.vault), 0);
}

// ---------------------------------------------------------------- L2

#[test]
fn l2_increase_cannot_lift_the_cap_over_existing_profit() {
    let mut w = world(test_params(), 2_000 * SOL, 1);
    let mut t = w.env.trader(20 * SOL);
    let market = w.market(0);
    let pos = w.open_filled(&mut t, 0, Side::Long, SOL, 5);
    // +200 %: PnL ~ 10 SOL, past the 9 SOL cap (not auto-closed yet)
    w.move_price(0, 300, 100);
    let px = w.twap(0);
    let (req, r) = w.env.open(&mut t, &market, Side::Long, 5 * SOL / 10, 1, acceptable(Side::Long, true, px, WIDE));
    r.unwrap();
    w.env.advance(2);
    let before: ps::Position = w.env.get(&pos);
    let m = w.env.fulfill(&req).unwrap();
    assert_eq!(refund_reason(&m), 8);
    let after: ps::Position = w.env.get(&pos);
    assert_eq!((after.size, after.initial_collateral), (before.size, before.initial_collateral));
    let m = w.env.auto_close(&pos).unwrap();
    let pc = &events::<ev::PositionClosed>(&m)[0];
    assert_eq!(pc.reason, 4);
    assert!(pc.pnl <= 9 * SOL as i64);

    // below the cap the merged c0 follows the math crate's rule (old piece keeps its own room)
    let pos = w.open_filled(&mut t, 0, Side::Long, SOL, 5);
    w.move_price(0, 130, 100);
    let px = w.twap(0);
    let before: ps::Position = w.env.get(&pos);
    let (req, r) = w.env.open(&mut t, &market, Side::Long, SOL, 1, acceptable(Side::Long, true, px, WIDE));
    r.unwrap();
    w.env.advance(2);
    let m = w.env.fulfill(&req).unwrap();
    let fill = opened_at(&m);
    let add = events::<ev::PositionOpened>(&m)[0].size_added;
    let after: ps::Position = w.env.get(&pos);
    let expect = m::increased_cap_base(&before.to_math(), add, SOL, fill, &w.env.params).unwrap();
    assert_eq!(after.initial_collateral as u128, expect);
    assert!(after.initial_collateral < 2 * SOL, "the summed margin would have widened the old piece's cap");
}

// ---------------------------------------------------------------- L3

#[test]
fn l3_close_request_does_not_close_a_later_position() {
    let mut w = world(test_params(), 1_000 * SOL, 1);
    let mut t = w.env.trader(10 * SOL);
    let pos = w.open_filled(&mut t, 0, Side::Long, SOL, 2);
    let px = w.twap(0);
    let (r1, r) = w.env.owner_request(&mut t, &pos, None, acceptable(Side::Long, false, px, WIDE));
    r.unwrap();
    let (r2, r) = w.env.owner_request(&mut t, &pos, None, acceptable(Side::Long, false, px, WIDE));
    r.unwrap();
    w.env.advance(2);
    w.env.fulfill(&r1).unwrap();
    assert!(!w.env.exists(&pos));
    // a new position on the same PDA, still inside r2's TTL
    let again = w.open_filled(&mut t, 0, Side::Long, SOL, 2);
    assert_eq!(again, pos);
    let m = w.env.fulfill(&r2).unwrap();
    assert_eq!(refund_reason(&m), 5);
    assert!(w.env.exists(&pos));
}

// ---------------------------------------------------------------- L4

#[test]
fn l4_lp_deposit_and_withdraw_accrue_borrow_first() {
    let mut w = world(test_params(), 100 * SOL, 1);
    let mut t = w.env.trader(10 * SOL);
    w.open_filled(&mut t, 0, Side::Long, SOL, 5);
    let p0 = w.env.pool();
    let p = w.env.params;
    w.env.advance_time(3_600);
    let u = m::utilization_e9(p0.locked_notional, p0.balance as u128).unwrap();
    let expect = m::accrue_borrow_index(p0.borrow_index_x18, m::borrow_rate_h_e9(u, &p).unwrap(), (w.env.ts - p0.last_accrual_ts) as u64).unwrap();
    let rem = w.env.oi_markets(&[w.market(0)]);
    let lp = w.lp.insecure_clone();
    let ix = w.env.ix_lp(&lp.pubkey(), &w.lp_token, rem.clone(), Some(SOL / 2), None);
    w.env.ok(&[ix], &lp, &[]);
    let p1 = w.env.pool();
    assert_eq!((p1.borrow_index_x18, p1.last_accrual_ts), (expect, w.env.ts));
    w.env.advance_time(600);
    let ix = w.env.ix_lp(&lp.pubkey(), &w.lp_token, rem, None, Some(SOL / 10));
    w.env.ok(&[ix], &lp, &[]);
    assert_eq!(w.env.pool().last_accrual_ts, w.env.ts);
}

// ---------------------------------------------------------------- D9

#[test]
fn d9_only_the_lister_or_admin_lists() {
    let mut env = Env::new(test_params());
    let pools = env.load_fixture("pumpswap-pools.json");
    assert_eq!(env.config().lister, env.keeper.pubkey());
    let stranger = env.funded(10 * SOL);
    let ix = env.ix_list_market(&stranger.pubkey(), &pools[0]);
    expect_err(env.send(&[ix], &stranger, &[]), perr(PE::NotLister));
    // the lister (keeper) and the admin both can
    env.list_market(&pools[0]).unwrap();
    let admin = env.admin.insecure_clone();
    let ix = env.ix_list_market(&admin.pubkey(), &pools[1]);
    env.ok(&[ix], &admin, &[]);
    // set_lister: admin only; the old lister loses the right
    let set = |who: &Pubkey, lister: Pubkey| Instruction {
        program_id: thyris_perps::ID,
        accounts: thyris_perps::accounts::AdminOnly { admin: *who, config: config_pda(), pool: pool_pda() }.to_account_metas(None),
        data: thyris_perps::instruction::SetLister { lister }.data(),
    };
    expect_err(env.send(&[set(&stranger.pubkey(), stranger.pubkey())], &stranger, &[]), perr(PE::NotAdmin));
    let m = env.ok(&[set(&admin.pubkey(), stranger.pubkey())], &admin, &[]);
    assert_eq!(events::<ev::ListerSet>(&m)[0].lister, stranger.pubkey());
    expect_err(env.list_market(&pools[2]), perr(PE::NotLister));
    let ix = env.ix_list_market(&stranger.pubkey(), &pools[2]);
    env.ok(&[ix], &stranger, &[]);
}

// ---------------------------------------------------------------- I1

#[test]
fn i1_unreadable_layout_goes_reduce_only_not_settling() {
    let mut w = world(test_params(), 1_000 * SOL, 1);
    let p0 = w.pools[0].clone();
    let orig = w.env.account(&p0.pool);
    // still owned by PumpSwap, discriminator no longer understood
    let mut a = orig.clone();
    a.data[0] ^= 0xff;
    w.env.put(&p0.pool, a);
    w.env.advance(1);
    let m = w.env.update_status(&p0).unwrap();
    let sc = &events::<ev::MarketStatusChanged>(&m)[0];
    assert_eq!((sc.to, sc.reason), (MarketStatus::ReduceOnly, 6));
    // understood again: back to Active
    w.env.put(&p0.pool, orig);
    w.crank(20, 5);
    let m = w.env.update_status(&p0).unwrap();
    assert_eq!(events::<ev::MarketStatusChanged>(&m)[0].to, MarketStatus::Active);
    // a pool that is gone still settles
    w.env.put(&p0.pool, Account { lamports: 0, data: vec![], owner: SYSTEM, executable: false, rent_epoch: 0 });
    let m = w.env.update_status(&p0).unwrap();
    let sc = &events::<ev::MarketStatusChanged>(&m)[0];
    assert_eq!((sc.to, sc.reason), (MarketStatus::Settling, 1));
}

// ---------------------------------------------------------------- I4

#[test]
fn i4_two_step_admin_and_market_flag_event() {
    let mut w = world(test_params(), 100 * SOL, 1);
    let old = w.env.admin.insecure_clone();
    let next = w.env.funded(SOL);
    let treasury = Pubkey::new_unique();
    let ix = Instruction {
        program_id: thyris_perps::ID,
        accounts: thyris_perps::accounts::AdminOnly { admin: old.pubkey(), config: config_pda(), pool: pool_pda() }.to_account_metas(None),
        data: thyris_perps::instruction::SetRoles { admin: next.pubkey(), treasury }.data(),
    };
    w.env.ok(&[ix], &old, &[]);
    let c = w.env.config();
    assert_eq!((c.admin, c.pending_admin, c.treasury), (old.pubkey(), next.pubkey(), treasury));
    let accept = |who: &Pubkey| Instruction {
        program_id: thyris_perps::ID,
        accounts: thyris_perps::accounts::AcceptAdmin { pending_admin: *who, config: config_pda() }.to_account_metas(None),
        data: thyris_perps::instruction::AcceptAdmin {}.data(),
    };
    let stranger = w.env.funded(SOL);
    expect_err(w.env.send(&[accept(&stranger.pubkey())], &stranger, &[]), perr(PE::NotPendingAdmin));
    // the old admin still acts until the hand-over
    let market = w.market(0);
    let m = {
        let ix = Instruction {
            program_id: thyris_perps::ID,
            accounts: thyris_perps::accounts::SetMarketFlags { admin: old.pubkey(), config: config_pda(), market }.to_account_metas(None),
            data: thyris_perps::instruction::SetMarketFlags { admin_reduce_only: true }.data(),
        };
        w.env.ok(&[ix], &old, &[])
    };
    let f = &events::<ev::MarketFlagsSet>(&m)[0];
    assert_eq!((f.market, f.admin_reduce_only), (market, true));
    w.env.ok(&[accept(&next.pubkey())], &next, &[]);
    let c = w.env.config();
    assert_eq!((c.admin, c.pending_admin), (next.pubkey(), Pubkey::default()));
    w.env.admin = next;
    expect_err(
        {
            let ix = Instruction {
                program_id: thyris_perps::ID,
                accounts: thyris_perps::accounts::AdminOnly { admin: old.pubkey(), config: config_pda(), pool: pool_pda() }.to_account_metas(None),
                data: thyris_perps::instruction::SetPause { pause_opens: true, pause_all: false }.data(),
            };
            w.env.send(&[ix], &old, &[])
        },
        perr(PE::NotAdmin),
    );
    w.env.set_pause(true, false);
    assert!(w.env.config().pause_opens);
}
