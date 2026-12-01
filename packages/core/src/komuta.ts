import { cachedRead, withCache } from "./cache.js";
import {
  buildKomutaDemoFacets,
  buildKomutaDemoSnapshot,
  komutaDemoScopeKey,
  loadKomutaDemoModel,
  resolveKomutaDemoScope,
} from "./demo/komuta-demo.js";
// Demo modeli core'un public API'sinde (seed aracı @enroute/core'dan kullanır).
export * from "./demo/komuta-demo.js";
import { runReadOnly } from "./db.js";
import { generateClaude } from "./claude.js";
import { getCockpitForesight, type CockpitForesightSnapshot } from "./cockpit-foresight.js";
import {
  currentYyyymm,
  getMultiplier,
  loadInflation,
  reelReferenceMonth,
  yyyymmDaysAgo,
  yyyymmYearsAgo,
  type InflationData,
} from "./inflation.js";
import { currentDate, demoDate, sqlNow } from "./now.js";
import { isVolumeDisabled } from "./volume.js";
import { canonicalProvince, loadRegionMaster, normalizeProvince, regionForCitySync } from "./tr-regions.js";
import { distFilterClause, cityFactClause, cityCacheTag, type TenantScope } from "./auth.js";
import { getTenantConfig, getCustomerBreakdownMeta, getProductBreakdownMeta, getRegionBreakdownMeta } from "./tenant/index.js";
import {
  customerBreakdownJoin,
  customerBreakdownLabelExpr,
  customerBreakdownFacetSql,
  customerBreakdownFilterClause,
} from "./tenant/customer-breakdown-sql.js";
import { productBreakdownJoin } from "./tenant/product-breakdown-sql.js";
import { regionBreakdownJoin, regionBreakdownCodeExpr, regionBreakdownLabelExpr } from "./tenant/region-breakdown-sql.js";
import { foldOther, sumBy } from "./fold-other.js";
import {
  KomutaCubeQuery,
  cubeFetcherAllowed,
  cubeSupports,
  getUsableCube,
  syncKomutaCube,
  type CubeFetcher,
  type CubeSyncResult,
} from "./komuta-cube.js";
import { factYearClause } from "./fact-year.js";

/**
 * Komuta Köprüsü — CEO / Satış Direktörü ekranı için veri agregatları.
 *
 * Mockup orijinalde Pernod Ricard markaları (Chivas, Royal Salute, Martell)
 * üzerinden konuşuyordu; bizim Univera test DB'mizde bu markalar yok. Bu
 * yüzden bazı KPI'lar yerli (Univera-uyumlu) eşdeğeriyle değiştirildi:
 *   - "Hedef Tutturma %" → "Birim Hacim" (toplam DBLMIKTAR; 9L kasa
 *     hesaplamasının ham hâli — product volume master eklenince çevrilebilir)
 *   - "Premium Mix %" → "Top Marka Payı %" (en çok satan ürün grubunun toplam
 *     içindeki payı)
 *   - "Bölge Müdürü Sıralaması" → "Top Satış Temsilcileri"
 *   - "Kanal Mix" → "Distribütör Kırılımı"
 *
 * Tüm sorgular cache'leniyor (withCache → SQLite mirror) — Map sayfasındaki
 * "Verileri yenile" butonu invalidate eder.
 */

const CACHE_DOMAIN = "komuta";
/** getKomutaSnapshot cache sürümü — bump gerekçeleri fonksiyon içindeki
 *  yorumda. Demo seed'i (tools/demo-seed/komuta.ts) ve demo fallback'i aynı
 *  anahtarı kullanır. */
export const KOMUTA_SNAPSHOT_CACHE_VERSION = "v15";

// ---------------------------------------------------------------------------
// md1 — Periyot → gün sayısı eşlemesi (Cockpit global periyot dropdown)
// ---------------------------------------------------------------------------
//
// `KomutaPeriyotDropdown.tsx` kodları ("30g"/"p3"/"p6"/"p12"/"ytd") burada
// `getKomutaSnapshot({ periodDays })` girdisine çevrilir — server.ts/page.tsx
// bu fonksiyonu çağırıp sonucu core'a geçirir (core kendi URL/query param
// bilmez). Bilinmeyen/boş kod → 30 (KPI şeridinin bugünkü sabit "-30 gün"
// davranışı — mevcut davranış AYNEN korunur).

export type KomutaPeriyotKodu = "30g" | "p3" | "p6" | "p12" | "ytd";

export function periyotToPeriodDays(periyot: string | null | undefined): number {
  switch (periyot) {
    case "p3":
      return 90;
    case "p6":
      return 180;
    case "p12":
      return 365;
    case "ytd": {
      const today = currentDate();
      const startOfYear = new Date(today.getFullYear(), 0, 1);
      const days = Math.round((today.getTime() - startOfYear.getTime()) / 86_400_000);
      return Math.max(1, days);
    }
    case "30g":
    default:
      return 30;
  }
}

/** `getKomutaSnapshot`'un varsayılan `periodDays`'i — mevcut hardcode "-30
 *  gün" davranışını KORUR (periyot parametresi verilmezse). */
const DEFAULT_PERIOD_DAYS = 30;

/** Küp sorgusu (varsa) — fetcher bazında izinliyse SQL yerine kullanılır. */
type CubeQ = KomutaCubeQuery | null;
const useCube = (cq: CubeQ, f: CubeFetcher): cq is KomutaCubeQuery => cq != null && cubeFetcherAllowed(f);

/** Kısmi (en az bir fetcher'ı hata vermiş) snapshot'ların cache ömrü. */
const DEGRADED_TTL_MS = 10 * 60_000;

/** Üst sınır — birkaç fetcher (Matrix/Portfolio/PeriodScales) "geçen yıl"/
 *  "2 yıl önce" kıyas pencerelerini SABİT 800 günlük bir taban tarama
 *  penceresi içinde tutar (bkz. `periodWindows`); `periyotToPeriodDays`'in
 *  en büyük çıktısı zaten 365/366 (p12/ytd artık yıl) olduğundan bu sınır
 *  mevcut eşlemeyle birebir uyumludur. Daha büyük bir değer (elle geçirilen
 *  bozuk bir sayı) o taban pencereyi sessizce taşırıp veriyi kırpardı —
 *  fail-closed olarak burada sertçe kapatılır. */
const MAX_PERIOD_DAYS = 366;

/** `options.periodDays` girdisini güvenli aralığa indirger — geçersiz
 *  (NaN/≤0/eksik) girdi sessizce varsayılana düşer, aşırı büyük girdi
 *  `MAX_PERIOD_DAYS`'e kırpılır (fail-closed; throw etmez — Cockpit KPI
 *  şeridi bozuk bir query param yüzünden çökmemeli). */
function resolvePeriodDays(periodDays: number | undefined): number {
  if (periodDays == null || !Number.isFinite(periodDays) || periodDays <= 0) {
    return DEFAULT_PERIOD_DAYS;
  }
  return Math.min(Math.floor(periodDays), MAX_PERIOD_DAYS);
}

/**
 * md1 — periodDays'e göre standart SQL pencere sınırları (gün ofseti,
 * `sqlNow()`'a göre, `DATEADD(day, <ofset>, ...)` şeklinde kullanılır). Tüm
 * fetcher'lar aynı dört pencere biçimini paylaşır:
 *   - `son`    : seçili dönem              [-periodDays, +1)
 *   - `onceki` : bitişik ÖNCEKİ dönem      [-2×periodDays, -periodDays)  (MoM)
 *   - `yoy`    : geçen yıl AYNI UZUNLUKTA  [-(365+periodDays), -365)
 *   - `twoYr`  : 2 yıl önce AYNI UZUNLUKTA [-(730+periodDays), -730)
 *
 * Kıyas pencereleri (`onceki`/`yoy`/`twoYr`) `son` ile AYNI genişlikte
 * tutulur — aksi halde yüzdelik kıyaslar (MoM/yoyPct/twoYrPct) farklı
 * uzunluktaki iki pencereyi bölerdi ("yanlış/çift pencere", brief madde 1).
 * Bir fetcher'ın kıyas HESAPLAMADIĞI, salt bilgi amaçlı sabit-tarih kolonu
 * varsa (ör. Matrix'in "3 Ay Önce"/"2 Yıl Önce" kolonları — hiçbir yüzde
 * bunlardan türetilmiyor) o kolon BİLİNÇLİ OLARAK burada kullanılmaz, sabit
 * kalır (genel-trend çapası; periyottan bağımsız).
 *
 * `outerScanDays`: raw/CTE taramalarının bu pencerelerin EN GENİŞİNİ (`twoYr`
 * alt sınırı) kapsaması için gereken taban gün sayısı + 40g tampon —
 * varsayılan periodDays=30'da eski sabit `800` ile BİREBİR aynı sonucu verir
 * (730+30+40=800).
 */
function periodWindows(periodDays: number) {
  return {
    son: { lower: -periodDays, upper: 1 },
    onceki: { lower: -2 * periodDays, upper: -periodDays },
    yoy: { lower: -(365 + periodDays), upper: -365 },
    twoYr: { lower: -(730 + periodDays), upper: -730 },
    outerScanDays: periodDays + 770,
  };
}

// ---------------------------------------------------------------------------
// Product tier classifier (data/brands/tier-classification.json'dan)
// ---------------------------------------------------------------------------

type TierMaster = {
  tiers: Partial<Record<"luxury" | "premium" | "core", string[]>>;
};

let tierMasterCache: TierMaster | null = null;

async function loadTierMaster(): Promise<TierMaster> {
  if (tierMasterCache) return tierMasterCache;
  try {
    const path = await import("node:path");
    const fs = await import("node:fs/promises");
    const { fileURLToPath } = await import("node:url");
    const __dirname = path.dirname(fileURLToPath(import.meta.url));
    const repoRoot = path.resolve(__dirname, "../../..");
    const raw = await fs.readFile(
      path.join(repoRoot, "data/brands/tier-classification.json"),
      "utf-8",
    );
    tierMasterCache = JSON.parse(raw) as TierMaster;
  } catch (err) {
    console.warn("[komuta] tier master yüklenemedi, varsayılan 'value':", err);
    tierMasterCache = { tiers: {} };
  }
  return tierMasterCache;
}

/**
 * Ürün grubu / ürün adından tier sınıflandırır.
 * Lüks > Premium > Core sırasında kontrol; eşleşme bulunmazsa 'value'.
 *
 * Eşleşme substring (case-insensitive, Türkçe karakter dönüşümlü).
 */
export function classifyTier(name: string, master: TierMaster): ProductTier {
  if (!name) return "value";
  const upper = trUpper(name);
  for (const tier of ["luxury", "premium", "core"] as const) {
    const patterns = master.tiers[tier] ?? [];
    for (const p of patterns) {
      if (upper.includes(trUpper(p))) return tier;
    }
  }
  return "value";
}

function trUpper(s: string): string {
  return s
    .replace(/i/g, "İ")
    .replace(/ı/g, "I")
    .toUpperCase();
}

export type KomutaKpiCard = {
  id: string;
  label: string;
  value: number;
  format: "currency" | "count" | "percent" | "compact";
  unit?: string;
  delta?: number;
  deltaSub?: string;
};

/** Cockpit KPI şeridi çıktı dili — `insider_locale` cookie'sinden server.ts
 *  çözer. Varsayılan "tr" — mevcut davranış AYNEN korunur. `ay` (ay kısaltma)
 *  alanları BUNDAN ETKİLENMEZ, frontend ayrı localize ediyor. */
export type KomutaLocale = "tr" | "en";

/** Bir bölge içindeki bir şehrin (il) YoY kırılımı — Komuta haritası
 *  drill-down'unda kullanılır. */
export type KomutaCityBreakdown = {
  /** İl adı (TBLMUSTERI.TXTSEHIR — normalize edilmeden, ham). */
  sehir: string;
  /** Master JSON'daki normalize il adı — geojson eşleştirmesi için. */
  sehirNorm: string;
  ciro: number;
  ciroPrev: number;
  deltaPct: number | null;
};

export type KomutaRegionRow = {
  /** Klasik 7 bölge + Kıbrıs adı — data/geo/tr-province-region.json'dan
   *  ("Marmara", "Ege", "Akdeniz", "İç Anadolu", "Karadeniz", "Doğu Anadolu",
   *  "Güneydoğu Anadolu", "Kıbrıs"). */
  bolge: string;
  ciro: number;
  ciroPrev: number;
  deltaPct: number | null;
  /** Bölgenin master rengi (tr-province-region.json) — /map ile aynı palette;
   *  Komuta haritasında il polygon dolgusu bu rengi kullanır. */
  color: string;
  /** Bu bölgeye agrege edilen Pernod şehirlerinin listesi — debug/tooltip
   *  amaçlı. Örn. Doğu Anadolu = ["VAN", "ERZURUM", ...]. */
  sehirler: string[];
  /** Bölge içindeki her şehrin YoY kırılımı — Komuta drill-down'ında
   *  haritada şehirler bu kendi YoY'larına göre boyanır. */
  cities: KomutaCityBreakdown[];
};

export type KomutaChannelSlice = {
  name: string;
  ciro: number;
  pct: number;
  color: string;
};

export type KomutaMonthlyBar = {
  yyyymm: string;
  ay: string;
  ciro: number;
  ciroPrev: number | null; // 12 ay öncesi aynı ayın cirosu (geçen yıl hizalı)
  isRamazan: boolean;
  isCurrent: boolean;
  isSummer: boolean;
};

/**
 * Aylık kanal (müşteri grubu) kırılımı — son 12 ay × top kanallar + "Diğer".
 * Stacked bar chart için flat row formatı: her satır (ay, kanal, ciro).
 * Frontend tarafında pivot edilir.
 */
export type KomutaChannelMonthlyRow = {
  /** YYYY-MM, sıralama anahtarı */
  yyyymm: string;
  /** Türkçe kısa ay etiketi: Oca/Şub/.../Ara */
  ay: string;
  /** Kanal adı (HORECA, Off-trade, Otel, ... veya "Diğer") */
  kanal: string;
  ciro: number;
};

export type ProductTier = "luxury" | "premium" | "core" | "value";

export type KomutaMatrixRow = {
  grup: string;
  tier: ProductTier;
  buAy: number;
  gecenAy: number;
  ucAyOnce: number;
  gecenYil: number;
  ikiYilOnce: number;
  yoyPct: number | null;
  trend: "rocket" | "up" | "flat" | "down";
  /** "Diğer" katlanmış satır (Top-8 dışı kalan ürün gruplarının toplamı). */
  isOther?: boolean;
  /** Dip toplam satırı (Top-8 + Diğer toplamı). */
  isTotal?: boolean;
};

export type KomutaHeatmapCell = {
  bolge: string;
  grup: string;
  yoyPct: number | null;
  bucket: "fire" | "hot" | "warm" | "flat" | "cool" | "cold";
};

export type KomutaHeatmapRow = {
  bolge: string;
  distSayisi: number;
  cells: KomutaHeatmapCell[];
  rowAvgPct: number | null;
};

export type KomutaRep = {
  ad: string;
  distributor: string | null;
  ciro: number;
  faturaSayisi: number;
  rank: number;
};

export type KomutaTopDist = {
  ad: string;
  bolge: string | null;
  ciro: number;
  faturaSayisi: number;
  rank: number;
};

export type KomutaPortfolioRow = {
  grup: string;
  tier: ProductTier;
  bu: number;
  oneYearAgo: number;
  twoYearsAgo: number;
  yoyPct: number | null;
  twoYrPct: number | null;
};

export type KomutaUpcomingEvent = {
  name: string;
  date: string;
  daysAhead: number;
  kind: string;
  yoyImpact?: number;
};

/**
 * md34 — Müşteri Tipi (TBLMUSTERIEKSAHA saha 8, `fetchChannelByCustomerType`
 * ile aynı ek-saha kaynağı) × Marka (`tenant.brandTable`) kırılımı, son 30g.
 * Satırlar müşteri tipi, sütunlar Top 8 marka (toplam ciroya göre) + "Diğer".
 * Her hücre hem ciro (TL) hem hacim (adet, DBLMIKTAR) taşır — frontend
 * refetch'siz Hacim/Ciro toggle yapabilsin diye.
 */
export type KomutaCustomerTypeBrandCell = {
  marka: string;
  ciro: number;
  /** Ham adet (DBLMIKTAR toplamı). */
  miktar: number;
  /** Tenant hacim birimi (Pernod 9LE, Wietnauer 70cl) — global birim=hacim iken gösterilir. */
  hacim: number;
};

export type KomutaCustomerTypeBrandRow = {
  musteriTipi: string;
  cells: KomutaCustomerTypeBrandCell[];
  /** Dip toplam satırı (tüm müşteri tiplerinin toplamı). */
  isTotal?: boolean;
};

export type KomutaCustomerTypeBrandSnapshot = {
  /** Sütun başlıkları: Top 8 marka (toplam ciroya göre) + "Diğer". */
  markalar: string[];
  rows: KomutaCustomerTypeBrandRow[];
};

/**
 * Komuta değer birimi — TL ciro vs 9-Litre-Equivalent (volume).
 * Tüm panel veri akışı bu birime göre hesaplanır; UI suffix'i de switch eder
 * ("₺" vs "9LE"). Demo manager TL'den 9L'ye geçince bütün rakamlar
 * recompute olur.
 */
export type ValueUnit = "tl" | "9le";

export type KomutaSnapshot = {
  generatedAt: string;
  /** True ise geçmiş değerler bugünün parasına (TÜFE arındırılmış) çevrilmiş. */
  reelTL: boolean;
  /** Demo modda KOMUTA_DEMO_DATE değeri (YYYY-MM-DD); canlıda null. */
  demoDate: string | null;
  /** Snapshot'taki tüm value'ların birimi — UI suffix'i bundan beslenir. */
  unit: ValueUnit;
  kpis: KomutaKpiCard[];
  regions: KomutaRegionRow[];
  channels: KomutaChannelSlice[];
  channelMonthly: KomutaChannelMonthlyRow[];
  /** Pernod Müşteri Tipi (TBLMUSTERIEKSAHA saha 8) × 12 ay stacked breakdown.
   *  Perakende/On Trade/Otel/Tali Bayi/OPA gibi gerçek segmentasyon. */
  channelByType: KomutaChannelMonthlyRow[];
  monthlyTrend: KomutaMonthlyBar[];
  upcomingEvent: KomutaUpcomingEvent | null;
  matrix: KomutaMatrixRow[];
  heatmap: KomutaHeatmapRow[];
  reps: KomutaRep[];
  topDists: KomutaTopDist[];
  portfolio: KomutaPortfolioRow[];
  /** md34 — Müşteri Tipi × Marka kırılımı (ciro + hacim), seçili dönem (md1: `periodDays`). */
  customerTypeBrand: KomutaCustomerTypeBrandSnapshot;
  brief?: string;
};

// ---------------------------------------------------------------------------
// KPI Strip — 5 kart
// ---------------------------------------------------------------------------

