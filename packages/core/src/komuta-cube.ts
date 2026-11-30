/**
 * Cockpit (Komuta) fact küpü — MSSQL'deki fatura/detay verisinin Cockpit
 * panellerinin GERÇEKTEN ihtiyaç duyduğu grain'de önceden toplanmış yerel
 * SQLite kopyası + bellek içi sütun motoru. Periyot / bölge / grup kırılımı /
 * ürün grubu / birim / reel değişimlerinde MSSQL'e gitmeden, SQL fetcher'larının
 * döndürdüğü ham satırların aynısını üretir (post-processing komuta.ts'te).
 *
 * Grain (format 3 — Pernod ölçeği: 2.6 M fatura / 14.8 M satır):
 *   Müşteri kimliği yalnız distinct müşteri sayımında gerekir; diğer her yerde
 *   müşteri yerine iki profil kullanılır:
 *     prof  = (var mı, BYTDURUM, şehir, TBLMUSTERIGRUP kanalı, kırılım, fprof)
 *     fprof = (bölge filtre anahtarı, kanal filtre anahtarı)
 *   Tablolar (gün × dist + ...; saklama = en geniş penceresi + tampon):
 *     R  fatura × (temsilci, fprof)        cnt, cntL, net, det, vol     1141 g  KPI ciro/fatura, scales, trend, reps, topDists
 *     P  fatura × prof                     net, vol, cntL               735 g   regions, channels, channelMonthly/ByType
 *     L  satır  × (fprof, grup, ürün kodu)  net, vol, n                  1141 g  KPI hacim/top grup, matrix, portfolio, heatmap
 *     B  satır  × (fprof, kırılım, marka)   net, miktar, vol             370 g   customerTypeBrand (aktif müşteri + markalı ürün)
 *     C  (gün, dist, müşteri) varlığı                                    735 g   KPI distinct müşteri
 *   Ürün grubu filtresi fatura-kapsamlıdır ("G'den ürün içeren faturaların
 *   TÜM satırları"), bu yüzden G-anahtarlı kopyalar (GR, GP, GL, GB, GC) gerekir;
 *   bunlar ham veri boyutundadır → yalnız tenant izin verirse / fatura sayısı
 *   eşiğin altındaysa kurulur, aksi halde ürün grubu filtreli istek MSSQL'e düşer.
 *
 *   Etiket eşitliği SQL'den: `DENSE_RANK() OVER (ORDER BY <etiket>)` sınıfları
 *   (SQL Server collation'ının GROUP BY eşitliği). Bölge/kanal/ürün filtre
 *   kümeleri canlı fetcher'ın AYNI SQL predikatıyla hesaplanır.
 *
 * Tarih: TRHISLEMTARIHI DATE olmalı (sync doğrular); pencereler `sqlNow()` ile
 * aynı "naive" saniye ekseninde hesaplanıp gün indeksine çevrilir.
 *
 * Güvenlik: MSSQL'e yalnız SELECT (runReadOnly). Yazma yalnız yerel SQLite.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runReadOnly } from "./db.js";
import { getLocalDb } from "./local-db.js";
import { sqlNow } from "./now.js";
import { factYearClause } from "./fact-year.js";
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
export const CUBE_FORMAT = 3;
const DAY = 86_400;
/** Uint16 "yok" işareti (temsilci / ürün kodu / sınıf). */
const NONE = 0xffff;
/** Grup anahtarı: ürün TBLURUN'da yok (INNER JOIN dışarıda bırakır). */
const G_MISSING = 0xfffe;
/** Grup anahtarı: COALESCE(g.TXTAD, u.TXTAD) NULL. */
const G_NULL = 0xfffd;

// Retention (days back from build "now") — widest window each table serves,
// plus slack for "now" moving forward while the cube ages (≤ max age).
const KEEP = { R: 1141, L: 1141, P: 735, C: 735, B: 370 } as const;

// ---------------------------------------------------------------------------
// Feature flags
// ---------------------------------------------------------------------------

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

function envFlag(name: string): boolean | null {
  const v = process.env[name]?.trim();
  if (v === "0") return false;
  if (v === "1") return true;
  return null;
}

