/**
 * Cockpit (Komuta) fact küpü — MSSQL'deki fatura/detay verisinin Cockpit'in
 * ihtiyaç duyduğu en ince grain'de yerel SQLite kopyası + bellek içi sütun
 * motoru. Amaç: periyot / bölge / grup kırılımı / ürün grubu / birim / reel
 * değişimlerinde MSSQL'e HİÇ gitmeden, SQL fetcher'larının döndürdüğü ham
 * satırların BİREBİR aynısını üretmek (post-processing komuta.ts'te ortak).
 *
 * Grain (Weitnauer'da ölçüldü: fatura×ürün ≈ detay satırı):
 *   - cube_inv : fatura (yıl, belge, dist) — tarih, dist, müşteri, temsilci, DBLNETTUTAR
 *   - cube_line: fatura × ürün — SUM(DBLNETFIYAT), SUM(DBLMIKTAR), satır sayısı
 *   - boyutlar : ürün / müşteri / dist / temsilci. Etiketler SQL'den, eşitlik
 *     sınıfları `DENSE_RANK() OVER (ORDER BY <etiket>)` ile — böylece JS'te
 *     gruplama, SQL Server collation'ının GROUP BY / JOIN eşitliğiyle aynı.
 *   - filtre eşlemeleri: bölge / kanal / ürün grubu facet değerleri için
 *     müşteri/ürün kümeleri, CANLI sorgunun AYNI SQL predikatıyla hesaplanır.
 *
 * Tarih: mssql sürücüsü DATETIME/DATE'i "naive" (UTC sanılan yerel) Date olarak
 * döndürür; tüm pencere karşılaştırmaları bu naive saniye ekseninde yapılır.
 * `GETDATE()` modunda DB saatiyle Node saati arasındaki fark sync'te ölçülür.
 *
 * Güvenlik: MSSQL'e yalnız SELECT (runReadOnly). Yazma yalnız yerel SQLite.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runReadOnly } from "./db.js";
import { getLocalDb } from "./local-db.js";
import { sqlNow } from "./now.js";
import { getTenantConfig, getCustomerBreakdownMeta, getProductBreakdownMeta, getRegionBreakdownMeta } from "./tenant/index.js";
import {
  customerBreakdownJoin,
  customerBreakdownLabelExpr,
  customerBreakdownFilterClause,
} from "./tenant/customer-breakdown-sql.js";
import { productBreakdownJoin } from "./tenant/product-breakdown-sql.js";
import { regionBreakdownJoin } from "./tenant/region-breakdown-sql.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../..");

/** Küp şema/semantik sürümü — değişirse eski küp kullanılmaz (yeniden sync). */
export const CUBE_FORMAT = 2;
const DAY = 86_400;

// ---------------------------------------------------------------------------
// Feature flag
// ---------------------------------------------------------------------------

/** Cockpit fetcher adları (komuta.ts ile ortak). */
export type CubeFetcher =
  | "kpis"
  | "scales"
  | "regions"
  | "channels"
  | "channelMonthly"
  | "channelByType"
  | "monthlyTrend"
  | "matrix"
  | "heatmap"
  | "reps"
  | "topDists"
  | "portfolio"
  | "customerTypeBrand";

/**
 * Parite testinde (scripts/perf/cube-parity.mts) canlı SQL ile eşleşmeyen
 * fetcher'lar buraya eklenir → her zaman SQL yoluna düşer.
 */
const CUBE_PARITY_FAILED: ReadonlySet<CubeFetcher> = new Set<CubeFetcher>([]);

export function cubeEnabled(): boolean {
  return (process.env.KOMUTA_CUBE ?? "1") !== "0";
}

