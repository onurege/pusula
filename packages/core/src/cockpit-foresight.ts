/**
 * Cockpit "öngörü" bandı — iki kart:
 *   1) Sessizleşen müşterilerden kaybedilen aylık hacim
 *   2) Önümüzdeki 30 günde stok tükenmesinden kaybedilecek hacim
 * Her ikisi Türkiye → bölge → distribütör → müşteri/SKU kırılır.
 *
 * Cache: scope'suz (tüm dist) veri seti TEK anahtar altında `withCache` —
 * wietnauer-stok.ts deseni. Dist kapsamı JS'te uygulanır, toplamlar/pareto
 * yeniden hesaplanır → scope sayısından bağımsız tek ağır MSSQL geçişi.
 * Stok tarafı kendi cache'inden (getWietnauerStokSnapshot) okunur.
 */
import { withCache } from "./cache.js";
import { runReadOnly } from "./db.js";
import { cityFactClause, cityCacheTag } from "./auth.js";
import { currentDate, sqlNow } from "./now.js";
import { getRegionBreakdownMeta, getTenantConfig } from "./tenant/index.js";
import { regionBreakdownJoin, regionBreakdownLabelExpr } from "./tenant/region-breakdown-sql.js";
import { emptyVolumeSelect, isVolumeDisabled, volumePerUnitExpr, volumeUnitExpr } from "./volume.js";
import { getWietnauerStokSnapshot, type WietnauerStockSkuRow } from "./wietnauer-stok.js";
import { factYearClause } from "./fact-year.js";

const CACHE_DOMAIN = "cockpit-foresight";
const CACHE_VERSION = "v4";
const HORIZON_DAYS = 30 as const;
const PARETO_SHARE = 0.8;
const SILENT_CUSTOMER_CAP = 200;
/** Sessiz pencere: 180→90 gün önce = 3 ay. monthlyVolume = pencere hacmi / 3. */
const SILENT_WINDOW_MONTHS = 3;

export type ForesightSilentCustomer = {
  id: number;
  unvan: string;
  sehir: string | null;
  sessizGun: number;
  monthlyVolume: number;
  oncekiCiro: number;
  distId: number | null;
};
export type ForesightSilentDist = {
  distId: number;
  distName: string;
  region: string | null;
  customerCount: number;
  monthlyVolumeLoss: number;
  paretoCount: number;
  customers: ForesightSilentCustomer[];
};
export type ForesightStockSku = {
  skuId: number;
  skuName: string;
  brand: string | null;
  daysLeft: number | null;
  forecastDailyVolume: number;
  gapDays: number;
  lostVolume: number;
  turnoverDays: number | null;
  confidence: "high" | "medium" | "low";
};
export type ForesightStockDist = {
  distId: number;
  distName: string;
  region: string | null;
  skuCount: number;
  lostVolume: number;
  lowConfidenceCount: number;
  skus: ForesightStockSku[];
};
export type ForesightBaselineDist = { distId: number; distName: string; region: string | null; monthlyVolume: number };
export type ForesightBaseline = { monthlyVolume: number; byDist: ForesightBaselineDist[] };
export type CockpitForesightSnapshot = {
  generatedAt: string;
  volumeUnit: string;
  horizonDays: 30;
  silent: { customerCount: number; monthlyVolumeLoss: number; paretoCount: number; dists: ForesightSilentDist[] };
  baseline: ForesightBaseline;
  stockout: { distCount: number; skuCount: number; lostVolume: number; lowConfidenceShare: number; dists: ForesightStockDist[] };
};

// ---------- Saf yardımcılar (test edilir) -----------------------------------

/** Değerleri azalan sıralayıp toplamın ≥ %80'ine ulaşmak için gereken minimum kayıt sayısı. */
export function paretoCount(volumes: number[]): number {
  const sorted = volumes.filter((v) => v > 0).sort((a, b) => b - a);
  const total = sorted.reduce((s, v) => s + v, 0);
  if (total <= 0) return 0;
  const target = total * PARETO_SHARE;
  let cum = 0;
  let n = 0;
  for (const v of sorted) {
    cum += v;
    n += 1;
    // Kayan nokta payı: tam %80'e denk gelen toplam bir eksik saymasın.
    if (cum >= target - 1e-9 * total) return n;
  }
  return sorted.length;
}

