use thyris_integration::*;
use thyris_perps::state as ps;

#[test]
fn smoke_open_close() {
    let mut env = Env::new(test_params());
    let (_lp, _tok) = env.seed_pool(1_000 * SOL);
    let pools = env.load_fixture("pumpswap-pools.json");
    let p = pools[0].clone();
    env.list_and_warm(&p);
    let market = market_pda(&p.mint);
    let mut t = env.trader(10 * SOL);
    let px = env.twap(&p).unwrap().price_x18;
    let (req, r) = env.open(&mut t, &market, ps::Side::Long, SOL, 3, acceptable(ps::Side::Long, true, px, SLIP_1PCT));
    let m = r.map_err(|f| format!("{:?}\n{}", f.err, f.meta.logs.join("\n"))).unwrap();
    println!("open CU {}", m.compute_units_consumed);
    env.advance(2);
    env.crank(&p).unwrap();
    let m = env.fulfill(&req).map_err(|f| format!("{:?}\n{}", f.err, f.meta.logs.join("\n"))).unwrap();
    println!("fulfill CU {}", m.compute_units_consumed);
    let pos_key = position_pda(&t.vault, &market, ps::Side::Long);
    let pos: ps::Position = env.get(&pos_key);
    println!("{pos:?}");
    let (creq, r) = env.owner_request(&mut t, &pos_key, None, acceptable(ps::Side::Long, false, px, SLIP_1PCT));
    r.unwrap();
    env.advance(2);
    env.crank(&p).unwrap();
    let m = env.fulfill(&creq).map_err(|f| format!("{:?}\n{}", f.err, f.meta.logs.join("\n"))).unwrap();
    println!("close CU {}", m.compute_units_consumed);
    assert!(!env.exists(&pos_key));
    println!("vault free {}", env.vault_free(&t.vault));
}