/** `KOMUTA_CUBE_SQL_FETCHERS=heatmap,kpis` → bu fetcher'lar SQL'de kalır. */
export function cubeFetcherAllowed(f: CubeFetcher): boolean {
  if (CUBE_PARITY_FAILED.has(f)) return false;
  const off = (process.env.KOMUTA_CUBE_SQL_FETCHERS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return !off.includes(f);
}

function maxAgeMs(): number {
  const h = Number.parseFloat(process.env.KOMUTA_CUBE_MAX_AGE_H ?? "36");
  return (Number.isFinite(h) && h > 0 ? h : 36) * 3_600_000;
}

// ---------------------------------------------------------------------------
// Sync (MSSQL → SQLite)
// ---------------------------------------------------------------------------

export type CubeFilterInputs = {
  /** getRegionCityMap() — bölge adı → şehir listesi. */
  regionCityMap: Map<string, string[]>;
  /** Kanal (müşteri grup kırılımı) facet kodları. */
  kanalCodes: string[];
  /** Ürün grubu facet kodları. */
  urunGrupCodes: string[];
};

export type CubeSyncResult = {
  buildId: string;
  durationMs: number;
  invoices: number;
  lines: number;
  products: number;
  customers: number;
  fileBytes: number | null;
};

/** komuta.ts'teki `escSql` ile aynı kaçışlama (filtre değerleri). */
const escSql = (v: string) => v.slice(0, 80).replace(/'/g, "''");

function vd(): string {
  return String(getTenantConfig().volume.divisor ?? 9);
}

const asNum = (v: unknown): number => (v == null ? 0 : Number(v));
const asInt = (v: unknown): number | null => (v == null ? null : Number(v));
const naiveSec = (v: unknown): number => (v instanceof Date ? v.getTime() / 1000 : Date.parse(String(v)) / 1000);

/**
 * Küpü baştan kurar (full rebuild). `lookbackDays`: en geniş Cockpit taraması
 * (MAX_PERIOD_DAYS + 770) + tampon. Fatura/detay aylık parçalar halinde çekilir
 * (bellekte tek dev recordset tutmamak ve DB'ye yükü yaymak için).
 */
export async function syncKomutaCube(
  filters: CubeFilterInputs,
  opts: { lookbackDays: number; chunkDays?: number },
): Promise<CubeSyncResult> {
  const t0 = Date.now();
  const tenant = getTenantConfig();
  const productMeta = getProductBreakdownMeta();
  const kirilimMeta = getCustomerBreakdownMeta();
  const regionMeta = getRegionBreakdownMeta();
  const nowExpr = sqlNow();
  const chunkDays = opts.chunkDays ?? 31;

  const clock = await runReadOnly(`SELECT ${nowExpr} AS now_db, GETDATE() AS getdate_db`, { limit: 1 });
  const nowDbSec = naiveSec(clock.rows[0]?.now_db);
  const getdateOffsetSec = naiveSec(clock.rows[0]?.getdate_db) - Date.now() / 1000;
  const lowerSec = Math.floor((nowDbSec - opts.lookbackDays * DAY) / DAY) * DAY;

  const base = "f.BYTTUR = 0 AND f.BYTDURUM = 0";
  // Facts are written chunk by chunk into staging tables (cube_*_new) so the
  // process never holds the whole fact set as JS objects (Pernod scale).
  // Chunks are processed in ascending date order and sorted by ts inside, so
  // the running invoice id (iid) is globally ts-ordered — the loader relies on it.
  const db = getLocalDb(REPO_ROOT);
  db.exec(`
    DROP TABLE IF EXISTS cube_inv_new; DROP TABLE IF EXISTS cube_line_new;
    CREATE TABLE cube_inv_new (iid INTEGER PRIMARY KEY, dist INTEGER, cust INTEGER, rep INTEGER, ts INTEGER, net REAL);
    CREATE TABLE cube_line_new (iid INTEGER, prod INTEGER, net REAL, miktar REAL, n INTEGER);
  `);
  const insInv = db.prepare(`INSERT INTO cube_inv_new VALUES (?,?,?,?,?,?)`);
  const insLine = db.prepare(`INSERT INTO cube_line_new VALUES (?,?,?,?,?)`);
  let nextIid = 0;
  let invoiceCount = 0;
  let lineCount = 0;

  // Chunk bounds as literal dates (sargable, deterministic).
  const iso = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 10);
  // Upper bound: open-ended last chunk so future-dated invoices (fetchers with
  // no upper bound, e.g. channelMonthly) are included too.
  const chunks: Array<[string, string | null]> = [];
  for (let s = lowerSec; s <= nowDbSec; s += chunkDays * DAY) {
    const e = s + chunkDays * DAY;
    chunks.push([iso(s), e > nowDbSec ? null : iso(e)]);
  }
  for (const [from, to] of chunks) {
    const range =
      `f.TRHISLEMTARIHI >= CAST('${from}' AS DATE)` +
      (to ? ` AND f.TRHISLEMTARIHI < CAST('${to}' AS DATE)` : "");
    const inv = await runReadOnly(
      `SELECT f.LNGYIL y, f.LNGBELGEKOD b, f.LNGDISTKOD dist, f.LNGMUSTERIKOD cust, f.LNGSTKOD rep,
              f.TRHISLEMTARIHI ts, f.DBLNETTUTAR net
         FROM dbo.TBLMSDFATURA f WHERE ${base} AND ${range}`,
      { limit: 50_000_000, timeoutMs: 120_000 },
    );
    const invs = inv.rows
      .map((r) => ({
        key: `${r.y}|${r.b}|${r.dist}`,
        dist: Number(r.dist), cust: asInt(r.cust), rep: asInt(r.rep), ts: naiveSec(r.ts), net: asNum(r.net),
      }))
      .sort((x, y) => x.ts - y.ts || (x.key < y.key ? -1 : x.key > y.key ? 1 : 0));
    const iidByKey = new Map<string, number>();
    const lines = await runReadOnly(
      `SELECT f.LNGYIL y, f.LNGBELGEKOD b, f.LNGDISTKOD dist, d.LNGURUNKOD prod,
              SUM(d.DBLNETFIYAT) net, SUM(d.DBLMIKTAR) miktar, COUNT(*) n
         FROM dbo.TBLMSDFATURA f
         INNER JOIN dbo.TBLMSDBELGEDETAY d
           ON d.LNGYIL = f.LNGYIL AND d.LNGFATURAKOD = f.LNGBELGEKOD AND d.LNGDISTKOD = f.LNGDISTKOD
        WHERE ${base} AND ${range}
        GROUP BY f.LNGYIL, f.LNGBELGEKOD, f.LNGDISTKOD, d.LNGURUNKOD`,
      { limit: 50_000_000, timeoutMs: 180_000 },
    );
    db.transaction(() => {
      for (const r of invs) {
        const iid = nextIid++;
        iidByKey.set(r.key, iid);
        insInv.run(iid, r.dist, r.cust, r.rep, r.ts, r.net);
      }
      for (const r of lines.rows) {
        const iid = iidByKey.get(`${r.y}|${r.b}|${r.dist}`);
        if (iid == null) continue;
        insLine.run(iid, Number(r.prod ?? -1), asNum(r.net), asNum(r.miktar), Number(r.n));
        lineCount++;
      }
    })();
    invoiceCount += invs.length;
  }

  // --- Dimensions (labels + collation equivalence classes from SQL) --------
  const grupExpr = "COALESCE(g.TXTAD, u.TXTAD)";
  const products = await runReadOnly(
    `SELECT u.LNGKOD id,
            ${grupExpr} grup, DENSE_RANK() OVER (ORDER BY ${grupExpr}) grup_cls,
            CAST(COALESCE(TRY_CONVERT(decimal(18,8), ue.TXTEKSAHAACIKLAMA), ISNULL(u.DBLLITRE, 0) / ${vd()}) AS float) factor,
            CASE WHEN b.TXTKOD IS NULL THEN 0 ELSE 1 END has_brand,
            b.TXTAD marka, DENSE_RANK() OVER (ORDER BY b.TXTAD) marka_cls
       FROM dbo.TBLURUN u
       LEFT JOIN dbo.TBLURUNGRUP g ON g.TXTKOD = u.TXTURUNGRUPKOD
       LEFT JOIN dbo.TBLURUNEKSAHA ue ON ue.LNGURUNREF = u.LNGKOD AND ue.LNGEKSAHAKODU = 26
       ${productBreakdownJoin(productMeta, { joinType: "LEFT" })}`,
    { limit: 10_000_000, timeoutMs: 120_000 },
  );
  const chanExpr = "ISNULL(NULLIF(LTRIM(RTRIM(g.TXTAD)), ''), '(Grupsuz)')";
  const tipExpr = customerBreakdownLabelExpr(kirilimMeta, "tip").replace(/ AS tip$/, "");
  const customers = await runReadOnly(
    `SELECT m.LNGKOD id, m.BYTDURUM durum,
            m.TXTSEHIR sehir, DENSE_RANK() OVER (ORDER BY m.TXTSEHIR) sehir_cls,
            ${chanExpr} kanal, DENSE_RANK() OVER (ORDER BY ${chanExpr}) kanal_cls,
            ${tipExpr} tip, DENSE_RANK() OVER (ORDER BY ${tipExpr}) tip_cls
       FROM dbo.TBLMUSTERI m
       LEFT JOIN dbo.TBLMUSTERIGRUP g ON g.TXTKOD = m.TXTGRUPKOD
       ${customerBreakdownJoin(kirilimMeta)}`,
    { limit: 50_000_000, timeoutMs: 120_000 },
  );
  const dists = await runReadOnly(
    `SELECT d.LNGKOD id, d.BYTDURUM durum,
            d.TXTAD ad, d.TXTGRUP grup, DENSE_RANK() OVER (ORDER BY d.TXTAD, d.TXTGRUP) pair_cls,
            CASE WHEN dg.TXTKOD IS NULL THEN 0 ELSE 1 END has_region,
            dg.TXTKOD bolge_kod, dg.${regionMeta.labelColumn} bolge,
            DENSE_RANK() OVER (ORDER BY dg.TXTKOD) kod_cls,
            DENSE_RANK() OVER (ORDER BY dg.${regionMeta.labelColumn}, dg.TXTKOD) bolge_cls
       FROM dbo.TBLDIST d
       ${regionBreakdownJoin(regionMeta, "d", "dg", "LEFT")}`,
    { limit: 1_000_000, timeoutMs: 60_000 },
  );
  const reps = await runReadOnly(
    `SELECT st.LNGSTKOD id, st.TXTSTAD ad, d.TXTAD dist_ad,
            DENSE_RANK() OVER (ORDER BY st.TXTSTAD, d.TXTAD) pair_cls
       FROM dbo.TBLSATISTEMSILCISI st
       LEFT JOIN dbo.TBLDIST d ON d.LNGKOD = st.LNGDISTKOD`,
    { limit: 1_000_000, timeoutMs: 60_000 },
  );

  // Join multiplicity guard: the cube assumes 1:1 lookups (verified on
  // Weitnauer). If a tenant's data duplicates keys, SQL panels would multiply
  // rows — refuse to build rather than silently diverge.
  const dupCheck = (rows: Record<string, unknown>[], what: string) => {
    const seen = new Set<number>();
    for (const r of rows) {
      const id = Number(r.id);
      if (seen.has(id)) throw new Error(`[komuta-cube] ${what} anahtarı tekil değil (id=${id}) — küp kurulmadı`);
      seen.add(id);
    }
  };
  dupCheck(products.rows, "ürün");
  dupCheck(customers.rows, "müşteri");
  dupCheck(dists.rows, "dist");
  dupCheck(reps.rows, "temsilci");

  // --- Filter maps (same SQL predicates as the live fetchers) --------------
  const filterRows: Array<{ kind: "bolge" | "kanal" | "urun"; key: string; id: number }> = [];
  for (const [bolge, cities] of filters.regionCityMap) {
    if (cities.length === 0) continue;
    const r = await runReadOnly(
      `SELECT LNGKOD id FROM dbo.TBLMUSTERI WHERE BYTDURUM = 0 AND LTRIM(RTRIM(TXTSEHIR)) IN (${cities
        .map((c) => `N'${escSql(c)}'`)
        .join(",")})`,
      { limit: 50_000_000, timeoutMs: 60_000 },
    );
    for (const row of r.rows) filterRows.push({ kind: "bolge", key: bolge, id: Number(row.id) });
  }
  // Region names with no cities still resolve (to an empty set: "AND 1=0").
  const bolgeKeys = [...filters.regionCityMap.keys()];
  for (const kod of filters.kanalCodes) {
    const clause = customerBreakdownFilterClause(kirilimMeta, escSql(kod)).replace("f.LNGMUSTERIKOD", "x.LNGKOD");
    const r = await runReadOnly(`SELECT x.LNGKOD id FROM dbo.TBLMUSTERI x WHERE 1 = 1${clause}`, {
      limit: 50_000_000,
      timeoutMs: 60_000,
    });
    for (const row of r.rows) filterRows.push({ kind: "kanal", key: kod, id: Number(row.id) });
  }
  for (const kod of filters.urunGrupCodes) {
    const r = await runReadOnly(
      `SELECT u.LNGKOD id FROM dbo.TBLURUN u WHERE LTRIM(RTRIM(u.${productMeta.joinColumn})) = N'${escSql(kod)}'`,
      { limit: 10_000_000, timeoutMs: 60_000 },
    );
    for (const row of r.rows) filterRows.push({ kind: "urun", key: kod, id: Number(row.id) });
  }

  // --- Write SQLite (atomic swap) -------------------------------------------
  const buildId = `${Date.now().toString(36)}`;
  const write = db.transaction(() => {
    db.exec(`
      DROP TABLE IF EXISTS cube_inv; DROP TABLE IF EXISTS cube_line;
      ALTER TABLE cube_inv_new RENAME TO cube_inv;
      ALTER TABLE cube_line_new RENAME TO cube_line;
      CREATE INDEX cube_line_iid ON cube_line(iid);
      DROP TABLE IF EXISTS cube_prod; DROP TABLE IF EXISTS cube_cust;
      DROP TABLE IF EXISTS cube_dist; DROP TABLE IF EXISTS cube_rep;
      DROP TABLE IF EXISTS cube_filter;
      CREATE TABLE cube_prod (id INTEGER PRIMARY KEY, grup TEXT, grup_cls INTEGER, factor REAL, has_brand INTEGER, marka TEXT, marka_cls INTEGER);
      CREATE TABLE cube_cust (id INTEGER PRIMARY KEY, durum INTEGER, sehir TEXT, sehir_cls INTEGER, kanal TEXT, kanal_cls INTEGER, tip TEXT, tip_cls INTEGER);
      CREATE TABLE cube_dist (id INTEGER PRIMARY KEY, durum INTEGER, ad TEXT, grup TEXT, pair_cls INTEGER, has_region INTEGER, bolge_kod TEXT, bolge TEXT, kod_cls INTEGER, bolge_cls INTEGER);
      CREATE TABLE cube_rep (id INTEGER PRIMARY KEY, ad TEXT, dist_ad TEXT, pair_cls INTEGER);
      CREATE TABLE cube_filter (kind TEXT, key TEXT, id INTEGER);
      CREATE TABLE IF NOT EXISTS cube_meta (k TEXT PRIMARY KEY, v TEXT);
    `);
    const insProd = db.prepare(`INSERT INTO cube_prod VALUES (?,?,?,?,?,?,?)`);
    for (const r of products.rows)
      insProd.run(Number(r.id), r.grup ?? null, Number(r.grup_cls), asNum(r.factor), Number(r.has_brand), r.marka ?? null, Number(r.marka_cls));
    const insCust = db.prepare(`INSERT INTO cube_cust VALUES (?,?,?,?,?,?,?,?)`);
    for (const r of customers.rows)
      insCust.run(Number(r.id), Number(r.durum), r.sehir ?? null, Number(r.sehir_cls), r.kanal ?? null, Number(r.kanal_cls), r.tip ?? null, Number(r.tip_cls));
    const insDist = db.prepare(`INSERT INTO cube_dist VALUES (?,?,?,?,?,?,?,?,?,?)`);
    for (const r of dists.rows)
      insDist.run(Number(r.id), Number(r.durum), r.ad ?? null, r.grup ?? null, Number(r.pair_cls), Number(r.has_region), r.bolge_kod ?? null, r.bolge ?? null, Number(r.kod_cls), Number(r.bolge_cls));
    const insRep = db.prepare(`INSERT INTO cube_rep VALUES (?,?,?,?)`);
    for (const r of reps.rows) insRep.run(Number(r.id), r.ad ?? null, r.dist_ad ?? null, Number(r.pair_cls));
    const insF = db.prepare(`INSERT INTO cube_filter VALUES (?,?,?)`);
    for (const r of filterRows) insF.run(r.kind, r.key, r.id);
    const meta: Record<string, string> = {
      format: String(CUBE_FORMAT),
      buildId,
      builtAt: new Date().toISOString(),
      tenant: tenant.id,
      nowExpr,
      nowDbSec: String(nowDbSec),
      getdateOffsetSec: String(getdateOffsetSec),
      lowerSec: String(lowerSec),
      bolgeKeys: JSON.stringify(bolgeKeys),
      kanalKeys: JSON.stringify(filters.kanalCodes),
      urunKeys: JSON.stringify(filters.urunGrupCodes),
    };
    db.exec(`DELETE FROM cube_meta`);
    const insM = db.prepare(`INSERT INTO cube_meta VALUES (?, ?)`);
    for (const [k, v] of Object.entries(meta)) insM.run(k, v);
  });
  write();
  loaded = null; // next query reloads the new build

  let fileBytes: number | null = null;
  try {
    const page = db.pragma("page_count", { simple: true }) as number;
    const size = db.pragma("page_size", { simple: true }) as number;
    fileBytes = page * size;
  } catch {
    /* ignore */
  }
  return {
    buildId,
    durationMs: Date.now() - t0,
    invoices: invoiceCount,
    lines: lineCount,
    products: products.rows.length,
    customers: customers.rows.length,
    fileBytes,
  };
}

// ---------------------------------------------------------------------------
// In-memory columnar model
// ---------------------------------------------------------------------------

type ClassLabels = Map<number, string | null>;

export type CubeData = {
  buildId: string;
  builtAtMs: number;
  tenant: string;
  nowExpr: string;
  getdateOffsetSec: number;
  lowerSec: number;
  // invoices (sorted by ts)
  n: number;
  invTs: Float64Array;
  invYm: Int32Array; // year*100+month (naive)
  invDist: Int32Array; // dense dist idx (-1 unknown)
  invDistRaw: Int32Array;
  invCust: Int32Array; // dense cust idx over all ids seen (-1 null)
  invRep: Int32Array; // dense rep idx (-1 unknown/null)
  invNet: Float64Array;
  lineStart: Int32Array; // n+1
  // lines
  lineProd: Int32Array; // dense prod idx (-1 unknown product)
  lineNet: Float64Array;
  lineMiktar: Float64Array;
  lineN: Int32Array;
  // products
  prodGrupCls: Int32Array; // -1 when label NULL
  prodFactor: Float64Array;
  prodBrandCls: Int32Array; // -1 when no brand row (INNER JOIN excludes)
  grupLabel: ClassLabels;
  markaLabel: ClassLabels;
  prodIndex: Map<number, number>;
  // customers (dense over invoice customer ids ∪ TBLMUSTERI)
  custExists: Uint8Array;
  custActive: Uint8Array;
  custSehirCls: Int32Array; // -1 when NULL
  custKanalCls: Int32Array;
  custTipCls: Int32Array;
  sehirLabel: ClassLabels;
  kanalLabel: ClassLabels;
  tipLabel: ClassLabels;
  custIndex: Map<number, number>;
  // dists
  distExists: Uint8Array;
  distActive: Uint8Array;
  distPairCls: Int32Array;
  distPair: Map<number, { ad: string | null; grup: string | null }>;
  distHasRegion: Uint8Array;
  distKodCls: Int32Array;
  distBolgeCls: Int32Array;
  bolgeInfo: Map<number, { bolge: string | null; kod: string | null; kodCls: number }>;
  distIndex: Map<number, number>;
  // reps
  repPairCls: Int32Array; // -1 when TXTSTAD NULL
  repPair: Map<number, { ad: string | null; distributor: string | null }>;
  // filter sets
  bolgeSets: Map<string, Uint8Array>; // over cust idx
  kanalSets: Map<string, Uint8Array>;
  urunSets: Map<string, Uint8Array>; // over prod idx
};

let loaded: CubeData | null = null;
let loadedDbFile: string | null = null;

function readMeta(db: ReturnType<typeof getLocalDb>): Record<string, string> | null {
  try {
    const rows = db.prepare(`SELECT k, v FROM cube_meta`).all() as Array<{ k: string; v: string }>;
    if (rows.length === 0) return null;
    return Object.fromEntries(rows.map((r) => [r.k, r.v]));
  } catch {
    return null;
  }
}

/** Küp meta bilgisi (gözlemlenebilirlik / log). */
export function cubeInfo(): { buildId: string; builtAt: string; tenant: string } | null {
  const meta = readMeta(getLocalDb(REPO_ROOT));
  return meta ? { buildId: meta.buildId ?? "", builtAt: meta.builtAt ?? "", tenant: meta.tenant ?? "" } : null;
}

function loadCube(): CubeData | null {
  const db = getLocalDb(REPO_ROOT);
  const meta = readMeta(db);
  if (!meta || Number(meta.format) !== CUBE_FORMAT) return null;
  const dbFile = db.name;
  if (loaded && loaded.buildId === meta.buildId && loadedDbFile === dbFile) return loaded;

  const prodRows = db.prepare(`SELECT * FROM cube_prod`).all() as Array<Record<string, unknown>>;
  const prodIndex = new Map<number, number>();
  const np = prodRows.length;
  const prodGrupCls = new Int32Array(np);
  const prodFactor = new Float64Array(np);
  const prodBrandCls = new Int32Array(np);
  const grupLabel: ClassLabels = new Map();
  const markaLabel: ClassLabels = new Map();
  prodRows.forEach((r, i) => {
    prodIndex.set(Number(r.id), i);
    const g = (r.grup as string | null) ?? null;
    prodGrupCls[i] = g == null ? -1 : Number(r.grup_cls);
    if (g != null && !grupLabel.has(prodGrupCls[i]!)) grupLabel.set(prodGrupCls[i]!, g);
    prodFactor[i] = Number(r.factor ?? 0);
    prodBrandCls[i] = Number(r.has_brand) ? Number(r.marka_cls) : -1;
    if (prodBrandCls[i]! >= 0 && !markaLabel.has(prodBrandCls[i]!)) markaLabel.set(prodBrandCls[i]!, (r.marka as string | null) ?? null);
  });

  const custRows = db.prepare(`SELECT * FROM cube_cust`).all() as Array<Record<string, unknown>>;
  const custIndex = new Map<number, number>();
  for (const r of custRows) custIndex.set(Number(r.id), custIndex.size);
  for (const r of db.prepare(`SELECT DISTINCT cust FROM cube_inv WHERE cust IS NOT NULL`).iterate() as Iterable<{ cust: number }>) {
    if (!custIndex.has(r.cust)) custIndex.set(r.cust, custIndex.size);
  }
  const nc = custIndex.size;
  const custExists = new Uint8Array(nc);
  const custActive = new Uint8Array(nc);
  const custSehirCls = new Int32Array(nc).fill(-1);
  const custKanalCls = new Int32Array(nc).fill(-1);
  const custTipCls = new Int32Array(nc).fill(-1);
  const sehirLabel: ClassLabels = new Map();
  const kanalLabel: ClassLabels = new Map();
  const tipLabel: ClassLabels = new Map();
  for (const r of custRows) {
    const i = custIndex.get(Number(r.id))!;
    custExists[i] = 1;
    custActive[i] = Number(r.durum) === 0 ? 1 : 0;
    const s = (r.sehir as string | null) ?? null;
    custSehirCls[i] = s == null ? -1 : Number(r.sehir_cls);
    if (s != null && !sehirLabel.has(custSehirCls[i]!)) sehirLabel.set(custSehirCls[i]!, s);
    custKanalCls[i] = Number(r.kanal_cls);
    if (!kanalLabel.has(custKanalCls[i]!)) kanalLabel.set(custKanalCls[i]!, (r.kanal as string | null) ?? null);
    custTipCls[i] = Number(r.tip_cls);
    if (!tipLabel.has(custTipCls[i]!)) tipLabel.set(custTipCls[i]!, (r.tip as string | null) ?? null);
  }

  const distRows = db.prepare(`SELECT * FROM cube_dist`).all() as Array<Record<string, unknown>>;
  const distIndex = new Map<number, number>();
  for (const r of distRows) distIndex.set(Number(r.id), distIndex.size);
  const nd = distIndex.size;
  const distExists = new Uint8Array(nd).fill(1);
  const distActive = new Uint8Array(nd);
  const distPairCls = new Int32Array(nd);
  const distPair = new Map<number, { ad: string | null; grup: string | null }>();
  const distHasRegion = new Uint8Array(nd);
  const distKodCls = new Int32Array(nd).fill(-1);
  const distBolgeCls = new Int32Array(nd).fill(-1);
  const bolgeInfo = new Map<number, { bolge: string | null; kod: string | null; kodCls: number }>();
  for (const r of distRows) {
    const i = distIndex.get(Number(r.id))!;
    distActive[i] = Number(r.durum) === 0 ? 1 : 0;
    distPairCls[i] = Number(r.pair_cls);
    if (!distPair.has(distPairCls[i]!)) distPair.set(distPairCls[i]!, { ad: (r.ad as string | null) ?? null, grup: (r.grup as string | null) ?? null });
    distHasRegion[i] = Number(r.has_region) ? 1 : 0;
    if (distHasRegion[i]) {
      distKodCls[i] = Number(r.kod_cls);
      distBolgeCls[i] = Number(r.bolge_cls);
      if (!bolgeInfo.has(distBolgeCls[i]!))
        bolgeInfo.set(distBolgeCls[i]!, { bolge: (r.bolge as string | null) ?? null, kod: (r.bolge_kod as string | null) ?? null, kodCls: distKodCls[i]! });
    }
  }

  const repRows = db.prepare(`SELECT * FROM cube_rep`).all() as Array<Record<string, unknown>>;
  const repIndex = new Map<number, number>();
  const repPairClsArr: number[] = [];
  const repPair = new Map<number, { ad: string | null; distributor: string | null }>();
  for (const r of repRows) {
    repIndex.set(Number(r.id), repIndex.size);
    const ad = (r.ad as string | null) ?? null;
    const cls = ad == null ? -1 : Number(r.pair_cls);
    repPairClsArr.push(cls);
    if (cls >= 0 && !repPair.has(cls)) repPair.set(cls, { ad, distributor: (r.dist_ad as string | null) ?? null });
  }
  const repPairCls = Int32Array.from(repPairClsArr);

  // Invoices — iid is dense and ts-ordered (see sync), so it is the array index.
  const n = Number((db.prepare(`SELECT COUNT(*) c FROM cube_inv`).get() as { c: number }).c);
  const invTs = new Float64Array(n);
  const invYm = new Int32Array(n);
  const invDist = new Int32Array(n);
  const invDistRaw = new Int32Array(n);
  const invCust = new Int32Array(n);
  const invRep = new Int32Array(n);
  const invNet = new Float64Array(n);
  for (const r of db.prepare(`SELECT iid, dist, cust, rep, ts, net FROM cube_inv ORDER BY iid`).iterate() as Iterable<{
    iid: number; dist: number; cust: number | null; rep: number | null; ts: number; net: number;
  }>) {
    const i = r.iid;
    invTs[i] = r.ts;
    const d = new Date(r.ts * 1000);
    invYm[i] = d.getUTCFullYear() * 100 + d.getUTCMonth() + 1;
    invDist[i] = distIndex.get(r.dist) ?? -1;
    invDistRaw[i] = r.dist;
    invCust[i] = r.cust == null ? -1 : custIndex.get(r.cust)!;
    invRep[i] = r.rep == null ? -1 : (repIndex.get(r.rep) ?? -1);
    invNet[i] = r.net ?? 0;
  }

  // Lines ordered by iid → contiguous per invoice.
  const total = Number((db.prepare(`SELECT COUNT(*) c FROM cube_line`).get() as { c: number }).c);
  const lineStart = new Int32Array(n + 1);
  const lineProd = new Int32Array(total);
  const lineNet = new Float64Array(total);
  const lineMiktar = new Float64Array(total);
  const lineN = new Int32Array(total);
  let k = 0;
  for (const l of db.prepare(`SELECT iid, prod, net, miktar, n FROM cube_line ORDER BY iid`).iterate() as Iterable<{
    iid: number; prod: number; net: number; miktar: number; n: number;
  }>) {
    lineStart[l.iid + 1]!++;
    lineProd[k] = prodIndex.get(l.prod) ?? -1;
    lineNet[k] = l.net ?? 0;
    lineMiktar[k] = l.miktar ?? 0;
    lineN[k] = l.n;
    k++;
  }
  for (let i = 0; i < n; i++) lineStart[i + 1] = lineStart[i]! + lineStart[i + 1]!;

  // Filters
  const bolgeSets = new Map<string, Uint8Array>();
  const kanalSets = new Map<string, Uint8Array>();
  const urunSets = new Map<string, Uint8Array>();
  for (const k of JSON.parse(meta.bolgeKeys ?? "[]") as string[]) bolgeSets.set(k, new Uint8Array(nc));
  for (const k of JSON.parse(meta.kanalKeys ?? "[]") as string[]) kanalSets.set(k, new Uint8Array(nc));
  for (const k of JSON.parse(meta.urunKeys ?? "[]") as string[]) urunSets.set(k, new Uint8Array(np));
  const fRows = db.prepare(`SELECT kind, key, id FROM cube_filter`).all() as Array<{ kind: string; key: string; id: number }>;
  for (const f of fRows) {
    if (f.kind === "urun") {
      const i = prodIndex.get(f.id);
      if (i != null) urunSets.get(f.key)![i] = 1;
    } else {
      const i = custIndex.get(f.id);
      if (i == null) continue;
      (f.kind === "bolge" ? bolgeSets : kanalSets).get(f.key)![i] = 1;
    }
  }

  loaded = {
    buildId: meta.buildId!,
    builtAtMs: Date.parse(meta.builtAt ?? ""),
    tenant: meta.tenant ?? "",
    nowExpr: meta.nowExpr ?? "",
    getdateOffsetSec: Number(meta.getdateOffsetSec ?? 0),
    lowerSec: Number(meta.lowerSec ?? 0),
    n, invTs, invYm, invDist, invDistRaw, invCust, invRep, invNet, lineStart,
    lineProd, lineNet, lineMiktar, lineN,
    prodGrupCls, prodFactor, prodBrandCls, grupLabel, markaLabel, prodIndex,
    custExists, custActive, custSehirCls, custKanalCls, custTipCls, sehirLabel, kanalLabel, tipLabel, custIndex,
    distExists, distActive, distPairCls, distPair, distHasRegion, distKodCls, distBolgeCls, bolgeInfo, distIndex,
    repPairCls, repPair,
    bolgeSets, kanalSets, urunSets,
  };
  loadedDbFile = dbFile;
  return loaded;
}

/**
 * Kullanılabilir küp ya da null (yok / başka tenant / eski format / bayat /
 * "now" ifadesi değişmiş — ör. NOW_MODE anchor'ı ilerlemiş).
 */
export function getUsableCube(): CubeData | null {
  if (!cubeEnabled()) return null;
  let cube: CubeData | null;
  try {
    cube = loadCube();
  } catch (err) {
    console.error("[komuta-cube] yüklenemedi:", (err as Error).message);
    return null;
  }
  if (!cube) return null;
  if (cube.tenant !== getTenantConfig().id) return null;
  if (cube.nowExpr !== sqlNow()) return null;
  if (!Number.isFinite(cube.builtAtMs) || Date.now() - cube.builtAtMs > maxAgeMs()) return null;
  return cube;
}

// ---------------------------------------------------------------------------
// Query
// ---------------------------------------------------------------------------

export type CubeWindows = {
  son: { lower: number; upper: number };
  onceki: { lower: number; upper: number };
  yoy: { lower: number; upper: number };
  twoYr: { lower: number; upper: number };
  outerScanDays: number;
};

export type CubeQueryOptions = {
  unit: "tl" | "9le";
  /** null → merkez, filtresiz. */
  distKods: number[] | null;
  bolge: string | null;
  kanal: string | null;
  urunGrup: string | null;
  windows: CubeWindows;
};

type Row = Record<string, unknown>;

/** `DATEADD(month, -k, now)` — SQL Server ay aritmetiği (ay sonu kırpılır). */
function addMonthsNaive(sec: number, months: number): number {
  const d = new Date(sec * 1000);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + months;
  const target = new Date(Date.UTC(y, m, 1, d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds(), d.getUTCMilliseconds()));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d.getUTCDate(), lastDay));
  return target.getTime() / 1000;
}

