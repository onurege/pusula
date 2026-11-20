import path from "node:path";
import { fileURLToPath } from "node:url";
import { getLocalDb } from "./local-db.js";

// Resolve repo root from this file's own location — same pattern we use in
// snapshot.ts so callers don't have to pass repoRoot around.
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_REPO_ROOT = path.resolve(__dirname, "../../..");

export type CacheEntry<T> = {
  payload: T;
  generatedAt: string;
  durationMs: number | null;
};

/** Read a cached value. Returns null if no entry exists or it has expired. */
export function cachedRead<T>(domain: string, key: string): CacheEntry<T> | null {
  const db = getLocalDb(DEFAULT_REPO_ROOT);
  const row = db
    .prepare(
      `SELECT payload, generated_at AS generatedAt, duration_ms AS durationMs, expires_at AS expiresAt
       FROM cache_entries WHERE domain = ? AND key = ?`,
    )
    .get(domain, key) as
    | { payload: string; generatedAt: string; durationMs: number | null; expiresAt: string | null }
    | undefined;
  if (!row) return null;
  if (row.expiresAt && Date.parse(row.expiresAt) <= Date.now()) return null;
  try {
    return {
      payload: JSON.parse(row.payload) as T,
      generatedAt: row.generatedAt,
      durationMs: row.durationMs,
    };
  } catch {
    // Corrupted payload — drop it and pretend it never existed.
    cachedClear(domain, key);
    return null;
  }
}

/**
 * Write a value to the cache, upserting on (domain, key). `ttlMs` omitted or
 * null → permanent entry (refreshed only by forceRefresh / manual clear).
 */
export function cachedWrite<T>(
  domain: string,
  key: string,
  payload: T,
  durationMs?: number,
  ttlMs?: number | null,
): void {
  const db = getLocalDb(DEFAULT_REPO_ROOT);
  const now = Date.now();
  db.prepare(
    `INSERT INTO cache_entries (domain, key, payload, generated_at, duration_ms, expires_at)
     VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(domain, key) DO UPDATE SET
       payload      = excluded.payload,
       generated_at = excluded.generated_at,
       duration_ms  = excluded.duration_ms,
       expires_at   = excluded.expires_at`,
  ).run(
    domain,
    key,
    JSON.stringify(payload),
    new Date(now).toISOString(),
    durationMs ?? null,
    ttlMs != null ? new Date(now + ttlMs).toISOString() : null,
  );
}

/**
 * Drop a single entry, all entries for a domain, or everything.
 * - cachedClear() → wipes the whole table
 * - cachedClear("foresight") → wipes the foresight domain
 * - cachedClear("foresight", "42:14") → wipes a single entry
 */
export function cachedClear(domain?: string, key?: string): number {
  const db = getLocalDb(DEFAULT_REPO_ROOT);
  if (domain && key) {
    return db
      .prepare(`DELETE FROM cache_entries WHERE domain = ? AND key = ?`)
      .run(domain, key).changes;
  }
  if (domain) {
    return db.prepare(`DELETE FROM cache_entries WHERE domain = ?`).run(domain)
      .changes;
  }
  return db.prepare(`DELETE FROM cache_entries`).run().changes;
}

export type WithCacheOptions<T> = {
  forceRefresh?: boolean;
  /**
   * Per-value lifetime: return null for a permanent entry, a number of ms for a
   * short-lived one (e.g. a snapshot where some fetchers failed), or 0 to not
   * persist the value at all.
   */
  ttlMsFor?: (value: T) => number | null;
};

type LoadResult<T> = { value: T; generatedAt: string; durationMs: number };
const inflight = new Map<string, Promise<LoadResult<unknown>>>();

/**
 * Convenience wrapper: read-through with auto-populate. If forceRefresh is
 * true, skips the read and writes a fresh value. Returns both the value and
 * an `age` flag so callers can show "cached" vs "fresh" indicators.
 *
 * Single-flight: concurrent misses for the same (domain, key) share one loader
 * run instead of each firing the full MSSQL fan-out. A forced refresh joins an
 * in-flight load too — that load is already fresh.
 */
export async function withCache<T>(
  domain: string,
  key: string,
  loader: () => Promise<T>,
  options: WithCacheOptions<T> = {},
): Promise<{ value: T; cached: boolean; generatedAt: string; durationMs: number | null }> {
  if (!options.forceRefresh) {
    const hit = cachedRead<T>(domain, key);
    if (hit) {
      return {
        value: hit.payload,
        cached: true,
        generatedAt: hit.generatedAt,
        durationMs: hit.durationMs,
      };
    }
  }
  const flightKey = `${domain}\u0000${key}`;
  const pending = inflight.get(flightKey) as Promise<LoadResult<T>> | undefined;
  if (pending) {
    const shared = await pending;
    return { ...shared, cached: false };
  }
  const run = (async (): Promise<LoadResult<T>> => {
    const startedAt = Date.now();
    const value = await loader();
    const durationMs = Date.now() - startedAt;
    const ttlMs = options.ttlMsFor ? options.ttlMsFor(value) : null;
    if (ttlMs !== 0) cachedWrite(domain, key, value, durationMs, ttlMs);
    return { value, generatedAt: new Date().toISOString(), durationMs };
  })();
  inflight.set(flightKey, run);
  try {
    const result = await run;
    return { ...result, cached: false };
  } finally {
    inflight.delete(flightKey);
  }
}

/** Build a stable cache key from an object — sorted JSON. */
export function makeCacheKey(parts: Record<string, unknown>): string {
  const sorted = Object.keys(parts)
    .sort()
    .map((k) => `${k}=${stringifyKeyValue(parts[k])}`)
    .join("|");
  return sorted;
}

function stringifyKeyValue(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") return String(v);
  return JSON.stringify(v);
}

export type CacheDomainStats = {
  domain: string;
  count: number;
  oldest: string | null;
  newest: string | null;
};

/** Cache observability — what's stashed by domain. */
export function cacheStats(): CacheDomainStats[] {
  const db = getLocalDb(DEFAULT_REPO_ROOT);
  return db
    .prepare(
      `SELECT domain,
              COUNT(*) AS count,
              MIN(generated_at) AS oldest,
              MAX(generated_at) AS newest
       FROM cache_entries
       GROUP BY domain
       ORDER BY domain`,
    )
    .all() as CacheDomainStats[];
}
