import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

// Isolated SQLite — never touch the real data/ cache.
const tmp = mkdtempSync(path.join(os.tmpdir(), "cache-test-"));
vi.mock("../local-db.js", async (orig) => {
  const m = await orig<typeof import("../local-db.js")>();
  return { ...m, getLocalDb: () => m.getLocalDb(tmp) };
});

import { cachedRead, cachedWrite, withCache } from "../cache.js";

afterAll(() => rmSync(tmp, { recursive: true, force: true }));

const deferred = <T>() => {
  let resolve!: (v: T) => void;
  const promise = new Promise<T>((r) => (resolve = r));
  return { promise, resolve };
};

describe("withCache", () => {
  it("single-flight: concurrent misses on one key run the loader once", async () => {
    const gate = deferred<number>();
    const loader = vi.fn(() => gate.promise);
    const calls = [withCache("t", "sf", loader), withCache("t", "sf", loader), withCache("t", "sf", loader)];
    gate.resolve(42);
    const results = await Promise.all(calls);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(results.map((r) => r.value)).toEqual([42, 42, 42]);
    // Next call is a plain hit.
    const hit = await withCache("t", "sf", loader);
    expect(hit.cached).toBe(true);
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("different keys are not merged", async () => {
    const loader = vi.fn(async () => 1);
    await Promise.all([withCache("t", "a", loader), withCache("t", "b", loader)]);
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("a failed load is not cached and does not poison later calls", async () => {
    await expect(withCache("t", "boom", async () => Promise.reject(new Error("x")))).rejects.toThrow("x");
    const ok = await withCache("t", "boom", async () => "fine");
    expect(ok).toMatchObject({ value: "fine", cached: false });
  });

  it("ttlMsFor: 0 → not persisted; null → permanent", async () => {
    await withCache("t", "nopersist", async () => "v", { ttlMsFor: () => 0 });
    expect(cachedRead("t", "nopersist")).toBeNull();
    await withCache("t", "perm", async () => "v", { ttlMsFor: () => null });
    expect(cachedRead("t", "perm")?.payload).toBe("v");
  });

  it("expired entries read as misses", async () => {
    cachedWrite("t", "short", "old", 1, -1); // already expired
    expect(cachedRead("t", "short")).toBeNull();
    const r = await withCache("t", "short", async () => "new", { ttlMsFor: () => 60_000 });
    expect(r).toMatchObject({ value: "new", cached: false });
    expect(cachedRead("t", "short")?.payload).toBe("new");
  });

  it("forceRefresh bypasses a valid entry and overwrites it", async () => {
    cachedWrite("t", "force", "old");
    const r = await withCache("t", "force", async () => "new", { forceRefresh: true });
    expect(r.value).toBe("new");
    expect(cachedRead("t", "force")?.payload).toBe("new");
  });
});