function lowerBound(arr: Float64Array, x: number): number {
  let lo = 0;
  let hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid]! < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Sorgunun desteklenip desteklenmediği (bilinmeyen facet değeri → SQL). */
export function cubeSupports(cube: CubeData, o: Pick<CubeQueryOptions, "bolge" | "kanal" | "urunGrup">): boolean {
  if (o.bolge && !cube.bolgeSets.has(o.bolge)) return false;
  if (o.kanal && !cube.kanalSets.has(o.kanal)) return false;
  if (o.urunGrup && !cube.urunSets.has(o.urunGrup)) return false;
  return true;
}

/**
 * Tek bir Cockpit isteği için küp sorgusu. Her metot, ilgili SQL fetcher'ının
 * `runReadOnly(...).rows` çıktısıyla aynı kolon adlarına sahip satırlar döner.
 */
export class KomutaCubeQuery {
  private readonly c: CubeData;
  private readonly o: CubeQueryOptions;
  private readonly now: number;
  /** dist + bölge + kanal (ürün grubu HARİÇ) — KPI'ların `distClause`'u. */
  private readonly baseMask: Uint8Array;
  /** baseMask + ürün grubunu içeren fatura (EXISTS) — panellerin `distClauseGrup`'u. */
  private readonly panelMask: Uint8Array;
  private readonly grupProds: Uint8Array | null;
  private readonly volume: boolean;

