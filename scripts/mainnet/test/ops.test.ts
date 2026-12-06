import { DEFAULT_PARAMS, solToLamports } from "@thyris/core";
import { perpsIx } from "@thyris/sdk";
import { describe as group, expect, it } from "vitest";
import { LAUNCH_PARAMS, applySets, assertValidParams, describe, diffParams } from "../src/params";

group("launch params", () => {
  it("are the defaults with the 0.5 SOL margin cap", () => {
    expect(diffParams(DEFAULT_PARAMS, LAUNCH_PARAMS).map((d) => d.key)).toEqual(
      DEFAULT_PARAMS.maxCollateralLamports === solToLamports("0.5") ? [] : ["maxCollateralLamports"],
    );
    expect(LAUNCH_PARAMS.maxCollateralLamports).toBe(500_000_000n);
  });

  it("encode into init_config exactly as given", () => {
    const lister = "Fu11ofListers1111111111111111111111111111111" as never;
    const enc = perpsIx
      .getInitConfigInstructionDataEncoder()
      .encode({ admin: "11111111111111111111111111111111" as never, treasury: "11111111111111111111111111111111" as never, lister, params: LAUNCH_PARAMS });
    const back = perpsIx.getInitConfigInstructionDataDecoder().decode(enc);
    expect(diffParams(LAUNCH_PARAMS, back.params)).toEqual([]);
    expect(back.lister).toBe(lister);
  });

  it("pass the program's bounds (Params::validate)", () => {
    expect(() => assertValidParams(LAUNCH_PARAMS)).not.toThrow();
    expect(LAUNCH_PARAMS.maxActiveOiMarkets).toBe(10n);
  });
});

group("--set overrides", () => {
  it("take raw integers, E9 decimals and SOL amounts", () => {
    const p = applySets(LAUNCH_PARAMS, ["maxDevE9=0.05", "maxCollateralLamports=1.5sol", "twapWindowSlots=200"]);
    expect(p.maxDevE9).toBe(50_000_000n);
    expect(p.maxCollateralLamports).toBe(1_500_000_000n);
    expect(p.twapWindowSlots).toBe(200n);
    expect(diffParams(LAUNCH_PARAMS, p).map((d) => d.key).sort()).toEqual(["maxCollateralLamports", "maxDevE9", "twapWindowSlots"]);
  });

  it("refuse unknown keys and malformed values", () => {
    expect(() => applySets(LAUNCH_PARAMS, ["maxCollateral=1"])).toThrow(/unknown parameter/);
    expect(() => applySets(LAUNCH_PARAMS, ["twapWindowSlots=1.5"])).toThrow(/integer/);
    expect(() => applySets(LAUNCH_PARAMS, ["twapWindowSlots=-3"])).toThrow(/integer/);
    expect(() => applySets(LAUNCH_PARAMS, ["feeBpsX10"])).toThrow(/key=value/);
  });

  it("are checked against the program's bounds before signing", () => {
    expect(() => assertValidParams(applySets(LAUNCH_PARAMS, ["settlePriceDropE9=0"]))).toThrow(/settlePriceDropE9/);
    expect(() => assertValidParams(applySets(LAUNCH_PARAMS, ["maxActiveOiMarkets=13"]))).toThrow(/maxActiveOiMarkets/);
    expect(() => assertValidParams(applySets(LAUNCH_PARAMS, ["staleSlots=200"]))).toThrow(/staleSlots must be below twapWindowSlots/);
    expect(() => assertValidParams(applySets(LAUNCH_PARAMS, ["maxActiveOiMarkets=12", "maxDevE9=0.05"]))).not.toThrow();
  });

  it("describe values in human units for review", () => {
    expect(describe("maxCollateralLamports", 500_000_000n)).toBe("500000000 (0.5 SOL)");
    expect(describe("maxDevE9", 30_000_000n)).toBe("30000000 (3%)");
    expect(describe("feeBpsX10", 45n)).toBe("45 (0.045%)");
  });
});
