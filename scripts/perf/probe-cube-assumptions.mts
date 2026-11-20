/**
 * Read-only sanity probe for the cockpit cube design: time components on
 * invoice dates, join multiplicities that the cube must reproduce, and the
 * invoice × product row count over the cockpit's widest window.
 */
import { runReadOnly, closePool, sqlNow, getTenantConfig } from "../../packages/core/src/index.js";
import { getCustomerBreakdownMeta } from "../../packages/core/src/tenant/index.js";
import { customerBreakdownJoin } from "../../packages/core/src/tenant/customer-breakdown-sql.js";

const days = 1137;
const win = `f.BYTTUR = 0 AND f.BYTDURUM = 0 AND f.TRHISLEMTARIHI >= DATEADD(day, -${days}, ${sqlNow()})`;
const meta = getCustomerBreakdownMeta();
const q: Record<string, string> = {
  dateColumnType: `SELECT DATA_TYPE n FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = 'TBLMSDFATURA' AND COLUMN_NAME = 'TRHISLEMTARIHI'`,
  invoicesWithTime: `SELECT COUNT_BIG(*) n FROM dbo.TBLMSDFATURA f WHERE ${win} AND CAST(f.TRHISLEMTARIHI AS datetime) <> CAST(CAST(f.TRHISLEMTARIHI AS date) AS datetime)`,
  invoices: `SELECT COUNT_BIG(*) n FROM dbo.TBLMSDFATURA f WHERE ${win}`,
  lines: `SELECT COUNT_BIG(*) n FROM dbo.TBLMSDFATURA f JOIN dbo.TBLMSDBELGEDETAY d ON d.LNGYIL=f.LNGYIL AND d.LNGFATURAKOD=f.LNGBELGEKOD AND d.LNGDISTKOD=f.LNGDISTKOD WHERE ${win}`,
  invoiceProduct: `SELECT COUNT_BIG(*) n FROM (SELECT 1 x FROM dbo.TBLMSDFATURA f JOIN dbo.TBLMSDBELGEDETAY d ON d.LNGYIL=f.LNGYIL AND d.LNGFATURAKOD=f.LNGBELGEKOD AND d.LNGDISTKOD=f.LNGDISTKOD WHERE ${win} GROUP BY f.LNGYIL, f.LNGBELGEKOD, f.LNGDISTKOD, d.LNGURUNKOD) t`,
  dupInvoiceKey: `SELECT COUNT_BIG(*) n FROM (SELECT 1 x FROM dbo.TBLMSDFATURA f WHERE ${win} GROUP BY f.LNGYIL, f.LNGBELGEKOD, f.LNGDISTKOD HAVING COUNT(*) > 1) t`,
  linesWithoutProduct: `SELECT COUNT_BIG(*) n FROM dbo.TBLMSDFATURA f JOIN dbo.TBLMSDBELGEDETAY d ON d.LNGYIL=f.LNGYIL AND d.LNGFATURAKOD=f.LNGBELGEKOD AND d.LNGDISTKOD=f.LNGDISTKOD LEFT JOIN dbo.TBLURUN u ON u.LNGKOD=d.LNGURUNKOD WHERE ${win} AND u.LNGKOD IS NULL`,
  eksaha26Dup: `SELECT COUNT_BIG(*) n FROM (SELECT LNGURUNREF FROM dbo.TBLURUNEKSAHA WHERE LNGEKSAHAKODU = 26 GROUP BY LNGURUNREF HAVING COUNT(*) > 1) t`,
  repDup: `SELECT COUNT_BIG(*) n FROM (SELECT LNGSTKOD FROM dbo.TBLSATISTEMSILCISI GROUP BY LNGSTKOD HAVING COUNT(*) > 1) t`,
  urunGrupDup: `SELECT COUNT_BIG(*) n FROM (SELECT TXTKOD FROM dbo.TBLURUNGRUP GROUP BY TXTKOD HAVING COUNT(*) > 1) t`,
  musteriGrupDup: `SELECT COUNT_BIG(*) n FROM (SELECT TXTKOD FROM dbo.TBLMUSTERIGRUP GROUP BY TXTKOD HAVING COUNT(*) > 1) t`,
  musteriDup: `SELECT COUNT_BIG(*) n FROM (SELECT LNGKOD FROM dbo.TBLMUSTERI GROUP BY LNGKOD HAVING COUNT(*) > 1) t`,
  kirilimMultiRow: `SELECT COUNT_BIG(*) n FROM (SELECT m.LNGKOD FROM dbo.TBLMUSTERI m ${customerBreakdownJoin(meta)} GROUP BY m.LNGKOD HAVING COUNT(*) > 1) t`,
  nullCustomer: `SELECT COUNT_BIG(*) n FROM dbo.TBLMSDFATURA f WHERE ${win} AND f.LNGMUSTERIKOD IS NULL`,
  dbNow: `SELECT CONVERT(varchar(30), GETDATE(), 126) n`,
};
console.log(JSON.stringify({ tenant: getTenantConfig().id, kirilimMode: meta.mode }));
for (const [k, sql] of Object.entries(q)) {
  const t0 = performance.now();
  const r = await runReadOnly(sql, { limit: 1, timeoutMs: 120_000 });
  console.log(JSON.stringify({ k, n: r.rows[0]?.n, ms: Math.round(performance.now() - t0) }));
}
await closePool();