/** Tenant config `cockpitCube.enabled` (vars. açık), env `KOMUTA_CUBE` ezer. Demo tenant'ta daima kapalı. */
export function cubeEnabled(): boolean {
  const t = getTenantConfig();
  if (t.demoData) return false;
  return envFlag("KOMUTA_CUBE") ?? t.cockpitCube?.enabled ?? true;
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

/** Ürün grubu filtre tabloları: env > tenant > fatura eşiği (vars. 1 M). */
function productFilterWanted(invoiceCount: number): boolean {
  const env = envFlag("KOMUTA_CUBE_PRODUCT_FILTER");
  if (env != null) return env;
  const t = getTenantConfig().cockpitCube?.productFilter;
  if (t != null) return t;
  const max = Number.parseInt(process.env.KOMUTA_CUBE_PRODUCT_FILTER_MAX_INVOICES ?? "1000000", 10);
  return invoiceCount <= (Number.isFinite(max) ? max : 1_000_000);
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
  /** Kaynak fatura sayısı (pencere içinde). */
  invoices: number;
  /** Küp tablolarının satır sayıları. */
  rows: Record<string, number>;
  productFilter: boolean;
  products: number;
  customers: number;
  profiles: number;
  fileBytes: number | null;
};

/** komuta.ts'teki `escSql` ile aynı kaçışlama (filtre değerleri). */
const escSql = (v: string) => v.slice(0, 80).replace(/'/g, "''");
const vd = () => String(getTenantConfig().volume.divisor ?? 9);
const asNum = (v: unknown): number => (v == null ? 0 : Number(v));
const naiveSec = (v: unknown): number => (v instanceof Date ? v.getTime() / 1000 : Date.parse(String(v)) / 1000);

type TableName = "R" | "P" | "L" | "B" | "C" | "GR" | "GP" | "GL" | "GB" | "GC";

/** SQLite column layout per table (all INTEGER except measures). */
const SCHEMA: Record<TableName, { keys: string[]; measures: string[] }> = {
  R: { keys: ["day", "dist", "rep", "fprof"], measures: ["cnt", "cntl", "net", "det", "vol"] },
  P: { keys: ["day", "dist", "prof"], measures: ["net", "vol", "cntl"] },
  L: { keys: ["day", "dist", "fprof", "grup", "code"], measures: ["net", "vol", "nrow"] },
  B: { keys: ["day", "dist", "fprof", "tip", "brand"], measures: ["net", "miktar", "vol"] },
  C: { keys: ["day", "dist", "cust"], measures: [] },
  GR: { keys: ["g", "day", "dist", "rep", "fprof"], measures: ["cnt", "cntl", "net", "det", "vol"] },
  GP: { keys: ["g", "day", "dist", "prof"], measures: ["net", "vol", "cntl"] },
  GL: { keys: ["g", "day", "dist", "fprof", "grup"], measures: ["net", "vol", "nrow"] },
  GB: { keys: ["g", "day", "dist", "fprof", "tip", "brand"], measures: ["net", "miktar", "vol"] },
  GC: { keys: ["g", "day", "dist", "cust"], measures: [] },
};
const TABLES = Object.keys(SCHEMA) as TableName[];
const tbl = (t: TableName) => `cube3_${t}`;

/** Per-chunk aggregator: composite string key → [keys..., measures...]. */
class Agg {
  readonly m = new Map<string, number[]>();
  constructor(private readonly nk: number, private readonly nm: number) {}
  add(keys: number[], measures: number[]): void {
    const k = keys.join(",");
    let row = this.m.get(k);
    if (!row) {
      row = [...keys, ...new Array<number>(this.nm).fill(0)];
      this.m.set(k, row);
    }
    for (let j = 0; j < this.nm; j++) row[this.nk + j]! += measures[j]!;
  }
}

/**
 * Küpü baştan kurar (full rebuild). Fatura/detay parçalar halinde çekilir,
 * parça içinde JS'te agregatlanır ve doğrudan `cube3_*_new` staging
 * tablolarına yazılır; sonunda atomik rename. Süreç hiçbir zaman tüm fact
 * kümesini bellekte tutmaz.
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
  const chunkDays = opts.chunkDays ?? 14;
  const lookback = Math.max(opts.lookbackDays, KEEP.R);

  // Day grain is exact only for DATE (or midnight-only) invoice dates.
  const typeRow = await runReadOnly(
    `SELECT DATA_TYPE t FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_NAME = 'TBLMSDFATURA' AND COLUMN_NAME = 'TRHISLEMTARIHI'`,
    { limit: 1 },
  );
  if (String(typeRow.rows[0]?.t ?? "").toLowerCase() !== "date") {
    const t = await runReadOnly(
      `SELECT COUNT_BIG(*) n FROM dbo.TBLMSDFATURA f WHERE f.TRHISLEMTARIHI >= DATEADD(day, -${lookback}, ${nowExpr})
         AND CAST(f.TRHISLEMTARIHI AS datetime) <> CAST(CAST(f.TRHISLEMTARIHI AS date) AS datetime)`,
      { limit: 1, timeoutMs: 120_000 },
    );
    if (Number(t.rows[0]?.n ?? 0) > 0) throw new Error("[komuta-cube] fatura tarihlerinde saat var — gün grain'i kesin değil, küp kurulmadı");
  }

  const clock = await runReadOnly(`SELECT ${nowExpr} AS now_db, GETDATE() AS getdate_db`, { limit: 1 });
  const nowDbSec = naiveSec(clock.rows[0]?.now_db);
  const getdateOffsetSec = naiveSec(clock.rows[0]?.getdate_db) - Date.now() / 1000;
  const baseSec = Math.floor((nowDbSec - lookback * DAY) / DAY) * DAY;
  const dayOf = (sec: number) => Math.round((sec - baseSec) / DAY);
  const todayIdx = dayOf(Math.floor(nowDbSec / DAY) * DAY);
  const keepFrom = (t: keyof typeof KEEP) => todayIdx - KEEP[t] - 1;

  const factor = `COALESCE(TRY_CONVERT(decimal(18,8), ue.TXTEKSAHAACIKLAMA), ISNULL(u.DBLLITRE, 0) / ${vd()})`;
  const grupExpr = "COALESCE(g.TXTAD, u.TXTAD)";
  const codeExpr = `LTRIM(RTRIM(u.${productMeta.joinColumn}))`;

  // --- Dimensions ------------------------------------------------------------
  const products = await runReadOnly(
    `SELECT u.LNGKOD id, ${grupExpr} grup, DENSE_RANK() OVER (ORDER BY ${grupExpr}) grup_cls,
            ${codeExpr} code,
            CASE WHEN b.TXTKOD IS NULL THEN 0 ELSE 1 END has_brand,
            b.TXTAD marka, DENSE_RANK() OVER (ORDER BY b.TXTAD) marka_cls
       FROM dbo.TBLURUN u
       LEFT JOIN dbo.TBLURUNGRUP g ON g.TXTKOD = u.TXTURUNGRUPKOD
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

  // Join multiplicity guard (the cube assumes 1:1 lookups).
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

  // --- Filter memberships (same SQL predicates as the live fetchers) ---------
  const bolgeKeys = [...filters.regionCityMap.keys()];
  const custBolge = new Map<number, number>();
  const custKanal = new Map<number, number>();
  const setOnce = (m: Map<number, number>, id: number, v: number, what: string) => {
    const prev = m.get(id);
    if (prev != null && prev !== v) throw new Error(`[komuta-cube] ${id} birden çok ${what} kümesinde — küp kurulmadı`);
    m.set(id, v);
  };
  for (const [bi, bolge] of bolgeKeys.entries()) {
    const cities = filters.regionCityMap.get(bolge) ?? [];
    if (cities.length === 0) continue; // live clause: " AND 1=0"
    const r = await runReadOnly(
      `SELECT LNGKOD id FROM dbo.TBLMUSTERI WHERE BYTDURUM = 0 AND LTRIM(RTRIM(TXTSEHIR)) IN (${cities.map((c) => `N'${escSql(c)}'`).join(",")})`,
      { limit: 50_000_000, timeoutMs: 60_000 },
    );
    for (const row of r.rows) setOnce(custBolge, Number(row.id), bi, "bölge");
  }
  for (const [ki, kod] of filters.kanalCodes.entries()) {
    const clause = customerBreakdownFilterClause(kirilimMeta, escSql(kod)).replace("f.LNGMUSTERIKOD", "x.LNGKOD");
    const r = await runReadOnly(`SELECT x.LNGKOD id FROM dbo.TBLMUSTERI x WHERE 1 = 1${clause}`, { limit: 50_000_000, timeoutMs: 60_000 });
    for (const row of r.rows) setOnce(custKanal, Number(row.id), ki, "kanal");
  }
  const prodCode = new Map<number, number>();
  for (const [ui, kod] of filters.urunGrupCodes.entries()) {
    const r = await runReadOnly(`SELECT u.LNGKOD id FROM dbo.TBLURUN u WHERE ${codeExpr} = N'${escSql(kod)}'`, {
      limit: 10_000_000,
      timeoutMs: 60_000,
    });
    for (const row of r.rows) setOnce(prodCode, Number(row.id), ui, "ürün grubu");
  }

  // --- Dimension indexes (dense) ---------------------------------------------
  // SQL GROUP BY returns one representative string per collation class; every
  // product label maps to its class, so any representative resolves correctly.
  const grupClsByLabel = new Map<string, number>();
  const brandClsByLabel = new Map<string | null, number>();
  const codeIdxByRaw = new Map<string, number>();
  for (const r of products.rows) {
    if (r.grup != null) grupClsByLabel.set(String(r.grup), Number(r.grup_cls));
    if (Number(r.has_brand)) brandClsByLabel.set((r.marka as string | null) ?? null, Number(r.marka_cls));
    const ci = prodCode.get(Number(r.id));
    if (ci != null && r.code != null) codeIdxByRaw.set(String(r.code), ci);
  }

  const fprofIdx = new Map<string, number>();
  const fprofs: Array<[number, number]> = [];
  const profIdx = new Map<string, number>();
  const profs: Array<{ exists: number; durum: number; sehir: number; kanal: number; tip: number; fprof: number }> = [];
  const fprofOf = (b: number, k: number): number => {
    const key = `${b},${k}`;
    let i = fprofIdx.get(key);
    if (i == null) {
      i = fprofs.length;
      fprofs.push([b, k]);
      fprofIdx.set(key, i);
    }
    return i;
  };
  const profOf = (p: (typeof profs)[number]): number => {
    const key = `${p.exists},${p.durum},${p.sehir},${p.kanal},${p.tip},${p.fprof}`;
    let i = profIdx.get(key);
    if (i == null) {
      i = profs.length;
      profs.push(p);
      profIdx.set(key, i);
    }
    return i;
  };
  type CustInfo = { idx: number; fprof: number; prof: number; ok: boolean; tip: number };
  const custInfo = new Map<number, CustInfo>();
  const missingFprof = fprofOf(NONE, NONE);
  const missingProf = profOf({ exists: 0, durum: NONE, sehir: NONE, kanal: NONE, tip: NONE, fprof: missingFprof });
  for (const r of customers.rows) {
    const id = Number(r.id);
    const fp = fprofOf(custBolge.get(id) ?? NONE, custKanal.get(id) ?? NONE);
    const durum = Number(r.durum ?? NONE);
    const prof = profOf({
      exists: 1,
      durum,
      sehir: r.sehir == null ? NONE : Number(r.sehir_cls),
      kanal: Number(r.kanal_cls),
      tip: Number(r.tip_cls),
      fprof: fp,
    });
    custInfo.set(id, { idx: custInfo.size, fprof: fp, prof, ok: durum === 0, tip: Number(r.tip_cls) });
  }
  const custLookup = (raw: unknown): CustInfo | null => {
    if (raw == null) return null;
    const id = Number(raw);
    const hit = custInfo.get(id);
    if (hit) return hit;
    // Invoice customer missing from TBLMUSTERI: still a distinct customer.
    const info = { idx: custInfo.size, fprof: missingFprof, prof: missingProf, ok: false, tip: NONE };
    custInfo.set(id, info);
    return info;
  };
  const distIdx = new Map<number, number>();
  for (const r of dists.rows) distIdx.set(Number(r.id), distIdx.size);
  const repIdx = new Map<number, number>();
  for (const r of reps.rows) repIdx.set(Number(r.id), repIdx.size);
  const clsMax = (rows: Record<string, unknown>[], col: string) => rows.reduce((m, r) => Math.max(m, Number(r[col] ?? 0)), 0);
  if (
    distIdx.size >= NONE || repIdx.size >= NONE || filters.urunGrupCodes.length >= NONE ||
    clsMax(products.rows, "grup_cls") >= G_NULL || clsMax(products.rows, "marka_cls") >= NONE ||
    clsMax(customers.rows, "tip_cls") >= NONE
  ) {
    throw new Error("[komuta-cube] boyut kardinalitesi 16 bit sınırını aşıyor — küp kurulmadı");
  }
  const dIdx = (raw: unknown) => distIdx.get(Number(raw)) ?? NONE;
  const rIdx = (raw: unknown) => (raw == null ? NONE : (repIdx.get(Number(raw)) ?? NONE));
  const grupKey = (pmiss: number, label: unknown) =>
    pmiss ? G_MISSING : label == null ? G_NULL : (grupClsByLabel.get(String(label)) ?? G_NULL);
  const codeKey = (pmiss: number, raw: unknown) => (pmiss || raw == null ? NONE : (codeIdxByRaw.get(String(raw)) ?? NONE));
  const brandKey = (has: unknown, label: unknown) =>
    Number(has) ? (brandClsByLabel.get((label as string | null) ?? null) ?? NONE) : NONE;

  const iso = (sec: number) => new Date(sec * 1000).toISOString().slice(0, 10);
  const base = "f.BYTTUR = 0 AND f.BYTDURUM = 0";
  const invTotal = Number(
    (
      await runReadOnly(`SELECT COUNT_BIG(*) n FROM dbo.TBLMSDFATURA f WHERE ${base} AND f.TRHISLEMTARIHI >= CAST('${iso(baseSec)}' AS DATE)${factYearClause("f", `CAST('${iso(baseSec)}' AS DATE)`)}`, {
        limit: 1,
        timeoutMs: 120_000,
      })
    ).rows[0]?.n ?? 0,
  );
  const withG = filters.urunGrupCodes.length > 0 && productFilterWanted(invTotal);

  // --- Staging tables ----------------------------------------------------------
  const db = getLocalDb(REPO_ROOT);
  const live = withG ? TABLES : TABLES.filter((t) => !t.startsWith("G"));
  for (const t of TABLES) db.exec(`DROP TABLE IF EXISTS ${tbl(t)}_new`);
  const inserts = new Map<TableName, { run: (...params: number[]) => unknown }>();
  for (const t of live) {
    const { keys, measures } = SCHEMA[t];
    db.exec(`CREATE TABLE ${tbl(t)}_new (${[...keys.map((k) => `${k} INTEGER`), ...measures.map((m) => `${m} REAL`)].join(", ")})`);
    inserts.set(t, db.prepare(`INSERT INTO ${tbl(t)}_new VALUES (${[...keys, ...measures].map(() => "?").join(",")})`));
  }
  const rowCounts: Record<string, number> = Object.fromEntries(live.map((t) => [t, 0]));
  const flush = (t: TableName, agg: Agg) => {
    const ins = inserts.get(t)!;
    // Day-ordered within the chunk (chunks are ascending) → load needs no sort.
    const dayPos = SCHEMA[t].keys.indexOf("day");
    const rows = [...agg.m.values()].sort((a, b) => a[dayPos]! - b[dayPos]!);
    for (const r of rows) ins.run(...r);
    rowCounts[t]! += rows.length;
  };

  const fi = (range: string) =>
    `fi AS (SELECT f.LNGYIL, f.LNGBELGEKOD, f.LNGDISTKOD, f.LNGMUSTERIKOD, f.LNGSTKOD, f.TRHISLEMTARIHI, f.DBLNETTUTAR
              FROM dbo.TBLMSDFATURA f WHERE ${base} AND ${range})`;
  const li = `li AS (SELECT fi.LNGYIL, fi.LNGBELGEKOD, fi.LNGDISTKOD, COUNT(u.LNGKOD) np, SUM(d.DBLNETFIYAT) det,
              SUM(CASE WHEN u.LNGKOD IS NULL THEN 0 ELSE d.DBLMIKTAR * ${factor} END) vol
              FROM fi
              INNER JOIN dbo.TBLMSDBELGEDETAY d ON d.LNGYIL = fi.LNGYIL AND d.LNGFATURAKOD = fi.LNGBELGEKOD AND d.LNGDISTKOD = fi.LNGDISTKOD
              LEFT JOIN dbo.TBLURUN u ON u.LNGKOD = d.LNGURUNKOD
              LEFT JOIN dbo.TBLURUNEKSAHA ue ON ue.LNGURUNREF = u.LNGKOD AND ue.LNGEKSAHAKODU = 26
              GROUP BY fi.LNGYIL, fi.LNGBELGEKOD, fi.LNGDISTKOD)`;
  const liJoin = "LEFT JOIN li ON li.LNGYIL = fi.LNGYIL AND li.LNGBELGEKOD = fi.LNGBELGEKOD AND li.LNGDISTKOD = fi.LNGDISTKOD";
  const invCols = `fi.TRHISLEMTARIHI ts, fi.LNGDISTKOD dist, fi.LNGSTKOD rep, fi.LNGMUSTERIKOD cust,
              COUNT(*) cnt, SUM(fi.DBLNETTUTAR) net, SUM(CASE WHEN li.np > 0 THEN 1 ELSE 0 END) cntl,
              SUM(li.det) det, SUM(li.vol) vol`;
  const invGroup = "fi.TRHISLEMTARIHI, fi.LNGDISTKOD, fi.LNGSTKOD, fi.LNGMUSTERIKOD";
  const lineFrom = `INNER JOIN dbo.TBLMSDBELGEDETAY d ON d.LNGYIL = fi.LNGYIL AND d.LNGFATURAKOD = fi.LNGBELGEKOD AND d.LNGDISTKOD = fi.LNGDISTKOD
              LEFT JOIN dbo.TBLURUN u ON u.LNGKOD = d.LNGURUNKOD
              LEFT JOIN dbo.TBLURUNGRUP g ON g.TXTKOD = u.TXTURUNGRUPKOD
              LEFT JOIN dbo.TBLURUNEKSAHA ue ON ue.LNGURUNREF = u.LNGKOD AND ue.LNGEKSAHAKODU = 26
              ${productBreakdownJoin(productMeta, { joinType: "LEFT" })}`;
  const lineCols = `fi.TRHISLEMTARIHI ts, fi.LNGDISTKOD dist, fi.LNGMUSTERIKOD cust,
              CASE WHEN u.LNGKOD IS NULL THEN 1 ELSE 0 END pmiss, ${grupExpr} grup, ${codeExpr} code,
              CASE WHEN b.TXTKOD IS NULL THEN 0 ELSE 1 END has_brand, b.TXTAD marka,
              SUM(d.DBLNETFIYAT) net, SUM(d.DBLMIKTAR) miktar, SUM(d.DBLMIKTAR * ${factor}) vol, COUNT(*) n`;
  const lineGroup = `fi.TRHISLEMTARIHI, fi.LNGDISTKOD, fi.LNGMUSTERIKOD,
              CASE WHEN u.LNGKOD IS NULL THEN 1 ELSE 0 END, ${grupExpr}, ${codeExpr}, CASE WHEN b.TXTKOD IS NULL THEN 0 ELSE 1 END, b.TXTAD`;
  const igCodes = filters.urunGrupCodes.map((c) => `N'${escSql(c)}'`).join(",");
  const ig = `ig AS (SELECT DISTINCT fi.LNGYIL, fi.LNGBELGEKOD, fi.LNGDISTKOD, ${codeExpr} G
              FROM fi
              INNER JOIN dbo.TBLMSDBELGEDETAY d ON d.LNGYIL = fi.LNGYIL AND d.LNGFATURAKOD = fi.LNGBELGEKOD AND d.LNGDISTKOD = fi.LNGDISTKOD
              INNER JOIN dbo.TBLURUN u ON u.LNGKOD = d.LNGURUNKOD
              WHERE ${codeExpr} IN (${igCodes || "NULL"}))`;
  const igJoin = "INNER JOIN fi ON fi.LNGYIL = ig.LNGYIL AND fi.LNGBELGEKOD = ig.LNGBELGEKOD AND fi.LNGDISTKOD = ig.LNGDISTKOD";

  type Sinks = { R: Agg; P: Agg; L: Agg; B: Agg; C: Agg };
  const sinkInv = (s: Sinks, r: Record<string, unknown>, g: number[]) => {
    const day = dayOf(naiveSec(r.ts));
    const dist = dIdx(r.dist);
    const c = custLookup(r.cust);
    const fp = c ? c.fprof : missingFprof;
    const pr = c ? c.prof : missingProf;
    if (day >= keepFrom("R")) s.R.add([...g, day, dist, rIdx(r.rep), fp], [Number(r.cnt), asNum(r.cntl), asNum(r.net), asNum(r.det), asNum(r.vol)]);
    if (day >= keepFrom("P")) s.P.add([...g, day, dist, pr], [asNum(r.net), asNum(r.vol), asNum(r.cntl)]);
    if (c && day >= keepFrom("C")) s.C.add([...g, day, dist, c.idx], []);
  };
  const sinkLine = (s: Sinks, r: Record<string, unknown>, g: number[]) => {
    const day = dayOf(naiveSec(r.ts));
    const dist = dIdx(r.dist);
    const c = custLookup(r.cust);
    const fp = c ? c.fprof : missingFprof;
    const pmiss = Number(r.pmiss);
    if (day >= keepFrom("L")) {
      const keys = g.length ? [...g, day, dist, fp, grupKey(pmiss, r.grup)] : [day, dist, fp, grupKey(pmiss, r.grup), codeKey(pmiss, r.code)];
      s.L.add(keys, [asNum(r.net), asNum(r.vol), Number(r.n)]);
    }
    const brand = brandKey(r.has_brand, r.marka);
    if (!pmiss && brand !== NONE && c?.ok && day >= keepFrom("B")) {
      s.B.add([...g, day, dist, fp, c.tip, brand], [asNum(r.net), asNum(r.miktar), asNum(r.vol)]);
    }
  };

  let invoiceCount = 0;
  for (let s = baseSec; s <= nowDbSec; s += chunkDays * DAY) {
    const e = s + chunkDays * DAY;
    const lowerExpr = `CAST('${iso(s)}' AS DATE)`;
    const upperExpr = e > nowDbSec ? undefined : `CAST('${iso(e)}' AS DATE)`;
    const range =
      `f.TRHISLEMTARIHI >= ${lowerExpr}` +
      (upperExpr ? ` AND f.TRHISLEMTARIHI < ${upperExpr}` : "") +
      factYearClause("f", lowerExpr, upperExpr);
    const A: Sinks = { R: new Agg(4, 5), P: new Agg(3, 3), L: new Agg(5, 3), B: new Agg(5, 3), C: new Agg(3, 0) };
    const inv = await runReadOnly(`WITH ${fi(range)}, ${li} SELECT ${invCols} FROM fi ${liJoin} GROUP BY ${invGroup}`, {
      limit: 50_000_000,
      timeoutMs: 300_000,
    });
    for (const r of inv.rows) {
      invoiceCount += Number(r.cnt);
      sinkInv(A, r, []);
    }
    const lines = await runReadOnly(`WITH ${fi(range)} SELECT ${lineCols} FROM fi ${lineFrom} GROUP BY ${lineGroup}`, {
      limit: 50_000_000,
      timeoutMs: 300_000,
    });
    for (const r of lines.rows) sinkLine(A, r, []);

    let G: Sinks | null = null;
    if (withG) {
      G = { R: new Agg(5, 5), P: new Agg(4, 3), L: new Agg(5, 3), B: new Agg(6, 3), C: new Agg(4, 0) };
      const ginv = await runReadOnly(
        `WITH ${fi(range)}, ${li}, ${ig} SELECT ig.G g, ${invCols} FROM ig ${igJoin} ${liJoin} GROUP BY ig.G, ${invGroup}`,
        { limit: 50_000_000, timeoutMs: 300_000 },
      );
      for (const r of ginv.rows) {
        const gi = codeIdxByRaw.get(String(r.g));
        if (gi != null) sinkInv(G, r, [gi]);
      }
      const glines = await runReadOnly(
        `WITH ${fi(range)}, ${ig} SELECT ig.G g, ${lineCols} FROM ig ${igJoin} ${lineFrom} GROUP BY ig.G, ${lineGroup}`,
        { limit: 50_000_000, timeoutMs: 300_000 },
      );
      for (const r of glines.rows) {
        const gi = codeIdxByRaw.get(String(r.g));
        if (gi != null) sinkLine(G, r, [gi]);
      }
    }
    db.transaction(() => {
      flush("R", A.R);
      flush("P", A.P);
      flush("L", A.L);
      flush("B", A.B);
      flush("C", A.C);
      if (G) {
        flush("GR", G.R);
        flush("GP", G.P);
        flush("GL", G.L);
        flush("GB", G.B);
        flush("GC", G.C);
      }
    })();
  }

  // --- Dimension tables + meta, atomic swap -----------------------------------
  const buildId = Date.now().toString(36);
  db.transaction(() => {
    for (const t of TABLES) db.exec(`DROP TABLE IF EXISTS ${tbl(t)}`);
    for (const t of live) db.exec(`ALTER TABLE ${tbl(t)}_new RENAME TO ${tbl(t)}`);
    db.exec(`
      DROP TABLE IF EXISTS cube3_label; DROP TABLE IF EXISTS cube3_cust; DROP TABLE IF EXISTS cube3_profile;
      DROP TABLE IF EXISTS cube3_fprof; DROP TABLE IF EXISTS cube3_dist; DROP TABLE IF EXISTS cube3_rep;
      CREATE TABLE cube3_label (kind TEXT, cls INTEGER, label TEXT);
      CREATE TABLE cube3_cust (idx INTEGER PRIMARY KEY, fprof INTEGER);
      CREATE TABLE cube3_profile (idx INTEGER PRIMARY KEY, exists_ INTEGER, durum INTEGER, sehir INTEGER, kanal INTEGER, tip INTEGER, fprof INTEGER);
      CREATE TABLE cube3_fprof (idx INTEGER PRIMARY KEY, bolge INTEGER, kanal INTEGER);
      CREATE TABLE cube3_dist (idx INTEGER PRIMARY KEY, id INTEGER, durum INTEGER, ad TEXT, grup TEXT, pair_cls INTEGER, has_region INTEGER, bolge_kod TEXT, bolge TEXT, kod_cls INTEGER, bolge_cls INTEGER);
      CREATE TABLE cube3_rep (idx INTEGER PRIMARY KEY, ad TEXT, dist_ad TEXT, pair_cls INTEGER);
      CREATE TABLE IF NOT EXISTS cube_meta (k TEXT PRIMARY KEY, v TEXT);
    `);
    const insLabel = db.prepare(`INSERT INTO cube3_label VALUES (?, ?, ?)`);
    const seen = new Set<string>();
    const label = (kind: string, cls: number, text: unknown) => {
      const k = `${kind}:${cls}`;
      if (seen.has(k)) return;
      seen.add(k);
      insLabel.run(kind, cls, (text as string | null) ?? null);
    };
    for (const r of products.rows) {
      if (r.grup != null) label("grup", Number(r.grup_cls), r.grup);
      if (Number(r.has_brand)) label("marka", Number(r.marka_cls), r.marka);
    }
    for (const r of customers.rows) {
      if (r.sehir != null) label("sehir", Number(r.sehir_cls), r.sehir);
      label("kanal", Number(r.kanal_cls), r.kanal);
      label("tip", Number(r.tip_cls), r.tip);
    }
    const insCust = db.prepare(`INSERT INTO cube3_cust VALUES (?, ?)`);
    for (const c of custInfo.values()) insCust.run(c.idx, c.fprof);
    const insProf = db.prepare(`INSERT INTO cube3_profile VALUES (?,?,?,?,?,?,?)`);
    profs.forEach((p, i) => insProf.run(i, p.exists, p.durum, p.sehir, p.kanal, p.tip, p.fprof));
    const insF = db.prepare(`INSERT INTO cube3_fprof VALUES (?,?,?)`);
    fprofs.forEach(([b, k], i) => insF.run(i, b, k));
    const insDist = db.prepare(`INSERT INTO cube3_dist VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
    for (const r of dists.rows) {
      insDist.run(
        distIdx.get(Number(r.id))!, Number(r.id), Number(r.durum), r.ad ?? null, r.grup ?? null, Number(r.pair_cls),
        Number(r.has_region), r.bolge_kod ?? null, r.bolge ?? null, Number(r.kod_cls), Number(r.bolge_cls),
      );
    }
    const insRep = db.prepare(`INSERT INTO cube3_rep VALUES (?,?,?,?)`);
    for (const r of reps.rows) insRep.run(repIdx.get(Number(r.id))!, r.ad ?? null, r.dist_ad ?? null, r.ad == null ? -1 : Number(r.pair_cls));
    const meta: Record<string, string> = {
      format: String(CUBE_FORMAT),
      buildId,
      builtAt: new Date().toISOString(),
      tenant: tenant.id,
      nowExpr,
      getdateOffsetSec: String(getdateOffsetSec),
      baseSec: String(baseSec),
      productFilter: withG ? "1" : "0",
      bolgeKeys: JSON.stringify(bolgeKeys),
      kanalKeys: JSON.stringify(filters.kanalCodes),
      urunKeys: JSON.stringify(filters.urunGrupCodes),
      custCount: String(custInfo.size),
    };
    db.exec(`DELETE FROM cube_meta`);
    const insM = db.prepare(`INSERT INTO cube_meta VALUES (?, ?)`);
    for (const [k, v] of Object.entries(meta)) insM.run(k, v);
    // Previous format's tables.
    db.exec(`DROP TABLE IF EXISTS cube_inv; DROP TABLE IF EXISTS cube_line; DROP TABLE IF EXISTS cube_prod;
             DROP TABLE IF EXISTS cube_cust; DROP TABLE IF EXISTS cube_dist; DROP TABLE IF EXISTS cube_rep; DROP TABLE IF EXISTS cube_filter;`);
  })();
  loaded = null;

  let fileBytes: number | null = null;
  try {
    fileBytes = (db.pragma("page_count", { simple: true }) as number) * (db.pragma("page_size", { simple: true }) as number);
  } catch {
    /* ignore */
  }
  return {
    buildId,
    durationMs: Date.now() - t0,
    invoices: invoiceCount,
    rows: rowCounts,
    productFilter: withG,
    products: products.rows.length,
    customers: customers.rows.length,
    profiles: profs.length,
    fileBytes,
  };
}

