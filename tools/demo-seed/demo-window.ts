/**
 * FMCG demo seed — shared period ("dönem") model for the V3 snapshot seeds.
 *
 * Each V3 screen (Yönetim, İskonto, Satış, Segment, Marka, Saha) mounts the
 * GlobalDonemFilter: default "son 30 gün" plus the presets mtd / ytd / q1 /
 * q2 / q3, which the API resolves (server.ts `resolveDonem`, anchored to
 * DEMO_DATE) to a from/to range. Every one of those ranges is a distinct
 * cache key, so each seed writes its 30g bundle AND one bundle per preset.
 *
 * Approach: the 30g bundle is built exactly as before (unchanged numbers);
 * every preset bundle is DERIVED from it by the helpers below:
 *   - money / volume / invoice counts × `revenueScale(w)` — the window's share
 *     of a daily revenue curve with the Cockpit's monthly shape (komuta.ts:
 *     SEASON × 12%/yr nominal growth × Ramadan uplift), relative to the 30g
 *     window (so YTD ≈ 7.7×, Q1/Q2 ≈ 3.3×, MTD/Q3 ≈ 1.03×);
 *   - distinct-customer counts grow sub-linearly via `reach()` (a saturating
 *     coverage curve; universes such as "portfolio customers" stay fixed);
 *   - rates (discount %, coverage %, basket) keep their 30g value ± mild noise;
 *   - comparison fields are re-based on the chosen window (`prevPeriodGrowth`,
 *     `prevYearRatio`);
 *   - date-bearing arrays use `windowDates(w)` / `windowMonths(w)`.
 *
 * Data stops at the anchor: a preset reaching past it (q3 = 07-01..09-30)
 * holds the same data as 07-01..07-31, so windows are modelled on their
 * EFFECTIVE (anchor-clamped) days, and the per-window noise is keyed by the
 * effective range → mtd and q3 get identical bundles.
 */
import { demoPresetRanges } from "../../packages/core/src/demo/date-range-demo.js";

/** fmcg-demo DEMO_DATE — every seed anchors to it. */
export const DEMO_ANCHOR = "2026-07-31";

const DAY_MS = 86_400_000;
const dayNum = (iso: string) => Math.round(Date.parse(`${iso}T00:00:00Z`) / DAY_MS);
const isoOf = (n: number) => new Date(n * DAY_MS).toISOString().slice(0, 10);

export type DemoWindowId = "30g" | "mtd" | "ytd" | "q1" | "q2" | "q3";

export type DemoWindow = {
  id: DemoWindowId;
  /** What the API passes to the core (`null` → default 30g view). */
  dateFrom: string | null;
  dateTo: string | null;
  /** `resolveWindowBounds(...).key` — "30g" or `${from}_${to}`. */
  rangeKey: string;
  /** Effective data days (clamped to the anchor), inclusive. */
  dataFrom: string;
  dataTo: string;
  days: number;
};

function mkWindow(id: DemoWindowId, dateFrom: string | null, dateTo: string | null): DemoWindow {
  const anchor = dayNum(DEMO_ANCHOR);
  const lo = dateFrom ? dayNum(dateFrom) : anchor - 29;
  const hi = Math.min(dateTo ? dayNum(dateTo) : anchor, anchor);
  return {
    id,
    dateFrom,
    dateTo,
    rangeKey: dateFrom && dateTo ? `${dateFrom}_${dateTo}` : "30g",
    dataFrom: isoOf(lo),
    dataTo: isoOf(hi),
    days: hi - lo + 1,
  };
}

/** Default 30g window — 2026-07-02..2026-07-31 (resolveWindowBounds fallback). */
export const WINDOW_30G: DemoWindow = mkWindow("30g", null, null);

/** The five GlobalDonemFilter presets, resolved like the API does. */
export const PRESET_WINDOWS: readonly DemoWindow[] = demoPresetRanges(DEMO_ANCHOR).map((p) =>
  mkWindow(p.id as DemoWindowId, p.from, p.to),
);

