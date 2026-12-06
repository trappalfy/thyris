//! Seeded fuzz: thyris-math invariants, and a random trading sequence on LiteSVM checking that the
//! pool's custody always equals rent + balance + treasury share and that lamports are conserved.
use thyris_integration::*;
use thyris_perps::state::{self as ps, Side};

struct Rng(u64);
impl Rng {
    fn next(&mut self) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        self.0
    }
    fn range(&mut self, lo: u64, hi: u64) -> u64 {
        lo + self.next() % (hi - lo + 1)
    }
}

#[test]
fn math_invariants() {
    let p = m::Params::DEFAULT;
    let mut r = Rng(0x5eed_0001);
    let x18 = m::X18;
    for _ in 0..20_000 {
        let side = if r.next() % 2 == 0 { m::Side::Long } else { m::Side::Short };
        let c = r.range(p.min_collateral_lamports, p.max_collateral_lamports);
        let lev = r.range(1, 10);
        let entry = (r.range(1, 1_000_000) as u128) * x18 / 1_000_000_000_000;
        let depth = r.range(60, 20_000) * SOL;
        let Ok(o) = m::compute_open(c, lev, entry.max(1), depth, &p) else { continue };
        // open: fees come out of the margin, nothing is created
        assert_eq!(o.collateral + o.open_fee + o.impact_fee, c as u128);
        let pos = m::Pos {
            side,
            size: o.size,
            entry_price_x18: entry.max(1),
            collateral: o.collateral,
            initial_collateral: c as u128,
            entry_notional: o.entry_notional,
            borrow_index_x18: 0,
        };
        let price = (entry.max(1) * r.range(1, 400) as u128 / 100).max(1);
        let idx = r.range(0, 1_000_000) as u128 * 1_000_000_000;
        let cl = m::compute_close(&pos, price, depth, idx, &p).unwrap();
        // close: what the trader gets plus what the pool keeps is exactly the margin
        assert_eq!(cl.payout as i128 + cl.pool_delta, pos.collateral as i128);
        let value = pos.collateral as i128 + cl.pnl;
        assert!(cl.fees as i128 <= value.max(0));
        assert!(cl.bad_debt == 0 || value < 0);
        assert!(cl.pnl <= m::profit_cap(pos.initial_collateral, &p) as i128);
        // liquidation flows
        let lq = m::compute_liquidation(&pos, price, idx, &p).unwrap();
        assert_eq!(lq.pool_delta, pos.collateral as i128 - lq.reward as i128);
        // fee split
        let (to_pool, to_t) = m::split_fee(cl.fees, &p).unwrap();
        assert_eq!(to_pool + to_t, cl.fees);
        // partial close: slices add up
        let f = r.range(1, 1_000_000_000) as u128;
        let d = m::compute_decrease(&pos, f, price, depth, idx, &p).unwrap();
        if let Some(n) = d.next {
            assert_eq!(n.size + d.slice_pos.size, pos.size);
            assert_eq!(n.collateral + d.slice_pos.collateral, pos.collateral);
            assert_eq!(n.initial_collateral + d.slice_pos.initial_collateral, pos.initial_collateral);
            assert_eq!(n.entry_notional + d.slice_pos.entry_notional, pos.entry_notional);
        }
        // liquidation price estimate is consistent with the equity test (no borrow)
        let l_max = [3u64, 5, 10][(r.next() % 3) as usize];
        let lp = m::liquidation_price_x18(side, pos.size, pos.entry_price_x18, pos.collateral, l_max, &p).unwrap();
        if lp > 1000 && pos.size > 1_000_000 {
            let (safe, unsafe_) = match side {
                m::Side::Long => (lp + lp / 50, lp - lp / 50),
                m::Side::Short => (lp - lp / 50, lp + lp / 50),
            };
            assert!(!m::equity(&pos, safe, 0, l_max, &p).unwrap().liquidatable, "2% on the safe side");
            assert!(m::equity(&pos, unsafe_, 0, l_max, &p).unwrap().liquidatable, "2% past");
        }
    }
}

