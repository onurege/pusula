import { describe, expect, it } from "vitest";
import { COCKPIT_PERIYOTLAR, planKomutaWarm } from "../warm-plan.js";
import { periyotToPeriodDays } from "../komuta.js";
import { rankScopes } from "../auth.js";

describe("planKomutaWarm", () => {
  const scopes = [[1, 2, 3], [4], [5, 6]];

  it("warms the cockpit default (p12) for every scope and unit first", () => {
    const plan = planKomutaWarm(scopes, { units: ["tl", "9le"], allPeriodsScopeLimit: 0 });
    expect(plan).toHaveLength(6);
    expect(plan.every((t) => t.periyot === "p12" && t.tier === "default" && t.brief)).toBe(true);
    expect(plan.every((t) => t.periodDays === periyotToPeriodDays("p12"))).toBe(true);
  });

  it("adds every other period only for the first N scopes, after all defaults", () => {
    const plan = planKomutaWarm(scopes, { units: ["tl", "9le"], allPeriodsScopeLimit: 2 });
    const extras = plan.filter((t) => t.tier === "extra");
    // 2 scopes × 4 non-default periods × 2 units
    expect(extras).toHaveLength(16);
    expect(new Set(extras.map((t) => t.scope))).toEqual(new Set([scopes[0], scopes[1]]));
    const firstExtra = plan.findIndex((t) => t.tier === "extra");
    expect(plan.slice(0, firstExtra).every((t) => t.tier === "default")).toBe(true);
    expect(new Set(extras.map((t) => t.periyot))).toEqual(
      new Set(COCKPIT_PERIYOTLAR.filter((p) => p !== "p12")),
    );
  });

  it("generates the LLM brief only for p12 and 30g", () => {
    const plan = planKomutaWarm([[1]], { units: ["tl"], allPeriodsScopeLimit: 1 });
    const withBrief = plan.filter((t) => t.brief).map((t) => t.periyot).sort();
    expect(withBrief).toEqual(["30g", "p12"]);
  });

  it("single-unit tenants warm TL only", () => {
    const plan = planKomutaWarm([[1]], { units: ["tl"], allPeriodsScopeLimit: 1 });
    expect(plan.every((t) => t.unit === "tl")).toBe(true);
    expect(plan).toHaveLength(COCKPIT_PERIYOTLAR.length);
  });
});

describe("rankScopes", () => {
  it("dedupes identical dist sets and orders by user count, then size", () => {
    const ranked = rankScopes([[3, 1], [1, 3], [1, 3], [7], [7], [9, 8, 10]]);
    expect(ranked).toEqual([
      { distKods: [1, 3], userCount: 3 },
      { distKods: [7], userCount: 2 },
      { distKods: [8, 9, 10], userCount: 1 },
    ]);
  });

  it("ignores users with an empty set", () => {
    expect(rankScopes([[], [2]])).toEqual([{ distKods: [2], userCount: 1 }]);
  });
});