async function fetchKpis(
  unit: ValueUnit,
  distClause: string,
  grupCat: string | null = null,
  locale: KomutaLocale = "tr",
  periodDays: number = DEFAULT_PERIOD_DAYS,
  cq: CubeQ = null,
): Promise<KomutaKpiCard[]> {
  // md1: seçili dönem vs bitişik ÖNCEKİ (aynı uzunlukta) dönem karşılaştırması
  // için tek seferde 4 metriği döner. SQL unit'ten bağımsız — hem ciro (TL)
  // hem miktar (9LE) her zaman hesaplanır. Birim swap'i sadece UI çıktısında
  // yapılır (primary KPI'nın value/label/unit'i).
  const pw = periodWindows(periodDays);
  // md6: Ürün Grubu filtresi artık TBLURUNGRUP (Marka, ör. Macallan) — eski
  // TBLURUNEKGRUP (Kategori) DEĞİL. Tablo/kolon tenant config'ten
  // (resolveProductBreakdown doğrulamalı — admin override buradan geçer).
  const productMeta = getProductBreakdownMeta();
  //
  // md2 Ürün Grubu (line-level): grupCat verilirse Net Ciro fatura başlığından
  // (f.DBLNETTUTAR) DEĞİL, seçili ürün grubunun DETAY satırlarından
  // (dk.DBLNETFIYAT) KESİN hesaplanır — 'Macallan cirosu gerçekten Macallan'.
  // Fatura sayısı DISTINCT fatura, müşteri DISTINCT müşteri (detay join
  // çoğullamasını düzeltir). Hacim ve top-marka/detay-total CTE'leri de ürün
  // grubuna (u.${productMeta.joinColumn}) daralır. grupCat null iken davranış
  // birebir eskisi (fatura-tabanı). distClause burada BASE (grup EXISTS'siz)
  // — ürün grubu filtresi join ile uygulanır, çift filtre yok.
  const gJoin = grupCat
    ? `INNER JOIN dbo.TBLMSDBELGEDETAY dk ON dk.LNGYIL = f.LNGYIL AND dk.LNGFATURAKOD = f.LNGBELGEKOD AND dk.LNGDISTKOD = f.LNGDISTKOD
       INNER JOIN dbo.TBLURUN uk ON uk.LNGKOD = dk.LNGURUNKOD`
    : "";
  const gWhere = grupCat ? ` AND LTRIM(RTRIM(uk.${productMeta.joinColumn})) = N'${grupCat}'` : "";
  // miktar/top_grup/detay_total CTE'leri urun'u `u` alias'ıyla join'liyor.
  const gWhereU = grupCat ? ` AND LTRIM(RTRIM(u.${productMeta.joinColumn})) = N'${grupCat}'` : "";
  // detay_total urun'u join'lemiyor — kategori aktifken join ekle ki payda da
  // (top-marka payı için) o kategoriye daralsın.
  const gDetayJoin = grupCat ? "INNER JOIN dbo.TBLURUN u ON u.LNGKOD = d.LNGURUNKOD" : "";
  const ciroExpr = grupCat ? "SUM(dk.DBLNETFIYAT)" : "SUM(f.DBLNETTUTAR)";
  const faturaExpr = grupCat
    ? "COUNT(DISTINCT CONCAT(f.LNGYIL, '_', f.LNGBELGEKOD, '_', f.LNGDISTKOD))"
    : "COUNT(*)";
  const sql = `
    WITH son AS (
      SELECT
        ISNULL(${ciroExpr}, 0)                    AS ciro,
        ${faturaExpr}                             AS fatura,
        COUNT(DISTINCT f.LNGMUSTERIKOD)           AS musteri
      FROM dbo.TBLMSDFATURA f
      ${gJoin}
      WHERE f.BYTTUR = 0 AND f.BYTDURUM = 0
        AND f.TRHISLEMTARIHI >= DATEADD(day, ${pw.son.lower}, ${sqlNow()})${factYearClause("f", `DATEADD(day, ${pw.son.lower}, ${sqlNow()})`)}
        AND f.TRHISLEMTARIHI <  DATEADD(day, ${pw.son.upper}, ${sqlNow()})
        ${distClause}${gWhere}
    ),
    onceki AS (
      SELECT
        ISNULL(${ciroExpr}, 0)                    AS ciro,
        COUNT(DISTINCT f.LNGMUSTERIKOD)           AS musteri
      FROM dbo.TBLMSDFATURA f
      ${gJoin}
      WHERE f.BYTTUR = 0 AND f.BYTDURUM = 0
        AND f.TRHISLEMTARIHI >= DATEADD(day, ${pw.onceki.lower}, ${sqlNow()})${factYearClause("f", `DATEADD(day, ${pw.onceki.lower}, ${sqlNow()})`)}
        AND f.TRHISLEMTARIHI <  DATEADD(day, ${pw.onceki.upper}, ${sqlNow()})
        ${distClause}${gWhere}
    ),
    -- 9LE (9-Litre-Equivalent) — Pernod kendi resmi katsayısını TBLURUNEKSAHA
    -- saha 26 "9 LT Değer" alanında tutuyor. Her ürünün 1 adetinin kaç 9LE'ye
    -- denk geldiği nümerik string olarak orada yazıyor (örn. "0.03888889" =
    -- 0.35L şişe / 9).
    --
    -- Formül: SUM(DBLMIKTAR × ek_saha_26)
    -- Fallback: ek saha boşsa (701 ürün için dolu, geri kalan için yok)
    -- klasik DBLLITRE/9 hesabına düş — toplam 0 olmasın.
    miktar AS (
      ${isVolumeDisabled() ? "SELECT CAST(0 AS decimal(18,8)) AS adet" : `SELECT ISNULL(SUM(
        d.DBLMIKTAR * ISNULL(
          TRY_CONVERT(decimal(18,8), ue.TXTEKSAHAACIKLAMA),
          ISNULL(u.DBLLITRE, 0) / ${vd()}
        )
      ), 0) AS adet
      FROM dbo.TBLMSDFATURA f
      INNER JOIN dbo.TBLMSDBELGEDETAY d
        ON d.LNGYIL = f.LNGYIL
       AND d.LNGFATURAKOD = f.LNGBELGEKOD
       AND d.LNGDISTKOD = f.LNGDISTKOD
      INNER JOIN dbo.TBLURUN u ON u.LNGKOD = d.LNGURUNKOD
      LEFT JOIN dbo.TBLURUNEKSAHA ue
        ON ue.LNGURUNREF = u.LNGKOD AND ue.LNGEKSAHAKODU = 26
      WHERE f.BYTTUR = 0 AND f.BYTDURUM = 0
        AND f.TRHISLEMTARIHI >= DATEADD(day, ${pw.son.lower}, ${sqlNow()})${factYearClause("f", `DATEADD(day, ${pw.son.lower}, ${sqlNow()})`)}
        AND f.TRHISLEMTARIHI <  DATEADD(day, ${pw.son.upper}, ${sqlNow()})
        ${distClause}${gWhereU}`}
    ),
    miktar_onceki AS (
      ${isVolumeDisabled() ? "SELECT CAST(0 AS decimal(18,8)) AS adet" : `SELECT ISNULL(SUM(
        d.DBLMIKTAR * ISNULL(
          TRY_CONVERT(decimal(18,8), ue.TXTEKSAHAACIKLAMA),
          ISNULL(u.DBLLITRE, 0) / ${vd()}
        )
      ), 0) AS adet
      FROM dbo.TBLMSDFATURA f
      INNER JOIN dbo.TBLMSDBELGEDETAY d
        ON d.LNGYIL = f.LNGYIL
       AND d.LNGFATURAKOD = f.LNGBELGEKOD
       AND d.LNGDISTKOD = f.LNGDISTKOD
      INNER JOIN dbo.TBLURUN u ON u.LNGKOD = d.LNGURUNKOD
      LEFT JOIN dbo.TBLURUNEKSAHA ue
        ON ue.LNGURUNREF = u.LNGKOD AND ue.LNGEKSAHAKODU = 26
      WHERE f.BYTTUR = 0 AND f.BYTDURUM = 0
        AND f.TRHISLEMTARIHI >= DATEADD(day, ${pw.onceki.lower}, ${sqlNow()})${factYearClause("f", `DATEADD(day, ${pw.onceki.lower}, ${sqlNow()})`)}
        AND f.TRHISLEMTARIHI <  DATEADD(day, ${pw.onceki.upper}, ${sqlNow()})
        ${distClause}${gWhereU}`}
    ),
    top_grup AS (
      SELECT TOP 1
        COALESCE(g.TXTAD, u.TXTAD) AS grup,
        SUM(d.DBLNETFIYAT) AS ciro
      FROM dbo.TBLMSDFATURA f
      INNER JOIN dbo.TBLMSDBELGEDETAY d
        ON d.LNGYIL = f.LNGYIL
       AND d.LNGFATURAKOD = f.LNGBELGEKOD
       AND d.LNGDISTKOD = f.LNGDISTKOD
      INNER JOIN dbo.TBLURUN u ON u.LNGKOD = d.LNGURUNKOD
      LEFT JOIN dbo.TBLURUNGRUP g
        ON g.TXTKOD = u.TXTURUNGRUPKOD
      WHERE f.BYTTUR = 0 AND f.BYTDURUM = 0
        AND f.TRHISLEMTARIHI >= DATEADD(day, ${pw.son.lower}, ${sqlNow()})${factYearClause("f", `DATEADD(day, ${pw.son.lower}, ${sqlNow()})`)}
        AND f.TRHISLEMTARIHI <  DATEADD(day, ${pw.son.upper}, ${sqlNow()})
        ${distClause}${gWhereU}
      GROUP BY COALESCE(g.TXTAD, u.TXTAD)
      ORDER BY ciro DESC
    ),
    -- Pay ve payda aynı tabandan (DBLNETFIYAT*DBLMIKTAR — detay seviyesi)
    -- olmalı. son.ciro (faturanın DBLNETTUTAR'ı) farklı taban → top_grup
    -- payı için yanıltıcı. Bu CTE detay toplamı verir.
    detay_total AS (
      SELECT ISNULL(SUM(d.DBLNETFIYAT), 0) AS ciro
      FROM dbo.TBLMSDFATURA f
      INNER JOIN dbo.TBLMSDBELGEDETAY d
        ON d.LNGYIL = f.LNGYIL
       AND d.LNGFATURAKOD = f.LNGBELGEKOD
       AND d.LNGDISTKOD = f.LNGDISTKOD
      ${gDetayJoin}
      WHERE f.BYTTUR = 0 AND f.BYTDURUM = 0
        AND f.TRHISLEMTARIHI >= DATEADD(day, ${pw.son.lower}, ${sqlNow()})${factYearClause("f", `DATEADD(day, ${pw.son.lower}, ${sqlNow()})`)}
        AND f.TRHISLEMTARIHI <  DATEADD(day, ${pw.son.upper}, ${sqlNow()})
        ${distClause}${gWhereU}
    )
    SELECT
      son.ciro       AS son_ciro,
      onceki.ciro    AS onceki_ciro,
      son.fatura     AS son_fatura,
      son.musteri    AS son_musteri,
      onceki.musteri AS onceki_musteri,
      miktar.adet    AS son_adet,
      miktar_onceki.adet AS onceki_adet,
      detay_total.ciro AS detay_total_ciro,
      (SELECT TOP 1 grup FROM top_grup) AS top_grup_ad,
      (SELECT TOP 1 ciro FROM top_grup) AS top_grup_ciro
    FROM son, onceki, miktar, miktar_onceki, detay_total
  `;
  const out = useCube(cq, "kpis") ? { rows: [cq.kpis()] } : await runReadOnly(sql, { limit: 1, timeoutMs: 60_000 });
  const r = (out.rows[0] ?? {}) as Record<string, unknown>;

  const sonCiro = Number(r.son_ciro ?? 0);
  const oncekiCiro = Number(r.onceki_ciro ?? 0);
  const sonFatura = Number(r.son_fatura ?? 0);
  const sonMusteri = Number(r.son_musteri ?? 0);
  const oncekiMusteri = Number(r.onceki_musteri ?? 0);
  const sonAdet = Number(r.son_adet ?? 0);
  const oncekiAdet = Number(r.onceki_adet ?? 0);
  const topGrupCiro = Number(r.top_grup_ciro ?? 0);
  const detayTotalCiro = Number(r.detay_total_ciro ?? 0);
  const sepet = sonFatura > 0 ? sonCiro / sonFatura : 0;
  // Pay yüzdesi detay-tabanına göre (DBLNETFIYAT*DBLMIKTAR), faturanın
  // DBLNETTUTAR'ına değil; ikisi farklı seviyeler.
  const topGrupPct = detayTotalCiro > 0 ? (topGrupCiro / detayTotalCiro) * 100 : 0;

  // Birim-bağımlı KPI seçimi — 9LE modunda Ciro yerine Hacim primary olur.
  const isVolume = unit === "9le";
  // md6: KPI şeridinin İLK kartı her zaman Hacim (70cl). İkinci kart TL modda
  // Net Ciro, 9LE modda toplam fatura. Birim etiketi tenant'tan (wietnauer "70cl").
  const volShort = getTenantConfig().volume.short;
  const isEn = locale === "en";
  // Sayılar/₺/birim token'ları (70cl, 9L) AYNI kalır — yalnız kelimeler
  // değişir. Demo tenant'ın "ad" (adet) kısaltması EN'de "units" olur;
  // diğer tenant'ların birim kısaltmaları (örn. wietnauer "70cl") olduğu
  // gibi kalır (zaten dile bağlı değil).
  const volShortDisplay = isEn && volShort === "ad" ? "units" : volShort;
  /** TR/EN metin seçici — kısa kullanım için. */
  const t = (tr: string, en: string) => (isEn ? en : tr);

  // md1 — etiketler ARTIK sabit "30 gün" değil, seçili periodDays'i yansıtır
  // (aksi halde 90/180/365 günlük veriye "Son 30 gün" yazmak yanıltıcı olurdu).
  const pdTr = `${periodDays} gün`;
  const pdEn = `${periodDays}d`;
  const pdShortTr = `${periodDays}g`;

  return [
    {
      id: "hacim",
      label: isEn
        ? `Total Volume (${volShortDisplay}) · ${pdEn}`
        : `Toplam Hacim (${volShort}) · ${pdTr}`,
      value: sonAdet,
      format: "count",
      unit: volShort,
      delta:
        oncekiAdet > 0
          ? ((sonAdet - oncekiAdet) / oncekiAdet) * 100
          : (null as never),
      deltaSub:
        oncekiAdet > 0
          ? isEn
            ? `vs prev ${pdEn} (${Math.round(oncekiAdet).toLocaleString("tr-TR")} ${volShortDisplay})`
            : `vs önceki ${pdShortTr} (${Math.round(oncekiAdet).toLocaleString("tr-TR")} ${volShort})`
          : t("geçmiş veri yok", "no prior data"),
    },
    // İkinci KPI — TL modda Net Ciro, 9LE modda toplam fatura (hacim yukarıda).
    isVolume
      ? {
          id: "fatura",
          label: t(`Toplam Fatura · ${pdTr}`, `Total Invoices · ${pdEn}`),
          value: sonFatura,
          format: "count" as const,
          delta:
            r.onceki_fatura != null && Number(r.onceki_fatura) > 0
              ? ((sonFatura - Number(r.onceki_fatura)) /
                  Number(r.onceki_fatura)) *
                100
              : (null as never),
          deltaSub: isEn
            ? `${sonFatura.toLocaleString("tr-TR")} invoices`
            : `${sonFatura.toLocaleString("tr-TR")} fatura`,
        }
      : {
          id: "ciro",
          label: t(`Toplam Net Ciro · ${pdTr}`, `Total Net Revenue · ${pdEn}`),
          value: sonCiro,
          format: "compact" as const,
          unit: "₺",
          delta:
            oncekiCiro > 0
              ? ((sonCiro - oncekiCiro) / oncekiCiro) * 100
              : (null as never),
          deltaSub:
            oncekiCiro > 0
              ? isEn
                ? `vs prev ${pdEn} (${formatCompact(oncekiCiro)} ₺)`
                : `vs önceki ${pdShortTr} (${formatCompact(oncekiCiro)} ₺)`
              : t("geçmiş veri yok", "no prior data"),
        },
    {
      id: "top_marka",
      label: t(`Top Marka Payı · ${pdTr}`, `Top Brand Share · ${pdEn}`),
      value: topGrupPct,
      format: "percent",
      // Görsel tutarlılık için top grup'un proportional fatura değerini göster
      // (detay tabanı yerine fatura tabanı): son toplam × pay yüzdesi. Birim
      // global toggle'ı takip eder — hacim modunda hacim (70cl), TL modunda ₺.
      // Marka adı (r.top_grup_ad) veri değeri — çevrilmez, TR/EN aynı.
      deltaSub: `${(r.top_grup_ad as string) ?? "—"} (${formatCompact((isVolume ? sonAdet : sonCiro) * (topGrupPct / 100))} ${isVolume ? volShort : "₺"})`,
    },
    {
      id: "musteri",
      label: t(`Aktif Satış Noktası · ${pdTr}`, `Active Outlets · ${pdEn}`),
      value: sonMusteri,
      format: "count",
      delta: oncekiMusteri > 0
        ? ((sonMusteri - oncekiMusteri) / oncekiMusteri) * 100
        : null as never,
      deltaSub: oncekiMusteri > 0
        ? isEn
          ? `${sonMusteri - oncekiMusteri >= 0 ? "+" : ""}${(sonMusteri - oncekiMusteri).toLocaleString("tr-TR")} vs prev ${pdEn}`
          : `${sonMusteri - oncekiMusteri >= 0 ? "+" : ""}${(sonMusteri - oncekiMusteri).toLocaleString("tr-TR")} vs önceki ${pdShortTr}`
        : t("geçmiş veri yok", "no prior data"),
    },
    isVolume
      ? {
          id: "sepet",
          label: t(`Fatura başına ${volShort} · ${pdTr}`, `${volShortDisplay} per Invoice · ${pdEn}`),
          value: sonFatura > 0 ? Math.round((sonAdet / sonFatura) * 10) / 10 : 0,
          format: "count" as const,
          unit: volShort,
          deltaSub: isEn
            ? `${sonFatura.toLocaleString("tr-TR")} invoices basis`
            : `${sonFatura.toLocaleString("tr-TR")} fatura üzerinden`,
        }
      : {
          id: "sepet",
          label: t(`Ortalama Sepet · ${pdTr}`, `Avg. Basket · ${pdEn}`),
          value: Math.round(sepet),
          format: "currency" as const,
          unit: "₺",
          deltaSub: isEn
            ? `${sonFatura.toLocaleString("tr-TR")} invoices basis`
            : `${sonFatura.toLocaleString("tr-TR")} fatura üzerinden`,
        },
  ];
}

// ---------------------------------------------------------------------------
// Bölge bazlı ciro + YoY (harita için)
//
// TBLDIST.TXTGRUP → TBLDISTGRUP.TXTKOD üzerinden distribütör bölgesini çekiyor.
// Bu mockup'taki "İstanbul Avrupa / Anadolu / Marmara / Ege ..." gibi gerçek
// dağıtım bölgesi ayrımına denk düşer; şehir kullanmaktan daha doğru çünkü
// distribütör network'ü zaten bölgeye atanmış.
// ---------------------------------------------------------------------------

