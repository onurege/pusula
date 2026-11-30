import { afterEach, describe, expect, it } from "vitest";
import { factYearClause } from "../fact-year.js";

describe("factYearClause", () => {
  const prev = process.env.FACT_YEAR_PRUNE;
  afterEach(() => {
    if (prev === undefined) delete process.env.FACT_YEAR_PRUNE;
    else process.env.FACT_YEAR_PRUNE = prev;
  });

  it("is empty when FACT_YEAR_PRUNE is unset or not '1'", () => {
    delete process.env.FACT_YEAR_PRUNE;
    expect(factYearClause("f", "X", "Y")).toBe("");
    process.env.FACT_YEAR_PRUNE = "0";
    expect(factYearClause("f", "X")).toBe("");
  });

  it("emits lower-only clause when enabled", () => {
    process.env.FACT_YEAR_PRUNE = "1";
    expect(factYearClause("f", "DATEADD(day, -30, GETDATE())")).toBe(
      " AND f.LNGYIL >= YEAR(DATEADD(day, -30, GETDATE()))",
    );
  });

  it("adds the upper bound when given", () => {
    process.env.FACT_YEAR_PRUNE = "1";
    expect(factYearClause("f2", "A", "B")).toBe(
      " AND f2.LNGYIL >= YEAR(A) AND f2.LNGYIL <= YEAR(B)",
    );
  });

  it("rejects invalid aliases (even when disabled)", () => {
    expect(() => factYearClause("f; DROP", "A")).toThrow();
    expect(() => factYearClause("1f", "A")).toThrow();
    expect(() => factYearClause("", "A")).toThrow();
  });
});
