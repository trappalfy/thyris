//! thyris-perps trading flows on mainnet PumpSwap fixtures: open / close / increase / decrease,
//! slippage, TTL, limit opens, TP/SL, liquidation (incl. bad debt), profit cap, CU numbers.
use thyris_integration::*;
use thyris_perps::events as ev;
use thyris_perps::state::{self as ps, Side};
use thyris_perps::PerpsError as PE;
use thyris_vault::{PerpsAction, PerpsRequestArgs, PerpsSide};

fn params() -> m::Params {
    test_params()
}

#[test]
fn open_close_moves_exact_lamports() {
    let mut w = world(params(), 1_000 * SOL, 1);
    let mut t = w.env.trader(10 * SOL);
    let market = w.market(0);
    let px = w.twap(0);
    let rent_req = w.env.rent(ps::REQUEST_SPACE);
    let rent_pos = w.env.rent(ps::POSITION_SPACE);

    let (req, r) = w.env.open(&mut t, &market, Side::Long, SOL, 5, acceptable(Side::Long, true, px, SLIP_1PCT));
    let m = r.unwrap();
    // exactly the collateral left the vault; the escrow holds collateral + both rents (paid by the wallet)
    assert_eq!(w.env.vault_free(&t.vault), 9 * SOL);
    assert_eq!(w.env.lamports(&req), SOL + rent_req + rent_pos);
    let tr = &events::<thyris_vault::TransferredToPerps>(&m)[0];
    assert_eq!((tr.amount, tr.request, tr.action), (SOL, req, 0));
    assert_eq!(events::<ev::RequestCreated>(&m)[0].collateral, SOL);

    // MIN_DELAY: same slot and next slot are too early
    expect_err(w.env.fulfill(&req), perr(PE::TooEarly));
    w.env.advance(1);
    expect_err(w.env.fulfill(&req), perr(PE::TooEarly));
    w.env.advance(1);
    let pos_key = position_pda(&t.vault, &market, Side::Long);
    let before = w.total(&[t.vault, req, pos_key]);
    let pool_before = w.env.pool();
    let m = w.env.fulfill(&req).unwrap();
    let fee = 5_000;
    assert_eq!(w.total(&[t.vault, req, pos_key]), before - fee, "fulfill conserves lamports");
    let po = &events::<ev::PositionOpened>(&m)[0];
    let pos: ps::Position = w.env.get(&pos_key);
    assert_eq!(pos.collateral, po.collateral);
    assert_eq!(w.env.lamports(&pos_key), rent_pos + pos.collateral);
    assert!(!w.env.exists(&req));
    let fees = po.open_fee + po.impact_fee;
    assert_eq!(pos.collateral + fees, SOL);
    let pool = w.env.pool();
    assert_eq!((pool.balance - pool_before.balance) + (pool.treasury_accrued - pool_before.treasury_accrued), fees);
    assert_eq!(pool.treasury_accrued - pool_before.treasury_accrued, fees - fees * 7 / 10);
    let mk = w.env.market(&w.pools[0]);
    assert_eq!((mk.oi_long, mk.size_long, mk.open_positions), (pos.entry_notional, pos.size, 1));
    assert_eq!(w.env.pool().active_oi_markets, 1);
    // the vault got the request rent back (position rent was used)
    assert_eq!(w.env.vault_free(&t.vault), 9 * SOL + rent_req);

    // close at the same TWAP
    let vault_before = w.env.lamports(&t.vault);
    let m = w.close_filled(&mut t, &pos_key, None);
    let pc = &events::<ev::PositionClosed>(&m)[0];
    assert_eq!(pc.reason, 0);
    assert!(!w.env.exists(&pos_key));
    // payout + position rent + close request rent back to the vault
    assert_eq!(w.env.lamports(&t.vault), vault_before + pc.payout + rent_pos + rent_req);
    let mk = w.env.market(&w.pools[0]);
    assert_eq!((mk.oi_long, mk.size_long, mk.open_positions), (0, 0, 0));
    let pool = w.env.pool();
    assert_eq!((pool.active_oi_markets, pool.locked_notional, pool.abs_net_exposure), (0, 0, 0));
    // pool custody = rent + balance + treasury share
    assert_eq!(w.env.lamports(&pool_pda()), w.env.rent(8 + <ps::Pool as anchor_lang::Space>::INIT_SPACE) + pool.balance + pool.treasury_accrued);
}