async function fetchRegions(
  unit: ValueUnit,
  distClause: string,
  periodDays: number = DEFAULT_PERIOD_DAYS,
  cq: CubeQ = null,
): Promise<KomutaRegionRow[]> {
  // /map sayfası ile tutarlılık için şehir-bazlı agregasyon. TBLDISTGRUP
  // (bayi grubu adı) yerine TBLMUSTERI.TXTSEHIR (müşterinin şehri) → klasik
  // 7 bölge mapping'i yapıyoruz. Kaynak: data/geo/tr-province-region.json.
  //
  // Avantaj: Pernod'un Doğu Anadolu bayi grubu olmasa bile Van/Erzurum'daki
  // müşteriler "Doğu Anadolu"ya doğru agregat olur. Alias hack'i yok,
  // resmi 81 il → 8 bölge eşlemesi tek master üzerinden.
  //
  // md1: "onceki" YoY penceresi (geçen yılın AYNI UZUNLUKTAKİ dönemi) "son"
  // ile aynı genişliği (periodDays) taşır — aksi halde deltaPct farklı
  // uzunluktaki iki toplamı bölerdi (bkz. `periodWindows`).
  const pw = periodWindows(periodDays);
  const valueExpr = unitValueExpr(unit, {
    faturaTL: "f.DBLNETTUTAR",
    miktarAlias: "d9.DBLMIKTAR",
    eksahaAlias: "ue.TXTEKSAHAACIKLAMA",
    urunAlias: "u",
  });
  const joins = unit9leJoins(unit, { detayAlias: "d9", faturaAlias: "f" });
  const sql = `
    WITH son AS (
      SELECT
        m.TXTSEHIR         AS sehir,
        ${valueExpr}       AS ciro
      FROM dbo.TBLMSDFATURA f
      INNER JOIN dbo.TBLMUSTERI m ON m.LNGKOD = f.LNGMUSTERIKOD
      ${joins}
      WHERE f.BYTTUR = 0 AND f.BYTDURUM = 0
        AND f.TRHISLEMTARIHI >= DATEADD(day, ${pw.son.lower}, ${sqlNow()})${factYearClause("f", `DATEADD(day, ${pw.son.lower}, ${sqlNow()})`)}
        AND f.TRHISLEMTARIHI <  DATEADD(day, ${pw.son.upper}, ${sqlNow()})
        AND m.TXTSEHIR IS NOT NULL
        ${distClause}
      GROUP BY m.TXTSEHIR
    ),
    onceki AS (
      SELECT
        m.TXTSEHIR         AS sehir,
        ${valueExpr}       AS ciro
      FROM dbo.TBLMSDFATURA f
      INNER JOIN dbo.TBLMUSTERI m ON m.LNGKOD = f.LNGMUSTERIKOD
      ${joins}
      WHERE f.BYTTUR = 0 AND f.BYTDURUM = 0
        AND f.TRHISLEMTARIHI >= DATEADD(day, ${pw.yoy.lower}, ${sqlNow()})${factYearClause("f", `DATEADD(day, ${pw.yoy.lower}, ${sqlNow()})`)}
        AND f.TRHISLEMTARIHI <  DATEADD(day, ${pw.yoy.upper}, ${sqlNow()})
        AND m.TXTSEHIR IS NOT NULL
        ${distClause}
      GROUP BY m.TXTSEHIR
    )
    SELECT
      COALESCE(s.sehir, o.sehir) AS sehir,
      ISNULL(s.ciro, 0)          AS ciro,
      ISNULL(o.ciro, 0)          AS ciroPrev
    FROM son s
    FULL OUTER JOIN onceki o ON o.sehir = s.sehir
    ORDER BY ISNULL(s.ciro, 0) DESC
  `;
  const out = useCube(cq, "regions") ? { rows: cq.regions() } : await runReadOnly(sql, { limit: 200, timeoutMs: 60_000 });

  // Şehirleri klasik 7 bölgeye + Kıbrıs'a topla. Master JSON il adlarını
  // diacritic-strip normalize ile saklıyor (İSTANBUL → ISTANBUL); o yüzden
  // burada da normalizeProvince ile arıyoruz.
  const master = await loadRegionMaster();
  type CityAgg = { sehir: string; sehirNorm: string; ciro: number; ciroPrev: number };
  type Agg = {
    ciro: number;
    ciroPrev: number;
    sehirler: Set<string>;
    cities: Map<string, CityAgg>; // key = sehirNorm
  };
  const byRegion = new Map<string, Agg>();
  // 8 bölgenin hepsini önceden seed et — sıfır cirolu bölge bile sonuçta
  // bulunsun. Harita "veri yok" olarak gösterebilir.
  for (const region of master.byRegion.keys()) {
    byRegion.set(region, {
      ciro: 0,
      ciroPrev: 0,
      sehirler: new Set(),
      cities: new Map(),
    });
  }
  const unmatched = new Set<string>();
  for (const r of out.rows) {
    const sehir = String(r.sehir ?? "").trim();
    if (!sehir) continue;
    const rawNorm = normalizeProvince(sehir);
    const info = master.byProvince.get(rawNorm);
    if (!info) {
      unmatched.add(sehir);
      continue;
    }
    // ALIAS → KANONİK (geojson'da olan) — örn. "AFYONKARAHISAR" → "AFYON"
    const norm = canonicalProvince(rawNorm);
    const agg = byRegion.get(info.region)!;
    const ciro = Number(r.ciro ?? 0);
    const ciroPrev = Number(r.ciroPrev ?? 0);
    agg.ciro += ciro;
    agg.ciroPrev += ciroPrev;
    agg.sehirler.add(sehir);
    // Per-city kırılımı sakla — kanonik isimle merge
    const existing = agg.cities.get(norm);
    if (existing) {
      existing.ciro += ciro;
      existing.ciroPrev += ciroPrev;
    } else {
      agg.cities.set(norm, { sehir, sehirNorm: norm, ciro, ciroPrev });
    }
  }
  if (unmatched.size > 0) {
    console.warn(
      `[komuta regions] ${unmatched.size} eşleşmeyen şehir (master JSON'a eklenmeli):`,
      Array.from(unmatched).slice(0, 20).join(", "),
    );
  }

  return Array.from(byRegion.entries())
    .map(([bolge, agg]) => {
      const info = master.byRegion.get(bolge)!;
      const deltaPct =
        agg.ciroPrev > 0 ? ((agg.ciro - agg.ciroPrev) / agg.ciroPrev) * 100 : null;
      const cities = Array.from(agg.cities.values())
        .map((c) => ({
          sehir: c.sehir,
          sehirNorm: c.sehirNorm,
          ciro: c.ciro,
          ciroPrev: c.ciroPrev,
          deltaPct:
            c.ciroPrev > 0 ? ((c.ciro - c.ciroPrev) / c.ciroPrev) * 100 : null,
        }))
        .sort((a, b) => b.ciro - a.ciro);
      return {
        bolge,
        ciro: agg.ciro,
        ciroPrev: agg.ciroPrev,
        deltaPct,
        color: info.color,
        sehirler: Array.from(agg.sehirler).sort(),
        cities,
      };
    })
    .sort((a, b) => b.ciro - a.ciro);
}

// ---------------------------------------------------------------------------
// Kanal Mix — müşteri grup bazında kırılım (HORECA / Off-trade / Otel vs.)
// TBLMSDFATURA → TBLMUSTERI.TXTGRUPKOD → TBLMUSTERIGRUP.TXTAD
// ---------------------------------------------------------------------------

const CHANNEL_COLORS = ["#d4a857", "#58a6ff", "#c084fc", "#3fb950", "#f0c674"];

async function fetchChannels(
  unit: ValueUnit,
  distClause: string,
  periodDays: number = DEFAULT_PERIOD_DAYS,
  cq: CubeQ = null,
): Promise<KomutaChannelSlice[]> {
  const pw = periodWindows(periodDays);
  const valueExpr = unitValueExpr(unit, {
    faturaTL: "f.DBLNETTUTAR",
    miktarAlias: "d9.DBLMIKTAR",
    eksahaAlias: "ue.TXTEKSAHAACIKLAMA",
    urunAlias: "u",
  });
  const joins = unit9leJoins(unit, { detayAlias: "d9", faturaAlias: "f" });
  // md1: seçili dönem (periodDays) — müşteri grubuna göre Top 5 kanal
  const sql = `
    SELECT TOP 5
      ISNULL(NULLIF(LTRIM(RTRIM(g.TXTAD)), ''), '(Grupsuz)') AS ad,
      ISNULL(${valueExpr}, 0) AS ciro
    FROM dbo.TBLMSDFATURA f
    INNER JOIN dbo.TBLMUSTERI m ON m.LNGKOD = f.LNGMUSTERIKOD
    LEFT JOIN dbo.TBLMUSTERIGRUP g ON g.TXTKOD = m.TXTGRUPKOD
    ${joins}
    WHERE f.BYTTUR = 0 AND f.BYTDURUM = 0
      AND m.BYTDURUM = 0
      AND f.TRHISLEMTARIHI >= DATEADD(day, ${pw.son.lower}, ${sqlNow()})${factYearClause("f", `DATEADD(day, ${pw.son.lower}, ${sqlNow()})`)}
      AND f.TRHISLEMTARIHI <  DATEADD(day, ${pw.son.upper}, ${sqlNow()})
      ${distClause}
    GROUP BY ISNULL(NULLIF(LTRIM(RTRIM(g.TXTAD)), ''), '(Grupsuz)')
    ORDER BY ciro DESC
  `;
  const cubeCh = useCube(cq, "channels") ? cq.channels() : null;
  const out = cubeCh ? { rows: cubeCh.rows } : await runReadOnly(sql, { limit: 5, timeoutMs: 30_000 });

  // Toplam — yüzde hesabı için (tüm müşteri grupları, top 5 dışındakiler dahil)
  const totSql = `
    SELECT ISNULL(${valueExpr}, 0) AS tot
    FROM dbo.TBLMSDFATURA f
    INNER JOIN dbo.TBLMUSTERI m ON m.LNGKOD = f.LNGMUSTERIKOD
    ${joins}
    WHERE f.BYTTUR = 0 AND f.BYTDURUM = 0
      AND m.BYTDURUM = 0
      AND f.TRHISLEMTARIHI >= DATEADD(day, ${pw.son.lower}, ${sqlNow()})${factYearClause("f", `DATEADD(day, ${pw.son.lower}, ${sqlNow()})`)}
      AND f.TRHISLEMTARIHI <  DATEADD(day, ${pw.son.upper}, ${sqlNow()})
      ${distClause}
  `;
  const totOut = cubeCh ? { rows: [{ tot: cubeCh.total }] } : await runReadOnly(totSql, { limit: 1, timeoutMs: 20_000 });
  const total = Number((totOut.rows[0] ?? { tot: 0 }).tot ?? 0);

  return out.rows.map((r, i) => {
    const ciro = Number(r.ciro ?? 0);
    return {
      name: String(r.ad ?? ""),
      ciro,
      pct: total > 0 ? (ciro / total) * 100 : 0,
      color: CHANNEL_COLORS[i] ?? "#8b949e",
    };
  });
}

// ---------------------------------------------------------------------------
// 12 aylık kanal (müşteri grubu) kırılımı — stacked bar chart için
// ---------------------------------------------------------------------------

/**
 * Son 12 ay × top kanallar matrisi. Top 5 kanal listelenir; kalan tüm
 * gruplar "Diğer" altında toplanır (long-tail'in chart legend'ı şişirmesin).
 *
 * Hesap kaynağı:
 *   - Tablo: TBLMSDFATURA × TBLMUSTERI × TBLMUSTERIGRUP
 *   - Pencere: son 12 ay (DATEADD(month,-12, GETDATE()))
 *   - Baz: SUM(DBLNETTUTAR), BYTTUR=0 AND BYTDURUM=0, m.BYTDURUM=0
 *   - Kanal: ISNULL(NULLIF(LTRIM(RTRIM(g.TXTAD)),''),'(Grupsuz)')
 */
async function fetchChannelMonthly(unit: ValueUnit, distClause: string, cq: CubeQ = null): Promise<KomutaChannelMonthlyRow[]> {
  const rowExpr = unit === "9le"
    ? `d9.DBLMIKTAR * COALESCE(TRY_CONVERT(decimal(18,8), ue.TXTEKSAHAACIKLAMA), ISNULL(u.DBLLITRE, 0) / ${vd()})`
    : "f.DBLNETTUTAR";
  const joins = unit9leJoins(unit, { detayAlias: "d9", faturaAlias: "f" });
  const sql = `
    WITH base AS (
      SELECT
        DATEPART(year,  f.TRHISLEMTARIHI) AS yil,
        DATEPART(month, f.TRHISLEMTARIHI) AS ay,
        ISNULL(NULLIF(LTRIM(RTRIM(g.TXTAD)), ''), '(Grupsuz)') AS kanal,
        ${rowExpr} AS tutar
      FROM dbo.TBLMSDFATURA f
      INNER JOIN dbo.TBLMUSTERI m ON m.LNGKOD = f.LNGMUSTERIKOD
      LEFT JOIN dbo.TBLMUSTERIGRUP g ON g.TXTKOD = m.TXTGRUPKOD
      ${joins}
      WHERE f.BYTTUR = 0 AND f.BYTDURUM = 0
        AND m.BYTDURUM = 0
        AND f.TRHISLEMTARIHI >= DATEADD(month, -12, ${sqlNow()})${factYearClause("f", `DATEADD(month, -12, ${sqlNow()})`)}
        ${distClause}
    ),
    top_kanal AS (
      SELECT TOP 5 kanal, SUM(tutar) AS toplam
      FROM base
      GROUP BY kanal
      ORDER BY toplam DESC
    )
    SELECT
      b.yil,
      b.ay,
      CASE WHEN tk.kanal IS NOT NULL THEN b.kanal ELSE 'Diğer' END AS kanal,
      SUM(b.tutar) AS ciro
    FROM base b
    LEFT JOIN top_kanal tk ON tk.kanal = b.kanal
    GROUP BY b.yil, b.ay,
             CASE WHEN tk.kanal IS NOT NULL THEN b.kanal ELSE 'Diğer' END
    ORDER BY b.yil, b.ay
  `;
  const out = useCube(cq, "channelMonthly") ? { rows: cq.channelMonthly() } : await runReadOnly(sql, { limit: 200, timeoutMs: 30_000 });
  const monthsTR = [
    "Oca", "Şub", "Mar", "Nis", "May", "Haz",
    "Tem", "Ağu", "Eyl", "Eki", "Kas", "Ara",
  ];
  return out.rows.map((r) => {
    const yil = Number(r.yil);
    const ay = Number(r.ay);
    return {
      yyyymm: `${yil}-${String(ay).padStart(2, "0")}`,
      ay: monthsTR[ay - 1] ?? "?",
      kanal: String(r.kanal ?? "(Grupsuz)"),
      ciro: Number(r.ciro ?? 0),
    };
  });
}

// ---------------------------------------------------------------------------
// 12 aylık Pernod Müşteri Tipi (kanal) kırılımı — Univera ek-saha tabanlı.
// ---------------------------------------------------------------------------
//
// Pernod'un gerçek kanal segmentasyonu TBLMUSTERIGRUP'tan değil,
// TBLEKSAHATANIMLAMA "Müşteri Tipi" (LNGTAKIPKOD=8) ek sahasından geliyor.
// Her müşterinin TBLMUSTERIEKSAHA satırı saha kodu '8' altında nümerik
// seçenek kodu (1..9) tutar; TBLEKSAHASECENEK aynı LNGTAKIPKOD ile lookup
// edilince "Perakende / On Trade / Otel / Tali Bayi / OPA..." adına çevrilir.
//
// SQL kaynağı:
//   TBLMSDFATURA × TBLMUSTERI × TBLMUSTERIEKSAHA(LNGEKSAHAKODU=8) × TBLEKSAHASECENEK(LNGTAKIPKOD=8, LNGKOD=value)
//
// Pencere: son 12 ay. Müşterinin Müşteri Tipi sahası boşsa "(Tanımsız)"
// fallback kategorisine düşer.
async function fetchChannelByCustomerType(unit: ValueUnit, distClause: string, cq: CubeQ = null): Promise<KomutaChannelMonthlyRow[]> {
  const rowExpr = unit === "9le"
    ? `d9.DBLMIKTAR * COALESCE(TRY_CONVERT(decimal(18,8), ue.TXTEKSAHAACIKLAMA), ISNULL(u.DBLLITRE, 0) / ${vd()})`
    : "f.DBLNETTUTAR";
  const joins = unit9leJoins(unit, { detayAlias: "d9", faturaAlias: "f" });
  const kirilimMeta = getCustomerBreakdownMeta();
  const sql = `
    WITH base AS (
      SELECT
        DATEPART(year,  f.TRHISLEMTARIHI) AS yil,
        DATEPART(month, f.TRHISLEMTARIHI) AS ay,
        ${customerBreakdownLabelExpr(kirilimMeta, "kanal")},
        ${rowExpr} AS tutar
      FROM dbo.TBLMSDFATURA f
      INNER JOIN dbo.TBLMUSTERI m ON m.LNGKOD = f.LNGMUSTERIKOD
      -- md34: Müşteri Grup Kırılımı (Premium/Prestige/Standart…) — eski
      -- ek-saha(8) müşteri tipi yerine. Tablo/kolon tenant config'ten
      -- (resolveIdentifier doğrulamalı — Faz 0 C1).
      ${customerBreakdownJoin(kirilimMeta)}
      ${joins}
      WHERE f.BYTTUR = 0 AND f.BYTDURUM = 0
        AND m.BYTDURUM = 0
        AND f.TRHISLEMTARIHI >= DATEADD(month, -12, ${sqlNow()})${factYearClause("f", `DATEADD(month, -12, ${sqlNow()})`)}
        ${distClause}
    ),
    top_kanal AS (
      SELECT TOP 7 kanal, SUM(tutar) AS toplam
      FROM base
      GROUP BY kanal
      ORDER BY toplam DESC
    )
    SELECT
      b.yil,
      b.ay,
      CASE WHEN tk.kanal IS NOT NULL THEN b.kanal ELSE 'Diğer' END AS kanal,
      SUM(b.tutar) AS ciro
    FROM base b
    LEFT JOIN top_kanal tk ON tk.kanal = b.kanal
    GROUP BY b.yil, b.ay,
             CASE WHEN tk.kanal IS NOT NULL THEN b.kanal ELSE 'Diğer' END
    ORDER BY b.yil, b.ay
  `;
  const out = useCube(cq, "channelByType") ? { rows: cq.channelByType() } : await runReadOnly(sql, { limit: 250, timeoutMs: 45_000 });
  const monthsTR = [
    "Oca", "Şub", "Mar", "Nis", "May", "Haz",
    "Tem", "Ağu", "Eyl", "Eki", "Kas", "Ara",
  ];
  return out.rows.map((r) => {
    const yil = Number(r.yil);
    const ay = Number(r.ay);
    return {
      yyyymm: `${yil}-${String(ay).padStart(2, "0")}`,
      ay: monthsTR[ay - 1] ?? "?",
      kanal: String(r.kanal ?? "(Tanımsız)"),
      ciro: Number(r.ciro ?? 0),
    };
  });
}

// ---------------------------------------------------------------------------
// 12 aylık trend
// ---------------------------------------------------------------------------

async function fetchMonthlyTrend(unit: ValueUnit, distClause: string, cq: CubeQ = null): Promise<KomutaMonthlyBar[]> {
  const valueExpr = unitValueExpr(unit, {
    faturaTL: "f.DBLNETTUTAR",
    miktarAlias: "d9.DBLMIKTAR",
    eksahaAlias: "ue.TXTEKSAHAACIKLAMA",
    urunAlias: "u",
  });
  const joins = unit9leJoins(unit, { detayAlias: "d9", faturaAlias: "f" });
  // Son 24 ay: 12 ay current + 12 ay önceki (geçen yıl hizalı kıyas için)
  const sql = `
    SELECT
      DATEPART(year, f.TRHISLEMTARIHI)  AS yil,
      DATEPART(month, f.TRHISLEMTARIHI) AS ay,
      ISNULL(${valueExpr}, 0)           AS ciro
    FROM dbo.TBLMSDFATURA f
    ${joins}
    WHERE f.BYTTUR = 0 AND f.BYTDURUM = 0
      AND f.TRHISLEMTARIHI >= DATEADD(month, -24, ${sqlNow()})${factYearClause("f", `DATEADD(month, -24, ${sqlNow()})`)}
      ${distClause}
    GROUP BY DATEPART(year, f.TRHISLEMTARIHI), DATEPART(month, f.TRHISLEMTARIHI)
    ORDER BY yil, ay
  `;
  const out = useCube(cq, "monthlyTrend") ? { rows: cq.monthlyTrend() } : await runReadOnly(sql, { limit: 30, timeoutMs: 30_000 });
  const monthsTR = ["Oca", "Şub", "Mar", "Nis", "May", "Haz", "Tem", "Ağu", "Eyl", "Eki", "Kas", "Ara"];
  const today = currentDate();

  // yyyymm -> ciro map (tüm 24 ay)
  const byKey = new Map<string, number>();
  for (const r of out.rows) {
    const yil = Number(r.yil);
    const ay = Number(r.ay);
    const key = `${yil}-${String(ay).padStart(2, "0")}`;
    byKey.set(key, Number(r.ciro ?? 0));
  }

  // Son 12 ay listesi (bugünden 12 ay önceye)
  const result: KomutaMonthlyBar[] = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(today.getFullYear(), today.getMonth() - i, 1);
    const yil = d.getFullYear();
    const ay = d.getMonth() + 1;
    const key = `${yil}-${String(ay).padStart(2, "0")}`;
    const prevKey = `${yil - 1}-${String(ay).padStart(2, "0")}`;
    result.push({
      yyyymm: key,
      ay: monthsTR[ay - 1] ?? "",
      ciro: byKey.get(key) ?? 0,
      ciroPrev: byKey.has(prevKey) ? (byKey.get(prevKey) ?? 0) : null,
      // Yaklaşık Ramazan ayı tespiti
      isRamazan:
        (yil === 2026 && ay === 3) ||
        (yil === 2025 && ay === 3) ||
        (yil === 2024 && (ay === 3 || ay === 4)),
      isCurrent: yil === today.getFullYear() && ay === today.getMonth() + 1,
      isSummer: ay >= 6 && ay <= 9, // Haziran–Eylül turistik sezon
    });
  }
  return result;
}

// ---------------------------------------------------------------------------
// Yaklaşan takvim olayı (calendar.json'dan)
// ---------------------------------------------------------------------------

async function fetchUpcomingEvent(): Promise<KomutaUpcomingEvent | null> {
  // Calendar import in this module would create a cycle; just read JSON.
  const path = await import("node:path");
  const fs = await import("node:fs/promises");
  const { fileURLToPath } = await import("node:url");
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(__dirname, "../../..");
  const today = currentDate();
  const calFile = path.join(repoRoot, "data/calendar", `tr-${today.getFullYear()}.json`);
  let cal: { events: Array<{ date: string; name: string; kind: string }> };
  try {
    const raw = await fs.readFile(calFile, "utf-8");
    cal = JSON.parse(raw);
  } catch {
    return null;
  }

  const todayStr = today.toISOString().slice(0, 10);
  const horizonMs = 30 * 86_400_000;
  const horizon = new Date(today.getTime() + horizonMs).toISOString().slice(0, 10);

  // Önümüzdeki 30 günde bayram/milli/okul; maaş günleri filtrelenir
  const upcoming = cal.events
    .filter((e) => e.date >= todayStr && e.date <= horizon)
    .filter((e) => e.kind === "dini" || e.kind === "milli" || e.kind === "okul")
    .sort((a, b) => a.date.localeCompare(b.date))[0];

  if (!upcoming) return null;
  const daysAhead = Math.ceil(
    (new Date(upcoming.date).getTime() - today.getTime()) / 86_400_000,
  );
  return {
    name: upcoming.name,
    date: upcoming.date,
    daysAhead,
    kind: upcoming.kind,
  };
}