  get buildId(): string {
    return this.c.buildId;
  }

  constructor(cube: CubeData, o: CubeQueryOptions) {
    this.c = cube;
    this.o = o;
    this.volume = o.unit === "9le";
    this.now = cube.nowExpr === "GETDATE()" ? Date.now() / 1000 + cube.getdateOffsetSec : nowFromExpr(cube.nowExpr);
    const n = cube.n;
    const distOk = o.distKods == null ? null : new Set(o.distKods.filter((x) => Number.isInteger(x)));
    const bolgeSet = o.bolge ? cube.bolgeSets.get(o.bolge)! : null;
    const kanalSet = o.kanal ? cube.kanalSets.get(o.kanal)! : null;
    this.grupProds = o.urunGrup ? cube.urunSets.get(o.urunGrup)! : null;
    this.baseMask = new Uint8Array(n);
    this.panelMask = new Uint8Array(n);
    for (let i = 0; i < n; i++) {
      if (distOk && !distOk.has(cube.invDistRaw[i]!)) continue;
      const cu = cube.invCust[i]!;
      if (bolgeSet && (cu < 0 || !bolgeSet[cu])) continue;
      if (kanalSet && (cu < 0 || !kanalSet[cu])) continue;
      this.baseMask[i] = 1;
      if (this.grupProds) {
        let has = false;
        for (let k = cube.lineStart[i]!; k < cube.lineStart[i + 1]!; k++) {
          const p = cube.lineProd[k]!;
          if (p >= 0 && this.grupProds[p]) {
            has = true;
            break;
          }
        }
        if (!has) continue;
      }
      this.panelMask[i] = 1;
    }
  }