#[test]
fn increase_decrease_and_position_rules() {
    let mut w = world(params(), 1_000 * SOL, 1);
    let mut t = w.env.trader(10 * SOL);
    let market = w.market(0);
    let px = w.twap(0);
    // increase without a position
    let (_, r) = w.env.open_kind(&mut t, &market, Side::Long, SOL, 2, px * 2, PerpsAction::Increase, 0, 0);
    expect_err(r, perr(PE::PositionMismatch));

    let pos_key = w.open_filled(&mut t, 0, Side::Long, SOL, 3);
    let p1: ps::Position = w.env.get(&pos_key);
    let (req, r) = w.env.open_kind(&mut t, &market, Side::Long, SOL / 2, 3, px * 2, PerpsAction::Increase, 0, 0);
    r.unwrap();
    assert_eq!(w.env.lamports(&req), SOL / 2 + w.env.rent(ps::REQUEST_SPACE));
    w.env.advance(2);
    let p0 = w.pools[0].clone();
    w.env.crank(&p0).unwrap();
    let m = w.env.fulfill(&req).unwrap();
    assert!(events::<ev::PositionOpened>(&m)[0].increased);
    let p2: ps::Position = w.env.get(&pos_key);
    assert!(p2.size > p1.size);
    assert_eq!(p2.initial_collateral, SOL + SOL / 2);
    assert_eq!(w.env.lamports(&pos_key), w.env.rent(ps::POSITION_SPACE) + p2.collateral);

    // 50% decrease
    let m = w.close_filled(&mut t, &pos_key, Some(500_000_000));
    let pc = &events::<ev::PositionClosed>(&m)[0];
    assert_eq!(pc.reason, 1);
    let p3: ps::Position = w.env.get(&pos_key);
    assert_eq!(p3.size, p2.size - p2.size / 2);
    assert_eq!(w.env.lamports(&pos_key), w.env.rent(ps::POSITION_SPACE) + p3.collateral);
    assert_eq!(w.env.market(&w.pools[0]).size_long, p3.size);

    // an increase whose position is closed before the fill is refunded (reason 5)
    let (inc, r) = w.env.open_kind(&mut t, &market, Side::Long, SOL / 2, 2, px * 2, PerpsAction::Increase, 0, 0);
    r.unwrap();
    let free = w.env.vault_free(&t.vault);
    let m = w.close_filled(&mut t, &pos_key, None);
    let paid = events::<ev::PositionClosed>(&m)[0].payout + w.env.rent(ps::POSITION_SPACE) + w.env.rent(ps::REQUEST_SPACE);
    let m = w.env.fulfill(&inc).unwrap();
    assert_eq!(events::<ev::RequestRefunded>(&m)[0].reason, 5);
    assert_eq!(w.env.vault_free(&t.vault), free + paid + SOL / 2 + w.env.rent(ps::REQUEST_SPACE));
    let pos_key = w.open_filled(&mut t, 0, Side::Long, SOL, 3);

    // invalid fraction, foreign wallet
    let (_, r) = w.env.owner_request(&mut t, &pos_key, Some(0), px);
    expect_err(r, perr(PE::InvalidFraction));
    let mut stranger = w.env.trader(SOL);
    stranger.vault = t.vault;
    let (_, r) = w.env.owner_request(&mut stranger, &pos_key, None, px);
    expect_err(r, perr(PE::NotOwner));
}