// ---------------------------------------------------------------------------
// Dönem bazında fatura/detay oranları — DBLNETFIYAT*DBLMIKTAR (detay) ve
// f.DBLNETTUTAR (fatura) farklı tabanda olduğu için, ürün grubu kırılımındaki
// TL değerlerini fatura tabanına çevirmek için scale factor lazım.
// Her dönem için ayrı scale çünkü ürün mix'i ve KDV/ÖTV payı dönemler arasında
// değişebilir.
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// 9LE / TL ortak SQL fragment helper'ları
// ---------------------------------------------------------------------------
//
// Tüm Komuta fetcher'ları unit'e göre TL ciro veya 9LE hacim hesaplar.
// SUM ifadesi ve gerektiğinde detay JOIN'leri inject edilir.
//
// 9LE formülü: SUM(detay.DBLMIKTAR × 9-litre-çarpanı)
//   Çarpan: TBLURUNEKSAHA saha 26 ("9 LT Değer") değeri varsa onu kullan,
//   yoksa fallback DBLLITRE / 9. Bu Pernod'un resmi formülü.
//
// TL formülü: SUM(fatura.DBLNETTUTAR) (fatura toplam) veya SUM(detay.DBLNETFIYAT)
//   (detay-bazlı). Hangi alias kullanıldığını fetcher belirtir.

/** 9LE çarpan ifadesi — detay (`bd` veya `dd` veya `d`) + ürün (`u`) +
 *  ek saha (`ue`) alias'ları halihazırda JOIN'lenmiş olmalı. */
/** Hacim böleni (tenant): Pernod 9LE→9, Wietnauer 70cl→1 (DBLLITRE zaten 70cl-eşdeğeri). md7. */
function vd(): string { return String(getTenantConfig().volume.divisor ?? 9); }

// `getBrandTableMeta()` (bu dosyanın eski `tenant.brandTable` hardcoded enum
// guard'ı) Faz B'de kaldırıldı — tek çağıran (`fetchCustomerTypeBrand`) artık
// doğrudan `getProductBreakdownMeta()` (→ `resolveProductBreakdown`, `tenant/
// identifier.ts`) çağırıyor; admin panel override'ı bu sink'te de etkili olur.

function unitValueExpr(unit: ValueUnit, opts: {
  /** Fatura toplam alias'ı (örn. `f.DBLNETTUTAR`) — TL modunda kullanılır. */
  faturaTL?: string;
  /** Detay-bazlı TL ifadesi (örn. `dd.DBLNETFIYAT`) — TL modunda alternatif. */
  detayTL?: string;
  /** Detay miktar alias'ı (örn. `dd.DBLMIKTAR`) — 9LE için zorunlu. */
  miktarAlias: string;
  /** Ek saha alias'ı (örn. `ue.TXTEKSAHAACIKLAMA`). 9LE için zorunlu. */
  eksahaAlias: string;
  /** TBLURUN alias'ı (DBLLITRE fallback için). */
  urunAlias: string;
}): string {
  if (unit === "9le") {
    return `SUM(${opts.miktarAlias} * COALESCE(TRY_CONVERT(decimal(18,8), ${opts.eksahaAlias}), ISNULL(${opts.urunAlias}.DBLLITRE, 0) / ${vd()}))`;
  }
  // TL — fatura tabanı tercih edilir; verilmemişse detay TL alternatifi
  if (opts.faturaTL) return `SUM(${opts.faturaTL})`;
  if (opts.detayTL) return `SUM(${opts.detayTL})`;
  return "0";
}

/** 9LE hesabı için detay+ürün+eksaha JOIN'lerinin SQL fragment'ı.
 *  Sadece unit=9le iken döner; TL modunda boş string. */
function unit9leJoins(unit: ValueUnit, opts: {
  detayAlias: string;
  faturaAlias: string;
}): string {
  if (unit !== "9le") return "";
  const d = opts.detayAlias;
  const f = opts.faturaAlias;
  return `
    INNER JOIN dbo.TBLMSDBELGEDETAY ${d}
      ON ${d}.LNGYIL = ${f}.LNGYIL
     AND ${d}.LNGFATURAKOD = ${f}.LNGBELGEKOD
     AND ${d}.LNGDISTKOD = ${f}.LNGDISTKOD
    INNER JOIN dbo.TBLURUN u ON u.LNGKOD = ${d}.LNGURUNKOD
    LEFT JOIN dbo.TBLURUNEKSAHA ue
      ON ue.LNGURUNREF = u.LNGKOD AND ue.LNGEKSAHAKODU = 26
  `;
}

type PeriodScales = {
  buAy: number;
  gecenAy: number;
  ucAyOnce: number;
  gecenYil: number;
  ikiYilOnce: number;
};

async function fetchPeriodScales(
  distClause: string,
  periodDays: number = DEFAULT_PERIOD_DAYS,
  cq: CubeQ = null,
): Promise<PeriodScales> {
  // md1: buAy/gecenAy/gecenYil/ikiYilOnce periodDays'e göre ölçeklenir —
  // bunlar Matrix/Portfolio'daki yüzdelik kıyaslara (yoyPct/twoYrPct) giren
  // fatura↔detay taban dönüştürme oranları, dolayısıyla AYNI pencere
  // genişliğinde hesaplanmaları gerekir (bkz. `periodWindows`). ucAyOnce
  // ("3 ay önce") HİÇBİR yüzdelik kıyasta kullanılmıyor (Matrix'te salt
  // bilgi kolonu) — genel-trend çapası olarak SABİT kalır.
  const pw = periodWindows(periodDays);
  const outer = pw.outerScanDays;
  const sql = `
    WITH fatura_per_period AS (
      SELECT
        SUM(CASE WHEN f.TRHISLEMTARIHI >= DATEADD(day, ${pw.son.lower}, ${sqlNow()}) THEN f.DBLNETTUTAR ELSE 0 END) AS bu_fat,
        SUM(CASE WHEN f.TRHISLEMTARIHI >= DATEADD(day, ${pw.onceki.lower}, ${sqlNow()}) AND f.TRHISLEMTARIHI < DATEADD(day, ${pw.onceki.upper}, ${sqlNow()}) THEN f.DBLNETTUTAR ELSE 0 END) AS gecen_ay_fat,
        SUM(CASE WHEN f.TRHISLEMTARIHI >= DATEADD(day, -120, ${sqlNow()}) AND f.TRHISLEMTARIHI < DATEADD(day, -90, ${sqlNow()}) THEN f.DBLNETTUTAR ELSE 0 END) AS uc_ay_fat,
        SUM(CASE WHEN f.TRHISLEMTARIHI >= DATEADD(day, ${pw.yoy.lower}, ${sqlNow()}) AND f.TRHISLEMTARIHI < DATEADD(day, ${pw.yoy.upper}, ${sqlNow()}) THEN f.DBLNETTUTAR ELSE 0 END) AS gecen_yil_fat,
        SUM(CASE WHEN f.TRHISLEMTARIHI >= DATEADD(day, ${pw.twoYr.lower}, ${sqlNow()}) AND f.TRHISLEMTARIHI < DATEADD(day, ${pw.twoYr.upper}, ${sqlNow()}) THEN f.DBLNETTUTAR ELSE 0 END) AS iki_yil_fat
      FROM dbo.TBLMSDFATURA f
      WHERE f.BYTTUR = 0 AND f.BYTDURUM = 0
        AND f.TRHISLEMTARIHI >= DATEADD(day, -${outer}, ${sqlNow()})${factYearClause("f", `DATEADD(day, -${outer}, ${sqlNow()})`)}
        AND f.TRHISLEMTARIHI <  DATEADD(day, 1, ${sqlNow()})
        ${distClause}
    ),
    detay_per_period AS (
      SELECT
        SUM(CASE WHEN f.TRHISLEMTARIHI >= DATEADD(day, ${pw.son.lower}, ${sqlNow()}) THEN d.DBLNETFIYAT ELSE 0 END) AS bu_det,
        SUM(CASE WHEN f.TRHISLEMTARIHI >= DATEADD(day, ${pw.onceki.lower}, ${sqlNow()}) AND f.TRHISLEMTARIHI < DATEADD(day, ${pw.onceki.upper}, ${sqlNow()}) THEN d.DBLNETFIYAT ELSE 0 END) AS gecen_ay_det,
        SUM(CASE WHEN f.TRHISLEMTARIHI >= DATEADD(day, -120, ${sqlNow()}) AND f.TRHISLEMTARIHI < DATEADD(day, -90, ${sqlNow()}) THEN d.DBLNETFIYAT ELSE 0 END) AS uc_ay_det,
        SUM(CASE WHEN f.TRHISLEMTARIHI >= DATEADD(day, ${pw.yoy.lower}, ${sqlNow()}) AND f.TRHISLEMTARIHI < DATEADD(day, ${pw.yoy.upper}, ${sqlNow()}) THEN d.DBLNETFIYAT ELSE 0 END) AS gecen_yil_det,
        SUM(CASE WHEN f.TRHISLEMTARIHI >= DATEADD(day, ${pw.twoYr.lower}, ${sqlNow()}) AND f.TRHISLEMTARIHI < DATEADD(day, ${pw.twoYr.upper}, ${sqlNow()}) THEN d.DBLNETFIYAT ELSE 0 END) AS iki_yil_det
      FROM dbo.TBLMSDFATURA f
      INNER JOIN dbo.TBLMSDBELGEDETAY d
        ON d.LNGYIL = f.LNGYIL
       AND d.LNGFATURAKOD = f.LNGBELGEKOD
       AND d.LNGDISTKOD = f.LNGDISTKOD
      WHERE f.BYTTUR = 0 AND f.BYTDURUM = 0
        AND f.TRHISLEMTARIHI >= DATEADD(day, -${outer}, ${sqlNow()})${factYearClause("f", `DATEADD(day, -${outer}, ${sqlNow()})`)}
        AND f.TRHISLEMTARIHI <  DATEADD(day, 1, ${sqlNow()})
        ${distClause}
    )
    SELECT
      fpp.bu_fat, dpp.bu_det,
      fpp.gecen_ay_fat, dpp.gecen_ay_det,
      fpp.uc_ay_fat, dpp.uc_ay_det,
      fpp.gecen_yil_fat, dpp.gecen_yil_det,
      fpp.iki_yil_fat, dpp.iki_yil_det
    FROM fatura_per_period fpp, detay_per_period dpp
  `;
  const out = useCube(cq, "scales") ? { rows: [cq.scales()] } : await runReadOnly(sql, { limit: 1, timeoutMs: 90_000 });
  const r = (out.rows[0] ?? {}) as Record<string, unknown>;
  const ratio = (fatura: unknown, detay: unknown): number => {
    const f = Number(fatura ?? 0);
    const d = Number(detay ?? 0);
    return d > 0 ? f / d : 1;
  };
  return {
    buAy: ratio(r.bu_fat, r.bu_det),
    gecenAy: ratio(r.gecen_ay_fat, r.gecen_ay_det),
    ucAyOnce: ratio(r.uc_ay_fat, r.uc_ay_det),
    gecenYil: ratio(r.gecen_yil_fat, r.gecen_yil_det),
    ikiYilOnce: ratio(r.iki_yil_fat, r.iki_yil_det),
  };
}

// ---------------------------------------------------------------------------
// Marka × Dönem Matrisi (top 8 ürün grubu × 5 dönem)
// ---------------------------------------------------------------------------

type MatrixPeriodAgg = {
  grup: string;
  buAy: number;
  gecenAy: number;
  ucAyOnce: number;
  gecenYil: number;
  ikiYilOnce: number;
};

function matrixTrend(yoyPct: number | null): KomutaMatrixRow["trend"] {
  if (yoyPct == null) return "flat";
  if (yoyPct >= 30) return "rocket";
  if (yoyPct >= 5) return "up";
  if (yoyPct <= -5) return "down";
  return "flat";
}

function toMatrixRow(
  g: MatrixPeriodAgg,
  tierMaster: TierMaster,
  opts: { isOther?: boolean; isTotal?: boolean } = {},
): KomutaMatrixRow {
  const yoyPct = g.gecenYil > 0 ? ((g.buAy - g.gecenYil) / g.gecenYil) * 100 : null;
  return {
    grup: g.grup,
    // "Diğer"/"Toplam" sentetik satırlar tek bir ürün grubunu temsil etmez —
    // tier sınıflandırması anlamsız, "value" varsayılanına düşer.
    tier: opts.isOther || opts.isTotal ? "value" : classifyTier(g.grup, tierMaster),
    buAy: g.buAy,
    gecenAy: g.gecenAy,
    ucAyOnce: g.ucAyOnce,
    gecenYil: g.gecenYil,
    ikiYilOnce: g.ikiYilOnce,
    yoyPct,
    trend: matrixTrend(yoyPct),
    ...(opts.isOther ? { isOther: true as const } : {}),
    ...(opts.isTotal ? { isTotal: true as const } : {}),
  };
}

/**
 * md16 — Top 8 ürün grubu + "Diğer" (Top-8 dışı kalanların toplamı) + dip
 * "Toplam" satırı. `fold-other.ts` deseni: tek SQL taraması (800g pencere)
 * TÜM ürün gruplarını döner (SQL'de TOP N yok); Top-8 seçimi + "Diğer"
 * katlama JS tarafında `foldOther()` ile yapılır (md17/md18'in SQL-UNION
 * deseninden farklı ama aynı sonucu üretir — burada tek pass yeterli çünkü
 * seçim kriteri [bu ay ciro] zaten aggregate sonucun bir sütunu).
 */
async function fetchMatrix(
  scales: PeriodScales,
  unit: ValueUnit,
  distClause: string,
  periodDays: number = DEFAULT_PERIOD_DAYS,
  cq: CubeQ = null,
): Promise<KomutaMatrixRow[]> {
  // Detay-bazlı per-row value — TL ise DBLNETFIYAT, 9LE ise DBLMIKTAR × çarpan.
  const rowExpr = unit === "9le"
    ? `d.DBLMIKTAR * COALESCE(TRY_CONVERT(decimal(18,8), ue.TXTEKSAHAACIKLAMA), ISNULL(u.DBLLITRE, 0) / ${vd()})`
    : "d.DBLNETFIYAT";
  const eksahaJoin = unit === "9le"
    ? "LEFT JOIN dbo.TBLURUNEKSAHA ue ON ue.LNGURUNREF = u.LNGKOD AND ue.LNGEKSAHAKODU = 26"
    : "";
  // md1: bu_ay/gecen_ay ("Bu Dönem"/"Önceki Dönem") + gecen_yil (yoyPct'nin
  // paydası — toMatrixRow) periodDays'e göre ölçeklenir. uc_ay_once/
  // iki_yil_once HİÇBİR yüzdelik hesaba girmiyor (salt görüntü kolonu) —
  // genel-trend çapası olarak SABİT kalır (bkz. `periodWindows` üstü not).
  const pw = periodWindows(periodDays);
  // Tek pass, periodDays'e göre büyüyen taban pencere: TÜM ürün grupları × 5
  // dönem. Top-8 + "Diğer" seçimi SQL'de değil JS'de (foldOther) yapılır.
  const sql = `
    WITH raw AS (
      SELECT
        COALESCE(g.TXTAD, u.TXTAD) AS grup,
        f.TRHISLEMTARIHI            AS tarih,
        ${rowExpr} AS satir
      FROM dbo.TBLMSDFATURA f
      INNER JOIN dbo.TBLMSDBELGEDETAY d
        ON d.LNGYIL = f.LNGYIL
       AND d.LNGFATURAKOD = f.LNGBELGEKOD
       AND d.LNGDISTKOD = f.LNGDISTKOD
      INNER JOIN dbo.TBLURUN u ON u.LNGKOD = d.LNGURUNKOD
      LEFT JOIN dbo.TBLURUNGRUP g
        ON g.TXTKOD = u.TXTURUNGRUPKOD
      ${eksahaJoin}
      WHERE f.BYTTUR = 0 AND f.BYTDURUM = 0
        AND f.TRHISLEMTARIHI >= DATEADD(day, -${pw.outerScanDays}, ${sqlNow()})${factYearClause("f", `DATEADD(day, -${pw.outerScanDays}, ${sqlNow()})`)}
        AND f.TRHISLEMTARIHI <  DATEADD(day, 1, ${sqlNow()})
        AND COALESCE(g.TXTAD, u.TXTAD) IS NOT NULL
        ${distClause}
    )
    SELECT
      grup,
      SUM(CASE WHEN tarih >= DATEADD(day, ${pw.son.lower}, ${sqlNow()})  THEN satir ELSE 0 END) AS bu_ay,
      SUM(CASE WHEN tarih >= DATEADD(day, ${pw.onceki.lower}, ${sqlNow()})  AND tarih < DATEADD(day, ${pw.onceki.upper}, ${sqlNow()}) THEN satir ELSE 0 END) AS gecen_ay,
      SUM(CASE WHEN tarih >= DATEADD(day, -120, ${sqlNow()}) AND tarih < DATEADD(day, -90, ${sqlNow()}) THEN satir ELSE 0 END) AS uc_ay_once,
      SUM(CASE WHEN tarih >= DATEADD(day, ${pw.yoy.lower}, ${sqlNow()}) AND tarih < DATEADD(day, ${pw.yoy.upper}, ${sqlNow()}) THEN satir ELSE 0 END) AS gecen_yil,
      SUM(CASE WHEN tarih >= DATEADD(day, -760, ${sqlNow()}) AND tarih < DATEADD(day, -730, ${sqlNow()}) THEN satir ELSE 0 END) AS iki_yil_once
    FROM raw
    GROUP BY grup
  `;
  const out = useCube(cq, "matrix") ? { rows: cq.matrix() } : await runReadOnly(sql, { limit: 500, timeoutMs: 90_000 });
  const tierMaster = await loadTierMaster();
  // PeriodScales sadece TL modunda anlamlı (detay DBLNETFIYAT → fatura
  // DBLNETTUTAR oranı). 9LE modunda her iki taraf zaten 9LE — scale=1.
  const scale = unit === "tl" ? scales : {
    buAy: 1, gecenAy: 1, ucAyOnce: 1, gecenYil: 1, ikiYilOnce: 1,
  };
  const all: MatrixPeriodAgg[] = out.rows.map((r) => ({
    grup: String(r.grup ?? ""),
    buAy: Number(r.bu_ay ?? 0) * scale.buAy,
    gecenAy: Number(r.gecen_ay ?? 0) * scale.gecenAy,
    ucAyOnce: Number(r.uc_ay_once ?? 0) * scale.ucAyOnce,
    gecenYil: Number(r.gecen_yil ?? 0) * scale.gecenYil,
    ikiYilOnce: Number(r.iki_yil_once ?? 0) * scale.ikiYilOnce,
  }));
  const sorted = [...all].sort((a, b) => b.buAy - a.buAy);

  const { rows: folded } = foldOther<MatrixPeriodAgg>(sorted, {
    keep: 8,
    other: (rest) => ({
      grup: "Diğer",
      buAy: sumBy(rest, (r) => r.buAy),
      gecenAy: sumBy(rest, (r) => r.gecenAy),
      ucAyOnce: sumBy(rest, (r) => r.ucAyOnce),
      gecenYil: sumBy(rest, (r) => r.gecenYil),
      ikiYilOnce: sumBy(rest, (r) => r.ikiYilOnce),
    }),
  });

  const rows = folded.map((g) => toMatrixRow(g, tierMaster, { isOther: g.grup === "Diğer" }));

  // Dip toplam satırı — Top-8 + "Diğer" toplamı (== tüm gruplar toplamı).
  const totalAgg: MatrixPeriodAgg = {
    grup: "Toplam",
    buAy: sumBy(all, (r) => r.buAy),
    gecenAy: sumBy(all, (r) => r.gecenAy),
    ucAyOnce: sumBy(all, (r) => r.ucAyOnce),
    gecenYil: sumBy(all, (r) => r.gecenYil),
    ikiYilOnce: sumBy(all, (r) => r.ikiYilOnce),
  };
  rows.push(toMatrixRow(totalAgg, tierMaster, { isTotal: true }));

  return rows;
}

// ---------------------------------------------------------------------------
// Bölge × Grup Heatmap (top 8 bölge × top 6 grup)
// ---------------------------------------------------------------------------

