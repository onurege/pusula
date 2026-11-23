/**
 * Cockpit fact cube parity: builds the cube, then for each scenario computes
 * the snapshot via MSSQL (engine "sql") and via the cube (engine "cube") and
 * compares every panel. Read-only against MSSQL; writes only this checkout's
 * local SQLite.
 *
 *   TENANT=wietnauer W_MSSQL_ENCRYPT=false DEMO_DATE= NOW_MODE= ANTHROPIC_API_KEY= GEMINI_API_KEY= \
 *     npx tsx --env-file=<.env> scripts/perf/cube-parity.mts [--no-build] [--json out.json]
 */
import { writeFileSync } from "node:fs";
import {
  closePool,
  getKomutaFacets,
  getKomutaSnapshot,
  listMerkezScopesRanked,
  refreshKomutaCube,
  type KomutaSnapshot,
} from "../../packages/core/src/index.js";

const args = process.argv.slice(2);
const noBuild = args.includes("--no-build");
const jsonOut = args.includes("--json") ? args[args.indexOf("--json") + 1] : null;

const PANELS = [
  "kpis",
  "regions",
  "channels",
  "channelMonthly",
  "channelByType",
  "monthlyTrend",
  "matrix",
  "heatmap",
  "reps",
  "topDists",
  "portfolio",
  "customerTypeBrand",
] as const;
type Panel = (typeof PANELS)[number];

const REL = 1e-6;
const ABS = 1e-4;