  // --- window helpers -----------------------------------------------------
  private at(dayOffset: number): number {
    return this.now + dayOffset * DAY;
  }
  /** Invoice index range for ts in [lo, hi). */
  private range(lo: number, hi: number = Number.POSITIVE_INFINITY): [number, number] {
    return [lowerBound(this.c.invTs, lo), hi === Number.POSITIVE_INFINITY ? this.c.n : lowerBound(this.c.invTs, hi)];
  }
  private inWin(ts: number, w: { lower: number; upper: number }): boolean {
    return ts >= this.at(w.lower) && ts < this.at(w.upper);
  }
  /** Line value in the requested unit (TL → DBLNETFIYAT, 9LE → miktar × factor). */
  private lineVal(k: number): number {
    const c = this.c;
    return this.volume ? c.lineMiktar[k]! * c.prodFactor[c.lineProd[k]!]! : c.lineNet[k]!;
  }
  private lineVol(k: number): number {
    const c = this.c;
    return c.lineMiktar[k]! * c.prodFactor[c.lineProd[k]!]!;
  }

  /**
   * Fatura-seviyesi değer: TL → DBLNETTUTAR; 9LE → faturanın (ürünü olan)
   * satırlarının hacmi (`unit9leJoins` INNER JOIN detay + TBLURUN).
   * `hasRow` 9LE'de join'in satır üretip üretmediği (fatura sayımı için).
   */
  private invVal(i: number): { v: number; hasRow: boolean } {
    const c = this.c;
    if (!this.volume) return { v: c.invNet[i]!, hasRow: true };
    let v = 0;
    let hasRow = false;
    for (let k = c.lineStart[i]!; k < c.lineStart[i + 1]!; k++) {
      if (c.lineProd[k]! < 0) continue;
      v += this.lineVol(k);
      hasRow = true;
    }
    return { v, hasRow };
  }

