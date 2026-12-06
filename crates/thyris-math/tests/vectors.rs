//! Replays packages/core/vectors/*.json. Every integer must match the TypeScript output exactly.
use serde_json::Value;
use std::fs;
use thyris_math::*;

fn load(name: &str) -> Value {
    let path = format!("{}/../../packages/core/vectors/{}.json", env!("CARGO_MANIFEST_DIR"), name);
    serde_json::from_str(&fs::read_to_string(&path).unwrap_or_else(|e| panic!("{path}: {e}"))).unwrap()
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
    match v.as_str().unwrap() {
        "long" => Side::Long,
        _ => Side::Short,
    }
}

fn params(v: &Value) -> Params {
    params_from(&v["params"])
}

fn params_from(v: &Value) -> Params {
    let g = |k: &str| u64_(&v[k]);
    let p = Params {
        fee_bps_x10: g("feeBpsX10"),
        impact_k_e9: g("impactKE9"),
        impact_max_e9: g("impactMaxE9"),
        borrow_base_h_e9: g("borrowBaseHE9"),
        borrow_slope_h_e9: g("borrowSlopeHE9"),
        fee_to_pool_e9: g("feeToPoolE9"),
        twap_window_slots: g("twapWindowSlots"),
        max_dev_e9: g("maxDevE9"),
        stale_slots: g("staleSlots"),
        min_delay_slots: g("minDelaySlots"),
        request_ttl_slots: g("requestTtlSlots"),
        list_min_quote_lamports: g("listMinQuoteLamports"),
        tier_5x_quote_lamports: g("tier5xQuoteLamports"),
        tier_10x_quote_lamports: g("tier10xQuoteLamports"),
        reduce_only_quote_lamports: g("reduceOnlyQuoteLamports"),
        settle_price_drop_e9: g("settlePriceDropE9"),
        settle_liq_drop_e9: g("settleLiqDropE9"),
        settle_window_slots: g("settleWindowSlots"),
        reduce_only_stale_slots: g("reduceOnlyStaleSlots"),
        oi_depth_frac_e9: g("oiDepthFracE9"),
        oi_pool_frac_e9: g("oiPoolFracE9"),
        max_net_exposure_e9: g("maxNetExposureE9"),
        max_profit_mult: g("maxProfitMult"),
        liq_reward_e9: g("liqRewardE9"),
        min_collateral_lamports: g("minCollateralLamports"),
        max_collateral_lamports: g("maxCollateralLamports"),
        max_active_oi_markets: g("maxActiveOiMarkets"),
    };
    p
}

fn default_params(v: &Value) -> Params {
    let p = params(v);
    assert_eq!(p, Params::DEFAULT, "vector params must equal Params::DEFAULT");
    assert!(p.validate());
    p
}

/// PARAM_BOUNDS in TS == Params::MIN / Params::MAX (the ops tool and the program refuse the same values).
#[test]
fn bounds() {
    let v = load("bounds");
    default_params(&v);
    let b = &v["cases"][0];
    assert_eq!(params_from(&b["min"]), Params::MIN);
    assert_eq!(params_from(&b["max"]), Params::MAX);
}