export type StockGap = { gapDays: number; forecastDailyVolume: number; lostVolume: number };

/**
 * Stok-tükenme kaybı: kullanılabilir gün = projectedDaysLeft ?? daysLeft;
 * gap = clamp(30 - available, 0, 30); kayıp = günlük hacim tahmini × gap.
 * Hesaplanamaz (unknown / gün yok) → null.
 */
export function computeStockGap(
  row: Pick<WietnauerStockSkuRow, "forecastDailyQty" | "daysLeft" | "projectedDaysLeft" | "riskTier">,
  unitVolume: number,
): StockGap | null {
  if (row.riskTier === "unknown") return null;
  const available = row.projectedDaysLeft ?? row.daysLeft;
  if (available == null || !Number.isFinite(available)) return null;
  const gapDays = Math.min(HORIZON_DAYS, Math.max(0, HORIZON_DAYS - available));
  const forecastDailyVolume = row.forecastDailyQty * unitVolume;
  return { gapDays, forecastDailyVolume, lostVolume: forecastDailyVolume * gapDays };
}

type ScopeOpts = { allowedDistKods?: number[] | null; distId?: number | null };

/** Dist kapsamı: null/undefined=hepsi, []=hiçbiri, dizi=yalnız bunlar; distId kapsam içindeyse daraltır. */
export function inDistScope(distId: number, opts: ScopeOpts): boolean {
  const allowed = opts.allowedDistKods;
  if (allowed && !allowed.includes(distId)) return false;
  if (opts.distId != null && opts.distId !== distId) return false;
  return true;
}

export type SilentRow = ForesightSilentCustomer & { distId: number };
export type DistMeta = { distName: string; region: string | null };

export function buildSilentSection(
  rows: SilentRow[],
  meta: Map<number, DistMeta>,
  opts: ScopeOpts,
): CockpitForesightSnapshot["silent"] {
  const byDist = new Map<number, SilentRow[]>();
  for (const r of rows) {
    if (!inDistScope(r.distId, opts)) continue;
    const list = byDist.get(r.distId);
    if (list) list.push(r);
    else byDist.set(r.distId, [r]);
  }
  const dists: ForesightSilentDist[] = [];
  for (const [distId, list] of byDist) {
    const sorted = [...list].sort((a, b) => b.monthlyVolume - a.monthlyVolume);
    const m = meta.get(distId);
    dists.push({
      distId,
      distName: m?.distName ?? `#${distId}`,
      region: m?.region ?? null,
      customerCount: sorted.length,
      monthlyVolumeLoss: sorted.reduce((s, c) => s + c.monthlyVolume, 0),
      paretoCount: paretoCount(sorted.map((c) => c.monthlyVolume)),
      customers: sorted.slice(0, SILENT_CUSTOMER_CAP),
    });
  }
  dists.sort((a, b) => b.monthlyVolumeLoss - a.monthlyVolumeLoss);
  const all = dists.flatMap((d) => byDist.get(d.distId) ?? []);
  return {
    customerCount: all.length,
    monthlyVolumeLoss: dists.reduce((s, d) => s + d.monthlyVolumeLoss, 0),
    paretoCount: paretoCount(all.map((c) => c.monthlyVolume)),
    dists,
  };
}

/** Beklenen hacim tabanı: dist başına aylık hacim (>0), kapsama göre süzülür, toplam yeniden hesaplanır. */
export function buildBaseline(
  rows: Array<[number, number]>,
  meta: Map<number, DistMeta>,
  opts: ScopeOpts,
): ForesightBaseline {
  const byDist: ForesightBaselineDist[] = [];
  for (const [distId, monthlyVolume] of rows) {
    if (!(monthlyVolume > 0) || !inDistScope(distId, opts)) continue;
    const m = meta.get(distId);
    byDist.push({ distId, distName: m?.distName ?? `#${distId}`, region: m?.region ?? null, monthlyVolume });
  }
  byDist.sort((a, b) => b.monthlyVolume - a.monthlyVolume);
  return { monthlyVolume: byDist.reduce((s, d) => s + d.monthlyVolume, 0), byDist };
}