  // --- fetchers -----------------------------------------------------------

  kpis(): Row {
    const c = this.c;
    const w = this.o.windows;
    const G = this.grupProds;
    const seen = new Int32Array(c.custIndex.size);
    let stamp = 0;
    const agg = (win: { lower: number; upper: number }) => {
      stamp++;
      const [a, b] = this.range(this.at(win.lower), this.at(win.upper));
      let ciro = 0;
      let fatura = 0;
      let musteri = 0;
      let adet = 0;
      let detay = 0;
      const groups = new Map<number, number>();
      for (let i = a; i < b; i++) {
        if (!this.baseMask[i]) continue;
        let matched = false;
        for (let k = c.lineStart[i]!; k < c.lineStart[i + 1]!; k++) {
          const p = c.lineProd[k]!;
          const inG = G ? p >= 0 && G[p] === 1 : true;
          if (!inG) continue;
          if (G) {
            ciro += c.lineNet[k]!;
            matched = true;
          }
          detay += c.lineNet[k]!;
          if (p >= 0) {
            adet += this.lineVol(k);
            const g = c.prodGrupCls[p]!;
            groups.set(g, (groups.get(g) ?? 0) + c.lineNet[k]!);
          }
        }
        const counts = G ? matched : true;
        if (!counts) continue;
        if (!G) ciro += c.invNet[i]!;
        fatura++;
        const cu = c.invCust[i]!;
        if (cu >= 0 && seen[cu] !== stamp) {
          seen[cu] = stamp;
          musteri++;
        }
      }
      return { ciro, fatura, musteri, adet, detay, groups };
    };
    const son = agg(w.son);
    const onceki = agg(w.onceki);
    let topCls: number | null = null;
    let topCiro = -Infinity;
    for (const [g, v] of son.groups) {
      if (v > topCiro) {
        topCiro = v;
        topCls = g;
      }
    }
    return {
      son_ciro: son.ciro,
      onceki_ciro: onceki.ciro,
      son_fatura: son.fatura,
      son_musteri: son.musteri,
      onceki_musteri: onceki.musteri,
      son_adet: son.adet,
      onceki_adet: onceki.adet,
      detay_total_ciro: son.detay,
      top_grup_ad: topCls == null ? null : topCls < 0 ? null : (c.grupLabel.get(topCls) ?? null),
      top_grup_ciro: topCls == null ? null : topCiro,
    };
  }

  scales(): Row {
    const c = this.c;
    const w = this.o.windows;
    const outerLo = this.at(-w.outerScanDays);
    const outerHi = this.at(1);
    const wins: Array<[string, number, number]> = [
      ["bu", this.at(w.son.lower), outerHi],
      ["gecen_ay", this.at(w.onceki.lower), this.at(w.onceki.upper)],
      ["uc_ay", this.at(-120), this.at(-90)],
      ["gecen_yil", this.at(w.yoy.lower), this.at(w.yoy.upper)],
      ["iki_yil", this.at(w.twoYr.lower), this.at(w.twoYr.upper)],
    ];
    const nw = wins.length;
    const lo = wins.map((x) => x[1]);
    const hi = wins.map((x) => x[2]);
    const fat = new Float64Array(nw);
    const det = new Float64Array(nw);
    const [a, b] = this.range(outerLo, outerHi);
    for (let i = a; i < b; i++) {
      if (!this.panelMask[i]) continue;
      const ts = c.invTs[i]!;
      let d = 0;
      for (let k = c.lineStart[i]!; k < c.lineStart[i + 1]!; k++) d += c.lineNet[k]!;
      for (let j = 0; j < nw; j++) {
        if (ts >= lo[j]! && ts < hi[j]!) {
          fat[j]! += c.invNet[i]!;
          det[j]! += d;
        }
      }
    }
    const out: Row = {};
    wins.forEach(([name], j) => {
      out[`${name}_fat`] = fat[j];
      out[`${name}_det`] = det[j];
    });
    return out;
  }