function heatmapBucket(yoyPct: number | null): KomutaHeatmapCell["bucket"] {
  if (yoyPct == null) return "flat";
  if (yoyPct >= 25) return "fire";
  if (yoyPct >= 10) return "hot";
  if (yoyPct >= 3) return "warm";
  if (yoyPct >= -3) return "flat";
  if (yoyPct >= -15) return "cool";
  return "cold";
}

async function fetchHeatmap(
  unit: ValueUnit,
  distClause: string,
  periodDays: number = DEFAULT_PERIOD_DAYS,
  cq: CubeQ = null,
): Promise<KomutaHeatmapRow[]> {
  // Top bölgeler ve top gruplar tespit edilir, sonra pivot.
  // dist_grup CTE: distribütör → coğrafi bölge eşlemesi. Kaynak tenant'a göre
  // TERS: Pernod TBLDISTGRUP(TXTGRUP)=bölge, Wietnauer TBLDISTEKGRUP(TXTEKGRUP)=bölge.
  const regionMeta = getRegionBreakdownMeta();
  // md1: bu panel TAMAMEN yoyPct'e (son vs onceki) dayanıyor (heatmapBucket) —
  // iki pencere AYNI genişlikte olmak ZORUNDA, aksi halde renk skalası (fire/
  // hot/cold) anlamsızlaşır. `onceki` = geçen yılın AYNI UZUNLUKTAKİ dönemi.
  const pw = periodWindows(periodDays);
  // 9LE modunda her aggregation TBLURUNEKSAHA (saha 26) çarpanına ihtiyaç duyar.
  const valExpr = unit === "9le"
    ? `SUM(dd.DBLMIKTAR * COALESCE(TRY_CONVERT(decimal(18,8), ue.TXTEKSAHAACIKLAMA), ISNULL(u.DBLLITRE, 0) / ${vd()}))`
    : "SUM(dd.DBLNETFIYAT)";
  // top_bolge: TL modunda TBLURUN gerekmez; 9LE modunda gerekir
  const topBolgeUrunJoin = unit === "9le"
    ? `INNER JOIN dbo.TBLURUN u ON u.LNGKOD = dd.LNGURUNKOD
       LEFT JOIN dbo.TBLURUNEKSAHA ue ON ue.LNGURUNREF = u.LNGKOD AND ue.LNGEKSAHAKODU = 26`
    : "";
  // top_grup ve subquery'ler zaten TBLURUN join'liyor; sadece TBLURUNEKSAHA ekle
  const eksahaJoin = unit === "9le"
    ? "LEFT JOIN dbo.TBLURUNEKSAHA ue ON ue.LNGURUNREF = u.LNGKOD AND ue.LNGEKSAHAKODU = 26"
    : "";
  const sql = `
    WITH dist_grup AS (
      SELECT d.LNGKOD AS distKod, ${regionBreakdownCodeExpr("dg", "bolgeKod")}, ${regionBreakdownLabelExpr(regionMeta, "dg", "bolge")}
      FROM dbo.TBLDIST d
      ${regionBreakdownJoin(regionMeta, "d", "dg", "INNER")}
      WHERE d.BYTDURUM = 0
    ),
    top_bolge AS (
      SELECT TOP 8
        dg.bolge,
        dg.bolgeKod,
        COUNT(DISTINCT dg.distKod)        AS distSayisi,
        ${valExpr} AS ciro
      FROM dist_grup dg
      INNER JOIN dbo.TBLMSDFATURA f ON f.LNGDISTKOD = dg.distKod
      INNER JOIN dbo.TBLMSDBELGEDETAY dd
        ON dd.LNGYIL = f.LNGYIL
       AND dd.LNGFATURAKOD = f.LNGBELGEKOD
       AND dd.LNGDISTKOD = f.LNGDISTKOD
      ${topBolgeUrunJoin}
      WHERE f.BYTTUR = 0 AND f.BYTDURUM = 0
        AND f.TRHISLEMTARIHI >= DATEADD(day, ${pw.son.lower}, ${sqlNow()})${factYearClause("f", `DATEADD(day, ${pw.son.lower}, ${sqlNow()})`)}
        AND f.TRHISLEMTARIHI <  DATEADD(day, ${pw.son.upper}, ${sqlNow()})
        ${distClause}
      GROUP BY dg.bolge, dg.bolgeKod
      ORDER BY ciro DESC
    ),
    top_grup AS (
      SELECT TOP 8
        COALESCE(g.TXTAD, u.TXTAD) AS grup,
        ${valExpr} AS ciro
      FROM dbo.TBLMSDFATURA f
      INNER JOIN dbo.TBLMSDBELGEDETAY dd
        ON dd.LNGYIL = f.LNGYIL
       AND dd.LNGFATURAKOD = f.LNGBELGEKOD
       AND dd.LNGDISTKOD = f.LNGDISTKOD
      INNER JOIN dbo.TBLURUN u ON u.LNGKOD = dd.LNGURUNKOD
      ${eksahaJoin}
      LEFT JOIN dbo.TBLURUNGRUP g
        ON g.TXTKOD = u.TXTURUNGRUPKOD
      WHERE f.BYTTUR = 0 AND f.BYTDURUM = 0
        AND f.TRHISLEMTARIHI >= DATEADD(day, ${pw.son.lower}, ${sqlNow()})${factYearClause("f", `DATEADD(day, ${pw.son.lower}, ${sqlNow()})`)}
        AND f.TRHISLEMTARIHI <  DATEADD(day, ${pw.son.upper}, ${sqlNow()})
        AND COALESCE(g.TXTAD, u.TXTAD) IS NOT NULL
        ${distClause}
      GROUP BY COALESCE(g.TXTAD, u.TXTAD)
      ORDER BY ciro DESC
    ),
    -- md17: sütunlar = Top8 grup + "Diğer" (top-dışı gruplar tek sütunda).
    grup_cols AS (
      SELECT grup, ciro FROM top_grup
      UNION ALL
      SELECT N'Diğer' AS grup, CAST(-1 AS decimal(18,8)) AS ciro
    ),
    -- VYK-02: iki correlated subquery (her biri TBLMSDFATURA+3 JOIN tekrar
    -- tarayan) yerine, dist_grup x FATURA x URUN tek kez taranip hem
    -- son 30 gun hem gecen yil ayni 30 gun pencerelerini CASE-WHEN ile
    -- ayni GROUP BY da toplar. top_bolge/top_grup ile INNER filtresi
    -- zaten 8x6=48 hucreye daraltir (Top-N secimi SQL de kalir).
    agg AS (
      SELECT
        dg2.bolgeKod,
        ISNULL(tgk.grup, N'Diğer') AS grup,
        SUM(CASE WHEN f.TRHISLEMTARIHI >= DATEADD(day, ${pw.son.lower}, ${sqlNow()})
                  AND f.TRHISLEMTARIHI <  DATEADD(day, ${pw.son.upper}, ${sqlNow()})
                 THEN ${unit === "9le" ? `dd.DBLMIKTAR * COALESCE(TRY_CONVERT(decimal(18,8), ue.TXTEKSAHAACIKLAMA), ISNULL(u.DBLLITRE, 0) / ${vd()})` : "dd.DBLNETFIYAT"}
                 ELSE 0 END) AS son,
        SUM(CASE WHEN f.TRHISLEMTARIHI >= DATEADD(day, ${pw.yoy.lower}, ${sqlNow()})
                  AND f.TRHISLEMTARIHI <  DATEADD(day, ${pw.yoy.upper}, ${sqlNow()})
                 THEN ${unit === "9le" ? `dd.DBLMIKTAR * COALESCE(TRY_CONVERT(decimal(18,8), ue.TXTEKSAHAACIKLAMA), ISNULL(u.DBLLITRE, 0) / ${vd()})` : "dd.DBLNETFIYAT"}
                 ELSE 0 END) AS onceki
      FROM dist_grup dg2
      INNER JOIN dbo.TBLMSDFATURA f ON f.LNGDISTKOD = dg2.distKod
      INNER JOIN dbo.TBLMSDBELGEDETAY dd
        ON dd.LNGYIL = f.LNGYIL AND dd.LNGFATURAKOD = f.LNGBELGEKOD AND dd.LNGDISTKOD = f.LNGDISTKOD
      INNER JOIN dbo.TBLURUN u ON u.LNGKOD = dd.LNGURUNKOD
      ${eksahaJoin}
      LEFT JOIN dbo.TBLURUNGRUP g
        ON g.TXTKOD = u.TXTURUNGRUPKOD
      LEFT JOIN top_grup tgk ON tgk.grup = COALESCE(g.TXTAD, u.TXTAD)
      WHERE f.BYTTUR = 0 AND f.BYTDURUM = 0
        AND (
          (f.TRHISLEMTARIHI >= DATEADD(day, ${pw.son.lower}, ${sqlNow()})  AND f.TRHISLEMTARIHI < DATEADD(day, ${pw.son.upper}, ${sqlNow()}))
          OR
          (f.TRHISLEMTARIHI >= DATEADD(day, ${pw.yoy.lower}, ${sqlNow()}) AND f.TRHISLEMTARIHI < DATEADD(day, ${pw.yoy.upper}, ${sqlNow()}))
        )${factYearClause("f", `DATEADD(day, ${pw.yoy.lower}, ${sqlNow()})`, `DATEADD(day, ${pw.son.upper}, ${sqlNow()})`)}
        AND dg2.bolgeKod IN (SELECT bolgeKod FROM top_bolge)
        ${distClause}
      GROUP BY dg2.bolgeKod, ISNULL(tgk.grup, N'Diğer')
    )
    SELECT
      tb.bolge,
      tb.distSayisi,
      tg.grup,
      ISNULL(a.son, 0) AS son,
      ISNULL(a.onceki, 0) AS onceki
    FROM top_bolge tb
    CROSS JOIN grup_cols tg
    LEFT JOIN agg a ON a.bolgeKod = tb.bolgeKod AND a.grup = tg.grup
    ORDER BY tb.ciro DESC, tg.ciro DESC
  `;
  const out = useCube(cq, "heatmap") ? { rows: cq.heatmap() } : await runReadOnly(sql, { limit: 100, timeoutMs: 120_000 });

  // Pivot by bolge
  const byBolge: Map<string, KomutaHeatmapRow> = new Map();
  for (const r of out.rows) {
    const bolge = String(r.bolge ?? "");
    const grup = String(r.grup ?? "");
    const son = Number(r.son ?? 0);
    const onceki = Number(r.onceki ?? 0);
    const yoy = onceki > 0 ? ((son - onceki) / onceki) * 100 : null;
    if (!byBolge.has(bolge)) {
      byBolge.set(bolge, {
        bolge,
        distSayisi: Number(r.distSayisi ?? 0),
        cells: [],
        rowAvgPct: null,
      });
    }
    byBolge.get(bolge)!.cells.push({
      bolge,
      grup,
      yoyPct: yoy,
      bucket: heatmapBucket(yoy),
    });
  }
  for (const row of byBolge.values()) {
    const valid = row.cells.filter((c) => c.yoyPct != null);
    row.rowAvgPct =
      valid.length > 0
        ? valid.reduce((a, c) => a + (c.yoyPct ?? 0), 0) / valid.length
        : null;
  }
  return [...byBolge.values()];
}

// ---------------------------------------------------------------------------
// Top Satış Temsilcileri (Bölge Müdürü yerine)
// ---------------------------------------------------------------------------

async function fetchTopReps(
  unit: ValueUnit,
  distClause: string,
  periodDays: number = DEFAULT_PERIOD_DAYS,
  cq: CubeQ = null,
): Promise<KomutaRep[]> {
  const pw = periodWindows(periodDays);
  // 9LE modunda fatura toplamını detay × ek saha 26 ile değiştir.
  const valueExpr = unit === "9le"
    ? `ISNULL(SUM(d9.DBLMIKTAR * COALESCE(TRY_CONVERT(decimal(18,8), ue.TXTEKSAHAACIKLAMA), ISNULL(u.DBLLITRE, 0) / ${vd()})), 0)`
    : "ISNULL(SUM(f.DBLNETTUTAR), 0)";
  const joins9le = unit === "9le"
    ? `
    INNER JOIN dbo.TBLMSDBELGEDETAY d9
      ON d9.LNGYIL = f.LNGYIL AND d9.LNGFATURAKOD = f.LNGBELGEKOD AND d9.LNGDISTKOD = f.LNGDISTKOD
    INNER JOIN dbo.TBLURUN u ON u.LNGKOD = d9.LNGURUNKOD
    LEFT JOIN dbo.TBLURUNEKSAHA ue ON ue.LNGURUNREF = u.LNGKOD AND ue.LNGEKSAHAKODU = 26`
    : "";
  // 9LE'de detay JOIN fatura'yı satır sayısı kadar çoğaltır; COUNT(*) yanlış
  // verir, fatura için composite PK üzerinden DISTINCT lazım.
  // CONCAT kullanıyoruz çünkü aritmetik (LNGYIL * 1e8) INT'i aşar
  // (2026 * 1e8 = 2.026e11 > INT max 2.147e9) → "Arithmetic overflow" hatası
  // → SQL fail, fetcher boş array döner → UI "verisi yok" gösterir.
  const faturaCount = unit === "9le"
    ? "COUNT(DISTINCT CONCAT(f.LNGYIL, '-', f.LNGBELGEKOD, '-', f.LNGDISTKOD))"
    : "COUNT(*)";
  const sql = `
    SELECT TOP 8
      st.TXTSTAD AS ad,
      d.TXTAD    AS distributor,
      ${valueExpr} AS ciro,
      ${faturaCount} AS fatura
    FROM dbo.TBLMSDFATURA f
    INNER JOIN dbo.TBLSATISTEMSILCISI st ON st.LNGSTKOD = f.LNGSTKOD
    LEFT JOIN dbo.TBLDIST d ON d.LNGKOD = st.LNGDISTKOD
    ${joins9le}
    WHERE f.BYTTUR = 0 AND f.BYTDURUM = 0
      AND f.TRHISLEMTARIHI >= DATEADD(day, ${pw.son.lower}, ${sqlNow()})${factYearClause("f", `DATEADD(day, ${pw.son.lower}, ${sqlNow()})`)}
      AND f.TRHISLEMTARIHI <  DATEADD(day, ${pw.son.upper}, ${sqlNow()})
      AND st.TXTSTAD IS NOT NULL
      ${distClause}
    GROUP BY st.TXTSTAD, d.TXTAD
    ORDER BY ciro DESC
  `;
  const out = useCube(cq, "reps") ? { rows: cq.reps() } : await runReadOnly(sql, { limit: 10, timeoutMs: 30_000 });
  return out.rows.map((r, i) => ({
    rank: i + 1,
    ad: String(r.ad ?? ""),
    distributor: (r.distributor as string) ?? null,
    ciro: Number(r.ciro ?? 0),
    faturaSayisi: Number(r.fatura ?? 0),
  }));
}

// ---------------------------------------------------------------------------
// Top Distribütörler — son 30g, net ciro sırası
// ---------------------------------------------------------------------------

async function fetchTopDists(
  unit: ValueUnit,
  distClause: string,
  periodDays: number = DEFAULT_PERIOD_DAYS,
  cq: CubeQ = null,
): Promise<KomutaTopDist[]> {
  const pw = periodWindows(periodDays);
  // 9LE modunda fatura toplamını detay × ek saha 26 ile değiştir.
  const valueExpr = unit === "9le"
    ? `ISNULL(SUM(d9.DBLMIKTAR * COALESCE(TRY_CONVERT(decimal(18,8), ue.TXTEKSAHAACIKLAMA), ISNULL(u.DBLLITRE, 0) / ${vd()})), 0)`
    : "ISNULL(SUM(f.DBLNETTUTAR), 0)";
  const joins9le = unit === "9le"
    ? `
    INNER JOIN dbo.TBLMSDBELGEDETAY d9
      ON d9.LNGYIL = f.LNGYIL AND d9.LNGFATURAKOD = f.LNGBELGEKOD AND d9.LNGDISTKOD = f.LNGDISTKOD
    INNER JOIN dbo.TBLURUN u ON u.LNGKOD = d9.LNGURUNKOD
    LEFT JOIN dbo.TBLURUNEKSAHA ue ON ue.LNGURUNREF = u.LNGKOD AND ue.LNGEKSAHAKODU = 26`
    : "";
  // 9LE'de detay JOIN fatura'yı çoğaltır; composite PK üzerinden DISTINCT.
  // CONCAT (INT aritmetik overflow'undan kaçınmak için — bkz fetchTopReps).
  const faturaCount = unit === "9le"
    ? "COUNT(DISTINCT CONCAT(f.LNGYIL, '-', f.LNGBELGEKOD, '-', f.LNGDISTKOD))"
    : "COUNT(*)";
  const sql = `
    SELECT TOP 8
      d.TXTAD AS ad,
      d.TXTGRUP AS bolge,
      ${valueExpr} AS ciro,
      ${faturaCount} AS fatura
    FROM dbo.TBLMSDFATURA f
    INNER JOIN dbo.TBLDIST d ON d.LNGKOD = f.LNGDISTKOD
    ${joins9le}
    WHERE f.BYTTUR = 0 AND f.BYTDURUM = 0
      AND d.BYTDURUM = 0
      AND f.TRHISLEMTARIHI >= DATEADD(day, ${pw.son.lower}, ${sqlNow()})${factYearClause("f", `DATEADD(day, ${pw.son.lower}, ${sqlNow()})`)}
      AND f.TRHISLEMTARIHI <  DATEADD(day, ${pw.son.upper}, ${sqlNow()})
      ${distClause}
    GROUP BY d.TXTAD, d.TXTGRUP
    ORDER BY ciro DESC
  `;
  const out = useCube(cq, "topDists") ? { rows: cq.topDists() } : await runReadOnly(sql, { limit: 10, timeoutMs: 30_000 });
  return out.rows.map((r, i) => ({
    rank: i + 1,
    ad: String(r.ad ?? ""),
    bolge: (r.bolge as string) ?? null,
    ciro: Number(r.ciro ?? 0),
    faturaSayisi: Number(r.fatura ?? 0),
  }));
}

// ---------------------------------------------------------------------------
// Marka Portföyü · 2 Yıllık Yörünge
// ---------------------------------------------------------------------------

export type PortfolioAgg = {
  grup: string;
  /** Rows of this group inside the current ("son") window. */
  sonN: number;
  /** Current-window value used for Top 8 ranking. */
  sortCiro: number;
  bu: number;
  one_y: number;
  two_y: number;
};

/**
 * Top 8 groups (by current-window value, only groups that sold in the window)
 * followed by one "Diğer" row summing every other group — the shape the old
 * SQL `top8` + `UNION ALL Diğer` produced. Pure; exported for tests.
 */
export function foldPortfolioTop8(aggs: PortfolioAgg[]): PortfolioAgg[] {
  const top8 = aggs
    .filter((a) => a.sonN > 0)
    .sort((x, y) => y.sortCiro - x.sortCiro)
    .slice(0, 8);
  const topSet = new Set(top8.map((a) => a.grup));
  const other: PortfolioAgg = { grup: "Diğer", sonN: 0, sortCiro: -1, bu: 0, one_y: 0, two_y: 0 };
  for (const a of aggs) {
    if (topSet.has(a.grup)) continue;
    other.bu += a.bu;
    other.one_y += a.one_y;
    other.two_y += a.two_y;
  }
  return [...top8, other];
}