#[test]
fn slippage_and_ttl_refund_the_vault() {
    let mut w = world(params(), 1_000 * SOL, 1);
    let mut t = w.env.trader(10 * SOL);
    let market = w.market(0);
    let px = w.twap(0);
    let free0 = w.env.vault_free(&t.vault);
    // long that only accepts 10% below the TWAP: refunded at fill
    let (req, r) = w.env.open(&mut t, &market, Side::Long, SOL, 3, px * 9 / 10);
    r.unwrap();
    w.env.advance(2);
    let m = w.env.fulfill(&req).unwrap();
    let rf = &events::<ev::RequestRefunded>(&m)[0];
    assert_eq!(rf.reason, 0);
    assert!(!w.env.exists(&req));
    // collateral and both rents land in the vault
    assert_eq!(w.env.vault_free(&t.vault), free0 + w.env.rent(ps::REQUEST_SPACE) + w.env.rent(ps::POSITION_SPACE));

    // TTL
    let free1 = w.env.vault_free(&t.vault);
    let (req, r) = w.env.open(&mut t, &market, Side::Short, SOL, 3, acceptable(Side::Short, true, px, SLIP_1PCT));
    r.unwrap();
    expect_err(w.env.cancel_expired(&req), perr(PE::NotExpired));
    w.env.advance(w.env.params.request_ttl_slots + 1);
    expect_err(w.env.fulfill(&req), perr(PE::RequestExpired));
    let m = w.env.cancel_expired(&req).unwrap();
    assert_eq!(events::<ev::RequestRefunded>(&m)[0].reason, 1);
    assert_eq!(w.env.vault_free(&t.vault), free1 + w.env.rent(ps::REQUEST_SPACE) + w.env.rent(ps::POSITION_SPACE));
}

#[test]
fn limit_open_fires_at_level_or_worse() {
    let mut w = world(params(), 1_000 * SOL, 1);
    let mut t = w.env.trader(10 * SOL);
    let market = w.market(0);
    let px = w.twap(0);
    let level = px * 95 / 100;
    let (req, r) = w.env.open_kind(&mut t, &market, Side::Long, SOL, 3, level, PerpsAction::LimitOpen, 0, 0);
    r.unwrap();
    w.env.advance(2);
    expect_err(w.env.fulfill(&req), perr(PE::NotTriggered));
    // limit opens do not expire while the market is active
    w.env.advance(500);
    expect_err(w.env.cancel_expired(&req), perr(PE::NotExpired));
    // a second limit that the owner cancels
    let (req2, r) = w.env.open_kind(&mut t, &market, Side::Long, SOL, 3, px / 2, PerpsAction::LimitOpen, 0, 0);
    r.unwrap();
    let stranger = w.env.trader(SOL);
    let mut ix_trader = Trader { wallet: stranger.wallet.insecure_clone(), vault: t.vault, secret: [0; 32], next_request: 0 };
    expect_err(w.env.cancel_trigger(&ix_trader, &req2), perr(PE::NotOwner));
    ix_trader.wallet = t.wallet.insecure_clone();
    let free = w.env.vault_free(&t.vault);
    let m = w.env.cancel_trigger(&ix_trader, &req2).unwrap();
    assert_eq!(events::<ev::RequestRefunded>(&m)[0].reason, 3);
    assert_eq!(w.env.vault_free(&t.vault), free + SOL + w.env.rent(ps::REQUEST_SPACE) + w.env.rent(ps::POSITION_SPACE));

    // price falls 10%: the TWAP crosses the level, the fill is the level (never better for the trader)
    w.move_price(0, 90, 100);
    assert!(w.twap(0) < level);
    let m = w.env.fulfill(&req).unwrap();
    let po = &events::<ev::PositionOpened>(&m)[0];
    assert_eq!(po.price_x18, level);
    let pos: ps::Position = w.env.get(&position_pda(&t.vault, &market, Side::Long));
    assert_eq!(pos.entry_price_x18, level);
}