function diff(a: unknown, b: unknown, path: string, out: string[]): void {
  if (out.length > 5) return;
  if (typeof a === "number" && typeof b === "number") {
    if (Math.abs(a - b) > Math.max(ABS, REL * Math.max(Math.abs(a), Math.abs(b)))) out.push(`${path}: ${a} ≠ ${b}`);
    return;
  }
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) {
      out.push(`${path}: len ${a.length} ≠ ${b.length}`);
      return;
    }
    a.forEach((x, i) => diff(x, b[i], `${path}[${i}]`, out));
    return;
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const k of keys) diff((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}.${k}`, out);
    return;
  }
  if (a !== b) out.push(`${path}: ${JSON.stringify(a)} ≠ ${JSON.stringify(b)}`);
}

/** Row order inside a month is unspecified in SQL (ORDER BY yil, ay only). */
function normalize(panel: Panel, v: unknown): unknown {
  if ((panel === "channelMonthly" || panel === "channelByType") && Array.isArray(v)) {
    return [...v].sort(
      (x: { yyyymm: string; kanal: string }, y: { yyyymm: string; kanal: string }) =>
        x.yyyymm.localeCompare(y.yyyymm) || x.kanal.localeCompare(y.kanal),
    );
  }
  return v;
}

type Scenario = { name: string; opts: Parameters<typeof getKomutaSnapshot>[0] };

const t0 = performance.now();
let sync: unknown = null;
if (!noBuild) {
  const s = performance.now();
  sync = await refreshKomutaCube();
  console.log(JSON.stringify({ perf: "cube-sync", wallMs: Math.round(performance.now() - s), ...(sync as object) }));
}

const ranked = await listMerkezScopesRanked();
const wide = [...ranked].sort((a, b) => b.distKods.length - a.distKods.length)[0]!.distKods;
const narrow = [...ranked].filter((s) => s.distKods.length >= 2).sort((a, b) => a.distKods.length - b.distKods.length)[0]?.distKods ?? wide;
const facets = await getKomutaFacets();
const bolge = facets.bolgeler[0]?.kod ?? null;
const kanal = facets.kanallar[0]?.kod ?? null;
const urunGrup = facets.urunGruplari[0]?.kod ?? null;
const base = { allowedDistKods: wide, unit: "tl" as const, periodDays: 365 };

const scenarios: Scenario[] = [
  { name: "p12 TL (varsayılan)", opts: base },
  { name: "30g TL", opts: { ...base, periodDays: 30 } },
  { name: "p3 TL", opts: { ...base, periodDays: 90 } },
  { name: "p6 TL", opts: { ...base, periodDays: 180 } },
  { name: "p12 9L", opts: { ...base, unit: "9le" } },
  { name: "p3 9L", opts: { ...base, unit: "9le", periodDays: 90 } },
  { name: `p12 bölge=${bolge}`, opts: { ...base, bolge } },
  { name: `p12 kanal=${kanal}`, opts: { ...base, kanal } },
  { name: `p12 ürün=${urunGrup}`, opts: { ...base, urunGrup } },
  { name: "p12 reel TL", opts: { ...base, reelTL: true } },
  { name: `p12 dar scope (${narrow.length} dist)`, opts: { ...base, allowedDistKods: narrow } },
  { name: `p12 9L kanal=${kanal}`, opts: { ...base, unit: "9le", kanal } },
  { name: `30g tek dist (${narrow[0]})`, opts: { ...base, periodDays: 30, distId: narrow[0] } },
];
if (args.includes("--extended")) {
  const bolge2 = facets.bolgeler[1]?.kod ?? bolge;
  const kanal2 = facets.kanallar[1]?.kod ?? kanal;
  const urun2 = facets.urunGruplari[1]?.kod ?? urunGrup;
  const ytdDays = (await import("../../packages/core/src/index.js")).periyotToPeriodDays("ytd");
  scenarios.push(
    { name: "ytd TL", opts: { ...base, periodDays: ytdDays } },
    { name: `p12 9L bölge=${bolge}`, opts: { ...base, unit: "9le", bolge } },
    { name: `p6 9L ürün=${urunGrup}`, opts: { ...base, unit: "9le", periodDays: 180, urunGrup } },
    { name: `p3 bölge+kanal+ürün`, opts: { ...base, periodDays: 90, bolge: bolge2, kanal: kanal2, urunGrup: urun2 } },
    { name: `30g kanal=${kanal2}`, opts: { ...base, periodDays: 30, kanal: kanal2 } },
    { name: `p12 ürün=${urun2} reel`, opts: { ...base, urunGrup: urun2, reelTL: true } },
    { name: `p6 9L dar scope + bölge=${bolge2}`, opts: { ...base, unit: "9le", periodDays: 180, allowedDistKods: narrow, bolge: bolge2 } },
    { name: "p12 EN locale", opts: { ...base, locale: "en" } },
  );
}

// --only a,b → run scenarios whose name contains any of the substrings.
const only = args.includes("--only") ? args[args.indexOf("--only") + 1]!.split(",") : null;
if (only) scenarios.splice(0, scenarios.length, ...scenarios.filter((sc) => only.some((o) => sc.name.includes(o))));

type Result = { scenario: string; sqlMs: number; cubeMs: number; panels: Record<Panel, string[]> };
const results: Result[] = [];
for (const sc of scenarios) {
  const common = { ...sc.opts, forceRefresh: true, brief: false };
  let s = performance.now();
  const sql = (await getKomutaSnapshot({ ...common, engine: "sql" })) as KomutaSnapshot;
  const sqlMs = Math.round(performance.now() - s);
  s = performance.now();
  const cube = (await getKomutaSnapshot({ ...common, engine: "cube" })) as KomutaSnapshot;
  const cubeMs = Math.round(performance.now() - s);
  const panels = {} as Record<Panel, string[]>;
  for (const p of PANELS) {
    const out: string[] = [];
    diff(normalize(p, sql[p]), normalize(p, cube[p]), p, out);
    panels[p] = out;
  }
  results.push({ scenario: sc.name, sqlMs, cubeMs, panels });
  const bad = PANELS.filter((p) => panels[p].length > 0);
  console.log(
    JSON.stringify({ perf: "parity", scenario: sc.name, sqlMs, cubeMs, mismatched: bad, sample: bad.map((p) => panels[p][0]) }),
  );
}

if (jsonOut) writeFileSync(jsonOut, JSON.stringify({ sync, results }, null, 1));
console.log(JSON.stringify({ perf: "done", totalMs: Math.round(performance.now() - t0) }));
await closePool();
