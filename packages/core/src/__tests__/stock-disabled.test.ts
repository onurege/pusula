import { afterEach, describe, expect, it } from "vitest";
import { isStockDisabled } from "../wietnauer-stok.js";

describe("isStockDisabled", () => {
  const prev = process.env.STOCK_DISABLED;
  afterEach(() => {
    if (prev === undefined) delete process.env.STOCK_DISABLED;
    else process.env.STOCK_DISABLED = prev;
  });

  it("is off by default", () => {
    delete process.env.STOCK_DISABLED;
    expect(isStockDisabled()).toBe(false);
  });

  it("is on only for exactly '1'", () => {
    process.env.STOCK_DISABLED = "1";
    expect(isStockDisabled()).toBe(true);
    process.env.STOCK_DISABLED = "true";
    expect(isStockDisabled()).toBe(false);
  });
});
