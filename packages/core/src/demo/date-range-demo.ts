/**
 * Demo tenant (demoData) — date-range snapping for pre-baked V3 snapshots.
 *
 * The offline demo (`fmcg-demo`, no MSSQL) serves the V3 screens from cache
 * entries written by `tools/demo-seed/*.ts`. Only a fixed set of windows is
 * pre-baked: the default "son 30 gün" view (no range → key `30g`) plus the
 * `GlobalDonemFilter` presets (mtd / ytd / q1 / q2 / q3). A free "Serbest"
 * from/to range would otherwise be a cache miss → the loader tries MSSQL →
 * "Missing required env var: MSSQL_SERVER".
 *
 * `snapDemoDateRange` maps ANY requested range onto the best-matching seeded
 * range so every selection returns data. Pure, no I/O.
 *
 * Matching rule (documented contract — see tests):
 *   1. Invalid / partial / inverted input → `null` (default 30g view).
 *   2. Exact match with a seeded preset → that preset.
 *   3. If `anchor` is given and the request starts on/before it, the request
 *      and every candidate are clamped to end at `anchor` (there is no data
 *      after the anchor, so "Q3 2026-07-01..09-30" and "Temmuz" hold the same
 *      data — compare what each window can actually contain).
 *   4. Score each candidate (presets + the default 30g window) by day-level
 *      Jaccard overlap: |request ∩ candidate| / |request ∪ candidate|.
 *      Highest overlap wins.
 *   5. Ties (incl. all-zero overlap, e.g. a range in a past year or wholly
 *      after the anchor) → the candidate whose LENGTH is closest to the
 *      request (|ln(lenCandidate / lenRequest)|); then the earlier-listed
 *      candidate (default 30g first, then presets in the given order).
 *   6. Winner = default 30g → `null`; otherwise the preset's {from, to}
 *      exactly as given (so it hits the pre-baked cache key).
 */

export type DemoDateRange = { from: string; to: string };

const ISO_RX = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

function isIso(v: string | null | undefined): v is string {
  if (!v || !ISO_RX.test(v)) return false;
  const ms = Date.parse(`${v}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === v;
}

/** YYYY-MM-DD → UTC day number. */
function dayNum(iso: string): number {
  return Math.round(Date.parse(`${iso}T00:00:00Z`) / DAY_MS);
}

function isoOfDay(n: number): string {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

/**
 * The GlobalDonemFilter presets resolved against `anchor` — a mirror of the
 * API's `resolveDonem` (apps/api/src/server.ts): mtd, ytd, q1, q2, q3 (q3 is
 * NOT clamped to the anchor, matching the API). The order is the preference
 * order used for tie-breaks.
 */
export function demoPresetRanges(anchor: string): Array<DemoDateRange & { id: string }> {
  if (!isIso(anchor)) return [];
  const yr = anchor.slice(0, 4);
  return [
    { id: "mtd", from: `${anchor.slice(0, 7)}-01`, to: anchor },
    { id: "ytd", from: `${yr}-01-01`, to: anchor },
    { id: "q1", from: `${yr}-01-01`, to: `${yr}-03-31` },
    { id: "q2", from: `${yr}-04-01`, to: `${yr}-06-30` },
    { id: "q3", from: `${yr}-07-01`, to: `${yr}-09-30` },
  ];
}

/**
 * Default "son 30 gün" window as a closed date range ending at `anchor`
 * (anchor-29 .. anchor) — what `resolveWindowBounds(null, null, 30)` covers
 * day-wise.
 */
export function demoDefaultRange(anchor: string, days = 30): DemoDateRange | null {
  if (!isIso(anchor)) return null;
  const end = dayNum(anchor);
  return { from: isoOfDay(end - (days - 1)), to: anchor };
}

export type SnapDemoDateRangeOptions = {
  /** Last day with data (DEMO_DATE / now-anchor). Enables clamping (rule 3)
   *  and is used to derive `defaultRange` when that is omitted. */
  anchor?: string | null;
  /** The default (null-key) window as a closed range. Defaults to
   *  `demoDefaultRange(anchor)` when `anchor` is given; without either the
   *  default window only wins for invalid input. */
  defaultRange?: DemoDateRange | null;
};

type Span = { lo: number; hi: number };

function overlap(a: Span, b: Span): number {
  return Math.max(0, Math.min(a.hi, b.hi) - Math.max(a.lo, b.lo) + 1);
}

/**
 * Snap `from`..`to` (YYYY-MM-DD, inclusive) to the best seeded range.
 * Returns `null` for "use the default 30g view", else one of `presets`.
 */
export function snapDemoDateRange(
  from: string | null | undefined,
  to: string | null | undefined,
  presets: ReadonlyArray<DemoDateRange>,
  options: SnapDemoDateRangeOptions = {},
): DemoDateRange | null {
  if (!isIso(from) || !isIso(to) || from > to) return null;

  const exact = presets.find((p) => p.from === from && p.to === to);
  if (exact) return { from: exact.from, to: exact.to };

  const anchor = isIso(options.anchor) ? options.anchor : null;
  const def = options.defaultRange ?? (anchor ? demoDefaultRange(anchor) : null);

  const anchorDay = anchor ? dayNum(anchor) : null;
  const reqLo = dayNum(from);
  // Rule 3 — clamp only when the request has some day on/before the anchor.
  const clampTo = anchorDay != null && reqLo <= anchorDay ? anchorDay : null;
  const clamp = (lo: number, hi: number): Span | null => {
    const h = clampTo != null ? Math.min(hi, clampTo) : hi;
    return h >= lo ? { lo, hi: h } : null;
  };

  const req = clamp(reqLo, dayNum(to));
  if (!req) return null;
  const reqLen = req.hi - req.lo + 1;

  type Cand = { range: DemoDateRange | null; span: Span };
  const cands: Cand[] = [];
  if (def && isIso(def.from) && isIso(def.to) && def.from <= def.to) {
    const s = clamp(dayNum(def.from), dayNum(def.to));
    if (s) cands.push({ range: null, span: s });
  }
  for (const p of presets) {
    if (!isIso(p.from) || !isIso(p.to) || p.from > p.to) continue;
    const s = clamp(dayNum(p.from), dayNum(p.to));
    if (s) cands.push({ range: { from: p.from, to: p.to }, span: s });
  }
  if (cands.length === 0) return null;

  const EPS = 1e-9;
  let best: Cand | null = null;
  let bestIou = -1;
  let bestLenDist = Infinity;
  for (const c of cands) {
    const inter = overlap(req, c.span);
    const cLen = c.span.hi - c.span.lo + 1;
    const iou = inter / (reqLen + cLen - inter);
    const lenDist = Math.abs(Math.log(cLen / reqLen));
    if (iou > bestIou + EPS || (Math.abs(iou - bestIou) <= EPS && lenDist < bestLenDist - EPS)) {
      best = c;
      bestIou = iou;
      bestLenDist = lenDist;
    }
  }
  return best?.range ?? null;
}

/**
 * Convenience for the API's `parseDateRange` (demo tenant): snaps a free
 * range against the standard presets + default 30g window of `anchor` and
 * returns the `{ dateFrom, dateTo }` shape (`null`s → default 30g view).
 */
export function snapDemoDateRangeForAnchor(
  from: string | null | undefined,
  to: string | null | undefined,
  anchor: string,
): { dateFrom: string | null; dateTo: string | null } {
  const r = snapDemoDateRange(from, to, demoPresetRanges(anchor), { anchor });
  return r ? { dateFrom: r.from, dateTo: r.to } : { dateFrom: null, dateTo: null };
}
