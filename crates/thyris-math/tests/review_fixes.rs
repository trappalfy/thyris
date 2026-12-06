//! Math behind the internal security review fixes (docs/security-review.md §1.1): H1 bound, H2 fill
//! prices, L1 parameter bounds, L2 increase cap rule, L5 TWAP depth for the collapse check.
use thyris_math::*;

const SOL: u128 = 1_000_000_000;
const P0: u128 = 1_000_000_000_000_000; // 0.001 SOL per raw token unit, X18

fn pos_at(side: Side, c0: u64, lev: u64, price: u128) -> Pos {
    let p = Params::DEFAULT;
    let o = compute_open(c0, lev, price, 2_000 * SOL as u64, &p).unwrap();
    Pos {
        side,
        size: o.size,
        entry_price_x18: price,
        collateral: o.collateral,
        initial_collateral: c0 as u128,
        entry_notional: o.entry_notional,
        borrow_index_x18: X18,
    }
}

// ---------------------------------------------------------------- H2

#[test]
fn fill_price_is_worse_of_spot_and_twap() {
    let (lo, hi) = (P0, P0 * 102 / 100);
    // opens: long buys, short sells
    assert_eq!(fill_price(Side::Long, true, Some(lo), hi), hi);
    assert_eq!(fill_price(Side::Long, true, Some(hi), lo), hi);
    assert_eq!(fill_price(Side::Short, true, Some(hi), lo), lo);
    // closes: long sells, short buys back
    assert_eq!(fill_price(Side::Long, false, Some(hi), lo), lo);
    assert_eq!(fill_price(Side::Short, false, Some(lo), hi), hi);
    // no fresh spot: TWAP (closes with a stale price still work, brief R10)
    assert_eq!(fill_price(Side::Long, false, None, lo), lo);
}

#[test]
fn take_profit_waits_for_spot_and_twap_and_fills_at_level() {
    let level = P0 * 110 / 100;
    // TWAP lags above the level but spot already fell back: no fire (the lagging TWAP is not an option)
    assert_eq!(trigger_fill(Side::Long, TriggerKind::TakeProfit, Some(P0), level + 1, level), None);
    // both at or past the level: fills at the level
    assert_eq!(trigger_fill(Side::Long, TriggerKind::TakeProfit, Some(level + 5), level + 1, level), Some(level));
    // stale spot: TWAP decides
    assert_eq!(trigger_fill(Side::Long, TriggerKind::TakeProfit, None, level + 1, level), Some(level));
    // short take profit mirrors
    let lv = P0 * 90 / 100;
    assert_eq!(trigger_fill(Side::Short, TriggerKind::TakeProfit, Some(P0), lv - 1, lv), None);
    assert_eq!(trigger_fill(Side::Short, TriggerKind::TakeProfit, Some(lv - 3), lv - 1, lv), Some(lv));
}

#[test]
fn stop_loss_fires_on_twap_and_fills_at_worse_price() {
    let level = P0 * 90 / 100;
    // a one-slot spot dip does not trigger a stop
    assert_eq!(trigger_fill(Side::Long, TriggerKind::StopLoss, Some(level - 10), level + 1, level), None);
    // TWAP through the level: fill at the worse of spot and TWAP (below the level)
    assert_eq!(trigger_fill(Side::Long, TriggerKind::StopLoss, Some(level - 10), level - 1, level), Some(level - 10));
    assert_eq!(trigger_fill(Side::Long, TriggerKind::StopLoss, Some(level + 10), level - 1, level), Some(level - 1));
}

#[test]
fn limit_open_fills_at_level_only_when_both_prices_reached_it() {
    let level = P0 * 95 / 100;
    assert_eq!(trigger_fill(Side::Long, TriggerKind::LimitOpen, Some(P0), level - 1, level), None);
    assert_eq!(trigger_fill(Side::Long, TriggerKind::LimitOpen, Some(level - 2), level - 1, level), Some(level));
}