/** Effective data dates of a window (YYYY-MM-DD, ascending). */
export function windowDates(w: DemoWindow): string[] {
  const out: string[] = [];
  for (let d = dayNum(w.dataFrom); d <= dayNum(w.dataTo); d++) out.push(isoOf(d));
  return out;
}

/** Calendar months touched by the window with the covered fraction. */
export function windowMonths(w: DemoWindow): { yyyymm: string; frac: number }[] {
  const out = new Map<string, { days: number; dim: number }>();
  for (const iso of windowDates(w)) {
    const ym = iso.slice(0, 7);
    const e = out.get(ym);
    if (e) e.days++;
    else {
      const y = Number(iso.slice(0, 4));
      const m = Number(iso.slice(5, 7));
      out.set(ym, { days: 1, dim: new Date(Date.UTC(y, m, 0)).getUTCDate() });
    }
  }
  return [...out].map(([yyyymm, e]) => ({ yyyymm, frac: e.days / e.dim }));
}

// ---------- Daily revenue curve (Cockpit monthly shape) ---------------------

/** komuta.ts SEASON (Jan..Dec) — same monthly shape as the Cockpit model. */
const SEASON = [0.95, 1.0, 1.08, 1.04, 1.0, 0.95, 0.93, 0.97, 1.07, 1.03, 1.0, 1.04];
const NOMINAL_GROWTH = 1.12;
const ANCHOR_YM = 2026 * 12 + 6;

function monthIndex(y: number, m0: number): number {
  const ramazan =
    (y === 2026 && (m0 === 1 || m0 === 2)) ||
    (y === 2025 && m0 === 2) ||
    (y === 2024 && (m0 === 2 || m0 === 3))
      ? 1.07
      : 1;
  return Math.pow(NOMINAL_GROWTH, (y * 12 + m0 - ANCHOR_YM) / 12) * SEASON[m0]! * ramazan;
}

/** Σ daily revenue index over [lo, hi] (day numbers, inclusive). */
function revenueOfDays(lo: number, hi: number): number {
  let s = 0;
  for (let d = lo; d <= hi; d++) {
    const dt = new Date(d * DAY_MS);
    const y = dt.getUTCFullYear();
    const m0 = dt.getUTCMonth();
    s += monthIndex(y, m0) / new Date(Date.UTC(y, m0 + 1, 0)).getUTCDate();
  }
  return s;
}

const winRevenue = (w: DemoWindow) => revenueOfDays(dayNum(w.dataFrom), dayNum(w.dataTo));

/** Window revenue relative to the 30g window (exactly 1 for 30g). */
export function revenueScale(w: DemoWindow): number {
  if (w.rangeKey === WINDOW_30G.rangeKey) return 1;
  return winRevenue(w) / winRevenue(WINDOW_30G);
}

/**
 * Like-for-like growth vs the preceding period of equal EFFECTIVE length
 * (current / previous). Used for "önceki dönem" deltas.
 */
export function prevPeriodGrowth(w: DemoWindow): number {
  const lo = dayNum(w.dataFrom);
  return winRevenue(w) / revenueOfDays(lo - w.days, lo - 1);
}

/** Same window one year earlier / current window (≈ 1/1.12 ± seasonality). */
export function prevYearRatio(w: DemoWindow): number {
  const shift = (iso: string) => dayNum(`${Number(iso.slice(0, 4)) - 1}${iso.slice(4)}`);
  return revenueOfDays(shift(w.dataFrom), shift(w.dataTo)) / winRevenue(w);
}

/** Defined (BYTDURUM=0) customer universe of the demo — segment.ts
 *  TOPLAM_MUSTERI; window customer counts saturate towards it. */
export const DEMO_CUSTOMER_UNIVERSE = 10_860;

/**
 * Share of a customer universe reached (≥1 invoice / visit) in the window,
 * given the share reached in 30 days. Saturating and sub-linear, with a
 * dormant tail (≈5% of a universe never buys):
 *   p(d) = pmax · (1 − (1 − p30/pmax)^√(d/30)),  p(30) = p30.
 * e.g. p30 = 0.72 → 90g ≈ 0.88, YTD (212g) ≈ 0.94.
 */