#[test]
fn random_trading_conserves_lamports() {
    let mut w = world(test_params(), 2_000 * SOL, 2);
    let mut r = Rng(0xc0ffee);
    let mut traders: Vec<Trader> = (0..4).map(|_| w.env.trader(20 * SOL)).collect();
    let vaults: Vec<Pubkey> = traders.iter().map(|t| t.vault).collect();
    let markets = [w.market(0), w.market(1)];
    let positions = |w: &World| -> Vec<Pubkey> {
        let mut v = vec![];
        for t in &vaults {
            for mk in &markets {
                for s in [Side::Long, Side::Short] {
                    let k = position_pda(t, mk, s);
                    if w.env.exists(&k) {
                        v.push(k);
                    }
                }
            }
        }
        v
    };
    let pool_rent = w.env.rent(8 + <ps::Pool as anchor_lang::Space>::INIT_SPACE);
    for step in 0..60 {
        let action = r.next() % 6;
        let ti = (r.next() % 4) as usize;
        let mi = (r.next() % 2) as usize;
        let side = if r.next() % 2 == 0 { Side::Long } else { Side::Short };
        match action {
            0 | 1 => {
                let c = r.range(SOL / 10, 2 * SOL);
                let lev = r.range(1, 5);
                let market = markets[mi];
                let px = w.twap(mi);
                let (req, res) = w.env.open(&mut traders[ti], &market, side, c, lev, acceptable(side, true, px, 50_000_000));
                if res.is_ok() {
                    w.env.advance(2);
                    let p = w.pools[mi].clone();
                    w.env.crank(&p).ok();
                    let _ = w.env.fulfill(&req);
                    if w.env.exists(&req) {
                        w.env.advance(200);
                        w.env.cancel_expired(&req).unwrap();
                    }
                }
            }
            2 => {
                let ps_ = positions(&w);
                if let Some(k) = ps_.get((r.next() as usize) % ps_.len().max(1)) {
                    let pos: ps::Position = w.env.get(k);
                    let ti = vaults.iter().position(|v| *v == pos.vault).unwrap();
                    let frac = if r.next() % 2 == 0 { None } else { Some(r.range(100_000_000, 900_000_000)) };
                    w.close_filled(&mut traders[ti], k, frac);
                }
            }
            3 => {
                let (num, den) = [(90, 100), (110, 100), (80, 100), (120, 100), (100, 100)][(r.next() % 5) as usize];
                w.move_price(mi, num, den);
            }
            _ => {
                for k in positions(&w) {
                    let _ = w.env.liquidate(&k);
                    if w.env.exists(&k) {
                        let _ = w.env.auto_close(&k);
                    }
                }
            }
        }
        // invariants after every step
        let pool = w.env.pool();
        assert_eq!(w.env.lamports(&pool_pda()), pool_rent + pool.balance + pool.treasury_accrued, "pool custody, step {step}");
        let mut locked = 0u128;
        let mut active = 0u32;
        for (i, mk) in markets.iter().enumerate() {
            let m_: ps::Market = w.env.market(&w.pools[i]);
            let mut sl = 0u128;
            let mut ss = 0u128;
            let mut n = 0u32;
            for k in positions(&w) {
                let pos: ps::Position = w.env.get(&k);
                if pos.market == *mk {
                    n += 1;
                    match pos.side {
                        Side::Long => sl += pos.size,
                        Side::Short => ss += pos.size,
                    }
                    assert_eq!(w.env.lamports(&k), w.env.rent(ps::POSITION_SPACE) + pos.collateral, "position custody");
                }
            }
            assert_eq!((m_.size_long, m_.size_short, m_.open_positions), (sl, ss, n), "market OI, step {step}");
            locked += m_.oi_long + m_.oi_short;
            active += m_.has_oi() as u32;
        }
        assert_eq!(pool.locked_notional, locked);
        assert_eq!(pool.active_oi_markets, active);
    }
    // close everything; then the LP can withdraw down to the locked part
    for k in positions(&w) {
        let pos: ps::Position = w.env.get(&k);
        let ti = vaults.iter().position(|v| *v == pos.vault).unwrap();
        w.close_filled(&mut traders[ti], &k, None);
    }
    let pool = w.env.pool();
    assert_eq!((pool.locked_notional, pool.active_oi_markets, pool.abs_net_exposure), (0, 0, 0));
    println!("after random trading: pool balance {} treasury {} bad debt {}", pool.balance, pool.treasury_accrued, pool.bad_debt_total);
}