// ---------------------------------------------------------------------------
// In-memory columnar model
// ---------------------------------------------------------------------------

type ClassLabels = Map<number, string | null>;
type Range = { start: number; end: number };

type Cols = { n: number; day: Uint16Array; dist: Uint16Array; g?: Uint16Array };
type RTable = Cols & { rep: Uint16Array; fprof: Uint16Array; cnt: Float64Array; cntl: Float64Array; net: Float64Array; det: Float64Array; vol: Float64Array };
type PTable = Cols & { prof: Uint16Array; net: Float64Array; vol: Float64Array; cntl: Float64Array };
type LTable = Cols & { fprof: Uint16Array; grup: Uint16Array; code?: Uint16Array; net: Float64Array; vol: Float64Array; nrow: Float64Array };
type BTable = Cols & { fprof: Uint16Array; tip: Uint16Array; brand: Uint16Array; net: Float64Array; miktar: Float64Array; vol: Float64Array };
type CTable = Cols & { cust: Int32Array };

/** G-keyed tables: one shared array set, per-G contiguous [start, end). */
type GIndex<T> = { table: T; start: Int32Array; end: Int32Array };

export type CubeData = {
  buildId: string;
  builtAtMs: number;
  tenant: string;
  nowExpr: string;
  getdateOffsetSec: number;
  baseSec: number;
  productFilter: boolean;
  ymOfDay: Int32Array;
  R: RTable;
  P: PTable;
  L: LTable;
  B: BTable;
  C: CTable;
  GR?: GIndex<RTable>;
  GP?: GIndex<PTable>;
  GL?: GIndex<LTable>;
  GB?: GIndex<BTable>;
  GC?: GIndex<CTable>;
  custFprof: Uint16Array;
  profExists: Uint8Array;
  profActive: Uint8Array;
  profSehir: Uint16Array;
  profKanal: Uint16Array;
  profTip: Uint16Array;
  profFprof: Uint16Array;
  fprofBolge: Uint16Array;
  fprofKanal: Uint16Array;
  distId: Int32Array;
  distActive: Uint8Array;
  distPairCls: Int32Array;
  distPair: Map<number, { ad: string | null; grup: string | null }>;
  distHasRegion: Uint8Array;
  distKodCls: Int32Array;
  distBolgeCls: Int32Array;
  bolgeInfo: Map<number, { bolge: string | null; kod: string | null; kodCls: number }>;
  repPairCls: Int32Array;
  repPair: Map<number, { ad: string | null; distributor: string | null }>;
  labels: Record<"grup" | "marka" | "sehir" | "kanal" | "tip", ClassLabels>;
  bolgeKeys: string[];
  kanalKeys: string[];
  urunKeys: string[];
  /** Exclusive upper bounds of class ids (array sizing for hot loops). */
  grupN: number;
  bolgeClsN: number;
  kodClsN: number;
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

/** Streams a cube table into typed arrays (rows were inserted day-ordered). */
function loadTable<T extends Cols>(db: ReturnType<typeof getLocalDb>, t: TableName): T {
  const { keys, measures } = SCHEMA[t];
  const n = Number((db.prepare(`SELECT COUNT(*) c FROM ${tbl(t)}`).get() as { c: number }).c);
  const out: Record<string, unknown> = {};
  for (const k of keys) out[k] = k === "cust" ? new Int32Array(n) : new Uint16Array(n);
  for (const m of measures) out[m] = new Float64Array(n);
  const cols = [...keys, ...measures];
  const arrays = cols.map((c) => out[c] as Uint16Array | Int32Array | Float64Array);
  // G tables: per-G contiguous, day-ordered within G (rowid preserves day order).
  const order = keys.includes("g") ? "g, rowid" : "rowid";
  let i = 0;
  const stmt = db.prepare(`SELECT ${cols.join(", ")} FROM ${tbl(t)} ORDER BY ${order}`).raw(true);
  for (const row of stmt.iterate() as Iterable<number[]>) {
    for (let j = 0; j < cols.length; j++) arrays[j]![i] = row[j] ?? 0;
    i++;
  }
  // Set last: a measure column must never shadow the row count.
  out.n = n;
  return out as T;
}

function gIndex<T extends Cols>(table: T, nG: number): GIndex<T> {
  const start = new Int32Array(nG);
  const end = new Int32Array(nG);
  const g = table.g!;
  let i = 0;
  while (i < table.n) {
    const gi = g[i]!;
    let j = i;
    while (j < table.n && g[j] === gi) j++;
    if (gi < nG) {
      start[gi] = i;
      end[gi] = j;
    }
    i = j;
  }
  return { table, start, end };
}

function loadCube(): CubeData | null {
  const db = getLocalDb(REPO_ROOT);
  const meta = readMeta(db);
  if (!meta || Number(meta.format) !== CUBE_FORMAT) return null;
  const dbFile = db.name;
  if (loaded && loaded.buildId === meta.buildId && loadedDbFile === dbFile) return loaded;

  const labels: CubeData["labels"] = { grup: new Map(), marka: new Map(), sehir: new Map(), kanal: new Map(), tip: new Map() };
  for (const r of db.prepare(`SELECT kind, cls, label FROM cube3_label`).iterate() as Iterable<{
    kind: keyof CubeData["labels"]; cls: number; label: string | null;
  }>) {
    labels[r.kind].set(r.cls, r.label);
  }
  const custFprof = new Uint16Array(Number(meta.custCount ?? 0));
  for (const r of db.prepare(`SELECT idx, fprof FROM cube3_cust`).iterate() as Iterable<{ idx: number; fprof: number }>) custFprof[r.idx] = r.fprof;

  const profRows = db.prepare(`SELECT * FROM cube3_profile ORDER BY idx`).all() as Array<Record<string, number>>;
  const np = profRows.length;
  const profExists = new Uint8Array(np);
  const profActive = new Uint8Array(np);
  const profSehir = new Uint16Array(np);
  const profKanal = new Uint16Array(np);
  const profTip = new Uint16Array(np);
  const profFprof = new Uint16Array(np);
  profRows.forEach((r, i) => {
    profExists[i] = r.exists_!;
    profActive[i] = r.exists_ === 1 && r.durum === 0 ? 1 : 0;
    profSehir[i] = r.sehir!;
    profKanal[i] = r.kanal!;
    profTip[i] = r.tip!;
    profFprof[i] = r.fprof!;
  });
  const fRows = db.prepare(`SELECT * FROM cube3_fprof ORDER BY idx`).all() as Array<Record<string, number>>;
  const fprofBolge = Uint16Array.from(fRows.map((r) => r.bolge!));
  const fprofKanal = Uint16Array.from(fRows.map((r) => r.kanal!));

  const distRows = db.prepare(`SELECT * FROM cube3_dist ORDER BY idx`).all() as Array<Record<string, unknown>>;
  const nd = distRows.length;
  const distId = new Int32Array(nd);
  const distActive = new Uint8Array(nd);
  const distPairCls = new Int32Array(nd);
  const distHasRegion = new Uint8Array(nd);
  const distKodCls = new Int32Array(nd).fill(-1);
  const distBolgeCls = new Int32Array(nd).fill(-1);
  const distPair = new Map<number, { ad: string | null; grup: string | null }>();
  const bolgeInfo = new Map<number, { bolge: string | null; kod: string | null; kodCls: number }>();
  distRows.forEach((r, i) => {
    distId[i] = Number(r.id);
    distActive[i] = Number(r.durum) === 0 ? 1 : 0;
    distPairCls[i] = Number(r.pair_cls);
    if (!distPair.has(distPairCls[i]!)) distPair.set(distPairCls[i]!, { ad: (r.ad as string | null) ?? null, grup: (r.grup as string | null) ?? null });
    distHasRegion[i] = Number(r.has_region) ? 1 : 0;
    if (distHasRegion[i]) {
      distKodCls[i] = Number(r.kod_cls);
      distBolgeCls[i] = Number(r.bolge_cls);
      if (!bolgeInfo.has(distBolgeCls[i]!)) {
        bolgeInfo.set(distBolgeCls[i]!, { bolge: (r.bolge as string | null) ?? null, kod: (r.bolge_kod as string | null) ?? null, kodCls: distKodCls[i]! });
      }
    }
  });
  const repRows = db.prepare(`SELECT * FROM cube3_rep ORDER BY idx`).all() as Array<Record<string, unknown>>;
  const repPairCls = Int32Array.from(repRows.map((r) => Number(r.pair_cls)));
  const repPair = new Map<number, { ad: string | null; distributor: string | null }>();
  for (const r of repRows) {
    const cls = Number(r.pair_cls);
    if (cls >= 0 && !repPair.has(cls)) repPair.set(cls, { ad: (r.ad as string | null) ?? null, distributor: (r.dist_ad as string | null) ?? null });
  }

  const baseSec = Number(meta.baseSec ?? 0);
  const ymOfDay = new Int32Array(KEEP.R + 400);
  for (let d = 0; d < ymOfDay.length; d++) {
    const dt = new Date((baseSec + d * DAY) * 1000);
    ymOfDay[d] = dt.getUTCFullYear() * 100 + dt.getUTCMonth() + 1;
  }
  const urunKeys = JSON.parse(meta.urunKeys ?? "[]") as string[];
  const productFilter = meta.productFilter === "1";
  const nG = urunKeys.length;

  loaded = {
    buildId: meta.buildId!,
    builtAtMs: Date.parse(meta.builtAt ?? ""),
    tenant: meta.tenant ?? "",
    nowExpr: meta.nowExpr ?? "",
    getdateOffsetSec: Number(meta.getdateOffsetSec ?? 0),
    baseSec,
    productFilter,
    ymOfDay,
    R: loadTable<RTable>(db, "R"),
    P: loadTable<PTable>(db, "P"),
    L: loadTable<LTable>(db, "L"),
    B: loadTable<BTable>(db, "B"),
    C: loadTable<CTable>(db, "C"),
    ...(productFilter
      ? {
          GR: gIndex(loadTable<RTable>(db, "GR"), nG),
          GP: gIndex(loadTable<PTable>(db, "GP"), nG),
          GL: gIndex(loadTable<LTable>(db, "GL"), nG),
          GB: gIndex(loadTable<BTable>(db, "GB"), nG),
          GC: gIndex(loadTable<CTable>(db, "GC"), nG),
        }
      : {}),
    custFprof,
    profExists,
    profActive,
    profSehir,
    profKanal,
    profTip,
    profFprof,
    fprofBolge,
    fprofKanal,
    distId,
    distActive,
    distPairCls,
    distPair,
    distHasRegion,
    distKodCls,
    distBolgeCls,
    bolgeInfo,
    repPairCls,
    repPair,
    labels,
    bolgeKeys: JSON.parse(meta.bolgeKeys ?? "[]") as string[],
    kanalKeys: JSON.parse(meta.kanalKeys ?? "[]") as string[],
    urunKeys,
    grupN: Math.max(0, ...labels.grup.keys()) + 1,
    bolgeClsN: Math.max(0, ...distBolgeCls) + 1,
    kodClsN: Math.max(0, ...distKodCls) + 1,
  };
  loadedDbFile = dbFile;
  return loaded;
}

/**
 * Kullanılabilir küp ya da null (kapalı / yok / başka tenant / eski format /
 * bayat / "now" ifadesi değişmiş — ör. NOW_MODE anchor'ı ilerlemiş).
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

/** `DATEADD(month, k, now)` — SQL Server ay aritmetiği (ay sonu kırpılır). */
function addMonthsNaive(sec: number, months: number): number {
  const d = new Date(sec * 1000);
  const target = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + months, 1, d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(d.getUTCDate(), lastDay));
  return target.getTime() / 1000;
}