  regions(): Row[] {
    const c = this.c;
    const w = this.o.windows;
    const son = new Map<number, number>();
    const prev = new Map<number, number>();
    const add = (win: { lower: number; upper: number }, into: Map<number, number>) => {
      const [a, b] = this.range(this.at(win.lower), this.at(win.upper));
      for (let i = a; i < b; i++) {
        if (!this.panelMask[i]) continue;
        const cu = c.invCust[i]!;
        if (cu < 0 || !c.custExists[cu]) continue;
        const s = c.custSehirCls[cu]!;
        if (s < 0) continue;
        const { v, hasRow } = this.invVal(i);
        if (!hasRow) continue;
        into.set(s, (into.get(s) ?? 0) + v);
      }
    };
    add(w.son, son);
    add(w.yoy, prev);
    const keys = new Set([...son.keys(), ...prev.keys()]);
    return [...keys]
      .map((s) => ({ sehir: c.sehirLabel.get(s) ?? null, ciro: son.get(s) ?? 0, ciroPrev: prev.get(s) ?? 0 }))
      .sort((x, y) => y.ciro - x.ciro);
  }

  /** Müşteri-grup (TBLMUSTERIGRUP) bazlı toplama — kanal panelleri. */
  private byCustomerClass(
    lo: number,
    hi: number,
    cls: Int32Array,
    keyFn?: (i: number) => number,
  ): { totals: Map<number, number>; byKey: Map<string, number> } {
    const c = this.c;
    const totals = new Map<number, number>();
    const byKey = new Map<string, number>();
    const [a, b] = this.range(lo, hi);
    for (let i = a; i < b; i++) {
      if (!this.panelMask[i]) continue;
      const cu = c.invCust[i]!;
      if (cu < 0 || !c.custExists[cu] || !c.custActive[cu]) continue;
      const { v, hasRow } = this.invVal(i);
      if (!hasRow) continue;
      const k = cls[cu]!;
      totals.set(k, (totals.get(k) ?? 0) + v);
      if (keyFn) {
        const key = `${keyFn(i)}|${k}`;
        byKey.set(key, (byKey.get(key) ?? 0) + v);
      }
    }
    return { totals, byKey };
  }

  channels(): { rows: Row[]; total: number } {
    const c = this.c;
    const w = this.o.windows;
    const { totals } = this.byCustomerClass(this.at(w.son.lower), this.at(w.son.upper), c.custKanalCls);
    let total = 0;
    for (const v of totals.values()) total += v;
    const rows = [...totals.entries()]
      .sort((x, y) => y[1] - x[1])
      .slice(0, 5)
      .map(([k, v]) => ({ ad: c.kanalLabel.get(k) ?? null, ciro: v }));
    return { rows, total };
  }

  private monthlyByClass(cls: Int32Array, labels: ClassLabels, top: number): Row[] {
    const c = this.c;
    const lo = addMonthsNaive(this.now, -12);
    const { totals, byKey } = this.byCustomerClass(lo, Number.POSITIVE_INFINITY, cls, (i) => c.invYm[i]!);
    const topSet = new Set(
      [...totals.entries()]
        .sort((x, y) => y[1] - x[1])
        .slice(0, top)
        .map(([k]) => k),
    );
    const out = new Map<string, { yil: number; ay: number; kanal: string; ciro: number }>();
    for (const [key, v] of byKey) {
      const [ymS, kS] = key.split("|");
      const ym = Number(ymS);
      const k = Number(kS);
      const kanal = topSet.has(k) ? String(labels.get(k) ?? "") : "Diğer";
      const okey = `${ym}|${kanal}`;
      const cur = out.get(okey) ?? { yil: Math.floor(ym / 100), ay: ym % 100, kanal, ciro: 0 };
      cur.ciro += v;
      out.set(okey, cur);
    }
    return [...out.values()].sort((x, y) => x.yil - y.yil || x.ay - y.ay || x.kanal.localeCompare(y.kanal));
  }

  channelMonthly(): Row[] {
    return this.monthlyByClass(this.c.custKanalCls, this.c.kanalLabel, 5);
  }

  channelByType(): Row[] {
    return this.monthlyByClass(this.c.custTipCls, this.c.tipLabel, 7);
  }

  monthlyTrend(): Row[] {
    const c = this.c;
    const lo = addMonthsNaive(this.now, -24);
    const by = new Map<number, number>();
    const [a, b] = this.range(lo);
    for (let i = a; i < b; i++) {
      if (!this.panelMask[i]) continue;
      const { v, hasRow } = this.invVal(i);
      if (!hasRow) continue;
      by.set(c.invYm[i]!, (by.get(c.invYm[i]!) ?? 0) + v);
    }
    return [...by.entries()]
      .sort((x, y) => x[0] - y[0])
      .map(([ym, ciro]) => ({ yil: Math.floor(ym / 100), ay: ym % 100, ciro }));
  }

  matrix(): Row[] {
    const c = this.c;
    const w = this.o.windows;
    const wins: Array<[string, number, number]> = [
      ["bu_ay", this.at(w.son.lower), Number.POSITIVE_INFINITY],
      ["gecen_ay", this.at(w.onceki.lower), this.at(w.onceki.upper)],
      ["uc_ay_once", this.at(-120), this.at(-90)],
      ["gecen_yil", this.at(w.yoy.lower), this.at(w.yoy.upper)],
      ["iki_yil_once", this.at(-760), this.at(-730)],
    ];
    const nw = wins.length;
    const lo = wins.map((x) => x[1]);
    const hi = wins.map((x) => x[2]);
    const acc = new Map<number, Float64Array>();
    const [a, b] = this.range(this.at(-w.outerScanDays), this.at(1));
    const inW = new Uint8Array(nw);
    for (let i = a; i < b; i++) {
      if (!this.panelMask[i]) continue;
      const ts = c.invTs[i]!;
      let any = false;
      for (let j = 0; j < nw; j++) {
        inW[j] = ts >= lo[j]! && ts < hi[j]! ? 1 : 0;
        if (inW[j]) any = true;
      }
      for (let k = c.lineStart[i]!; k < c.lineStart[i + 1]!; k++) {
        const p = c.lineProd[k]!;
        if (p < 0) continue;
        const g = c.prodGrupCls[p]!;
        if (g < 0) continue;
        let row = acc.get(g);
        if (!row) {
          row = new Float64Array(nw);
          acc.set(g, row);
        }
        if (!any) continue;
        const v = this.lineVal(k);
        for (let j = 0; j < nw; j++) if (inW[j]) row[j]! += v;
      }
    }
    return [...acc.entries()].map(([g, row]) => {
      const out: Row = { grup: c.grupLabel.get(g) ?? null };
      wins.forEach(([name], j) => (out[name] = row[j]));
      return out;
    });
  }