type StockInputRow = Pick<
  WietnauerStockSkuRow,
  | "distId" | "distName" | "region" | "skuId" | "skuName" | "brand" | "forecastDailyQty"
  | "daysLeft" | "projectedDaysLeft" | "stockConfidence" | "riskTier" | "lowConfidence" | "turnover90d"
>;

export function buildStockSection(
  rows: StockInputRow[],
  unitVolumes: Map<number, number>,
  opts: ScopeOpts,
): CockpitForesightSnapshot["stockout"] {
  const byDist = new Map<number, ForesightStockDist>();
  let lowTotal = 0;
  let skuTotal = 0;
  for (const r of rows) {
    if (!inDistScope(r.distId, opts)) continue;
    const gap = computeStockGap(r, unitVolumes.get(r.skuId) ?? 0);
    if (!gap || !(gap.lostVolume > 0)) continue;
    const isLow = r.lowConfidence || r.stockConfidence === "low";
    let d = byDist.get(r.distId);
    if (!d) {
      d = { distId: r.distId, distName: r.distName, region: r.region, skuCount: 0, lostVolume: 0, lowConfidenceCount: 0, skus: [] };
      byDist.set(r.distId, d);
    }
    d.skus.push({
      skuId: r.skuId,
      skuName: r.skuName,
      brand: r.brand,
      daysLeft: r.projectedDaysLeft ?? r.daysLeft,
      forecastDailyVolume: gap.forecastDailyVolume,
      gapDays: gap.gapDays,
      lostVolume: gap.lostVolume,
      // turnover90d = 90 günde devir sayısı → devir süresi (gün) = 90 / devir.
      turnoverDays: r.turnover90d != null && r.turnover90d > 0 ? Math.round((90 / r.turnover90d) * 10) / 10 : null,
      confidence: r.stockConfidence,
    });
    d.skuCount += 1;
    d.lostVolume += gap.lostVolume;
    if (isLow) d.lowConfidenceCount += 1;
    skuTotal += 1;
    if (isLow) lowTotal += 1;
  }
  const dists = [...byDist.values()];
  for (const d of dists) d.skus.sort((a, b) => b.lostVolume - a.lostVolume);
  dists.sort((a, b) => b.lostVolume - a.lostVolume);
  return {
    distCount: dists.length,
    skuCount: skuTotal,
    lostVolume: dists.reduce((s, d) => s + d.lostVolume, 0),
    lowConfidenceShare: skuTotal > 0 ? lowTotal / skuTotal : 0,
    dists,
  };
}

// ---------- MSSQL (salt-okunur) ---------------------------------------------

type SilentCacheRow = SilentRow & { sonSatis: string | null };
type ForesightDataset = {
  generatedAt: string;
  silentRows: SilentCacheRow[];
  distMeta: Array<[number, DistMeta]>;
  unitVolumes: Array<[number, number]>;
  /** [distId, aylık hacim] — son 90g / 3, scope'suz. */
  baselineRows: Array<[number, number]>;
};

/**
 * Sessiz müşteri tanımı wietnauer-aktivasyon.ts `fetchSilentCustomersRaw` ile
 * AYNI (180→90g'de geçerli fatura var, son 90g'de yok; dist = 180→90g'de en
 * yüksek cirolu dist; sessizGün = son satıştan bu yana). Fark: dist seçimi
 * korelasyonlu alt-sorgu yerine ROW_NUMBER penceresiyle (tek geçiş) + hacim.
 */
