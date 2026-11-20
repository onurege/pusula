/**
 * Sizes a candidate pre-aggregated fact cube (read-only COUNTs): how many rows
 * would a nightly SQLite table need at different grains over the cockpit's
 * widest scan window (p12 → 365 + 770 days)?
 */
import { runReadOnly, sqlNow, closePool } from "../../packages/core/src/index.js";

const days = 1135;
const base = `
  FROM dbo.TBLMSDFATURA f
  INNER JOIN dbo.TBLMSDBELGEDETAY d
    ON d.LNGYIL = f.LNGYIL AND d.LNGFATURAKOD = f.LNGBELGEKOD AND d.LNGDISTKOD = f.LNGDISTKOD
  INNER JOIN dbo.TBLURUN u ON u.LNGKOD = d.LNGURUNKOD
  WHERE f.BYTTUR = 0 AND f.BYTDURUM = 0
    AND f.TRHISLEMTARIHI >= DATEADD(day, -${days}, ${sqlNow()})
    AND f.TRHISLEMTARIHI <  DATEADD(day, 1, ${sqlNow()})`;

const grains: Record<string, string> = {
  detailRows: `SELECT COUNT_BIG(*) AS n ${base}`,
  invoices: `SELECT COUNT_BIG(DISTINCT CONCAT(f.LNGYIL,'_',f.LNGBELGEKOD,'_',f.LNGDISTKOD)) AS n ${base}`,
  day_dist_cust_grup: `SELECT COUNT_BIG(*) AS n FROM (SELECT 1 x ${base}
     GROUP BY CAST(f.TRHISLEMTARIHI AS date), f.LNGDISTKOD, f.LNGMUSTERIKOD, u.TXTURUNGRUPKOD) q`,
  month_dist_cust_grup: `SELECT COUNT_BIG(*) AS n FROM (SELECT 1 x ${base}
     GROUP BY YEAR(f.TRHISLEMTARIHI), MONTH(f.TRHISLEMTARIHI), f.LNGDISTKOD, f.LNGMUSTERIKOD, u.TXTURUNGRUPKOD) q`,
  day_dist_cust: `SELECT COUNT_BIG(*) AS n FROM (SELECT 1 x ${base}
     GROUP BY CAST(f.TRHISLEMTARIHI AS date), f.LNGDISTKOD, f.LNGMUSTERIKOD) q`,
};

for (const [name, q] of Object.entries(grains)) {
  const t0 = performance.now();
  const r = await runReadOnly(q, { limit: 1, timeoutMs: 120_000 });
  console.log(JSON.stringify({ perf: "cube", grain: name, rows: Number(r.rows[0]?.n ?? 0), ms: Math.round(performance.now() - t0) }));
}
await closePool();