#[test]
fn live_spot_replaces_buffer_spot() {
    let p = Params::DEFAULT;
    let samples: Vec<Sample> = (0..200u64).map(|i| Sample { slot: 1_000 - i, price_x18: P0, depth: 500 * SOL as u64 }).collect();
    let r = read_oracle(samples.iter().copied(), 1_000, &p).unwrap().unwrap();
    assert!(r.open_ok());
    let live = r.with_spot(Sample { slot: 1_000, price_x18: P0 * 105 / 100, depth: 100 * SOL as u64 }, &p).unwrap();
    assert!(live.deviation, "5% live move must block opens");
    assert_eq!(live.depth_safe, 100 * SOL as u64);
    assert_eq!(live.twap, r.twap);
}

// ---------------------------------------------------------------- L2

/// Review example: c0 = 1 SOL at 10x, PnL ~20 SOL (cap 9). Adding 5 SOL at 1x under the old rule
/// raised the cap to 54 SOL and made ~11 SOL of past, capped profit payable.
#[test]
fn increase_at_cap_gains_no_room() {
    let p = Params::DEFAULT;
    let pos = pos_at(Side::Long, SOL as u64, 10, P0);
    let up = P0 * 3; // +200%: raw PnL ~ 2 x 10 SOL = 20 SOL
    assert!(pnl(Side::Long, pos.size, pos.entry_price_x18, up).unwrap() > 19 * SOL as i128);
    assert!(at_profit_cap(&pos, up, &p).unwrap());
    let inc = compute_increase(&pos, 5 * SOL as u64, 1, up, 2_000 * SOL as u64, X18, &p).unwrap();
    assert_eq!(inc.next.initial_collateral, pos.initial_collateral, "no new cap for a capped position");
    // merged position stays capped at the old 9 SOL
    let (capped, hit) = capped_pnl(&inc.next, up, &p).unwrap();
    assert!(hit && capped == 9 * SOL as i128);
}

#[test]
fn increase_from_flat_or_loss_sums_margins() {
    let p = Params::DEFAULT;
    let pos = pos_at(Side::Short, SOL as u64, 5, P0);
    let inc = compute_increase(&pos, 2 * SOL as u64, 5, P0, 2_000 * SOL as u64, X18, &p).unwrap();
    // at entry the old piece has its whole cap left, so the merged cap is the sum (9 x 3 SOL)
    assert_eq!(inc.next.initial_collateral, 3 * SOL);
}

/// Property: after any increase, the merged capped PnL never exceeds what the old piece alone (capped)
/// plus the new piece (uncapped) would earn at any later price, and never exceeds MULT x all margin.
#[test]
fn increase_never_widens_existing_cap() {
    let p = Params::DEFAULT;
    let mut seed = 0x9e37_79b9_7f4a_7c15u64;
    let mut rnd = |lo: u64, hi: u64| {
        seed ^= seed << 13;
        seed ^= seed >> 7;
        seed ^= seed << 17;
        lo + seed % (hi - lo + 1)
    };
    let mut checked = 0;
    for _ in 0..3_000 {
        let side = if rnd(0, 1) == 0 { Side::Long } else { Side::Short };
        let c0 = rnd(5, 500) * 10_000_000; // 0.05 .. 5 SOL
        let pos = pos_at(side, c0, rnd(1, 10), P0);
        // fill anywhere from -60% to +200%
        let fill = P0 * rnd(40, 300) as u128 / 100;
        if at_profit_cap(&pos, fill, &p).unwrap() {
            continue; // refused by the program
        }
        let add_c = rnd(5, 500) * 10_000_000;
        let Ok(inc) = compute_increase(&pos, add_c, rnd(1, 10), fill, 2_000 * SOL as u64, X18, &p) else { continue };
        let all_margin = (c0 + add_c) as i128 * p.max_profit_mult as i128;
        for k in 0..60u128 {
            let px = P0 * (10 + k * 10) / 100; // 0.1x .. 6x
            let (merged, _) = capped_pnl(&inc.next, px, &p).unwrap();
            let (old, _) = capped_pnl(&pos, px, &p).unwrap();
            let new = pnl(side, inc.open.size, fill, px).unwrap();
            // a few lamports of rounding from the weighted entry price
            assert!(merged <= old + new + 3, "merged {merged} > old {old} + new {new}");
            assert!(merged <= all_margin);
        }
        checked += 1;
    }
    assert!(checked > 1_000);
}