async function fetchPortfolio(
  scales: PeriodScales,
  unit: ValueUnit,
  distClause: string,
  periodDays: number = DEFAULT_PERIOD_DAYS,
  cq: CubeQ = null,
): Promise<KomutaPortfolioRow[]> {
  // md1: `bu`/`one_y`/`two_y` ÜÇÜ de periodDays'e göre AYNI genişlikte
  // ölçeklenir — yoyPct (bu vs one_y) VE twoYrPct (bu vs two_y) ikisi de bu
  // üç pencereyi karşılaştırıyor (bkz. `periodWindows`).
  const pw = periodWindows(periodDays);
  // 9LE: detay miktar × ek saha 26 çarpanı; TL: detay net fiyat.
  // top10 + raw CTE'leri için ortak satır ifadesi.
  const satirExpr = unit === "9le"
    ? `d.DBLMIKTAR * COALESCE(TRY_CONVERT(decimal(18,8), ue.TXTEKSAHAACIKLAMA), ISNULL(u.DBLLITRE, 0) / ${vd()})`
    : "d.DBLNETFIYAT";
  const eksahaJoin = unit === "9le"
    ? "LEFT JOIN dbo.TBLURUNEKSAHA ue ON ue.LNGURUNREF = u.LNGKOD AND ue.LNGEKSAHAKODU = 26"
    : "";
  // One pass over the outer window. The previous shape referenced the 3-year
  // `raw` CTE twice (top8 join + "Diğer" branch) plus a separate top8 scan;
  // SQL Server does not materialize CTEs, so that was three detail scans.
  // Top 8 + "Diğer" folding now happens in JS on ~100 grouped rows.
  const sql = `
    SELECT
      COALESCE(g.TXTAD, u.TXTAD) AS grup,
      SUM(CASE WHEN f.TRHISLEMTARIHI >= DATEADD(day, ${pw.son.lower}, ${sqlNow()})
                AND f.TRHISLEMTARIHI <  DATEADD(day, ${pw.son.upper}, ${sqlNow()}) THEN 1 ELSE 0 END) AS son_n,
      SUM(CASE WHEN f.TRHISLEMTARIHI >= DATEADD(day, ${pw.son.lower}, ${sqlNow()})
                AND f.TRHISLEMTARIHI <  DATEADD(day, ${pw.son.upper}, ${sqlNow()}) THEN ${satirExpr} ELSE 0 END) AS sort_ciro,
      SUM(CASE WHEN f.TRHISLEMTARIHI >= DATEADD(day, ${pw.son.lower}, ${sqlNow()}) THEN ${satirExpr} ELSE 0 END) AS bu,
      SUM(CASE WHEN f.TRHISLEMTARIHI >= DATEADD(day, ${pw.yoy.lower}, ${sqlNow()}) AND f.TRHISLEMTARIHI < DATEADD(day, ${pw.yoy.upper}, ${sqlNow()}) THEN ${satirExpr} ELSE 0 END) AS one_y,
      SUM(CASE WHEN f.TRHISLEMTARIHI >= DATEADD(day, ${pw.twoYr.lower}, ${sqlNow()}) AND f.TRHISLEMTARIHI < DATEADD(day, ${pw.twoYr.upper}, ${sqlNow()}) THEN ${satirExpr} ELSE 0 END) AS two_y
    FROM dbo.TBLMSDFATURA f
    INNER JOIN dbo.TBLMSDBELGEDETAY d
      ON d.LNGYIL = f.LNGYIL
     AND d.LNGFATURAKOD = f.LNGBELGEKOD
     AND d.LNGDISTKOD = f.LNGDISTKOD
    INNER JOIN dbo.TBLURUN u ON u.LNGKOD = d.LNGURUNKOD
    ${eksahaJoin}
    LEFT JOIN dbo.TBLURUNGRUP g
      ON g.TXTKOD = u.TXTURUNGRUPKOD
    WHERE f.BYTTUR = 0 AND f.BYTDURUM = 0
      AND f.TRHISLEMTARIHI >= DATEADD(day, -${pw.outerScanDays}, ${sqlNow()})${factYearClause("f", `DATEADD(day, -${pw.outerScanDays}, ${sqlNow()})`)}
      AND f.TRHISLEMTARIHI <  DATEADD(day, 1, ${sqlNow()})
      AND COALESCE(g.TXTAD, u.TXTAD) IS NOT NULL
      ${distClause}
    GROUP BY COALESCE(g.TXTAD, u.TXTAD)
  `;
  const grouped = useCube(cq, "portfolio") ? { rows: cq.portfolio() } : await runReadOnly(sql, { limit: 5000, timeoutMs: 90_000 });
  const aggs: PortfolioAgg[] = grouped.rows.map((r) => ({
    grup: String(r.grup ?? ""),
    sonN: Number(r.son_n ?? 0),
    sortCiro: Number(r.sort_ciro ?? 0),
    bu: Number(r.bu ?? 0),
    one_y: Number(r.one_y ?? 0),
    two_y: Number(r.two_y ?? 0),
  }));
  const out = { rows: foldPortfolioTop8(aggs) as Array<Record<string, unknown>> };
  const tierMaster = await loadTierMaster();
  // 9LE modunda PeriodScales (fatura/detay normalize katsayısı) anlamsız —
  // çünkü 9LE her zaman detaydan hesaplanır, fatura↔detay normalize gerekmez.
  const scale = unit === "tl" ? scales : {
    buAy: 1, gecenAy: 1, ucAyOnce: 1, gecenYil: 1, ikiYilOnce: 1,
  };
  return out.rows.map((r) => {
    const grup = String(r.grup ?? "");
    // Her dönem değerini fatura tabanına çevir (sadece TL).
    const bu = Number(r.bu ?? 0) * scale.buAy;
    const oneY = Number(r.one_y ?? 0) * scale.gecenYil;
    const twoY = Number(r.two_y ?? 0) * scale.ikiYilOnce;
    return {
      grup,
      tier: classifyTier(grup, tierMaster),
      bu,
      oneYearAgo: oneY,
      twoYearsAgo: twoY,
      yoyPct: oneY > 0 ? ((bu - oneY) / oneY) * 100 : null,
      twoYrPct: twoY > 0 ? ((bu - twoY) / twoY) * 100 : null,
    };
  });
}

// ---------------------------------------------------------------------------
// md34 — Müşteri Tipi (Ek Saha 8) × Marka kırılımı — ciro + hacim, son 30g
// ---------------------------------------------------------------------------
//
// `fetchChannelByCustomerType` ile aynı ek-saha kaynağı (TBLMUSTERIEKSAHA
// LNGEKSAHAKODU=8 → TBLEKSAHASECENEK LNGTAKIPKOD=8 lookup) + `fetchBrands`
// (wietnauer-metrics.ts) ile aynı marka join deseni (tenant.brandTable /
// brandJoinColumn). Satırlar müşteri tipi, sütunlar Top 8 marka (toplam
// ciroya göre) + "Diğer" (fold-other.ts deseni); her hücrede hem ciro hem
// hacim (adet) taşınır ki UI refetch olmadan Hacim/Ciro toggle yapabilsin.

type CustomerTypeBrandRaw = { tip: string; marka: string; ciro: number; miktar: number; hacim: number };

async function fetchCustomerTypeBrand(
  distClause: string,
  periodDays: number = DEFAULT_PERIOD_DAYS,
  cq: CubeQ = null,
): Promise<KomutaCustomerTypeBrandSnapshot> {
  const pw = periodWindows(periodDays);
  const productMeta = getProductBreakdownMeta();
  const kirilimMeta = getCustomerBreakdownMeta();
  const sql = `
    WITH base AS (
      SELECT
        ${customerBreakdownLabelExpr(kirilimMeta, "tip")},
        b.TXTAD AS marka,
        d.DBLNETFIYAT AS ciro,
        d.DBLMIKTAR AS miktar,
        -- Tenant hacim birimi: Pernod ek_saha_26 (9LE), Wietnauer DBLLITRE/1 (70cl).
        d.DBLMIKTAR * COALESCE(TRY_CONVERT(decimal(18,8), ue.TXTEKSAHAACIKLAMA), ISNULL(u.DBLLITRE, 0) / ${vd()}) AS hacim
      FROM dbo.TBLMSDFATURA f
      INNER JOIN dbo.TBLMSDBELGEDETAY d
        ON d.LNGYIL = f.LNGYIL
       AND d.LNGFATURAKOD = f.LNGBELGEKOD
       AND d.LNGDISTKOD = f.LNGDISTKOD
      INNER JOIN dbo.TBLURUN u ON u.LNGKOD = d.LNGURUNKOD
      LEFT JOIN dbo.TBLURUNEKSAHA ue ON ue.LNGURUNREF = u.LNGKOD AND ue.LNGEKSAHAKODU = 26
      ${productBreakdownJoin(productMeta)}
      INNER JOIN dbo.TBLMUSTERI m ON m.LNGKOD = f.LNGMUSTERIKOD
      -- md34: Müşteri Grup Kırılımı (Premium/Prestige/Standart…) — eski ek-saha(8) yerine.
      ${customerBreakdownJoin(kirilimMeta)}
      WHERE f.BYTTUR = 0 AND f.BYTDURUM = 0
        AND m.BYTDURUM = 0
        AND f.TRHISLEMTARIHI >= DATEADD(day, ${pw.son.lower}, ${sqlNow()})${factYearClause("f", `DATEADD(day, ${pw.son.lower}, ${sqlNow()})`)}
        AND f.TRHISLEMTARIHI <  DATEADD(day, ${pw.son.upper}, ${sqlNow()})
        ${distClause}
    )
    SELECT tip, marka, SUM(ciro) AS ciro, SUM(miktar) AS miktar, SUM(hacim) AS hacim
    FROM base
    GROUP BY tip, marka
    ORDER BY SUM(ciro) DESC
  `;
  const out = useCube(cq, "customerTypeBrand") ? { rows: cq.customerTypeBrand() } : await runReadOnly(sql, { limit: 3000, timeoutMs: 45_000 });
  const raw: CustomerTypeBrandRaw[] = out.rows.map((r) => ({
    tip: String(r.tip ?? "(Tanımsız)"),
    marka: String(r.marka ?? ""),
    ciro: Number(r.ciro ?? 0),
    miktar: Number(r.miktar ?? 0),
    hacim: Number(r.hacim ?? 0),
  }));

  // Sütun seçimi: toplam ciroya göre Top 8 marka + "Diğer" (fold-other.ts).
  const markaTotals = new Map<string, number>();
  for (const r of raw) markaTotals.set(r.marka, (markaTotals.get(r.marka) ?? 0) + r.ciro);
  const sortedMarkalar = [...markaTotals.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([marka, ciro]) => ({ marka, ciro }));
  const { rows: foldedMarkalar } = foldOther<{ marka: string; ciro: number }>(sortedMarkalar, {
    keep: 8,
    other: (rest) => ({ marka: "Diğer", ciro: sumBy(rest, (r) => r.ciro) }),
  });
  const markalar = foldedMarkalar.map((m) => m.marka);
  if (markalar.length === 0) return { markalar: [], rows: [] };
  const topMarkaSet = new Set(markalar.filter((m) => m !== "Diğer"));

  // Satır sırası: müşteri tipi toplam cirosuna göre büyükten küçüğe.
  const tipTotals = new Map<string, number>();
  for (const r of raw) tipTotals.set(r.tip, (tipTotals.get(r.tip) ?? 0) + r.ciro);
  const tipOrder = [...tipTotals.entries()].sort((a, b) => b[1] - a[1]).map(([tip]) => tip);

  // Hücreler: Top-8 dışı markalar "Diğer" sütununda katlanır (per-row).
  const cellMap = new Map<string, { ciro: number; miktar: number; hacim: number }>();
  for (const r of raw) {
    const col = topMarkaSet.has(r.marka) ? r.marka : "Diğer";
    const key = `${r.tip}|${col}`;
    const cur = cellMap.get(key) ?? { ciro: 0, miktar: 0, hacim: 0 };
    cur.ciro += r.ciro;
    cur.miktar += r.miktar;
    cur.hacim += r.hacim;
    cellMap.set(key, cur);
  }

  const rows: KomutaCustomerTypeBrandRow[] = tipOrder.map((tip) => ({
    musteriTipi: tip,
    cells: markalar.map((marka) => {
      const c = cellMap.get(`${tip}|${marka}`);
      return { marka, ciro: c?.ciro ?? 0, miktar: c?.miktar ?? 0, hacim: c?.hacim ?? 0 };
    }),
  }));

  // Dip toplam satırı — her sütunun tüm müşteri tiplerindeki toplamı.
  const totalsByCol = new Map<string, { ciro: number; miktar: number; hacim: number }>();
  for (const marka of markalar) totalsByCol.set(marka, { ciro: 0, miktar: 0, hacim: 0 });
  for (const row of rows) {
    for (const cell of row.cells) {
      const agg = totalsByCol.get(cell.marka)!;
      agg.ciro += cell.ciro;
      agg.miktar += cell.miktar;
      agg.hacim += cell.hacim;
    }
  }
  rows.push({
    musteriTipi: "Toplam",
    isTotal: true,
    cells: markalar.map((marka) => ({ marka, ...totalsByCol.get(marka)! })),
  });

  return { markalar, rows };
}

// ---------------------------------------------------------------------------
// AI Insight Bar — Claude ile 3-paragraf yönetici notu
// ---------------------------------------------------------------------------

/** Brief'in kapsamı — snapshot ile aynı yetki (scope) ve periyot. */
type BriefContext = {
  periodDays: number;
  allowedDistKods?: number[] | null;
  allowedCities?: string[] | null;
};

/** Öngörü (sessizleşme + stockout) brief'e en fazla bu kadar bekletilir; cache'teyse anında gelir. */
const BRIEF_FORESIGHT_TIMEOUT_MS = 20_000;

async function briefForesight(ctx: BriefContext): Promise<CockpitForesightSnapshot | null> {
  try {
    return await Promise.race([
      getCockpitForesight({ allowedDistKods: ctx.allowedDistKods ?? null, allowedCities: ctx.allowedCities ?? null }),
      new Promise<null>((resolve) => setTimeout(() => resolve(null), BRIEF_FORESIGHT_TIMEOUT_MS)),
    ]);
  } catch (err) {
    console.error("[komuta brief] öngörü alınamadı:", err);
    return null;
  }
}

/**
 * "Bu sabahın yorumu" — genel müdür / ticari direktör için 30 saniyelik not.
 *
 * Yöneticinin beklentisi (yönetici brifingi ve variance yorumu pratiği):
 *  - Sonuç önce (BLUF): yolunda mı, değil mi — tek cümlede.
 *  - Yalnız istisnalar: en büyük MUTLAK etkiler (yüzde değil), küçük tabanlı
 *    gürültü değil.
 *  - Neden: hacim değişimi = aktif nokta sayısı × nokta başı hacim; ciro ile
 *    hacim ayrışıyorsa fark fiyat/mix'tir (iskonto/enflasyon), hacim değil.
 *  - İleri bakış: Öngörü bandındaki sessizleşme + stockout riski.
 *  - Aksiyon: kim (bölge/distribütör), ne, ne zaman.
 * Model yalnız aşağıda hesaplanmış sayıları kullanır; hesap burada yapılır.
 */