#[test]
fn positions() {
    let v = load("positions");
    let p = default_params(&v);
    let cases = v["cases"].as_array().unwrap();
    assert!(cases.len() > 100);
    for (n, c) in cases.iter().enumerate() {
        let inp = &c["input"];
        let o = compute_open(u64_(&inp["collateral"]), u64_(&inp["leverage"]), u(&inp["priceX18"]), u64_(&inp["depth"]), &p).unwrap();
        let e = &c["open"];
        assert_eq!(o.notional, u(&e["notional"]), "case {n} notional");
        assert_eq!(o.size, u(&e["size"]), "case {n} size");
        assert_eq!(o.open_fee, u(&e["openFee"]), "case {n} openFee");
        assert_eq!(o.impact_fee, u(&e["impactFee"]), "case {n} impactFee");
        assert_eq!(o.collateral, u(&e["collateral"]), "case {n} collateral");
        assert_eq!(o.entry_notional, u(&e["entryNotional"]), "case {n} entryNotional");

        let l_max = u64_(&c["lMax"]);
        assert_eq!(mmr_e9(l_max).unwrap(), u(&c["mmrE9"]), "case {n} mmr");
        let s = side(&inp["side"]);
        let entry = u(&inp["priceX18"]);
        let x = &c["exit"];
        let pos = Pos {
            side: s,
            size: o.size,
            entry_price_x18: entry,
            collateral: o.collateral,
            initial_collateral: u(&inp["collateral"]),
            entry_notional: o.entry_notional,
            borrow_index_x18: u(&x["entryIndexX18"]),
        };
        assert_eq!(
            liquidation_price_x18(s, o.size, entry, o.collateral, l_max, &p).unwrap(),
            u(&c["liqPriceX18"]),
            "case {n} liq price"
        );
        let idx = accrue_borrow_index(pos.borrow_index_x18, u(&x["rateHE9"]), u64_(&x["elapsedSecs"])).unwrap();
        assert_eq!(idx, u(&x["indexNowX18"]), "case {n} index");

        let price = u(&x["priceX18"]);
        let q = u64_(&x["depth"]);
        let eq = equity(&pos, price, idx, l_max, &p).unwrap();
        let ee = &c["equity"];
        assert_eq!(eq.pnl, i(&ee["pnl"]), "case {n} eq pnl");
        assert_eq!(eq.borrow, u(&ee["borrow"]), "case {n} eq borrow");
        assert_eq!(eq.close_fee_est, u(&ee["closeFeeEst"]), "case {n} closeFeeEst");
        assert_eq!(eq.equity, i(&ee["equity"]), "case {n} equity");
        assert_eq!(eq.maintenance, u(&ee["maintenance"]), "case {n} maintenance");
        assert_eq!(eq.liquidatable, ee["liquidatable"].as_bool().unwrap(), "case {n} liquidatable");
        assert_eq!(eq.profit_cap_hit, ee["profitCapHit"].as_bool().unwrap(), "case {n} cap");

        let cl = compute_close(&pos, price, q, idx, &p).unwrap();
        let ce = &c["close"];
        assert_eq!(cl.pnl, i(&ce["pnl"]), "case {n} close pnl");
        assert_eq!(cl.exit_notional, u(&ce["exitNotional"]), "case {n} exitNotional");
        assert_eq!(cl.close_fee, u(&ce["closeFee"]), "case {n} closeFee");
        assert_eq!(cl.impact_fee, u(&ce["impactFee"]), "case {n} close impact");
        assert_eq!(cl.borrow, u(&ce["borrow"]), "case {n} borrow");
        assert_eq!(cl.payout, u(&ce["payout"]), "case {n} payout");
        assert_eq!(cl.pool_delta, i(&ce["poolDelta"]), "case {n} poolDelta");
        assert_eq!(cl.fees, u(&ce["fees"]), "case {n} fees");
        assert_eq!(cl.bad_debt, u(&ce["badDebt"]), "case {n} badDebt");

        let lq = compute_liquidation(&pos, price, idx, &p).unwrap();
        let le = &c["liquidation"];
        assert_eq!(lq.reward, u(&le["reward"]), "case {n} reward");
        assert_eq!(lq.remainder, i(&le["remainder"]), "case {n} remainder");
        assert_eq!(lq.pool_delta, i(&le["poolDelta"]), "case {n} liq poolDelta");
        assert_eq!(lq.fees, u(&le["fees"]), "case {n} liq fees");
        assert_eq!(lq.bad_debt, u(&le["badDebt"]), "case {n} liq badDebt");
    }
}

#[test]
fn brief_example_3_9() {
    let p = Params::DEFAULT;
    let o = compute_open(1_000_000_000, 5, 50_000_000_000_000_000, 500_000_000_000, &p).unwrap();
    assert_eq!(o.collateral, 992_750_000);
    let pos = Pos {
        side: Side::Long,
        size: o.size,
        entry_price_x18: 50_000_000_000_000_000,
        collateral: o.collateral,
        initial_collateral: 1_000_000_000,
        entry_notional: o.entry_notional,
        borrow_index_x18: 0,
    };
    let idx = accrue_borrow_index(0, 100_000, 3 * 3600).unwrap();
    let c = compute_close(&pos, 60_000_000_000_000_000, 500_000_000_000, idx, &p).unwrap();
    assert_eq!(c.payout, 1_981_350_000);
}

#[test]
fn rates() {
    let v = load("rates");
    let p = default_params(&v);
    for (n, c) in v["cases"].as_array().unwrap().iter().enumerate() {
        assert_eq!(impact_rate_e9(u(&c["notional"]), u64_(&c["depth"]), &p).unwrap(), u(&c["impactRateE9"]), "case {n}");
        let ut = utilization_e9(u(&c["locked"]), u(&c["pool"])).unwrap();
        assert_eq!(ut, u(&c["utilizationE9"]), "case {n} util");
        assert_eq!(borrow_rate_h_e9(ut, &p).unwrap(), u(&c["borrowRateHE9"]), "case {n} rate");
    }
}