// ---------------------------------------------------------------- L1 / H1

#[test]
fn defaults_inside_bounds() {
    assert!(Params::DEFAULT.validate());
    let (lo, d, hi) = (Params::MIN.fields(), Params::DEFAULT.fields(), Params::MAX.fields());
    for i in 0..d.len() {
        assert!(lo[i] <= d[i] && d[i] <= hi[i], "field {i}");
    }
    assert!(Params::DEFAULT.max_active_oi_markets <= MAX_ACTIVE_OI_MARKETS_LIMIT);
}

#[test]
fn dangerous_values_refused() {
    let d = Params::DEFAULT;
    let bad = [
        Params { settle_price_drop_e9: 0, ..d },       // every market settles on the next status call
        Params { settle_liq_drop_e9: 100_000_000, ..d },
        Params { max_profit_mult: 0, ..d },            // retroactively caps all open profit at zero
        Params { twap_window_slots: 2, ..d },          // a TWAP one block can steer
        Params { twap_window_slots: 256, ..d },        // longer than the ring buffer
        Params { max_dev_e9: 0, ..d },
        Params { stale_slots: 0, ..d },
        Params { stale_slots: 140, ..d },              // not below the TWAP window
        Params { min_delay_slots: 0, ..d },            // same-slot fills
        Params { list_min_quote_lamports: 0, ..d },    // any pool can list
        Params { fee_bps_x10: 50_000, ..d },
        Params { impact_max_e9: 900_000_000, ..d },
        Params { borrow_slope_h_e9: E9 as u64, ..d },  // 100 %/h borrow
        Params { liq_reward_e9: 500_000_000, ..d },
        Params { oi_depth_frac_e9: E9 as u64, ..d },
        Params { settle_window_slots: 100_000, ..d },  // longer than the history ring
        Params { min_collateral_lamports: 0, ..d },
        Params { max_collateral_lamports: 1, ..d },
        Params { max_active_oi_markets: 0, ..d },
        Params { max_active_oi_markets: MAX_ACTIVE_OI_MARKETS_LIMIT + 1, ..d },
        Params { tier_5x_quote_lamports: 2_000 * SOL as u64, ..d }, // tiers out of order
        Params { reduce_only_quote_lamports: 200 * SOL as u64, ..d },
    ];
    for (i, p) in bad.iter().enumerate() {
        assert!(!p.validate(), "case {i} must be refused");
    }
    assert!(Params::MIN.fields().iter().zip(Params::MAX.fields()).all(|(a, b)| *a <= b));
}

// ---------------------------------------------------------------- L5

#[test]
fn one_sample_depth_dip_does_not_settle() {
    let p = Params::DEFAULT;
    let hist = [HistoryPoint { slot: 9_800, price_x18: P0, depth: 500 * SOL as u64 }];
    // spot depth crashed to 50 SOL in one sample, TWAP depth still ~480 SOL
    let (s, r) = next_market_status(Status::Active, false, 10_000, 9_999, P0, 50 * SOL as u64, 480 * SOL as u64, hist.iter(), true, 1, 0, &p).unwrap();
    assert_eq!((s, r), (Status::ReduceOnly, StatusReason::LowLiquidity));
    // a sustained collapse moves the TWAP depth too
    let (s, r) = next_market_status(Status::Active, false, 10_000, 9_999, P0, 50 * SOL as u64, 100 * SOL as u64, hist.iter(), true, 1, 0, &p).unwrap();
    assert_eq!((s, r), (Status::Settling, StatusReason::LiquidityCollapse));
}
