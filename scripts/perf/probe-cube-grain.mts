/**
 * Read-only COUNT probe for the aggregated cockpit cube grains (cube v3).
 * Every query is `SELECT COUNT_BIG(*) FROM (SELECT 1 ... GROUP BY <grain>)`
 * over the cockpit's widest window (1 141 days). Nothing is fetched row by row.
 *
 * Two customer granularities replace the customer id where panels only need
 * customer attributes:
 *   prof  = (TXTSEHIR, BYTDURUM, TXTGRUPKOD, kırılım etiketi)  → regions/channels/kırılım panels
 *   fprof = (bölge anahtarı, kanal anahtarı)                    → filter membership only
 * Facts (see docs/perf-research.md §8):
 *   A_inv_rep    day × dist × rep × fprof                 KPI ciro/fatura, scales, trend, reps, topDists
 *   A_inv_prof   day × dist × prof                        regions, channels, channelMonthly/ByType
 *   A_line_grup  day × dist × fprof × grup × kod          matrix, portfolio, heatmap, KPI top grup/hacim
 *   A_line_brand day × dist × fprof × tip × durum × marka customerTypeBrand
 *   A_cust       day × dist × customer                    distinct müşteri
 * Ürün grubu filtresi (fatura-kapsamlı EXISTS) için aynı tabloların G-anahtarlı kopyaları:
 *   G_* = yalnız "G grubundan ürün içeren faturalar", G ile anahtarlı.
 *
 *   TENANT=… MSSQL_ENCRYPT=false DEMO_DATE= NOW_MODE= npx tsx --env-file=<env> scripts/perf/probe-cube-grain.mts
 */
import { runReadOnly, closePool, sqlNow, getTenantConfig, getRegionCityMap } from "../../packages/core/src/index.js";
import { getCustomerBreakdownMeta, getProductBreakdownMeta } from "../../packages/core/src/tenant/index.js";
import { customerBreakdownJoin, customerBreakdownLabelExpr } from "../../packages/core/src/tenant/customer-breakdown-sql.js";
import { productBreakdownJoin } from "../../packages/core/src/tenant/product-breakdown-sql.js";