function lowerBound(arr: Uint16Array, x: number, lo: number, hi: number): number {
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (arr[mid]! < x) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** Sorgunun küpte cevaplanabilir olup olmadığı (bilinmeyen facet değeri / G tablosu yok → SQL). */
export function cubeSupports(cube: CubeData, o: Pick<CubeQueryOptions, "bolge" | "kanal" | "urunGrup">): boolean {
  if (o.bolge && !cube.bolgeKeys.includes(o.bolge)) return false;
  if (o.kanal && !cube.kanalKeys.includes(o.kanal)) return false;
  if (o.urunGrup && (!cube.productFilter || !cube.urunKeys.includes(o.urunGrup))) return false;
  return true;
}

type Win = { lower: number; upper: number };

/**
 * Tek bir Cockpit isteği için küp sorgusu. Her metot, ilgili SQL fetcher'ının
 * `runReadOnly(...).rows` çıktısıyla aynı kolon adlarına sahip satırlar döner.
 */
export class KomutaCubeQuery {
  private readonly c: CubeData;
  private readonly o: CubeQueryOptions;
  private readonly now: number;
  private readonly volume: boolean;
  private readonly distOk: Uint8Array;
  /** fprof → passes bölge + kanal filters. */
  private readonly fprofOk: Uint8Array;
  private readonly profOk: Uint8Array;
  /** Selected product group (G tables), or -1. */
  private readonly gi: number;

  get buildId(): string {
    return this.c.buildId;
  }

  constructor(cube: CubeData, o: CubeQueryOptions) {
    this.c = cube;
    this.o = o;
    this.volume = o.unit === "9le";
    this.now = cube.nowExpr === "GETDATE()" ? Date.now() / 1000 + cube.getdateOffsetSec : nowFromExpr(cube.nowExpr);
    const nd = cube.distId.length;
    // Index NONE (unknown dist) must exist and be allowed only when unscoped.
    this.distOk = new Uint8Array(NONE + 1);
    const allowed = o.distKods == null ? null : new Set(o.distKods.filter((x) => Number.isInteger(x)));
    for (let i = 0; i < nd; i++) this.distOk[i] = allowed == null || allowed.has(cube.distId[i]!) ? 1 : 0;
    this.distOk[NONE] = allowed == null ? 1 : 0;
    const bi = o.bolge ? cube.bolgeKeys.indexOf(o.bolge) : -1;
    const ki = o.kanal ? cube.kanalKeys.indexOf(o.kanal) : -1;
    const nf = cube.fprofBolge.length;
    this.fprofOk = new Uint8Array(nf);
    for (let f = 0; f < nf; f++) {
      this.fprofOk[f] = (bi < 0 || cube.fprofBolge[f] === bi) && (ki < 0 || cube.fprofKanal[f] === ki) ? 1 : 0;
    }
    this.profOk = new Uint8Array(cube.profFprof.length);
    for (let p = 0; p < this.profOk.length; p++) this.profOk[p] = this.fprofOk[cube.profFprof[p]!]!;
    this.gi = o.urunGrup ? cube.urunKeys.indexOf(o.urunGrup) : -1;
  }

  // --- helpers ----------------------------------------------------------------
  private at(dayOffset: number): number {
    return this.now + dayOffset * DAY;
  }
  /** Midnight-dated rows: ts >= sec ⇔ day >= ceil((sec - base) / DAY). */
  private dayIdx(sec: number): number {
    const d = Math.ceil((sec - this.c.baseSec) / DAY);
    return d < 0 ? 0 : d > NONE ? NONE : d;
  }
  /** Row index range for days in [lo, hi) within an optional per-G range. */
  private span(t: Cols, lo: number, hi: number, r?: Range): { a: number; b: number } {
    const s = r?.start ?? 0;
    const e = r?.end ?? t.n;
    const a = lowerBound(t.day, this.dayIdx(lo), s, e);
    const b = hi === Number.POSITIVE_INFINITY ? e : lowerBound(t.day, this.dayIdx(hi), a, e);
    return { a, b };
  }
  private pick<T>(base: T, g: GIndex<T> | undefined): { t: T; r?: Range } {
    if (this.gi < 0) return { t: base };
    return { t: g!.table, r: { start: g!.start[this.gi]!, end: g!.end[this.gi]! } };
  }
  /** Invoice-level value: TL → DBLNETTUTAR; 9LE → product-line volume (row needs cntL > 0). */
  private invVal(t: { net: Float64Array; vol: Float64Array; cntl: Float64Array }, i: number): number | null {
    if (!this.volume) return t.net[i]!;
    return t.cntl[i]! > 0 ? t.vol[i]! : null;
  }
  private ok(t: { dist: Uint16Array; fprof: Uint16Array }, i: number): boolean {
    return this.distOk[t.dist[i]!] === 1 && this.fprofOk[t.fprof[i]!] === 1;
  }
  private lv(t: LTable, i: number): number {
    return this.volume ? t.vol[i]! : t.net[i]!;
  }

  // --- fetchers -----------------------------------------------------------------

  kpis(): Row {
    const c = this.c;
    const w = this.o.windows;
    const gi = this.gi;
    const custSeen = new Uint32Array(c.custFprof.length);
    let stamp = 0;
    const agg = (win: Win) => {
      stamp++;
      const lo = this.at(win.lower);
      const hi = this.at(win.upper);
      let ciro = 0;
      let fatura = 0;
      let musteri = 0;
      let adet = 0;
      let detay = 0;
      const groups = new Float64Array(c.grupN);
      const touched = new Uint8Array(c.grupN);
      let nullGroup = 0;
      let nullTouched = false;
      // Line-level: base L (with G: only that product group's lines — KPI line filter).
      const L = c.L;
      const ls = this.span(L, lo, hi);
      for (let i = ls.a; i < ls.b; i++) {
        if (!this.ok(L, i)) continue;
        if (gi >= 0 && L.code![i] !== gi) continue;
        const grup = L.grup[i]!;
        detay += L.net[i]!;
        if (gi >= 0) ciro += L.net[i]!;
        if (grup !== G_MISSING) {
          adet += L.vol[i]!;
          if (grup === G_NULL) {
            nullGroup += L.net[i]!;
            nullTouched = true;
          } else {
            groups[grup]! += L.net[i]!;
            touched[grup] = 1;
          }
        }
      }
      // Invoice-level: base R, or invoices containing G.
      const { t: R, r } = this.pick(c.R, c.GR);
      const rs = this.span(R, lo, hi, r);
      for (let i = rs.a; i < rs.b; i++) {
        if (!this.ok(R, i)) continue;
        if (gi < 0) ciro += R.net[i]!;
        fatura += R.cnt[i]!;
      }
      // Distinct customers.
      const { t: C, r: cr } = this.pick(c.C, c.GC);
      const cs = this.span(C, lo, hi, cr);
      for (let i = cs.a; i < cs.b; i++) {
        if (this.distOk[C.dist[i]!] !== 1) continue;
        const cu = C.cust[i]!;
        if (this.fprofOk[c.custFprof[cu]!] !== 1) continue;
        if (custSeen[cu] !== stamp) {
          custSeen[cu] = stamp;
          musteri++;
        }
      }
      return { ciro, fatura, musteri, adet, detay, groups, touched, nullGroup, nullTouched };
    };
    const son = agg(w.son);
    const onceki = agg(w.onceki);
    let topCls: number | null = null;
    let topCiro = -Infinity;
    for (let g = 0; g < c.grupN; g++) {
      if (son.touched[g] && son.groups[g]! > topCiro) {
        topCiro = son.groups[g]!;
        topCls = g;
      }
    }
    if (son.nullTouched && son.nullGroup > topCiro) {
      topCiro = son.nullGroup;
      topCls = G_NULL;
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
      top_grup_ad: topCls == null || topCls === G_NULL ? null : (c.labels.grup.get(topCls) ?? null),
      top_grup_ciro: topCls == null ? null : topCiro,
    };
  }

  scales(): Row {
    const w = this.o.windows;
    const outerLo = this.at(-w.outerScanDays);
    const wins: Array<[string, number, number]> = [
      ["bu", this.at(w.son.lower), this.at(1)],
      ["gecen_ay", this.at(w.onceki.lower), this.at(w.onceki.upper)],
      ["uc_ay", this.at(-120), this.at(-90)],
      ["gecen_yil", this.at(w.yoy.lower), this.at(w.yoy.upper)],
      ["iki_yil", this.at(w.twoYr.lower), this.at(w.twoYr.upper)],
    ];
    const { t, r } = this.pick(this.c.R, this.c.GR);
    const out: Row = {};
    for (const [name, lo, hi] of wins) {
      const s = this.span(t, Math.max(lo, outerLo), hi, r);
      let fat = 0;
      let det = 0;
      for (let i = s.a; i < s.b; i++) {
        if (!this.ok(t, i)) continue;
        fat += t.net[i]!;
        det += t.det[i]!;
      }
      out[`${name}_fat`] = fat;
      out[`${name}_det`] = det;
    }
    return out;
  }

  regions(): Row[] {
    const c = this.c;
    const w = this.o.windows;
    const { t, r } = this.pick(c.P, c.GP);
    const sum = (win: Win) => {
      const m = new Map<number, number>();
      const s = this.span(t, this.at(win.lower), this.at(win.upper), r);
      for (let i = s.a; i < s.b; i++) {
        const p = t.prof[i]!;
        if (this.distOk[t.dist[i]!] !== 1 || this.profOk[p] !== 1 || !c.profExists[p]) continue;
        const sh = c.profSehir[p]!;
        if (sh === NONE) continue;
        const v = this.invVal(t, i);
        if (v == null) continue;
        m.set(sh, (m.get(sh) ?? 0) + v);
      }
      return m;
    };
    const son = sum(w.son);
    const prev = sum(w.yoy);
    const keys = new Set([...son.keys(), ...prev.keys()]);
    return [...keys]
      .map((sh) => ({ sehir: c.labels.sehir.get(sh) ?? null, ciro: son.get(sh) ?? 0, ciroPrev: prev.get(sh) ?? 0 }))
      .sort((x, y) => y.ciro - x.ciro);
  }

  /** Aktif müşteri profil sınıfına göre fatura-seviyesi toplama (kanal panelleri). */
  private byProfClass(lo: number, hi: number, cls: Uint16Array, byMonth: boolean) {
    const c = this.c;
    const { t, r } = this.pick(c.P, c.GP);
    const totals = new Map<number, number>();
    const byKey = new Map<number, number>();
    const s = this.span(t, lo, hi, r);
    for (let i = s.a; i < s.b; i++) {
      const p = t.prof[i]!;
      if (this.distOk[t.dist[i]!] !== 1 || this.profOk[p] !== 1 || !c.profActive[p]) continue;
      const v = this.invVal(t, i);
      if (v == null) continue;
      const k = cls[p]!;
      totals.set(k, (totals.get(k) ?? 0) + v);
      if (byMonth) {
        const key = c.ymOfDay[t.day[i]!]! * 100_000 + k;
        byKey.set(key, (byKey.get(key) ?? 0) + v);
      }
    }
    return { totals, byKey };
  }

  channels(): { rows: Row[]; total: number } {
    const c = this.c;
    const w = this.o.windows;
    const { totals } = this.byProfClass(this.at(w.son.lower), this.at(w.son.upper), c.profKanal, false);
    let total = 0;
    for (const v of totals.values()) total += v;
    const rows = [...totals.entries()]
      .sort((x, y) => y[1] - x[1])
      .slice(0, 5)
      .map(([k, v]) => ({ ad: c.labels.kanal.get(k) ?? null, ciro: v }));
    return { rows, total };
  }

  private monthlyByClass(cls: Uint16Array, labels: ClassLabels, top: number): Row[] {
    const { totals, byKey } = this.byProfClass(addMonthsNaive(this.now, -12), Number.POSITIVE_INFINITY, cls, true);
    const topSet = new Set([...totals.entries()].sort((x, y) => y[1] - x[1]).slice(0, top).map(([k]) => k));
    const out = new Map<string, { yil: number; ay: number; kanal: string; ciro: number }>();
    for (const [key, v] of byKey) {
      const ym = Math.floor(key / 100_000);
      const k = key % 100_000;
      const kanal = topSet.has(k) ? String(labels.get(k) ?? "") : "Diğer";
      const okey = `${ym}|${kanal}`;
      const cur = out.get(okey) ?? { yil: Math.floor(ym / 100), ay: ym % 100, kanal, ciro: 0 };
      cur.ciro += v;
      out.set(okey, cur);
    }
    return [...out.values()].sort((x, y) => x.yil - y.yil || x.ay - y.ay || x.kanal.localeCompare(y.kanal));
  }

  channelMonthly(): Row[] {
    return this.monthlyByClass(this.c.profKanal, this.c.labels.kanal, 5);
  }

  channelByType(): Row[] {
    return this.monthlyByClass(this.c.profTip, this.c.labels.tip, 7);
  }

  monthlyTrend(): Row[] {
    const c = this.c;
    const { t, r } = this.pick(c.R, c.GR);
    const by = new Map<number, number>();
    const s = this.span(t, addMonthsNaive(this.now, -24), Number.POSITIVE_INFINITY, r);
    for (let i = s.a; i < s.b; i++) {
      if (!this.ok(t, i)) continue;
      const v = this.invVal(t, i);
      if (v == null) continue;
      const ym = c.ymOfDay[t.day[i]!]!;
      by.set(ym, (by.get(ym) ?? 0) + v);
    }
    return [...by.entries()].sort((x, y) => x[0] - y[0]).map(([ym, ciro]) => ({ yil: Math.floor(ym / 100), ay: ym % 100, ciro }));
  }

  matrix(): Row[] {
    const c = this.c;
    const w = this.o.windows;
    const outerLo = this.at(-w.outerScanDays);
    const outerHi = this.at(1);
    const wins: Array<[string, number, number]> = [
      ["bu_ay", this.at(w.son.lower), outerHi],
      ["gecen_ay", this.at(w.onceki.lower), this.at(w.onceki.upper)],
      ["uc_ay_once", this.at(-120), this.at(-90)],
      ["gecen_yil", this.at(w.yoy.lower), this.at(w.yoy.upper)],
      ["iki_yil_once", this.at(-760), this.at(-730)],
    ];
    const nw = wins.length;
    const dLo = wins.map((x) => this.dayIdx(Math.max(x[1], outerLo)));
    const dHi = wins.map((x) => this.dayIdx(Math.min(x[2], outerHi)));
    const { t, r } = this.pick(c.L, c.GL);
    const acc = new Float64Array(c.grupN * nw);
    const touched = new Uint8Array(c.grupN);
    const s = this.span(t, outerLo, outerHi, r);
    for (let i = s.a; i < s.b; i++) {
      if (!this.ok(t, i)) continue;
      const g = t.grup[i]!;
      if (g === G_MISSING || g === G_NULL) continue;
      touched[g] = 1;
      const d = t.day[i]!;
      const v = this.lv(t, i);
      const base = g * nw;
      for (let j = 0; j < nw; j++) if (d >= dLo[j]! && d < dHi[j]!) acc[base + j]! += v;
    }
    const out: Row[] = [];
    for (let g = 0; g < c.grupN; g++) {
      if (!touched[g]) continue;
      const row: Row = { grup: c.labels.grup.get(g) ?? null };
      wins.forEach(([name], j) => (row[name] = acc[g * nw + j]));
      out.push(row);
    }
    return out;
  }

  heatmap(): Row[] {
    const c = this.c;
    const w = this.o.windows;
    const { t, r } = this.pick(c.L, c.GL);
    const nd = c.distId.length;
    const inDistGrup = new Uint8Array(NONE + 1);
    for (let d = 0; d < nd; d++) inDistGrup[d] = c.distActive[d] === 1 && c.distHasRegion[d] === 1 ? 1 : 0;
    const bolgeCiro = new Float64Array(c.bolgeClsN);
    const bolgeTouched = new Uint8Array(c.bolgeClsN);
    const distHit = new Uint8Array(nd);
    const grupCiro = new Float64Array(c.grupN);
    const grupTouched = new Uint8Array(c.grupN);
    const ss = this.span(t, this.at(w.son.lower), this.at(w.son.upper), r);
    for (let i = ss.a; i < ss.b; i++) {
      if (!this.ok(t, i)) continue;
      const d = t.dist[i]!;
      const g = t.grup[i]!;
      // TL top_bolge has no TBLURUN join; 9LE (and top_grup) require the product.
      if (inDistGrup[d] && (!this.volume || g !== G_MISSING)) {
        const bc = c.distBolgeCls[d]!;
        bolgeCiro[bc]! += this.volume ? t.vol[i]! : t.net[i]!;
        bolgeTouched[bc] = 1;
        distHit[d] = 1;
      }
      if (g !== G_MISSING && g !== G_NULL) {
        grupCiro[g]! += this.lv(t, i);
        grupTouched[g] = 1;
      }
    }
    const bolgeDists = new Int32Array(c.bolgeClsN);
    for (let d = 0; d < nd; d++) if (distHit[d]) bolgeDists[c.distBolgeCls[d]!]!++;
    const top = (vals: Float64Array, touched: Uint8Array) => {
      const out: Array<[number, number]> = [];
      for (let k = 0; k < vals.length; k++) if (touched[k]) out.push([k, vals[k]!]);
      return out.sort((x, y) => y[1] - x[1]).slice(0, 8);
    };
    const topBolge = top(bolgeCiro, bolgeTouched);
    const topGrup = top(grupCiro, grupTouched);
    // Column per grup class: 0..7 = top groups, 8 = "Diğer" (incl. NULL label).
    const OTHER_COL = topGrup.length;
    const colOf = new Int16Array(c.grupN).fill(OTHER_COL);
    topGrup.forEach(([g], j) => (colOf[g] = j));
    const nCols = OTHER_COL + 1;
    // Row per region code class among the top regions.
    const rowOfKod = new Int16Array(c.kodClsN).fill(-1);
    const kodRows: number[] = [];
    for (const [bc] of topBolge) {
      const kc = c.bolgeInfo.get(bc)!.kodCls;
      if (rowOfKod[kc] === -1) {
        rowOfKod[kc] = kodRows.length;
        kodRows.push(kc);
      }
    }
    const acc = new Float64Array(kodRows.length * nCols * 2);
    const addWin = (win: Win, field: 0 | 1) => {
      const s = this.span(t, this.at(win.lower), this.at(win.upper), r);
      for (let i = s.a; i < s.b; i++) {
        if (!this.ok(t, i)) continue;
        const d = t.dist[i]!;
        if (!inDistGrup[d]) continue;
        const row = rowOfKod[c.distKodCls[d]!]!;
        if (row < 0) continue;
        const g = t.grup[i]!;
        if (g === G_MISSING) continue;
        const col = g === G_NULL ? OTHER_COL : colOf[g]!;
        acc[(row * nCols + col) * 2 + field]! += this.lv(t, i);
      }
    };
    addWin(w.son, 0);
    addWin(w.yoy, 1);
    const cols: string[] = [...topGrup.map(([g]) => c.labels.grup.get(g) ?? ""), "Diğer"];
    const rows: Row[] = [];
    for (const [bc] of topBolge) {
      const info = c.bolgeInfo.get(bc)!;
      const row = rowOfKod[info.kodCls]!;
      cols.forEach((label, col) => {
        const k = (row * nCols + col) * 2;
        rows.push({ bolge: info.bolge, distSayisi: bolgeDists[bc]!, grup: label, son: acc[k]!, onceki: acc[k + 1]! });
      });
    }
    return rows;
  }

  private topBy(keyOf: (t: RTable, i: number) => number, label: (k: number) => Row): Row[] {
    const w = this.o.windows;
    const { t, r } = this.pick(this.c.R, this.c.GR);
    const by = new Map<number, { ciro: number; fatura: number }>();
    const s = this.span(t, this.at(w.son.lower), this.at(w.son.upper), r);
    for (let i = s.a; i < s.b; i++) {
      if (!this.ok(t, i)) continue;
      const key = keyOf(t, i);
      if (key < 0) continue;
      const v = this.invVal(t, i);
      if (v == null) continue;
      let cur = by.get(key);
      if (!cur) {
        cur = { ciro: 0, fatura: 0 };
        by.set(key, cur);
      }
      cur.ciro += v;
      // TL: COUNT(*) over invoices; 9LE: COUNT(DISTINCT invoice) with product lines.
      cur.fatura += this.volume ? t.cntl[i]! : t.cnt[i]!;
    }
    return [...by.entries()]
      .sort((x, y) => y[1].ciro - x[1].ciro)
      .slice(0, 8)
      .map(([k, v]) => ({ ...label(k), ciro: v.ciro, fatura: v.fatura }));
  }

  reps(): Row[] {
    const c = this.c;
    return this.topBy(
      (t, i) => {
        const rp = t.rep[i]!;
        return rp === NONE ? -1 : c.repPairCls[rp]!;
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
      (t, i) => {
        const d = t.dist[i]!;
        return d === NONE || !c.distActive[d] ? -1 : c.distPairCls[d]!;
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
    const outerLo = this.at(-w.outerScanDays);
    const outerHi = this.at(1);
    const sonLo = this.dayIdx(this.at(w.son.lower));
    const sonHi = this.dayIdx(this.at(w.son.upper));
    const yLo = this.dayIdx(this.at(w.yoy.lower));
    const yHi = this.dayIdx(this.at(w.yoy.upper));
    const tLo = this.dayIdx(this.at(w.twoYr.lower));
    const tHi = this.dayIdx(this.at(w.twoYr.upper));
    const { t, r } = this.pick(c.L, c.GL);
    // Per grup class: [son_n, sort_ciro, bu, one_y, two_y].
    const acc = new Float64Array(c.grupN * 5);
    const touched = new Uint8Array(c.grupN);
    const s = this.span(t, outerLo, outerHi, r);
    for (let i = s.a; i < s.b; i++) {
      if (!this.ok(t, i)) continue;
      const g = t.grup[i]!;
      if (g === G_MISSING || g === G_NULL) continue;
      touched[g] = 1;
      const d = t.day[i]!;
      const v = this.lv(t, i);
      const k = g * 5;
      if (d >= sonLo && d < sonHi) {
        acc[k]! += t.nrow[i]!;
        acc[k + 1]! += v;
      }
      if (d >= sonLo) acc[k + 2]! += v;
      if (d >= yLo && d < yHi) acc[k + 3]! += v;
      if (d >= tLo && d < tHi) acc[k + 4]! += v;
    }
    const out: Row[] = [];
    for (let g = 0; g < c.grupN; g++) {
      if (!touched[g]) continue;
      const k = g * 5;
      out.push({ grup: c.labels.grup.get(g) ?? null, son_n: acc[k], sort_ciro: acc[k + 1], bu: acc[k + 2], one_y: acc[k + 3], two_y: acc[k + 4] });
    }
    return out;
  }

  customerTypeBrand(): Row[] {
    const c = this.c;
    const w = this.o.windows;
    const { t, r } = this.pick(c.B, c.GB);
    const by = new Map<number, Row>();
    const s = this.span(t, this.at(w.son.lower), this.at(w.son.upper), r);
    for (let i = s.a; i < s.b; i++) {
      if (!this.ok(t, i)) continue;
      const tip = t.tip[i]!;
      const mk = t.brand[i]!;
      const key = tip * 70_000 + mk;
      let row = by.get(key);
      if (!row) {
        row = { tip: c.labels.tip.get(tip) ?? null, marka: c.labels.marka.get(mk) ?? null, ciro: 0, miktar: 0, hacim: 0 };
        by.set(key, row);
      }
      (row.ciro as number) += t.net[i]!;
      (row.miktar as number) += t.miktar[i]!;
      (row.hacim as number) += t.vol[i]!;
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
