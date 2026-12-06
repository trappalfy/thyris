//! Replays tests/extra-vectors.json (generated from packages/core by scripts/gen-extra-vectors.ts):
//! computeIncrease, computeDecrease, readOracle, pumpswapReserves, acceptablePrice.
use serde_json::Value;
use std::fs;
use thyris_math::*;

fn load() -> Value {
    let path = format!("{}/tests/extra-vectors.json", env!("CARGO_MANIFEST_DIR"));
    serde_json::from_str(&fs::read_to_string(&path).unwrap()).unwrap()
}
fn u(v: &Value) -> u128 {
    v.as_str().unwrap().parse().unwrap()
}
fn i(v: &Value) -> i128 {
    v.as_str().unwrap().parse().unwrap()
}
fn u64_(v: &Value) -> u64 {
    v.as_str().unwrap().parse().unwrap()
}
fn side(v: &Value) -> Side {
    if v.as_str().unwrap() == "long" {
        Side::Long
    } else {
        Side::Short
    }
}
fn pos(v: &Value) -> Pos {
    Pos {
        side: side(&v["side"]),
        size: u(&v["size"]),
        entry_price_x18: u(&v["entryPriceX18"]),
        collateral: u(&v["collateral"]),
        initial_collateral: u(&v["initialCollateral"]),
        entry_notional: u(&v["entryNotional"]),
        borrow_index_x18: u(&v["borrowIndexX18"]),
    }
}

#[test]
fn increases() {
    let v = load();
    let p = Params::DEFAULT;
    let cases = v["increases"].as_array().unwrap();
    assert!(cases.len() >= 100);
    for (n, c) in cases.iter().enumerate() {
        let a = &c["add"];
        let r = compute_increase(&pos(&c["pos"]), u64_(&a["collateral"]), u64_(&a["leverage"]), u(&a["priceX18"]), u64_(&a["depth"]), u(&c["indexNowX18"]), &p);
        if !c["ok"].as_bool().unwrap() {
            assert!(r.is_err(), "case {n} should fail");
            continue;
        }
        let r = r.unwrap();
        assert_eq!(r.open.open_fee, u(&c["openFee"]), "case {n} openFee");
        assert_eq!(r.open.impact_fee, u(&c["impactFee"]), "case {n} impact");
        assert_eq!(r.borrow_settled, u(&c["borrowSettled"]), "case {n} borrow");
        assert_eq!(r.next, pos(&c["next"]), "case {n} next");
    }
}

#[test]
fn decreases() {
    let v = load();
    let p = Params::DEFAULT;
    for (n, c) in v["decreases"].as_array().unwrap().iter().enumerate() {
        let r = compute_decrease(&pos(&c["pos"]), u(&c["fractionE9"]), u(&c["priceX18"]), u64_(&c["depth"]), u(&c["indexNowX18"]), &p).unwrap();
        let s = &c["slice"];
        assert_eq!(r.slice.payout, u(&s["payout"]), "case {n} payout");
        assert_eq!(r.slice.pool_delta, i(&s["poolDelta"]), "case {n} poolDelta");
        assert_eq!(r.slice.fees, u(&s["fees"]), "case {n} fees");
        assert_eq!(r.slice.bad_debt, u(&s["badDebt"]), "case {n} badDebt");
        assert_eq!(r.slice.pnl, i(&s["pnl"]), "case {n} pnl");
        match &c["next"] {
            Value::Null => assert!(r.next.is_none(), "case {n} next none"),
            nx => assert_eq!(r.next.unwrap(), pos(nx), "case {n} next"),
        }
    }
    assert!(compute_decrease(&pos(&v["decreases"][0]["pos"]), 0, 1, 1, 0, &p).is_err());
    assert!(compute_decrease(&pos(&v["decreases"][0]["pos"]), E9 + 1, 1, 1, 0, &p).is_err());
}

#[test]
fn oracles() {
    let v = load();
    let p = Params::DEFAULT;
    for (n, c) in v["oracles"].as_array().unwrap().iter().enumerate() {
        let samples: Vec<Sample> = c["samples"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| Sample { slot: u64_(&s["slot"]), price_x18: u(&s["priceX18"]), depth: u64_(&s["depth"]) })
            .collect();
        let keep = &samples[samples.len().saturating_sub(PRICE_BUFFER_LEN)..];
        let r = read_oracle(keep.iter().rev().copied(), u64_(&c["slotNow"]), &p).unwrap();
        match &c["read"] {
            Value::Null => assert!(r.is_none(), "case {n} none"),
            e => {
                let r = r.unwrap();
                assert_eq!(r.twap.price_x18, u(&e["twapX18"]), "case {n} twap");
                assert_eq!(r.twap.depth as u128, u(&e["twapDepth"]), "case {n} twap depth");
                assert_eq!(r.depth_safe as u128, u(&e["depthSafe"]), "case {n} depthSafe");
                assert_eq!(r.stale, e["stale"].as_bool().unwrap(), "case {n} stale");
                assert_eq!(r.deviation, e["deviation"].as_bool().unwrap(), "case {n} deviation");
            }
        }
    }
    assert_eq!(read_oracle(core::iter::empty(), 10, &p).unwrap(), None);
}

#[test]
fn reserves() {
    let v = load();
    for (n, c) in v["reserves"].as_array().unwrap().iter().enumerate() {
        let r = pumpswap_reserves(u64_(&c["quoteVault"]), u64_(&c["baseVault"]), i(&c["vqr"]), u64_(&c["pf"]), u64_(&c["cf"]));
        if !c["ok"].as_bool().unwrap() {
            assert!(r.is_err(), "case {n}");
            continue;
        }
        let r = r.unwrap();
        assert_eq!(r.q_eff as u128, u(&c["qEff"]), "case {n} qEff");
        assert_eq!(r.depth as u128, u(&c["depth"]), "case {n} depth");
        assert_eq!(r.price_x18, u(&c["priceX18"]), "case {n} price");
    }
    // negative effective reserves and empty base are rejected
    assert_eq!(pumpswap_reserves(10, 1, -11, 0, 0), Err(MathError::Negative));
    assert_eq!(pumpswap_reserves(10, 0, 0, 0, 0), Err(MathError::DivByZero));
    // fees above the vault floor depth at zero
    assert_eq!(pumpswap_reserves(10, 1, 0, 8, 8).unwrap().depth, 0);
}

#[test]
fn acceptable_prices() {
    let v = load();
    for (n, c) in v["acceptable"].as_array().unwrap().iter().enumerate() {
        let r = acceptable_price(side(&c["side"]), c["isOpen"].as_bool().unwrap(), u(&c["refX18"]), u(&c["slippageE9"])).unwrap();
        assert_eq!(r, u(&c["out"]), "case {n}");
    }
}

#[test]
fn status_allows_matches_ts() {
    assert_eq!(status_allows(Status::Active), (true, true));
    assert_eq!(status_allows(Status::ReduceOnly), (false, true));
    assert_eq!(status_allows(Status::Settling), (false, true));
    assert_eq!(status_allows(Status::Delisted), (false, false));
}