const days = 1141;
const kir = getCustomerBreakdownMeta();
const prod = getProductBreakdownMeta();
const esc = (v: string) => v.replace(/'/g, "''");
const tip = customerBreakdownLabelExpr(kir, "tip").replace(/ AS tip$/, "");
const regionMap = await getRegionCityMap();
const bolgeKey =
  "CASE " +
  [...regionMap.entries()]
    .filter(([, cities]) => cities.length > 0)
    .map(([r, cities]) => `WHEN m.BYTDURUM = 0 AND LTRIM(RTRIM(m.TXTSEHIR)) IN (${cities.map((c) => `N'${esc(c)}'`).join(",")}) THEN N'${esc(r)}'`)
    .join(" ") +
  " END";
const kanalKey =
  kir.mode === "eksaha-two-hop"
    ? `CASE WHEN m.BYTDURUM = 0 THEN ${tip} END`
    : `CASE WHEN m.BYTDURUM = 0 THEN LTRIM(RTRIM(m.${kir.joinColumn})) END`;
const prof = `m.TXTSEHIR, m.BYTDURUM, m.TXTGRUPKOD, ${tip}`;
const fprof = `${bolgeKey}, ${kanalKey}`;
const win = `f.BYTTUR = 0 AND f.BYTDURUM = 0 AND f.TRHISLEMTARIHI >= DATEADD(day, -${days}, ${sqlNow()})`;
const custJoin = `LEFT JOIN dbo.TBLMUSTERI m ON m.LNGKOD = f.LNGMUSTERIKOD ${customerBreakdownJoin(kir)}`;
const lineJoin = `INNER JOIN dbo.TBLMSDBELGEDETAY d ON d.LNGYIL = f.LNGYIL AND d.LNGFATURAKOD = f.LNGBELGEKOD AND d.LNGDISTKOD = f.LNGDISTKOD
  LEFT JOIN dbo.TBLURUN u ON u.LNGKOD = d.LNGURUNKOD
  LEFT JOIN dbo.TBLURUNGRUP g ON g.TXTKOD = u.TXTURUNGRUPKOD
  ${productBreakdownJoin(prod, { joinType: "LEFT" })}`;
const grup = "COALESCE(g.TXTAD, u.TXTAD)";
const gcode = `NULLIF(LTRIM(RTRIM(u.${prod.joinColumn})), '')`;
const invKey = "f.LNGYIL, f.LNGBELGEKOD, f.LNGDISTKOD";
const ig = `SELECT DISTINCT ${invKey}, ${gcode} G FROM dbo.TBLMSDFATURA f ${lineJoin} WHERE ${win} AND ${gcode} IS NOT NULL`;
const igJoin = `INNER JOIN dbo.TBLMSDFATURA f ON f.LNGYIL = ig.LNGYIL AND f.LNGBELGEKOD = ig.LNGBELGEKOD AND f.LNGDISTKOD = ig.LNGDISTKOD`;
const cnt = (from: string, by: string) => `SELECT COUNT_BIG(*) n FROM (SELECT 1 x ${from} GROUP BY ${by}) t`;

const D = "f.TRHISLEMTARIHI, f.LNGDISTKOD";
const q: Record<string, string> = {
  invoices: `SELECT COUNT_BIG(*) n FROM dbo.TBLMSDFATURA f WHERE ${win}`,
  lines: `SELECT COUNT_BIG(*) n FROM dbo.TBLMSDFATURA f ${lineJoin} WHERE ${win}`,
  profiles: cnt(`FROM dbo.TBLMUSTERI m ${customerBreakdownJoin(kir)}`, prof),
  filterProfiles: cnt(`FROM dbo.TBLMUSTERI m ${customerBreakdownJoin(kir)}`, fprof),
  A_inv_rep: cnt(`FROM dbo.TBLMSDFATURA f ${custJoin} WHERE ${win}`, `${D}, f.LNGSTKOD, ${fprof}`),
  A_inv_prof: cnt(`FROM dbo.TBLMSDFATURA f ${custJoin} WHERE ${win}`, `${D}, ${prof}`),
  A_line_grup: cnt(`FROM dbo.TBLMSDFATURA f ${lineJoin} ${custJoin} WHERE ${win}`, `${D}, ${fprof}, ${grup}, ${gcode}`),
  A_line_brand: cnt(`FROM dbo.TBLMSDFATURA f ${lineJoin} ${custJoin} WHERE ${win}`, `${D}, ${fprof}, ${tip}, m.BYTDURUM, b.TXTKOD`),
  A_cust: cnt(`FROM dbo.TBLMSDFATURA f WHERE ${win}`, `${D}, f.LNGMUSTERIKOD`),
  G_cust: cnt(`FROM dbo.TBLMSDFATURA f ${lineJoin} WHERE ${win} AND ${gcode} IS NOT NULL`, `${D}, f.LNGMUSTERIKOD, ${gcode}`),
  G_inv_rep: `WITH ig AS (${ig}) ${cnt(`FROM ig ${igJoin} ${custJoin}`, `${D}, f.LNGSTKOD, ${fprof}, ig.G`)}`,
  G_inv_prof: `WITH ig AS (${ig}) ${cnt(`FROM ig ${igJoin} ${custJoin}`, `${D}, ${prof}, ig.G`)}`,
  G_line_grup: `WITH ig AS (${ig}) ${cnt(`FROM ig ${igJoin} ${lineJoin} ${custJoin}`, `${D}, ${fprof}, ig.G, ${grup}`)}`,
  G_line_brand: `WITH ig AS (${ig}) ${cnt(`FROM ig ${igJoin} ${lineJoin} ${custJoin}`, `${D}, ${fprof}, ${tip}, m.BYTDURUM, ig.G, b.TXTKOD`)}`,
};

console.log(JSON.stringify({ tenant: getTenantConfig().id, kirilimMode: kir.mode, windowDays: days }));
let total = 0;
for (const [k, sql] of Object.entries(q)) {
  const t0 = performance.now();
  try {
    const r = await runReadOnly(sql, { limit: 1, timeoutMs: 900_000 });
    const n = Number(r.rows[0]?.n ?? 0);
    if (k.startsWith("A_") || k.startsWith("G_")) total += n;
    console.log(JSON.stringify({ k, n, ms: Math.round(performance.now() - t0) }));
  } catch (e) {
    console.log(JSON.stringify({ k, error: (e as Error).message, ms: Math.round(performance.now() - t0) }));
  }
}
console.log(JSON.stringify({ k: "cubeRowsTotal", n: total }));
await closePool();