  heatmap(): Row[] {
    const c = this.c;
    const w = this.o.windows;
    const [sa, sb] = this.range(this.at(w.son.lower), this.at(w.son.upper));
    // top_bolge
    const bolgeCiro = new Map<number, number>();
    const bolgeDists = new Map<number, Set<number>>();
    // top_grup
    const grupCiro = new Map<number, number>();
    for (let i = sa; i < sb; i++) {
      if (!this.panelMask[i]) continue;
      const d = c.invDist[i]!;
      const inDistGrup = d >= 0 && c.distActive[d] === 1 && c.distHasRegion[d] === 1;
      for (let k = c.lineStart[i]!; k < c.lineStart[i + 1]!; k++) {
        const p = c.lineProd[k]!;
        // TL top_bolge has no TBLURUN join; 9LE (and top_grup) require the product.
        if (inDistGrup && (!this.volume || p >= 0)) {
          const bc = c.distBolgeCls[d]!;
          bolgeCiro.set(bc, (bolgeCiro.get(bc) ?? 0) + (this.volume ? this.lineVol(k) : c.lineNet[k]!));
          let ds = bolgeDists.get(bc);
          if (!ds) {
            ds = new Set();
            bolgeDists.set(bc, ds);
          }
          ds.add(d);
        }
        if (p >= 0) {
          const g = c.prodGrupCls[p]!;
          if (g >= 0) grupCiro.set(g, (grupCiro.get(g) ?? 0) + this.lineVal(k));
        }
      }
    }
    const topBolge = [...bolgeCiro.entries()].sort((x, y) => y[1] - x[1]).slice(0, 8);
    const topGrup = [...grupCiro.entries()].sort((x, y) => y[1] - x[1]).slice(0, 8);
    const topGrupSet = new Set(topGrup.map(([g]) => g));
    const topKodCls = new Set(topBolge.map(([bc]) => c.bolgeInfo.get(bc)!.kodCls));
    // agg: (kod class, grup column) → son / onceki
    const OTHER = -2;
    // Numeric composite key (kod class, grup column) — avoids per-line strings.
    const keyOf = (kc: number, col: number) => kc * 1_000_003 + (col + 2);
    const agg = new Map<number, { son: number; onceki: number }>();
    const addWin = (win: { lower: number; upper: number }, field: "son" | "onceki") => {
      const [a, b] = this.range(this.at(win.lower), this.at(win.upper));
      for (let i = a; i < b; i++) {
        if (!this.panelMask[i]) continue;
        const d = c.invDist[i]!;
        if (!(d >= 0 && c.distActive[d] === 1 && c.distHasRegion[d] === 1)) continue;
        const kc = c.distKodCls[d]!;
        if (!topKodCls.has(kc)) continue;
        for (let k = c.lineStart[i]!; k < c.lineStart[i + 1]!; k++) {
          const p = c.lineProd[k]!;
          if (p < 0) continue;
          const g = c.prodGrupCls[p]!;
          const col = g >= 0 && topGrupSet.has(g) ? g : OTHER;
          const key = keyOf(kc, col);
          let cur = agg.get(key);
          if (!cur) {
            cur = { son: 0, onceki: 0 };
            agg.set(key, cur);
          }
          cur[field] += this.lineVal(k);
        }
      }
    };
    // The SQL agg CTE scans the union of both windows once; windows don't overlap.
    addWin(w.son, "son");
    addWin(w.yoy, "onceki");
    const cols: Array<[number, string]> = [...topGrup.map(([g]) => [g, c.grupLabel.get(g) ?? ""] as [number, string]), [OTHER, "Diğer"]];
    const rows: Row[] = [];
    for (const [bc] of topBolge) {
      const info = c.bolgeInfo.get(bc)!;
      for (const [g, label] of cols) {
        const a = agg.get(keyOf(info.kodCls, g));
        rows.push({
          bolge: info.bolge,
          distSayisi: bolgeDists.get(bc)?.size ?? 0,
          grup: label,
          son: a?.son ?? 0,
          onceki: a?.onceki ?? 0,
        });
      }
    }
    return rows;
  }

  private topBy(
    keyOf: (i: number) => number,
    label: (k: number) => Row,
  ): Row[] {
    const c = this.c;
    const w = this.o.windows;
    const by = new Map<number, { ciro: number; fatura: number }>();
    const [a, b] = this.range(this.at(w.son.lower), this.at(w.son.upper));
    for (let i = a; i < b; i++) {
      if (!this.panelMask[i]) continue;
      const key = keyOf(i);
      if (key < 0) continue;
      const { v, hasRow } = this.invVal(i);
      if (!hasRow) continue;
      const cur = by.get(key) ?? { ciro: 0, fatura: 0 };
      cur.ciro += v;
      cur.fatura += 1;
      by.set(key, cur);
    }
    return [...by.entries()]
      .sort((x, y) => y[1].ciro - x[1].ciro)
      .slice(0, 8)
      .map(([k, v]) => ({ ...label(k), ciro: v.ciro, fatura: v.fatura }));
  }

  reps(): Row[] {
    const c = this.c;
    return this.topBy(
      (i) => {
        const r = c.invRep[i]!;
        return r < 0 ? -1 : c.repPairCls[r]!;
      },
      (k) => {
        const p = c.repPair.get(k)!;
        return { ad: p.ad, distributor: p.distributor };
      },
    );
  }

  topDists(): Row[] {
    const c = this.c;
    return this.topBy(
      (i) => {
        const d = c.invDist[i]!;
        return d < 0 || !c.distActive[d] ? -1 : c.distPairCls[d]!;
      },
      (k) => {
        const p = c.distPair.get(k)!;
        return { ad: p.ad, bolge: p.grup };
      },
    );
  }

  portfolio(): Row[] {
    const c = this.c;
    const w = this.o.windows;
    const sonLo = this.at(w.son.lower);
    const sonHi = this.at(w.son.upper);
    const by = new Map<number, Row>();
    const [a, b] = this.range(this.at(-w.outerScanDays), this.at(1));
    for (let i = a; i < b; i++) {
      if (!this.panelMask[i]) continue;
      const ts = c.invTs[i]!;
      const inSon = ts >= sonLo && ts < sonHi;
      const inBu = ts >= sonLo;
      const inYoy = this.inWin(ts, w.yoy);
      const inTwo = this.inWin(ts, w.twoYr);
      for (let k = c.lineStart[i]!; k < c.lineStart[i + 1]!; k++) {
        const p = c.lineProd[k]!;
        if (p < 0) continue;
        const g = c.prodGrupCls[p]!;
        if (g < 0) continue;
        let row = by.get(g);
        if (!row) {
          row = { grup: c.grupLabel.get(g) ?? null, son_n: 0, sort_ciro: 0, bu: 0, one_y: 0, two_y: 0 };
          by.set(g, row);
        }
        const v = this.lineVal(k);
        if (inSon) {
          (row.son_n as number) += c.lineN[k]!;
          (row.sort_ciro as number) += v;
        }
        if (inBu) (row.bu as number) += v;
        if (inYoy) (row.one_y as number) += v;
        if (inTwo) (row.two_y as number) += v;
      }
    }
    return [...by.values()];
  }

  customerTypeBrand(): Row[] {
    const c = this.c;
    const w = this.o.windows;
    const by = new Map<string, Row>();
    const [a, b] = this.range(this.at(w.son.lower), this.at(w.son.upper));
    for (let i = a; i < b; i++) {
      if (!this.panelMask[i]) continue;
      const cu = c.invCust[i]!;
      if (cu < 0 || !c.custExists[cu] || !c.custActive[cu]) continue;
      const tip = c.custTipCls[cu]!;
      for (let k = c.lineStart[i]!; k < c.lineStart[i + 1]!; k++) {
        const p = c.lineProd[k]!;
        if (p < 0) continue;
        const mk = c.prodBrandCls[p]!;
        if (mk < 0) continue;
        const key = `${tip}|${mk}`;
        let row = by.get(key);
        if (!row) {
          row = { tip: c.tipLabel.get(tip) ?? null, marka: c.markaLabel.get(mk) ?? null, ciro: 0, miktar: 0, hacim: 0 };
          by.set(key, row);
        }
        (row.ciro as number) += c.lineNet[k]!;
        (row.miktar as number) += c.lineMiktar[k]!;
        (row.hacim as number) += this.lineVol(k);
      }
    }
    return [...by.values()].sort((x, y) => (y.ciro as number) - (x.ciro as number));
  }
}

/** `CAST('YYYY-MM-DD 23:59:59' AS DATETIME)` → naive saniye. */
function nowFromExpr(expr: string): number {
  const m = /CAST\('(\d{4}-\d{2}-\d{2}) (\d{2}):(\d{2}):(\d{2})' AS DATETIME\)/.exec(expr);
  if (!m) return Date.now() / 1000;
  return Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}Z`) / 1000;
}

/** Testler için: önbellekteki küpü düşür. */
export function resetCubeCacheForTests(): void {
  loaded = null;
  loadedDbFile = null;
}
