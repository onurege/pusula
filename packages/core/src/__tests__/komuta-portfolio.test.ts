import { describe, expect, it } from "vitest";
import { foldPortfolioTop8, type PortfolioAgg } from "../komuta.js";

const agg = (grup: string, sortCiro: number, extra: Partial<PortfolioAgg> = {}): PortfolioAgg => ({
  grup,
  sonN: 1,
  sortCiro,
  bu: sortCiro,
  one_y: sortCiro / 2,
  two_y: sortCiro / 4,
  ...extra,
});

describe("foldPortfolioTop8", () => {
  it("keeps the 8 largest current-window groups in order and folds the rest into Diğer", () => {
    const rows = Array.from({ length: 11 }, (_, i) => agg(`g${i}`, (i + 1) * 10));
    const out = foldPortfolioTop8(rows);
    expect(out).toHaveLength(9);
    expect(out.slice(0, 8).map((r) => r.grup)).toEqual(["g10", "g9", "g8", "g7", "g6", "g5", "g4", "g3"]);
    expect(out[8]).toMatchObject({ grup: "Diğer", bu: 10 + 20 + 30, one_y: 30, two_y: 15 });
  });

  it("groups without current-window rows never enter the top 8 but count in Diğer", () => {
    const rows = [agg("a", 5), agg("old", 0, { sonN: 0, bu: 0, one_y: 100, two_y: 50 })];
    const out = foldPortfolioTop8(rows);
    expect(out.map((r) => r.grup)).toEqual(["a", "Diğer"]);
    expect(out[1]).toMatchObject({ bu: 0, one_y: 100, two_y: 50 });
  });

  it("always emits a Diğer row (zeros when nothing is left over)", () => {
    expect(foldPortfolioTop8([])).toEqual([
      { grup: "Diğer", sonN: 0, sortCiro: -1, bu: 0, one_y: 0, two_y: 0 },
    ]);
  });
});