async function fetchBrief(snap: Omit<KomutaSnapshot, "brief">, ctx: BriefContext): Promise<string> {
  const kpi = (id: string) => snap.kpis.find((k) => k.id === id);
  const ciroKpi = kpi("ciro");
  const hacimKpi = kpi("hacim");
  const musteriKpi = kpi("musteri");
  const sepetKpi = kpi("sepet");
  const volShort = hacimKpi?.unit ?? getTenantConfig().volume.short;
  // Bölge/grup/temsilci değerleri seçili birimde gelir (9L modunda hacim).
  const valUnit = snap.unit === "9le" ? volShort : "₺";
  const pctTr = (n: number, digits = 1) => `${n < 0 ? "-" : n > 0 ? "+" : ""}%${Math.abs(n).toFixed(digits)}`;
  const val = (n: number) => `${formatCompact(n)} ${valUnit}`;
  const signedVal = (n: number) => `${n < 0 ? "-" : "+"}${formatCompact(Math.abs(n))} ${valUnit}`;

  // --- Hacim değişiminin ayrıştırılması (yüzdeler oran olarak birleşir) ---
  const ratio = (a?: number, b?: number) =>
    a == null || b == null ? null : ((1 + a / 100) / (1 + b / 100) - 1) * 100;
  const priceMix = ratio(ciroKpi?.delta, hacimKpi?.delta); // ciro/hacim → birim fiyat + mix
  const perOutlet = ratio(hacimKpi?.delta, musteriKpi?.delta); // hacim/aktif nokta

  // --- Bölgeler: mutlak etkiye göre ---
  const regions = snap.regions
    .filter((r) => r.ciroPrev > 0 || r.ciro > 0)
    .map((r) => ({ ad: r.bolge, now: r.ciro, delta: r.ciro - r.ciroPrev, pct: r.deltaPct }));
  const regionTotal = regions.reduce((a, r) => a + r.now, 0);
  const material = (absDelta: number, base: number) => base > 0 && Math.abs(absDelta) >= base * 0.005;
  const regionLines = [...regions]
    .sort((a, b) => a.delta - b.delta)
    .filter((r) => material(r.delta, regionTotal))
    .map((r) => `${r.ad}: ${val(r.now)}, geçen yıla göre ${signedVal(r.delta)}${r.pct != null ? ` (${pctTr(r.pct)})` : ""}`);

  // --- Ürün grupları: dip toplam/diğer hariç, mutlak etkiye göre ---
  const groups = snap.matrix
    .filter((m) => !m.isOther && !m.isTotal)
    .map((m) => ({ ad: m.grup, now: m.buAy, delta: m.buAy - m.gecenYil, pct: m.yoyPct }));
  const groupTotal = groups.reduce((a, g) => a + g.now, 0);
  const groupLines = [...groups]
    .sort((a, b) => a.delta - b.delta)
    .filter((g) => material(g.delta, groupTotal))
    .map((g) => `${g.ad}: ${val(g.now)} (pay %${groupTotal > 0 ? ((g.now / groupTotal) * 100).toFixed(0) : "?"}), geçen yıla göre ${signedVal(g.delta)}${g.pct != null ? ` (${pctTr(g.pct, 0)})` : ""}`);

  const distLines = snap.topDists
    .slice(0, 5)
    .map((d) => `${d.ad}${d.bolge ? ` (${d.bolge})` : ""}: ${val(d.ciro)}`);

  // --- İleri bakış: Öngörü (her zaman hacim) ---
  // Öngörü bölge adları BÜYÜK HARF gelir ("AKDENİZ") — notta normal yazım.
  const titleTr = (t: string) =>
    t.toLocaleLowerCase("tr").replace(/(^|[\s\-/])(\p{L})/gu, (_m, p: string, c: string) => p + c.toLocaleUpperCase("tr"));
  const fs = await briefForesight(ctx);
  const foresightLines: string[] = [];
  if (fs) {
    const horizonMonths = 3;
    const silentQ = fs.silent.monthlyVolumeLoss * horizonMonths;
    const stockQ = fs.stockout.lostVolume;
    const base = fs.baseline.monthlyVolume * horizonMonths;
    const fsVal = (n: number) => `${formatCompact(n)} ${volShort}`;
    foresightLines.push(
      `Önümüzdeki ${horizonMonths} ayda risk altındaki hacim: ${fsVal(silentQ + stockQ)}${base > 0 ? ` (aynı dönem beklenen satışın %${(((silentQ + stockQ) / base) * 100).toFixed(1)}'i)` : ""}.`,
      `Sessizleşen müşteriler: ${fs.silent.customerCount} müşteri, ${fsVal(silentQ)}; kaybın %80'i ${fs.silent.paretoCount} müşteride.`,
      `Stockout (30 gün): ${fs.stockout.skuCount} ürün, ${fs.stockout.distCount} distribütör, ${fsVal(stockQ)}${fs.stockout.lowConfidenceShare > 0.3 ? " (stok verisi tahmini, düşük güven)" : ""}.`,
    );
    const byRegion = new Map<string, number>();
    for (const d of fs.silent.dists) byRegion.set(titleTr(d.region ?? "Bölge tanımsız"), (byRegion.get(titleTr(d.region ?? "Bölge tanımsız")) ?? 0) + d.monthlyVolumeLoss * horizonMonths);
    for (const d of fs.stockout.dists) byRegion.set(titleTr(d.region ?? "Bölge tanımsız"), (byRegion.get(titleTr(d.region ?? "Bölge tanımsız")) ?? 0) + d.lostVolume);
    const topRegions = [...byRegion.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
    if (topRegions.length > 0) {
      foresightLines.push(`Riskin yoğunlaştığı bölgeler: ${topRegions.map(([r, q]) => `${r} ${fsVal(q)}`).join(", ")}.`);
    }
    const distRisk = new Map<string, number>();
    for (const d of fs.silent.dists) distRisk.set(d.distName, (distRisk.get(d.distName) ?? 0) + d.monthlyVolumeLoss * horizonMonths);
    for (const d of fs.stockout.dists) distRisk.set(d.distName, (distRisk.get(d.distName) ?? 0) + d.lostVolume);
    const topDistRisk = [...distRisk.entries()].sort((a, b) => b[1] - a[1]).slice(0, 3);
    if (topDistRisk.length > 0) {
      foresightLines.push(`En büyük risk taşıyan distribütörler: ${topDistRisk.map(([n, q]) => `${n} ${fsVal(q)}`).join(", ")}.`);
    }
  }

  const system = [
    "Sen bir dağıtım işinin genel müdürüne ve ticari direktörüne her sabah not yazan kıdemli bir iş analistisin.",
    "Okuyucu bu notu telefonda 30 saniyede okur ve tek bir soruya cevap arar: işler yolunda mı, değilse nereye ve kime müdahale etmeliyim?",
    "",
    "YAZIM İLKELERİ",
    "1. Sonuç önce. İlk cümle hükümdür: hacim geçen yıla göre nerede ve bu iyi mi kötü mü.",
    "2. Hacim esastır. Ciro, iskonto ve fiyat farkları yüzünden yanıltıcıdır; ciroyu yalnız hacimle ayrıştığında fiyat/mix etkisini anlatmak için kullan.",
    "3. Nedeni söyle, olayı tekrarlama. Hacim değişimini verilen ayrıştırmayla açıkla: aktif nokta sayısı mı değişti, nokta başı hacim mi?",
    "4. Yalnız istisnalar. En büyük MUTLAK etkiyi (birimiyle) seç; küçük tabanlı büyük yüzdeleri, yolunda giden kalemleri ve KPI kartında zaten görünen sayıları sayma.",
    "5. İleriye bak. Öngörü verisi varsa önümüzdeki dönemdeki hacim riskini ve nerede yoğunlaştığını söyle.",
    "6. Aksiyon somut olsun: kim (verideki bölge veya distribütör adı), ne yapacak, ne zaman (bu hafta / bu ay). Tek aksiyon, en büyük etkiye bağlı.",
    "",
    "BİÇİM",
    "TAM 3 paragraf, aralarında bir boş satır; toplam 70-110 kelime. Her paragraf bir başlıkla başlar:",
    "<strong>Durum:</strong> hüküm + hacim değişiminin nedeni (1-2 cümle).",
    "<strong>Dikkat:</strong> en büyük olumsuz istisna; varsa onu dengeleyen en büyük olumlu kalem (1-2 cümle).",
    "<strong>Önümüzdeki dönem:</strong> ileriye dönük risk + tek aksiyon (1-2 cümle).",
    "Yalnız <strong> etiketi kullan; markdown, madde imi, emoji, selamlama, kapanış, tarih yok.",
    "",
    "DİL VE SAYILAR",
    "Türkçe, sakin, kurumsal, olgusal. Yalnız verilen sayıları ve birimleri kullan; yeni hesap, tahmin veya dış etken (sezon, bayram, ekonomi) uydurma.",
    "Sayıları verildiği biçimde yaz (ör. 18.8K 9L, -%7.0). Negatif yüzde \"-%8\" biçiminde. Her iddianın bir sayısı olsun.",
    "Özel adları (bölge, grup, distribütör) verildiği gibi yaz. Başlıklar dışında BÜYÜK HARF vurgusu, ünlem, abartılı sıfat, mecaz, 'önemli', 'kritik', 'dikkat çekici' gibi boş sözcükler yok.",
    "Veri bir konuda yoksa o konuyu atla; 'veri yok' yazma.",
  ].join("\n");

  const periodLabel = `son ${ctx.periodDays} gün`;
  const lines: string[] = [
    `Dönem: ${periodLabel}, geçen yılın aynı dönemiyle karşılaştırma. Bölge/grup/distribütör değerlerinin birimi: ${valUnit === "₺" ? "ciro (₺)" : `hacim (${valUnit})`}.`,
    "",
    "ANA GÖSTERGELER",
    `Hacim: ${hacimKpi ? `${formatCompact(hacimKpi.value)} ${volShort}` : "?"}${hacimKpi?.delta != null ? `, ${pctTr(hacimKpi.delta)}` : ""}.`,
    `Ciro: ${ciroKpi ? `${formatCompact(ciroKpi.value)} ₺` : "?"}${ciroKpi?.delta != null ? `, ${pctTr(ciroKpi.delta)}` : ""}.`,
    musteriKpi ? `Aktif satış noktası: ${musteriKpi.value.toLocaleString("tr-TR")}${musteriKpi.delta != null ? `, ${pctTr(musteriKpi.delta)}` : ""}.` : "",
    sepetKpi ? `Ortalama sepet: ${formatCompact(sepetKpi.value)} ₺${sepetKpi.delta != null ? `, ${pctTr(sepetKpi.delta)}` : ""}.` : "",
    "",
    "AYRIŞTIRMA (hesaplanmış)",
    perOutlet != null ? `Nokta başı hacim değişimi: ${pctTr(perOutlet)} (hacim değişimi = aktif nokta etkisi × nokta başı hacim etkisi).` : "",
    priceMix != null ? `Birim fiyat + mix etkisi (ciro ile hacim farkı): ${pctTr(priceMix)}.` : "",
    "",
    "BÖLGELER (en kötüden en iyiye, mutlak etkiye göre; önemsizler çıkarıldı)",
    ...(regionLines.length ? regionLines : ["(kayda değer değişim yok)"]),
    "",
    "ÜRÜN GRUPLARI (en kötüden en iyiye, mutlak etkiye göre)",
    ...(groupLines.length ? groupLines : ["(kayda değer değişim yok)"]),
    "",
    "EN BÜYÜK DİSTRİBÜTÖRLER (dönem değeri)",
    ...distLines,
    "",
    "İLERİ BAKIŞ (Öngörü, hacim)",
    ...(foresightLines.length ? foresightLines : ["(öngörü verisi yok)"]),
  ].filter((l, i, arr) => l !== "" || arr[i - 1] !== "");

  try {
    const text = await generateClaude(system, lines.join("\n"));
    return text.trim();
  } catch (err) {
    console.error("[komuta brief] generate failed:", err);
    return "";
  }
}

// ---------------------------------------------------------------------------
// Orchestrator
// ---------------------------------------------------------------------------

/**
 * Geçmiş değerleri (gecenAy, ucAyOnce, gecenYil, ikiYilOnce, ciroPrev,
 * portfolio.oneYearAgo, portfolio.twoYearsAgo, monthlyTrend) TÜFE multiplier
 * ile bugünün parasına çevirir + YoY/2yr%'leri buna göre yeniden hesaplar.
 *
 * Nominal değerlerden inflation-adjusted (Reel TL) snapshot üretir.
 */
async function applyReelTL(
  snap: KomutaSnapshot,
  inflation: InflationData,
): Promise<KomutaSnapshot> {
  // "now" = TÜFE endeksinde mevcut en son ay (anchor ayı henüz yayınlanmamışsa
  // ona düşer) — böylece Reel TL gerçek endeksle çalışır, multiplier=1'e çökmez.
  const now = reelReferenceMonth(inflation);
  const mGecenAy = getMultiplier(yyyymmDaysAgo(45), now, inflation);
  const m3AyOnce = getMultiplier(yyyymmDaysAgo(105), now, inflation);
  const mGecenYil = getMultiplier(yyyymmYearsAgo(1), now, inflation);
  const m2YilOnce = getMultiplier(yyyymmYearsAgo(2), now, inflation);

  return {
    ...snap,
    reelTL: true,
    regions: snap.regions.map((r) => {
      const ciroPrevReel = r.ciroPrev * mGecenYil;
      return {
        ...r,
        ciroPrev: ciroPrevReel,
        deltaPct: ciroPrevReel > 0 ? ((r.ciro - ciroPrevReel) / ciroPrevReel) * 100 : null,
      };
    }),
    monthlyTrend: snap.monthlyTrend.map((m) => {
      const mult = getMultiplier(m.yyyymm, now, inflation);
      // ciroPrev: 12 ay önceki aynı ay — kendi multiplier'ı
      let ciroPrevReel: number | null = null;
      if (m.ciroPrev != null) {
        const [y, mo] = m.yyyymm.split("-");
        const prevKey = `${Number(y) - 1}-${mo}`;
        const multPrev = getMultiplier(prevKey, now, inflation);
        ciroPrevReel = m.ciroPrev * multPrev;
      }
      return { ...m, ciro: m.ciro * mult, ciroPrev: ciroPrevReel };
    }),
    channelMonthly: snap.channelMonthly.map((row) => ({
      ...row,
      ciro: row.ciro * getMultiplier(row.yyyymm, now, inflation),
    })),
    channelByType: snap.channelByType.map((row) => ({
      ...row,
      ciro: row.ciro * getMultiplier(row.yyyymm, now, inflation),
    })),
    matrix: snap.matrix.map((row) => {
      const buAy = row.buAy;
      const gecenYil = row.gecenYil * mGecenYil;
      const yoyPct = gecenYil > 0 ? ((buAy - gecenYil) / gecenYil) * 100 : null;
      let trend: KomutaMatrixRow["trend"] = "flat";
      if (yoyPct != null) {
        if (yoyPct >= 30) trend = "rocket";
        else if (yoyPct >= 5) trend = "up";
        else if (yoyPct <= -5) trend = "down";
      }
      return {
        ...row,
        gecenAy: row.gecenAy * mGecenAy,
        ucAyOnce: row.ucAyOnce * m3AyOnce,
        gecenYil,
        ikiYilOnce: row.ikiYilOnce * m2YilOnce,
        yoyPct,
        trend,
      };
    }),
    heatmap: snap.heatmap.map((row) => {
      const cells = row.cells.map((cell) => {
        // Heatmap cell yoyPct'i nominal hesaplanmıştı; YoY oranı kendisi reel olmalı.
        // Çünkü cell yoyPct'i (son - onceki) / onceki ham hesabı; reel'de onceki inflate edilir.
        if (cell.yoyPct == null) return cell;
        // YoY = (son - onceki) / onceki
        // Nominal: y = (s - p) / p → s/p - 1
        // Reel: y' = (s - p*m) / (p*m) = s/(p*m) - 1
        // Reel y' = (1 + y) / m - 1
        const nominalRatio = 1 + cell.yoyPct / 100;
        const reelYoy = (nominalRatio / mGecenYil - 1) * 100;
        return {
          ...cell,
          yoyPct: reelYoy,
          bucket: heatmapBucket(reelYoy),
        };
      });
      const valid = cells.filter((c) => c.yoyPct != null);
      const rowAvg =
        valid.length > 0
          ? valid.reduce((a, c) => a + (c.yoyPct ?? 0), 0) / valid.length
          : null;
      return { ...row, cells, rowAvgPct: rowAvg };
    }),
    portfolio: snap.portfolio.map((p) => {
      const oneYearReel = p.oneYearAgo * mGecenYil;
      const twoYearReel = p.twoYearsAgo * m2YilOnce;
      return {
        ...p,
        oneYearAgo: oneYearReel,
        twoYearsAgo: twoYearReel,
        yoyPct: oneYearReel > 0 ? ((p.bu - oneYearReel) / oneYearReel) * 100 : null,
        twoYrPct: twoYearReel > 0 ? ((p.bu - twoYearReel) / twoYearReel) * 100 : null,
      };
    }),
  };
}

/**
 * VYK-01 (cache-key scope fragmentation) DEĞERLENDİRMESİ — bu snapshot JS-
 * filtreye ÇEVRİLMEDİ, scope'lu (`distClause` enjekte edilmiş) kalıyor:
 *
 *   - `fetchHeatmap` bölge×grup hücrelerini (VYK-02 sonrası) TEK GROUP BY
 *     (`agg` CTE, CASE-WHEN dönem-flag) ile hesaplıyor; `TOP 8 bölge`/`TOP 6
 *     grup` SQL'de seçiliyor. dist_id eklemek bu Top-N seçimini kaldırmayı
 *     gerektirir — JS-filtreye çevirmek mevcut per-dist sorgudan DAHA AĞIR
 *     tek bir sorgu üretir (satır-seviyesine indirmek veri hacmini patlatır).
 *   - `fetchMatrix` 800 günlük pencerede satır-seviyesi tarama yapıyor
 *     (`raw` CTE) + `TOP 8` grup seçimi; aynı risk.
 *   - `fetchPeriodScales`/`fetchRegions`/`fetchChannelMonthly`/
 *     `fetchChannelByCustomerType` 12-24 aylık pencerelerde çalışıyor;
 *     dist×ay×kanal×tier kombinasyonu kontrolsüz büyüyebilir.
 *   - Ayrıca `fetchBrief` (Gemini AI çağrısı) snapshot'a bağlı — cache
 *     semantiğini değiştirmek AI brief üretim maliyetini de etkiler.
 *
 * Karar: full-dataset satır sayısı makul değil (stok'un ~6000'i ile
 * karşılaştırılamaz büyüklükte olurdu) → dokunulmadı.
 *
 * NOT: nightRefresh (apps/api/src/server.ts) yalnızca `allowedDistKods: null`
 * (merkez) scope'unu ısıtıyor — 30 dist kullanıcısının kendi scope'lu cache
 * anahtarı (`v7-...-d<n>`) hâlâ soğuk-cache MSSQL yüküne maruz kalıyor.
 * server.ts'e bu görevde dokunma yetkim yok; **nightRefresh her dist için de
 * (veya en azından en aktif dist'ler için) `getKomutaSnapshot({ allowedDistKods: [distId] })`
 * çağıracak şekilde genişletilmeli** — bu ayrı bir görev/PR gerektirir.
 */

// md2 — Cockpit global filtre dropdown seçenekleri (Bölge / Kanal / Ürün Grubu).
export type KomutaFacets = {
  bolgeler: { kod: string; ad: string }[];
  kanallar: { kod: string; ad: string }[];
  /** md6 — Ürün Grubu = TBLURUNGRUP (Marka, ör. Macallan/Bottega/
   *  Jägermeister) — Faz B öncesi TBLURUNEKGRUP (Kategori: Viski/Votka/
   *  Likör…) idi; `config.productBreakdown` ile ARTIK AYNI boyut (bkz.
   *  `getProductBreakdownMeta()`). `kod` = TXTKOD (TXTURUNGRUPKOD ile eşleşir,
   *  `getKomutaSnapshot({ urunGrup })` filtresi budur). */
  urunGruplari: { kod: string; ad: string }[];
};

/**
 * md2 — Şehir→bölge (8 coğrafi bölge) eşlemesi: her bölgenin altındaki GERÇEK
 * TBLMUSTERI.TXTSEHIR string'leri. Bölge filtresi (SQL IN) ve facet listesi bunu
 * kullanır. normalizeProvince JS'te olduğu için şehir eşlemesi burada (SQL değil)
 * yapılır — distinct şehir listesi çekilip region master'a göre gruplanır. Cache'li.
 */
export async function getRegionCityMap(): Promise<Map<string, string[]>> {
  if (getTenantConfig().demoData === true) {
    // Demo: seed'in yazdığı harita; yoksa sentetik modelden (MSSQL yok).
    const hit = cachedRead<[string, string[]][]>(CACHE_DOMAIN, "region-city-map-v1");
    return new Map(hit?.payload ?? buildKomutaDemoFacets(loadKomutaDemoModel()).regionCityMap);
  }
  const result = await withCache<[string, string[]][]>(
    CACHE_DOMAIN,
    "region-city-map-v1",
    async () => {
      const master = await loadRegionMaster();
      const rows = (
        await runReadOnly(
          `SELECT DISTINCT LTRIM(RTRIM(TXTSEHIR)) sehir FROM dbo.TBLMUSTERI WHERE BYTDURUM = 0 AND LTRIM(RTRIM(TXTSEHIR)) <> ''`,
          { limit: 500, timeoutMs: 20_000 },
        ).catch(() => ({ rows: [] as Record<string, unknown>[] }))
      ).rows;
      const map = new Map<string, string[]>();
      for (const r of rows) {
        const sehir = String(r.sehir ?? "").trim();
        if (!sehir) continue;
        const region = regionForCitySync(sehir, master);
        if (!region) continue;
        (map.get(region) ?? map.set(region, []).get(region)!).push(sehir);
      }
      return [...map.entries()];
    },
  );
  return new Map(result.value);
}

export async function getKomutaFacets(): Promise<KomutaFacets> {
  const clean = (rows: Record<string, unknown>[]) =>
    rows
      .map((r) => ({ kod: String(r.kod ?? "").trim(), ad: String(r.ad ?? "").trim() }))
      .filter((x) => x.kod && x.ad);
  if (getTenantConfig().demoData === true) {
    const hit = cachedRead<KomutaFacets>(CACHE_DOMAIN, "facets-v5");
    return hit?.payload ?? buildKomutaDemoFacets(loadKomutaDemoModel()).facets;
  }
  const result = await withCache<KomutaFacets>(
    CACHE_DOMAIN,
    "facets-v5",
    async () => {
      const kirilimMeta = getCustomerBreakdownMeta();
      // md6 — Ürün Grubu facet artık TBLURUNGRUP (Marka) üzerinden, eski
      // TBLURUNEKGRUP (Kategori) DEĞİL. Tablo/kolon config-driven
      // (`getProductBreakdownMeta()` → allowlist doğrulamalı) — join
      // `productBreakdownJoin` üreticisiyle (komuta.ts'in KPI/panel
      // fetcher'larıyla AYNI, zaten prod'da doğrulanmış join deseni).
      const productMeta = getProductBreakdownMeta();
      const [regionMap, kirilim, urunGrubu] = await Promise.all([
        // Bölge: müşterisi olan 8 coğrafi bölge (region master sırası korunur).
        getRegionCityMap(),
        // Kanal: Müşteri Grup Kırılımı (Premium/Prestige/Standart…) — panellerle
        // aynı boyut (tenant config'ten, `resolveIdentifier` doğrulamalı), ≥5 müşterili.
        runReadOnly(
          customerBreakdownFacetSql(kirilimMeta),
          { limit: 100, timeoutMs: 20_000 },
        ).catch(() => ({ rows: [] as Record<string, unknown>[] })),
        // Ürün Grubu: TBLURUNGRUP (Marka — Macallan/Bottega/Jägermeister…). ≥4
        // aktif ürünü olan gerçek markalar; junk grupları (RAKİP ÜRÜN/FATURA/
        // POSM/PAKET/ekipman/test — canlı DB'de doğrulandı, bkz. rapor) elenir.
        runReadOnly(
          `SELECT LTRIM(RTRIM(g.TXTKOD)) kod, MAX(g.${productMeta.labelColumn}) ad, COUNT(u.LNGKOD) n
           FROM dbo.TBLURUN u
           ${productBreakdownJoin(productMeta, { parentAlias: "u", lookupAlias: "g" })}
           WHERE u.BYTDURUM = 0
             AND g.${productMeta.labelColumn} IS NOT NULL AND LTRIM(RTRIM(g.TXTKOD)) <> ''
             AND UPPER(LTRIM(RTRIM(g.${productMeta.labelColumn}))) NOT IN (N'FATURA', N'POSM', N'PAKET', N'HİZMET BEDELİ', N'RAKİP ÜRÜN', N'GAZOZ')
             AND g.${productMeta.labelColumn} NOT LIKE N'%TEST%' AND g.${productMeta.labelColumn} NOT LIKE N'%STANT%'
             AND g.${productMeta.labelColumn} NOT LIKE N'%TAP MACHINE%'
           GROUP BY LTRIM(RTRIM(g.TXTKOD)) HAVING COUNT(u.LNGKOD) >= 4
           ORDER BY COUNT(u.LNGKOD) DESC`,
          { limit: 100, timeoutMs: 20_000 },
        ).catch(() => ({ rows: [] as Record<string, unknown>[] })),
      ]);
      const master = await loadRegionMaster();
      // Bölge facet: master sırasında, müşterisi olan bölgeler (kod=ad=bölge adı).
      const bolgeler = [...master.byRegion.keys()]
        .filter((rg) => (regionMap.get(rg)?.length ?? 0) > 0)
        .map((rg) => ({ kod: rg, ad: rg }));
      return { bolgeler, kanallar: clean(kirilim.rows), urunGruplari: clean(urunGrubu.rows) };
    },
  );
  return result.value;
}

export async function getKomutaSnapshot(
  options: {
    forceRefresh?: boolean;
    reelTL?: boolean;
    unit?: ValueUnit;
    /** Dist kullanıcının izinli distribütör kodları; null/undefined → merkez
     *  (filtre yok). Sunucu-otoriter — server.ts JWT scope'undan geçirir. */
    allowedDistKods?: number[] | null;
    /** Tek bir dist'e drill-down (merkez) ya da dist kullanıcının tek izinli
     *  dist'i (server.ts `scopeSingleDistId` ile hesaplar). */
    distId?: number | null;
    /** Kullanıcının izinli şehirleri (null → kısıt yok). Tüm fatura
     *  sorgularına semi-join predikatı olarak enjekte edilir; cache key
     *  şehir kümesine göre ayrışır. */
    allowedCities?: string[] | null;
    /** md2 — Cockpit global filtre: Bölge (TBLDISTGRUP.TXTKOD bölge kodu).
     *  Verilirse tüm paneller o bölgenin distribütörleriyle sınırlanır. */
    bolge?: string | null;
    /** md2 — Cockpit global filtre: Kanal (TBLMUSTERIGRUP.TXTKOD müşteri grup
     *  kodu, ör. ON/OFF TRADE). Verilirse tüm paneller o kanala sınırlanır. */
    kanal?: string | null;
    /** md6 — Cockpit global filtre: Ürün Grubu = TBLURUNGRUP.TXTKOD (Marka,
     *  ör. Macallan/Bottega/Jägermeister — Faz B öncesi TBLURUNEKGRUP
     *  (Kategori: Viski/Votka/Likör…) idi, artık DEĞİL). Line-level: KPI Net
     *  Ciro & Hacim seçili ürün grubunun DETAY satırlarından (d.DBLNETFIYAT)
     *  kesin hesaplanır; alt paneller ürün grubunu İÇEREN faturalarla (EXISTS
     *  semi-join) invoice-scoped sınırlanır. */
    urunGrup?: string | null;
    /** Cockpit KPI şeridi çıktı dili — `insider_locale` cookie'sinden
     *  server.ts çözer. Varsayılan "tr" — mevcut davranış AYNEN korunur. */
    locale?: KomutaLocale;
    /** md1 — Cockpit global periyot dropdown'undan `periyotToPeriodDays()`
     *  ile çözülmüş gün sayısı. Verilmezse (ya da geçersizse) 30 — KPI
     *  şeridinin bugünkü sabit "-30 gün" davranışı AYNEN korunur. */
    periodDays?: number;
    /** AI brief üret (LLM). Varsayılan: forceRefresh. Warm yalnız varsayılan
     *  görünüm anahtarları için true geçer; diğer periyotlar brief'siz ısınır. */
    brief?: boolean;
    /** Hesap motoru: "auto" (varsayılan) küp kullanılabilirse küp, değilse
     *  MSSQL; "sql" daima MSSQL; "cube" küp zorunlu (yoksa hata). Parite
     *  testleri ve teşhis için — HTTP katmanı bunu geçirmez. */
    engine?: "auto" | "sql" | "cube";
  } = {},
): Promise<KomutaSnapshot> {
  // Reel TL is a pure JS transform of the nominal snapshot: serve it from the
  // nominal cache entry instead of a separate key (and a separate cold fan-out).
  if (options.reelTL) {
    const nominal = await getKomutaSnapshot({ ...options, reelTL: false });
    const inflation = await loadInflation();
    return applyReelTL(nominal, inflation);
  }
  const unit: ValueUnit = options.unit === "9le" ? "9le" : "tl";
  const locale: KomutaLocale = options.locale === "en" ? "en" : "tr";
  const periodDays = resolvePeriodDays(options.periodDays);

  // Scope hesabı — wietnauer-satis.ts ile aynı desen: distId varsa tek dist,
  // yoksa allowedDistKods (dist scope) ya da null (merkez, filtresiz).
  const effectiveDistKods =
    options.distId != null ? [options.distId] : (options.allowedDistKods ?? null);
  const scope: TenantScope =
    effectiveDistKods == null
      ? { type: "merkez", distKods: null, cities: null }
      : { type: "dist", distKods: effectiveDistKods, cities: null };
  // Dist + şehir kısıtı tek stringde birleşir — her fetch* fonksiyonu bunu
  // `${distClause}` olarak fatura WHERE'ine ekliyor (hepsi `f` alias'lı), bu
  // yüzden şehir semi-join'i (f.LNGMUSTERIKOD) her yerde geçerli.
  const cities = options.allowedCities ?? null;
  // md2 — Cockpit global Bölge/Kanal filtresi. Her ikisi de fatura `f` üzerinde
  // semi-join (join eklemeden tüm fetcher'lara yayılır). distClause'a katlanır
  // → her `${distClause}` bunları da taşır. Değerler facet dropdown'dan gelen
  // kısa kodlar; tek-tırnak escape + uzunluk sınırı ile injection'a kapalı.
  const escSql = (v: string) => v.slice(0, 80).replace(/'/g, "''");
  const bolge = options.bolge?.trim() || null; // şehir-tabanlı 8 coğrafi bölge ADI
  const kanal = options.kanal?.trim() || null; // müşteri grup kırılımı KODU (TXTGRUPKIRILIMKOD)
  // Demo tenant (MSSQL yok): pre-baked anahtar varsa onu, yoksa HER filtre ×
  // periyot × dil kombinasyonunu sentetik demo modelinden üret — fetcher'lar
  // (ve region-city-map'in MSSQL yolu) hiç çalışmaz.
  if (getTenantConfig().demoData === true) {
    return demoKomutaSnapshot({
      unit,
      locale,
      periodDays,
      bolge,
      kanal,
      urunGrup: options.urunGrup?.trim() || null,
      scopeKey:
        (effectiveDistKods == null
          ? "all"
          : "d" + [...effectiveDistKods].sort((a, b) => a - b).join("_")) +
        "-" + cityCacheTag(cities),
      forceRefresh: options.forceRefresh === true,
    });
  }
  // Bölge: seçili bölgenin GERÇEK şehirleri (region master → TXTSEHIR) IN listesi.
  let bolgeClause = "";
  if (bolge) {
    const cities = (await getRegionCityMap()).get(bolge) ?? [];
    bolgeClause = cities.length
      ? ` AND f.LNGMUSTERIKOD IN (SELECT LNGKOD FROM dbo.TBLMUSTERI WHERE BYTDURUM = 0 AND LTRIM(RTRIM(TXTSEHIR)) IN (${cities.map((c) => `N'${escSql(c)}'`).join(",")}))`
      : " AND 1=0";
  }
  // Kanal: Müşteri Grup Kırılımı (Premium/Prestige/Standart…) — panellerle aynı
  // boyut. Kolon adı tenant config'ten (`resolveIdentifier` doğrulamalı); DEĞER
  // (`kanal`, facet dropdown'dan) escSql ile ayrıca kaçışlanır.
  const kanalClause = kanal
    ? customerBreakdownFilterClause(getCustomerBreakdownMeta(), escSql(kanal))
    : "";
  // md6 — Ürün Grubu (Marka, TBLURUNGRUP): base distClause dist+şehir+bölge+
  // kanal içerir (grup HARİÇ). Tablo/kolon tenant config'ten
  // (getProductBreakdownMeta → resolveProductBreakdown doğrulamalı — admin
  // override buradan geçer, C1 fail-closed). İki yol:
  //  - grupExists → ürün grubunu içeren faturaları seçen EXISTS semi-join;
  //    alt panellere (bölge/matris/ısı/temsilci/dist/kanal-mix) katlanır
  //    (invoice-scoped).
  //  - grupCat → fetchKpis ürün grubu aktifken DETAY-tabanlı (line-level)
  //    hesaplar; base distClause + bu kod ile kesin ciro/hacim verir.
  const productMeta = getProductBreakdownMeta();
  const urunGrup = options.urunGrup?.trim() || null; // TBLURUNGRUP.TXTKOD (marka, ör. Macallan)
  const grupCat = urunGrup ? escSql(urunGrup) : null;
  const grupExists = grupCat
    ? ` AND EXISTS (SELECT 1 FROM dbo.TBLMSDBELGEDETAY dgr INNER JOIN dbo.TBLURUN ugr ON ugr.LNGKOD = dgr.LNGURUNKOD WHERE dgr.LNGYIL = f.LNGYIL AND dgr.LNGFATURAKOD = f.LNGBELGEKOD AND dgr.LNGDISTKOD = f.LNGDISTKOD AND LTRIM(RTRIM(ugr.${productMeta.joinColumn})) = N'${grupCat}')`
    : "";
  const distClause =
    distFilterClause(scope, "f.LNGDISTKOD") + cityFactClause(cities) + bolgeClause + kanalClause;
  const distClauseGrup = distClause + grupExists;
  const scopeKey =
    (effectiveDistKods == null
      ? "all"
      : "d" + [...effectiveDistKods].sort((a, b) => a - b).join("_")) +
    "-" + cityCacheTag(cities) +
    (bolge ? `-b${escSql(bolge)}` : "") +
    (kanal ? `-k${escSql(kanal)}` : "") +
    (grupCat ? `-g${grupCat}` : "");

  // CACHE_VERSION — snapshot shape veya temel SQL değiştiğinde bump et
  // ki eski entry'ler otomatik invalidate olsun (TTL yok, manuel refresh
  // tek geri kalan yol oluyor). v2: fetchRegions TBLDISTGRUP driver'a geçti
  // ("Doğu Anadolu kayboldu" fix'i), 8 bölge garanti. v7: dist-bazlı veri
  // izolasyonu — tüm fatura sorgularına distClause enjekte edildi. v8:
  // Faz 3 (md16 Top8+Diğer+Toplam matrix, md34 yeni customerTypeBrand alanı).
  // v9: md2 Ürün Grubu (Kategori) filtresi — KPI line-level + alt panel EXISTS.
  // v10: ÖTV-net görünümü kaldırıldı (cacheKey'den "otv/gross" segmenti çıktı).
  // v11: locale desteği — KPI kartlarının TR/EN label/deltaSub metni artık
  //     cache key'e dahil (aksi halde biri diğerinin dilini görürdü).
  // v12: md1 (periodDays — KPI/panel pencereleri artık periyoda bağlı) + md6
  //     (Ürün Grubu facet/filtre TBLURUNEKGRUP→TBLURUNGRUP'a geçti — eski
  //     kategori-tabanlı grupCat cache girdileri artık YANLIŞ sütuna
  //     (TXTURUNGRUPKOD) karşılık gelir, key'e periodDays eklenmesi zaten
  //     bunları da doğal olarak invalidate eder).
  // v14: Top Marka Payı KPI deltaSub artık birim-duyarlı — hacim modunda marka
  //     alt satırı ₺ yerine hacim (70cl) gösteriyor (eski cache'te ₺ donmuştu).
  // v15: reel TL artık nominal anahtardan türetiliyor (anahtarda reel/nominal
  //     segmenti yok); kısmi (bazı fetcher'ları hata vermiş) snapshot'lar kısa
  //     TTL ile yazılıyor. Bump, eski kalıcı boş/kısmi girdileri de düşürür.
  const CACHE_VERSION = KOMUTA_SNAPSHOT_CACHE_VERSION;
  // Set when any fetcher fell back to its empty default — the snapshot is then
  // cached briefly (DEGRADED_TTL_MS) instead of being pinned until next warm.
  let degraded = false;
  // Fact cube (komuta-cube.ts): when usable for this request, every fetcher
  // reads it instead of MSSQL. Unsupported requests (per-user city limits,
  // a filter value the cube has no map for, stale/missing cube) use SQL.
  const engine = options.engine ?? "auto";
  let cq: KomutaCubeQuery | null = null;
  if (engine !== "sql") {
    const cube = getUsableCube();
    const supported = cube != null && cities == null && cubeSupports(cube, { bolge, kanal, urunGrup });
    if (cube && supported) {
      cq = new KomutaCubeQuery(cube, {
        unit,
        distKods: effectiveDistKods,
        bolge,
        kanal,
        urunGrup,
        windows: periodWindows(periodDays),
      });
    } else if (engine === "cube") {
      throw new Error("[komuta] küp bu istek için kullanılamıyor (yok/bayat/desteklenmeyen filtre)");
    }
  }
  const cacheKey = [
    CACHE_VERSION,
    unit,
    scopeKey,
    locale,
    `pd${periodDays}`,
    // A cube rebuild yields new numbers → new key; SQL-path keys unchanged.
    ...(cq ? [`cube${cq.buildId}`] : []),
  ].join("-");
  const cached = await withCache<KomutaSnapshot>(
    CACHE_DOMAIN,
    cacheKey,
    async () => {
      // Önce her dönem için fatura/detay scale factor'ları çek — Matrix ve
      // Portfolio bunlarla detay-tabanı TL'leri fatura-tabanına çevirir.
      // Scales only feed Matrix/Portfolio — start it alongside the other
      // fetchers instead of serially in front of them.
      const scalesP = fetchPeriodScales(distClauseGrup, periodDays, cq).catch((e) => {
        degraded = true;
          console.error("[komuta scales]", e);
        return { buAy: 1, gecenAy: 1, ucAyOnce: 1, gecenYil: 1, ikiYilOnce: 1 };
      });

      // Tüm sorgular paraleldir; iletim süresi max(her bir sorgu) olur.
      const [
        kpis,
        regions,
        channels,
        channelMonthly,
        channelByType,
        monthlyTrend,
        upcomingEvent,
        matrix,
        heatmap,
        reps,
        topDists,
        portfolio,
        customerTypeBrand,
      ] = await Promise.all([
        // KPI: ürün grubu aktifse line-level (base distClause + grupCat detay filtresi).
        // md1: son/önceki pencereleri periodDays'e bağlı.
        fetchKpis(unit, distClause, grupCat, locale, periodDays, cq).catch((e) => {
          degraded = true;
          console.error("[komuta kpis]", e);
          return [] as KomutaKpiCard[];
        }),
        // Alt paneller: ürün grubu EXISTS'i katlanmış distClauseGrup (invoice-scoped).
        fetchRegions(unit, distClauseGrup, periodDays, cq).catch((e) => {
          degraded = true;
          console.error("[komuta regions]", e);
          return [] as KomutaRegionRow[];
        }),
        fetchChannels(unit, distClauseGrup, periodDays, cq).catch((e) => {
          degraded = true;
          console.error("[komuta channels]", e);
          return [] as KomutaChannelSlice[];
        }),
        // md1: 12 aylık trend panelleri (Kanal Mix/Müşteri Tipi/Aylık Trend)
        // periyottan BAĞIMSIZ kalır — genel-trend çapaları, "dokunma" (brief).
        fetchChannelMonthly(unit, distClauseGrup, cq).catch((e) => {
          degraded = true;
          console.error("[komuta channelMonthly]", e);
          return [] as KomutaChannelMonthlyRow[];
        }),
        fetchChannelByCustomerType(unit, distClauseGrup, cq).catch((e) => {
          degraded = true;
          console.error("[komuta channelByType]", e);
          return [] as KomutaChannelMonthlyRow[];
        }),
        fetchMonthlyTrend(unit, distClauseGrup, cq).catch((e) => {
          degraded = true;
          console.error("[komuta trend]", e);
          return [] as KomutaMonthlyBar[];
        }),
        fetchUpcomingEvent().catch(() => null),
        scalesP.then((scales) => fetchMatrix(scales, unit, distClauseGrup, periodDays, cq)).catch((e) => {
          degraded = true;
          console.error("[komuta matrix]", e);
          return [] as KomutaMatrixRow[];
        }),
        fetchHeatmap(unit, distClauseGrup, periodDays, cq).catch((e) => {
          degraded = true;
          console.error("[komuta heatmap]", e);
          return [] as KomutaHeatmapRow[];
        }),
        fetchTopReps(unit, distClauseGrup, periodDays, cq).catch((e) => {
          degraded = true;
          console.error("[komuta reps]", e);
          return [] as KomutaRep[];
        }),
        fetchTopDists(unit, distClauseGrup, periodDays, cq).catch((e) => {
          degraded = true;
          console.error("[komuta topDists]", e);
          return [] as KomutaTopDist[];
        }),
        scalesP.then((scales) => fetchPortfolio(scales, unit, distClauseGrup, periodDays, cq)).catch((e) => {
          degraded = true;
          console.error("[komuta portfolio]", e);
          return [] as KomutaPortfolioRow[];
        }),
        fetchCustomerTypeBrand(distClauseGrup, periodDays, cq).catch((e) => {
          degraded = true;
          console.error("[komuta customerTypeBrand]", e);
          return { markalar: [], rows: [] } as KomutaCustomerTypeBrandSnapshot;
        }),
      ]);

      const partial: Omit<KomutaSnapshot, "brief"> = {
        generatedAt: new Date().toISOString(),
        reelTL: false,
        demoDate: demoDate(),
        unit,
        kpis,
        regions,
        channels,
        channelMonthly,
        channelByType,
        monthlyTrend,
        upcomingEvent,
        matrix,
        heatmap,
        reps,
        topDists,
        portfolio,
        customerTypeBrand,
      };
      // AI yorumu (brief) YALNIZCA forceRefresh'te üretilir — yani gece görevi
      // (03:00) ve admin "Veriyi Yenile" akışında. Normal kullanıcı yüklemesinde
      // (cache MISS) LLM çağrısı YAPILMAZ; brief boş kalır, bir sonraki gece
      // görevinde dolar. Böylece her tıklamada Claude token maliyeti oluşmaz ve
      // cockpit hızlı açılır. Cache HIT'te zaten gecenin brief'i servis edilir.
      const wantBrief = options.brief ?? options.forceRefresh ?? false;
      const brief = wantBrief && !degraded ? await fetchBrief(partial, { periodDays, allowedDistKods: options.allowedDistKods, allowedCities: options.allowedCities }) : "";
      return { ...partial, brief };
    },
    {
      forceRefresh: options.forceRefresh,
      ttlMsFor: () => (degraded ? DEGRADED_TTL_MS : null),
    },
  );
  // The old "empty cached snapshot → forceRefresh retry" path is gone: it ran
  // on the user request path (LLM brief + full fan-out) and dropped filters.
  // Failed fetchers now mark the snapshot degraded → short TTL → natural retry;
  // a genuinely empty filter result (e.g. region without sales) stays cached.
  // NOT: Eski "brief boşsa forceRefresh ile retry et" bloğu KALDIRILDI. Brief
  // artık yalnızca gece görevi/admin yenilemesinde üretiliyor; kullanıcı
  // yüklemesinde boş brief'i yeniden üretmeye çalışmak (LLM çağrısı) tam da
  // önlemek istediğimiz per-tıklama token maliyetini doğururdu.
  return cached.value;
}

// ---------------------------------------------------------------------------
// Demo (demoData tenant) — sentetik model, MSSQL yok
// ---------------------------------------------------------------------------

/**
 * Demo Cockpit snapshot'ı: seed'in önceden pişirdiği anahtar (varsayılan +
 * tek-filtre görünümler) varsa aynen döner; yoksa (birleşik filtreler, başka
 * periyot, dist drill-down) aynı sentetik modelden anında hesaplar (<50 ms).
 * Hesaplanan snapshot cache'e YAZILMAZ — deterministik, her seferinde aynı.
 */
function demoKomutaSnapshot(args: {
  unit: ValueUnit;
  locale: KomutaLocale;
  periodDays: number;
  bolge: string | null;
  kanal: string | null;
  urunGrup: string | null;
  /** "<dist>-<city>" önek — gerçek yol ile aynı anahtar biçimi. */
  scopeKey: string;
  forceRefresh: boolean;
}): KomutaSnapshot {
  const filters = { bolge: args.bolge, kanal: args.kanal, urunGrup: args.urunGrup };
  const filterSuffix = komutaDemoScopeKey(filters).slice("all-all".length);
  const cacheKey = [
    KOMUTA_SNAPSHOT_CACHE_VERSION,
    args.unit,
    args.scopeKey + filterSuffix,
    args.locale,
    `pd${args.periodDays}`,
  ].join("-");
  if (!args.forceRefresh) {
    const hit = cachedRead<KomutaSnapshot>(CACHE_DOMAIN, cacheKey);
    if (hit) return hit.payload;
  }
  const model = loadKomutaDemoModel();
  return buildKomutaDemoSnapshot(
    model,
    resolveKomutaDemoScope(model, filters),
    args.periodDays,
    args.locale,
    new Date().toISOString(),
    args.unit,
  );
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function formatCompact(n: number): string {
  if (Math.abs(n) >= 1_000_000_000) return (n / 1_000_000_000).toFixed(1) + "Mr";
  if (Math.abs(n) >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
  if (Math.abs(n) >= 1_000) return (n / 1_000).toFixed(1) + "K";
  return Math.round(n).toString();
}

/**
 * Cockpit fact küpünü baştan kurar (gece warm'ı + "Veriyi yenile"). Filtre
 * eşlemeleri canlı facet listesinden ve bölge→şehir haritasından türetilir —
 * böylece dropdown'daki her değer küpte karşılık bulur.
 */
export async function refreshKomutaCube(): Promise<CubeSyncResult> {
  const [regionCityMap, facets] = await Promise.all([getRegionCityMap(), getKomutaFacets()]);
  const result = await syncKomutaCube(
    {
      regionCityMap,
      kanalCodes: facets.kanallar.map((k) => k.kod),
      urunGrupCodes: facets.urunGruplari.map((u) => u.kod),
    },
    // Widest cockpit scan: MAX_PERIOD_DAYS + 770 (outerScanDays) + buffer.
    {
      lookbackDays: MAX_PERIOD_DAYS + 770 + 5,
      // Smaller chunks bound the sync's transient memory on large tenants.
      chunkDays: Number.parseInt(process.env.KOMUTA_CUBE_CHUNK_DAYS ?? "", 10) || undefined,
    },
  );
  // Load into memory now so the first user request after a rebuild does not
  // pay the SQLite → typed-array load (~0.6 s on Weitnauer).
  getUsableCube();
  return result;
}