async function fetchSilentRows(cities: string[] | null | undefined): Promise<SilentCacheRow[]> {
  const win = `f.BYTTUR = 0 AND f.BYTDURUM = 0
        AND f.TRHISLEMTARIHI >= DATEADD(day, -180, ${sqlNow()})${factYearClause("f", `DATEADD(day, -180, ${sqlNow()})`)}
        AND f.TRHISLEMTARIHI <  DATEADD(day, -90, ${sqlNow()})`;
  const sql = `
    WITH inv AS (
      SELECT f.LNGMUSTERIKOD AS musteri_id, f.LNGDISTKOD AS dist_id,
             SUM(f.DBLNETTUTAR) AS ciro, MAX(f.TRHISLEMTARIHI) AS son_satis
      FROM dbo.TBLMSDFATURA f
      WHERE ${win}${cityFactClause(cities)}
      GROUP BY f.LNGMUSTERIKOD, f.LNGDISTKOD
    ),
    cust AS (
      SELECT musteri_id, dist_id,
        SUM(ciro) OVER (PARTITION BY musteri_id) AS onceki_ciro,
        MAX(son_satis) OVER (PARTITION BY musteri_id) AS son_satis,
        ROW_NUMBER() OVER (PARTITION BY musteri_id ORDER BY ciro DESC, dist_id) AS rn
      FROM inv
    ),
    sessiz AS (
      SELECT c.musteri_id, c.dist_id, c.onceki_ciro, c.son_satis
      FROM cust c
      WHERE c.rn = 1
        AND NOT EXISTS (
          SELECT 1 FROM dbo.TBLMSDFATURA f
          WHERE f.LNGMUSTERIKOD = c.musteri_id AND f.BYTTUR = 0 AND f.BYTDURUM = 0
            AND f.TRHISLEMTARIHI >= DATEADD(day, -90, ${sqlNow()})${factYearClause("f", `DATEADD(day, -90, ${sqlNow()})`)}
            AND f.TRHISLEMTARIHI <  DATEADD(day, 1, ${sqlNow()})
        )
    ),
    vol AS (
      ${isVolumeDisabled() ? emptyVolumeSelect("musteri_id") : `SELECT s.musteri_id, SUM(${volumeUnitExpr("d", "u", "ue")}) AS hacim
      FROM sessiz s
      INNER JOIN dbo.TBLMSDFATURA f ON f.LNGMUSTERIKOD = s.musteri_id
      INNER JOIN dbo.TBLMSDBELGEDETAY d
        ON d.LNGYIL = f.LNGYIL AND d.LNGFATURAKOD = f.LNGBELGEKOD AND d.LNGDISTKOD = f.LNGDISTKOD
      INNER JOIN dbo.TBLURUN u ON u.LNGKOD = d.LNGURUNKOD
      LEFT JOIN dbo.TBLURUNEKSAHA ue ON ue.LNGURUNREF = u.LNGKOD AND ue.LNGEKSAHAKODU = 26
      WHERE ${win}
      GROUP BY s.musteri_id`}
    )
    SELECT s.musteri_id AS id, s.dist_id, m.TXTUNVAN AS unvan, m.TXTSEHIR AS sehir,
           s.son_satis, s.onceki_ciro, ISNULL(v.hacim, 0) AS hacim
    FROM sessiz s
    INNER JOIN dbo.TBLMUSTERI m ON m.LNGKOD = s.musteri_id
    LEFT JOIN vol v ON v.musteri_id = s.musteri_id
  `;
  const res = await runReadOnly(sql, { limit: 50_000, timeoutMs: 120_000 });
  return res.rows.map((r) => ({
    id: Number(r.id),
    distId: Number(r.dist_id),
    unvan: String(r.unvan ?? ""),
    sehir: r.sehir ? String(r.sehir) : null,
    sonSatis: r.son_satis ? new Date(r.son_satis as string).toISOString() : null,
    sessizGun: 0, // istek anında sonSatis'ten hesaplanır
    monthlyVolume: Number(r.hacim ?? 0) / SILENT_WINDOW_MONTHS,
    oncekiCiro: Number(r.onceki_ciro ?? 0),
  }));
}

/** Son 90g geçerli satış hacmi / 3, dist başına (silent sorgusundaki hacim kuralıyla aynı). */
async function fetchBaselineRows(cities: string[] | null | undefined): Promise<Array<[number, number]>> {
  if (isVolumeDisabled()) return [];
  const res = await runReadOnly(
    `SELECT f.LNGDISTKOD AS dist_id, SUM(${volumeUnitExpr("d", "u", "ue")}) AS hacim
     FROM dbo.TBLMSDFATURA f
     INNER JOIN dbo.TBLMSDBELGEDETAY d
       ON d.LNGYIL = f.LNGYIL AND d.LNGFATURAKOD = f.LNGBELGEKOD AND d.LNGDISTKOD = f.LNGDISTKOD
     INNER JOIN dbo.TBLURUN u ON u.LNGKOD = d.LNGURUNKOD
     LEFT JOIN dbo.TBLURUNEKSAHA ue ON ue.LNGURUNREF = u.LNGKOD AND ue.LNGEKSAHAKODU = 26
     WHERE f.BYTTUR = 0 AND f.BYTDURUM = 0
       AND f.TRHISLEMTARIHI >= DATEADD(day, -90, ${sqlNow()})${factYearClause("f", `DATEADD(day, -90, ${sqlNow()})`)}
       AND f.TRHISLEMTARIHI <  DATEADD(day, 1, ${sqlNow()})${cityFactClause(cities)}
     GROUP BY f.LNGDISTKOD`,
    { limit: 5_000, timeoutMs: 120_000 },
  );
  return res.rows.map((r): [number, number] => [Number(r.dist_id), Number(r.hacim ?? 0) / SILENT_WINDOW_MONTHS]);
}