#[test]
fn take_profit_and_stop_loss() {
    let mut w = world(params(), 1_000 * SOL, 1);
    let mut a = w.env.trader(10 * SOL);
    let mut b = w.env.trader(10 * SOL);
    let px = w.twap(0);
    let long = w.open_filled(&mut a, 0, Side::Long, SOL, 3);
    let short = w.open_filled(&mut b, 0, Side::Short, SOL, 3);
    expect_err(w.env.auto_close(&long), perr(PE::NothingToClose));
    let tp = px * 110 / 100;
    w.env.set_tp_sl(&a, &long, tp, px * 80 / 100).unwrap();
    // short: SL at +10%
    let sl = px * 110 / 100;
    w.env.set_tp_sl(&b, &short, 0, sl).unwrap();
    // only the owner sets TP/SL
    let fake = Trader { wallet: w.env.funded(SOL), vault: a.vault, secret: [0; 32], next_request: 0 };
    expect_err(w.env.set_tp_sl(&fake, &long, 1, 1), perr(PE::NotOwner));
    expect_err(w.env.auto_close(&long), perr(PE::NothingToClose));

    w.move_price(0, 115, 100);
    let tw = w.twap(0);
    assert!(tw > tp);
    let m = w.env.auto_close(&long).unwrap();
    let pc = &events::<ev::PositionClosed>(&m)[0];
    assert_eq!((pc.reason, pc.price_x18), (2, tp));
    assert!(pc.pnl > 0);
    let m = w.env.auto_close(&short).unwrap();
    let pc = &events::<ev::PositionClosed>(&m)[0];
    assert_eq!(pc.reason, 3);
    assert_eq!(pc.price_x18, tw.max(sl));
    assert!(pc.pnl < 0);
    assert!(!w.env.exists(&long) && !w.env.exists(&short));
    assert_eq!(w.env.pool().active_oi_markets, 0);

    // TP/SL given at open is stored on the position
    let market = w.market(0);
    let px = w.twap(0);
    let (req, r) = w.env.open_kind(&mut a, &market, Side::Long, SOL, 2, acceptable(Side::Long, true, px, SLIP_1PCT), PerpsAction::Open, px * 2, px / 2);
    r.unwrap();
    w.env.advance(2);
    w.env.fulfill(&req).unwrap();
    let pos: ps::Position = w.env.get(&position_pda(&a.vault, &market, Side::Long));
    assert_eq!((pos.tp_x18, pos.sl_x18), (px * 2, px / 2));
}

#[test]
fn liquidation_pays_keeper_and_pool() {
    let mut w = world(params(), 1_000 * SOL, 1);
    let mut t = w.env.trader(10 * SOL);
    let pos_key = w.open_filled(&mut t, 0, Side::Long, SOL, 5);
    let pos: ps::Position = w.env.get(&pos_key);
    assert_eq!(pos.l_max, 5);
    let p = w.env.params;
    let lp = m::liquidation_price_x18(m::Side::Long, pos.size, pos.entry_price_x18, pos.collateral as u128, 5, &p).unwrap();
    expect_err(w.env.liquidate(&pos_key), perr(PE::NotLiquidatable));
    // -13%: below the estimated liquidation price (~ -11%)
    w.move_price(0, 87, 100);
    assert!(w.twap(0) < lp);
    expect_err(w.env.auto_close(&pos_key), perr(PE::UseLiquidate));
    let keeper_before = w.env.lamports(&w.env.keeper.pubkey());
    let vault_before = w.env.lamports(&t.vault);
    let pool_before = w.env.pool();
    let m = w.env.liquidate(&pos_key).unwrap();
    println!("liquidate CU: {}", m.compute_units_consumed);
    let lq = &events::<ev::PositionLiquidated>(&m)[0];
    assert!(lq.reward > 0 && lq.bad_debt == 0);
    assert_eq!(w.env.lamports(&w.env.keeper.pubkey()), keeper_before + lq.reward - 5_000);
    // only the position rent returns to the vault
    assert_eq!(w.env.lamports(&t.vault), vault_before + w.env.rent(ps::POSITION_SPACE));
    assert_eq!(lq.returned, w.env.rent(ps::POSITION_SPACE));
    let pool = w.env.pool();
    let into_pool = (pool.balance + pool.treasury_accrued) - (pool_before.balance + pool_before.treasury_accrued);
    assert_eq!(into_pool, pos.collateral - lq.reward);
    assert!(!w.env.exists(&pos_key));
    assert_eq!(w.env.market(&w.pools[0]).open_positions, 0);
}