export function reach(p30: number, w: DemoWindow): number {
  if (w.rangeKey === WINDOW_30G.rangeKey) return p30;
  const p = Math.min(Math.max(p30, 0), 0.99);
  const pmax = Math.max(0.95, Math.min(0.995, p + 0.03));
  return pmax * (1 - Math.pow(1 - p / pmax, Math.sqrt(w.days / 30)));
}

/**
 * Multiplier for a distinct-customer count whose 30g value is `n30` out of
 * `universe` customers (default: the demo customer universe).
 */
export function universeScale(n30: number, w: DemoWindow, universe = DEMO_CUSTOMER_UNIVERSE): number {
  if (w.rangeKey === WINDOW_30G.rangeKey || n30 <= 0 || universe <= 0) return 1;
  const p30 = Math.min(n30 / universe, 0.99);
  return reach(p30, w) / p30;
}

/** Working-day weight (visits): Sunday ~0, Saturday ~⅓. */
export function workdayFactor(iso: string): number {
  const dow = new Date(`${iso}T00:00:00Z`).getUTCDay();
  return dow === 0 ? 0.04 : dow === 6 ? 0.35 : 1;
}

// ---------- Deterministic noise ---------------------------------------------

export type Rng = {
  next: () => number;
  /** uniform in [min, max) */
  rand: (min: number, max: number) => number;
  /** multiplicative jitter in [1 − pct, 1 + pct) */
  jit: (pct: number) => number;
};

function hashStr(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h | 0;
}

/**
 * Per-module, per-window RNG (xorshift32). Keyed by the EFFECTIVE range so
 * windows holding the same data (mtd / q3) produce identical bundles.
 */
export function windowRng(module: string, w: DemoWindow): Rng {
  let s = hashStr(`${module}:${w.dataFrom}_${w.dataTo}`) || 0x9e3779b9;
  const next = () => {
    s ^= s << 13;
    s ^= s >> 17;
    s ^= s << 5;
    return ((s >>> 0) % 1_000_000_000) / 1_000_000_000;
  };
  const rand = (min: number, max: number) => min + next() * (max - min);
  return { next, rand, jit: (pct: number) => 1 + (next() * 2 - 1) * pct };
}

// ---------- Integer distribution helpers ------------------------------------

/**
 * Split `total` into non-negative integers proportional to `weights`
 * (largest remainder) — Σ parts = round(total).
 */
export function splitTotal(total: number, weights: readonly number[]): number[] {
  const t = Math.max(0, Math.round(total));
  const sum = weights.reduce((a, b) => a + Math.max(0, b), 0);
  if (sum <= 0 || weights.length === 0) return weights.map((_, i) => (i === 0 ? t : 0));
  const exact = weights.map((w) => (t * Math.max(0, w)) / sum);
  const parts = exact.map((x) => Math.floor(x));
  let rest = t - parts.reduce((a, b) => a + b, 0);
  const order = exact
    .map((x, i) => ({ i, r: x - Math.floor(x) }))
    .sort((a, b) => b.r - a.r || a.i - b.i);
  for (let k = 0; rest > 0; k = (k + 1) % order.length, rest--) parts[order[k]!.i]! += 1;
  return parts;
}

/**
 * Scale a column: each base value × `factor` × jitter, then renormalised so
 * the column sums to round(Σ base × factor × totalJitter). Returns integers.
 */
export function scaleColumn(
  base: readonly number[],
  factor: number,
  rng: Rng,
  rowJitter = 0.04,
  totalJitter = 1,
): number[] {
  const total = base.reduce((a, b) => a + b, 0) * factor * totalJitter;
  return splitTotal(
    total,
    base.map((v) => v * rng.jit(rowJitter)),
  );
}

/** Round a count, keeping it ≥ `min`. */
export const cnt = (v: number, min = 0) => Math.max(min, Math.round(v));