async function fetchDistMeta(): Promise<Array<[number, DistMeta]>> {
  const regionMeta = getRegionBreakdownMeta();
  const res = await runReadOnly(
    `SELECT d.LNGKOD AS dist_id, d.TXTAD AS dist_name, ${regionBreakdownLabelExpr(regionMeta, "dg", "region")}
     FROM dbo.TBLDIST d
     ${regionBreakdownJoin(regionMeta, "d", "dg", "LEFT")}`,
    { limit: 5_000, timeoutMs: 30_000 },
  );
  return res.rows.map((r): [number, DistMeta] => [
    Number(r.dist_id),
    { distName: String(r.dist_name ?? ""), region: r.region ? String(r.region) : null },
  ]);
}

/** SKU başına birim hacim — volumeUnitExpr ile aynı kural (eksaha26 yoksa DBLLITRE/divisor). */
async function fetchUnitVolumes(): Promise<Array<[number, number]>> {
  if (isVolumeDisabled()) return [];
  const res = await runReadOnly(
    `SELECT u.LNGKOD AS sku_id, ${volumePerUnitExpr("u", "ue")} AS unit_volume
     FROM dbo.TBLURUN u
     LEFT JOIN dbo.TBLURUNEKSAHA ue ON ue.LNGURUNREF = u.LNGKOD AND ue.LNGEKSAHAKODU = 26`,
    { limit: 100_000, timeoutMs: 60_000 },
  );
  return res.rows.map((r): [number, number] => [Number(r.sku_id), Number(r.unit_volume ?? 0)]);
}

async function loadDataset(cities: string[] | null | undefined): Promise<ForesightDataset> {
  const [silentRows, distMeta, unitVolumes, baselineRows] = await Promise.all([
    fetchSilentRows(cities),
    fetchDistMeta(),
    fetchUnitVolumes(),
    fetchBaselineRows(cities),
  ]);
  return { generatedAt: new Date().toISOString(), silentRows, distMeta, unitVolumes, baselineRows };
}

// ---------- Public API ------------------------------------------------------

export async function getCockpitForesight(opts: {
  forceRefresh?: boolean;
  allowedDistKods?: number[] | null;
  distId?: number | null;
  allowedCities?: string[] | null;
} = {}): Promise<CockpitForesightSnapshot> {
  const { value } = await withCache<ForesightDataset>(
    CACHE_DOMAIN,
    `${CACHE_VERSION}-all-${cityCacheTag(opts.allowedCities)}`,
    () => loadDataset(opts.allowedCities),
    { forceRefresh: opts.forceRefresh },
  );
  // Stok kendi cache'inden (scope'suz) okunur; scope burada uygulanır.
  const stock = await getWietnauerStokSnapshot({ allowedDistKods: null, distId: null });

  const now = currentDate().getTime();
  const silentRows: SilentRow[] = value.silentRows.map((r) => ({
    id: r.id,
    unvan: r.unvan,
    sehir: r.sehir,
    distId: r.distId,
    monthlyVolume: r.monthlyVolume,
    oncekiCiro: r.oncekiCiro,
    sessizGun: r.sonSatis ? Math.max(0, Math.floor((now - new Date(r.sonSatis).getTime()) / 86_400_000)) : 0,
  }));

  return {
    generatedAt: value.generatedAt,
    volumeUnit: getTenantConfig().volume.short,
    horizonDays: HORIZON_DAYS,
    silent: buildSilentSection(silentRows, new Map(value.distMeta), opts),
    baseline: buildBaseline(value.baselineRows, new Map(value.distMeta), opts),
    stockout: buildStockSection(stock.items, new Map(value.unitVolumes), opts),
  };
}