#[test]
fn liquidation_with_bad_debt() {
    let mut w = world(params(), 1_000 * SOL, 1);
    let mut t = w.env.trader(10 * SOL);
    let pos_key = w.open_filled(&mut t, 0, Side::Long, SOL, 5);
    let pos: ps::Position = w.env.get(&pos_key);
    // -45% in one window (keepers were away): loss 2.25 SOL on 1 SOL margin
    w.move_price(0, 55, 100);
    let pool_before = w.env.pool();
    let m = w.env.liquidate(&pos_key).unwrap();
    let lq = &events::<ev::PositionLiquidated>(&m)[0];
    assert!(lq.bad_debt > 0);
    let pool = w.env.pool();
    assert_eq!(pool.bad_debt_total, pool_before.bad_debt_total + lq.bad_debt);
    // the pool pays the part of the reward the collateral cannot cover; it never goes below zero
    let delta = (pool.balance + pool.treasury_accrued) as i128 - (pool_before.balance + pool_before.treasury_accrued) as i128;
    assert_eq!(delta, pos.collateral as i128 - lq.reward as i128);
}

#[test]
fn profit_cap_auto_closes_at_nine_times_margin() {
    let mut w = world(params(), 1_000 * SOL, 3);
    let mut t = w.env.trader(10 * SOL);
    // market 2 is the deep one (10x tier)
    let pos_key = w.open_filled(&mut t, 2, Side::Long, SOL / 2, 10);
    let pos: ps::Position = w.env.get(&pos_key);
    assert_eq!(pos.l_max, 10);
    expect_err(w.env.auto_close(&pos_key), perr(PE::NothingToClose));
    // +100%: raw PnL ~ 10 x c0 > 9 x c0
    w.move_price(2, 200, 100);
    let m = w.env.auto_close(&pos_key).unwrap();
    let pc = &events::<ev::PositionClosed>(&m)[0];
    assert_eq!(pc.reason, 4);
    assert_eq!(pc.pnl as u64, 9 * pos.initial_collateral);
    assert!(pc.payout < pos.collateral + 9 * pos.initial_collateral);
}

#[test]
fn compute_units() {
    let mut w = world(params(), 1_000 * SOL, 1);
    let p0 = w.pools[0].clone();
    w.env.advance(1);
    let crank = w.env.crank(&p0).unwrap().compute_units_consumed;
    let st = w.env.update_status(&p0).unwrap().compute_units_consumed;
    let mut t = w.env.trader(10 * SOL);
    let market = w.market(0);
    let px = w.twap(0);
    let (req, r) = w.env.open(&mut t, &market, Side::Long, SOL, 5, acceptable(Side::Long, true, px, SLIP_1PCT));
    let open = r.unwrap().compute_units_consumed;
    w.env.advance(2);
    let fill = w.env.fulfill(&req).unwrap().compute_units_consumed;
    let pos_key = position_pda(&t.vault, &market, Side::Long);
    let close = w.close_filled(&mut t, &pos_key, None).compute_units_consumed;
    let pos_key = w.open_filled(&mut t, 0, Side::Long, SOL, 5);
    w.move_price(0, 85, 100);
    let liq = w.env.liquidate(&pos_key).unwrap().compute_units_consumed;
    let pos_key = w.open_filled(&mut t, 0, Side::Long, SOL, 2);
    let px = w.twap(0);
    w.env.set_tp_sl(&t, &pos_key, px * 105 / 100, 0).unwrap();
    w.move_price(0, 110, 100);
    let tp = w.env.auto_close(&pos_key).unwrap().compute_units_consumed;
    println!("CU crank_price={crank} update_market_status={st} transfer_to_perps(request_open CPI)={open} fulfill(open)={fill} fulfill(close)={close} liquidate={liq} auto_close(tp)={tp}");
    for cu in [crank, st, open, fill, close, liq, tp] {
        assert!(cu < 200_000);
    }
    let _ = (PerpsRequestArgs { request_id: 0, side: PerpsSide::Long, collateral: 0, leverage: 0, price_x18: 0, tp_x18: 0, sl_x18: 0 },);
}
