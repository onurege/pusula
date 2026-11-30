import { afterEach, describe, expect, it } from "vitest";
import { emptyVolumeSelect, isVolumeDisabled } from "../volume.js";

describe("isVolumeDisabled", () => {
  const prev = process.env.VOLUME_DISABLED;
  afterEach(() => {
    if (prev === undefined) delete process.env.VOLUME_DISABLED;
    else process.env.VOLUME_DISABLED = prev;
  });

  it("is off by default and for values other than '1'", () => {
    delete process.env.VOLUME_DISABLED;
    expect(isVolumeDisabled()).toBe(false);
    process.env.VOLUME_DISABLED = "true";
    expect(isVolumeDisabled()).toBe(false);
  });

  it("is on when VOLUME_DISABLED=1 (read at call time)", () => {
    process.env.VOLUME_DISABLED = "1";
    expect(isVolumeDisabled()).toBe(true);
  });
});

describe("emptyVolumeSelect", () => {
  it("yields an empty keyed set that never touches the detail table", () => {
    const sql = emptyVolumeSelect("dist_id");
    expect(sql).toContain("AS dist_id");
    expect(sql).toContain("WHERE 1=0");
    expect(sql).not.toContain("TBLMSDBELGEDETAY");
  });
});