#[test]
fn twap_vectors() {
    let v = load("twap");
    for (n, c) in v["cases"].as_array().unwrap().iter().enumerate() {
        let samples: Vec<Sample> = c["samples"]
            .as_array()
            .unwrap()
            .iter()
            .map(|s| {
                let sp = spot_price_x18(u64_(&s["quote"]), u64_(&s["base"])).unwrap();
                assert_eq!(sp, u(&s["priceX18"]), "case {n} spot");
                Sample { slot: u64_(&s["slot"]), price_x18: sp, depth: u64_(&s["depth"]) }
            })
            .collect();
        // keep only the newest PRICE_BUFFER_LEN like the ring buffer
        let keep = &samples[samples.len().saturating_sub(PRICE_BUFFER_LEN)..];
        let t = twap(keep.iter().rev().copied(), u64_(&c["slotNow"]), u64_(&c["window"])).unwrap();
        match &c["twap"] {
            Value::Null => assert!(t.is_none(), "case {n} expected none"),
            e => {
                let t = t.unwrap_or_else(|| panic!("case {n} expected some"));
                assert_eq!(t.price_x18, u(&e["priceX18"]), "case {n} twap price");
                assert_eq!(t.depth as u128, u(&e["depth"]), "case {n} twap q");
            }
        }
    }
}

#[test]
fn limits() {
    let v = load("limits");
    let p = default_params(&v);
    for (n, c) in v["cases"].as_array().unwrap().iter().enumerate() {
        let x = &c["input"];
        let r = check_open_limits(
            side(&x["side"]),
            u64_(&x["collateral"]),
            u64_(&x["leverage"]),
            u64_(&x["lMax"]),
            u64_(&x["depthSafe"]),
            i(&x["poolEquity"]),
            u(&x["longNotional"]),
            u(&x["shortNotional"]),
            u(&x["poolAbsNetExposure"]),
            &p,
        )
        .unwrap();
        let err = r.error.map(|e| format!("{e:?}"));
        assert_eq!(err.as_deref(), c["error"].as_str(), "case {n} error");
        assert_eq!(r.error.is_none(), c["ok"].as_bool().unwrap(), "case {n} ok");
        assert_eq!(r.max_notional, u(&c["maxNotional"]), "case {n} maxNotional");
        assert_eq!(r.max_collateral, u(&c["maxCollateral"]), "case {n} maxCollateral");
    }
}

#[test]
fn triggers() {
    let v = load("triggers");
    for (n, c) in v["cases"].as_array().unwrap().iter().enumerate() {
        let kind = match c["kind"].as_str().unwrap() {
            "limitOpen" => TriggerKind::LimitOpen,
            "takeProfit" => TriggerKind::TakeProfit,
            _ => TriggerKind::StopLoss,
        };
        let (sd, tw, lv) = (side(&c["side"]), u(&c["twapX18"]), u(&c["levelX18"]));
        assert_eq!(trigger_fill_price(sd, kind, tw, lv), u(&c["fill"]), "case {n}");
        let spot = c["spotX18"].as_str().map(|s| s.parse::<u128>().unwrap());
        assert_eq!(fill_price(sd, c["isOpen"].as_bool().unwrap(), spot, tw), u(&c["marketFill"]), "case {n} marketFill");
        let fired = c["triggerFill"].as_str().map(|s| s.parse::<u128>().unwrap());
        assert_eq!(trigger_fill(sd, kind, spot, tw, lv), fired, "case {n} triggerFill");
    }
}

#[test]
fn status() {
    let v = load("status");
    let p = default_params(&v);
    for (n, c) in v["cases"].as_array().unwrap().iter().enumerate() {
        let x = &c["input"];
        let st = match x["status"].as_str().unwrap() {
            "active" => Status::Active,
            "reduceOnly" => Status::ReduceOnly,
            "settling" => Status::Settling,
            _ => Status::Delisted,
        };
        let hist: Vec<HistoryPoint> = x["history"]
            .as_array()
            .unwrap()
            .iter()
            .map(|h| HistoryPoint { slot: u64_(&h["slot"]), price_x18: u(&h["priceX18"]), depth: u64_(&h["depth"]) })
            .collect();
        let (s, r) = next_market_status(
            st,
            x["adminReduceOnly"].as_bool().unwrap(),
            u64_(&x["slotNow"]),
            u64_(&x["lastSampleSlot"]),
            u(&x["priceX18"]),
            u64_(&x["depthSafe"]),
            u64_(&x["twapDepth"]),
            hist.iter(),
            x["poolValid"].as_bool().unwrap(),
            u(&x["oiLong"]),
            u(&x["oiShort"]),
            &p,
        )
        .unwrap();
        let name = match s {
            Status::Active => "active",
            Status::ReduceOnly => "reduceOnly",
            Status::Settling => "settling",
            Status::Delisted => "delisted",
        };
        assert_eq!(name, c["status"].as_str().unwrap(), "case {n} status");
        let reason = format!("{r:?}");
        let expected = c["reason"].as_str().unwrap();
        assert_eq!(reason.to_lowercase(), expected.to_lowercase(), "case {n} reason");
    }
}
