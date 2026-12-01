import { describe, it, expect } from "vitest";
import {
  demoDefaultRange,
  demoPresetRanges,
  snapDemoDateRange,
  snapDemoDateRangeForAnchor,
} from "./date-range-demo.js";

const ANCHOR = "2026-07-31";
const PRESETS = demoPresetRanges(ANCHOR);
const snap = (from: string | null, to: string | null) =>
  snapDemoDateRange(from, to, PRESETS, { anchor: ANCHOR });
const R = (from: string, to: string) => ({ from, to });

describe("demoPresetRanges — mirrors API resolveDonem", () => {
  it("resolves mtd/ytd/q1/q2/q3 against the anchor (q3 unclamped)", () => {
    expect(PRESETS).toEqual([
      { id: "mtd", from: "2026-07-01", to: "2026-07-31" },
      { id: "ytd", from: "2026-01-01", to: "2026-07-31" },
      { id: "q1", from: "2026-01-01", to: "2026-03-31" },
      { id: "q2", from: "2026-04-01", to: "2026-06-30" },
      { id: "q3", from: "2026-07-01", to: "2026-09-30" },
    ]);
  });
  it("invalid anchor → no presets", () => {
    expect(demoPresetRanges("2026-7-31")).toEqual([]);
  });
  it("default range is the 30 days ending at the anchor", () => {
    expect(demoDefaultRange(ANCHOR)).toEqual(R("2026-07-02", "2026-07-31"));
  });
});

describe("snapDemoDateRange", () => {
  it("invalid / partial / inverted input → null (default 30g)", () => {
    expect(snap(null, null)).toBeNull();
    expect(snap("2026-07-01", null)).toBeNull();
    expect(snap("2026-02-30", "2026-03-10")).toBeNull();
    expect(snap("2026-05-10", "2026-05-01")).toBeNull();
    expect(snap("bad", "2026-05-01")).toBeNull();
  });

  it("exact preset → same preset (cache key hit)", () => {
    for (const p of PRESETS) expect(snap(p.from, p.to)).toEqual(R(p.from, p.to));
  });

  it("the default 30g window itself → null", () => {
    expect(snap("2026-07-02", "2026-07-31")).toBeNull();
    expect(snap("2026-07-05", "2026-07-31")).toBeNull();
  });

  it("a single month inside a quarter → that quarter or the closest window", () => {
    expect(snap("2026-02-01", "2026-02-28")).toEqual(R("2026-01-01", "2026-03-31"));
    expect(snap("2026-05-01", "2026-05-31")).toEqual(R("2026-04-01", "2026-06-30"));
  });

  it("ranges mostly inside a quarter snap to it", () => {
    expect(snap("2026-01-10", "2026-03-20")).toEqual(R("2026-01-01", "2026-03-31"));
    expect(snap("2026-03-25", "2026-06-25")).toEqual(R("2026-04-01", "2026-06-30"));
  });

  it("long ranges snap to YTD", () => {
    expect(snap("2026-01-01", "2026-07-15")).toEqual(R("2026-01-01", "2026-07-31"));
    expect(snap("2026-02-01", "2026-07-31")).toEqual(R("2026-01-01", "2026-07-31"));
    expect(snap("2025-11-01", "2026-07-31")).toEqual(R("2026-01-01", "2026-07-31"));
  });

  it("range running past the anchor is clamped (Jul..Dec → July windows)", () => {
    // Clamped to Jul 1..31: mtd and q3 hold the same data; mtd (listed first) wins.
    expect(snap("2026-07-01", "2026-12-31")).toEqual(R("2026-07-01", "2026-07-31"));
    // Clamped to Jul 15..31 (17 days): overlap 17/30 with 30g > 17/31 with mtd → default.
    expect(snap("2026-07-15", "2026-08-20")).toBeNull();
  });

  it("range wholly after the anchor → longest-overlap preset (q3), else length", () => {
    expect(snap("2026-08-01", "2026-08-31")).toEqual(R("2026-07-01", "2026-09-30"));
    // Wholly after q3 too: no overlap anywhere → closest length (31 days → mtd).
    expect(snap("2026-10-01", "2026-10-31")).toEqual(R("2026-07-01", "2026-07-31"));
  });

  it("range in a past year (no overlap) → closest length", () => {
    expect(snap("2025-03-01", "2025-03-31")).toEqual(R("2026-07-01", "2026-07-31")); // 31d → mtd
    expect(snap("2025-03-02", "2025-03-31")).toBeNull(); // 30d → default
    expect(snap("2025-01-01", "2025-03-31")).toEqual(R("2026-01-01", "2026-03-31")); // 90d → q1
    expect(snap("2024-01-01", "2024-12-31")).toEqual(R("2026-01-01", "2026-07-31")); // 1y → ytd
  });

  it("always returns null or one of the given presets", () => {
    const allowed = new Set(PRESETS.map((p) => `${p.from}_${p.to}`));
    const start = Date.UTC(2025, 9, 1);
    for (let i = 0; i < 400; i += 7) {
      for (const len of [1, 6, 13, 29, 45, 75, 120, 200, 400]) {
        const f = new Date(start + i * 86_400_000).toISOString().slice(0, 10);
        const t = new Date(start + (i + len) * 86_400_000).toISOString().slice(0, 10);
        const r = snap(f, t);
        if (r) expect(allowed.has(`${r.from}_${r.to}`)).toBe(true);
      }
    }
  });

  it("works without an anchor (pure overlap/length, no default candidate)", () => {
    expect(snapDemoDateRange("2026-02-01", "2026-02-28", PRESETS)).toEqual(
      R("2026-01-01", "2026-03-31"),
    );
    expect(snapDemoDateRange("2026-01-01", "2026-01-10", [])).toBeNull();
  });
});

describe("snapDemoDateRangeForAnchor — parseDateRange shape", () => {
  it("returns {dateFrom,dateTo}", () => {
    expect(snapDemoDateRangeForAnchor("2026-05-03", "2026-06-12", ANCHOR)).toEqual({
      dateFrom: "2026-04-01",
      dateTo: "2026-06-30",
    });
    expect(snapDemoDateRangeForAnchor("2026-07-10", "2026-07-31", ANCHOR)).toEqual({
      dateFrom: null,
      dateTo: null,
    });
  });
});
