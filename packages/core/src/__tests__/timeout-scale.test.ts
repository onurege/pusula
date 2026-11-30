import { afterEach, describe, expect, it } from "vitest";
import { timeoutScale } from "../db.js";

describe("timeoutScale", () => {
  const prev = process.env.MSSQL_TIMEOUT_SCALE;
  afterEach(() => {
    if (prev === undefined) delete process.env.MSSQL_TIMEOUT_SCALE;
    else process.env.MSSQL_TIMEOUT_SCALE = prev;
  });

  it("defaults to 1", () => {
    delete process.env.MSSQL_TIMEOUT_SCALE;
    expect(timeoutScale()).toBe(1);
  });

  it("accepts values >= 1", () => {
    process.env.MSSQL_TIMEOUT_SCALE = "4";
    expect(timeoutScale()).toBe(4);
  });

  it("ignores invalid or shrinking values", () => {
    process.env.MSSQL_TIMEOUT_SCALE = "0.5";
    expect(timeoutScale()).toBe(1);
    process.env.MSSQL_TIMEOUT_SCALE = "abc";
    expect(timeoutScale()).toBe(1);
  });
});
