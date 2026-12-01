/**
 * Demo seed — Marka & SKU (Dashboard #4, `wietnauer-marka.ts`).
 *
 * `fmcg-demo` (demoData:true) MSSQL'e bağlanmaz; v3 ekranları `withCache`
 * ile okunur. Bu dosya, ekranın DEFAULT açılışında `getWietnauerMarkaSnapshot()`
 * içindeki `withCache(CACHE_DOMAIN, cacheKey, ...)` çağrısının okuyacağı KESIN
 * cache satırını PRE-BAKE eder (SQLite `cache_entries` tablosu) — demo'da
 * gerçek SQL hiç çalışmaz, bu satır zaten mevcutsa fetch tetiklenmez.
 *
 * KESIN cache anahtarı türetimi (bkz. `packages/core/src/wietnauer-marka.ts`):
 *   - CACHE_DOMAIN = "wietnauer-marka"
 *   - CACHE_VERSION = "v3"
 *   - cacheKey = `${CACHE_VERSION}-${stratKey || "none"}-${cityCacheTag(cities)}-${win.key}`
 *
 * Default istek bileşenleri (apps/api/src/server.ts `makeV3Handler` +
 * `packages/core/src/auth.ts` `resolveTenantScope`):
 *   - `strategicBrands`: `tenant.strategicBrands ?? []` — `FMCG_DEMO_CONFIG`
 *     (packages/core/src/tenant/configs/fmcg-demo.ts) alanı TANIMSIZ →
 *     `strategicBrands = []` → `stratKey = [].map(...).sort().join("|") = ""`
 *     → `stratKey || "none"` → **"none"**.
 *   - `allowedCities`: `resolveTenantScope()` demo dalı (`getTenantConfig()
 *     .demoData === true`) HER ZAMAN `{ type: "merkez", distKods: null,
 *     cities: null }` döner (Panorama-scoping demo'da geçersiz) → `cities =
 *     null` → `cityCacheTag(null)` → **"all"**.
 *   - `dateFrom`/`dateTo`: ekran query param'sız açılır → `parseDateRange()`
 *     `null`/`null` döner → `resolveWindowBounds(null, null, 30)` fallback
 *     dalına düşer → `win.key = "${fallbackDays}g"` = **"30g"**.
 *
 * → KESIN key: **"v3-none-all-30g"**.
 *
 * READ-ONLY kural: bu dosya yalnızca `cachedWrite` ile SQLite cache tablosuna
 * yazar; hiçbir canlı MSSQL bağlantısı açmaz, `.env` okumaz/yazmaz.
 */
import { cachedWrite, getTenantConfig } from "@enroute/core";
import { DEMO_CUSTOMER_UNIVERSE, PRESET_WINDOWS, reach, revenueScale, scaleColumn, windowRng, type DemoWindow } from "./demo-window";
/** Fetcher'ın stratKey kuralı (wietnauer-marka/aktivasyon.ts) — tenant strategicBrands'ten. */
function demoStratKey(): string {
  const key = (getTenantConfig().strategicBrands ?? [])
    .map((b) => b.toLocaleLowerCase("tr"))
    .sort()
    .join("|");
  return key || "none";
}


// ---------- RawMarkaBundle şekli (packages/core/src/wietnauer-marka.ts'ten
// yerel kopya — dosya bu tipi export etmiyor) ---------------------------------

type MarkaPortfolioRawRow = {
  markaKod: string;
  marka: string;
  distId: number | null;
  ciro: number;
  musteriSayi: number;
  faturaSayisi: number;
};

type TopSkuRawRow = {
  urunKod: number;
  ad: string;
  marka: string;
  distId: number | null;
  ciro: number;
  miktar: number;
  musteriSayi: number;
};

type BrandPenetrationRawRow = {
  markaKod: string;
  marka: string;
  distId: number | null;
  musteriSayi: number;
};

type AktifToplamRawRow = { distId: number | null; toplam: number };

type StrategicBrandDetailRawRow = {
  markaKod: string;
  marka: string;
  distId: number | null;
  ciro: number;
  musteriSayi: number;
  faturaSayisi: number;
  urunKod: number | null;
  skuAd: string | null;
  skuCiro: number | null;
};

type BrandWindowRawRow = {
  markaKod: string;
  marka: string;
  distId: number | null;
  ciro30: number;
  ciro90: number;
  ciroYtd: number;
};

type RawMarkaBundle = {
  portfolio: MarkaPortfolioRawRow[];
  topSkus: TopSkuRawRow[];
  penetration: BrandPenetrationRawRow[];
  aktifToplam: AktifToplamRawRow[];
  strategic: StrategicBrandDetailRawRow[];
  windowComparison: BrandWindowRawRow[];
  generatedAt: string;
};

// ---------- Sentetik FMCG marka portföyü -------------------------------------
// 11 marka (yonetim.ts BRANDS ile aynı kod/ad/ağırlık; Σ ciro30 ≈ 37M TL — Yönetim
// Kurulu TOTAL_NET ile aynı mertebe; aktifToplam ≈ 8.0K = Σ fkms) (yalnızca yorum amaçlı — RawMarkaBundle satırlarında
// kategori alanı yok, tenant `brandTable` = TBLURUNEKGRUP tek seviyeli).
//   Çikolata & Şekerleme : ÇİKOMASTER, JELSTAR
//   Bisküvi & Gofret     : GOFRETKING, ÇIKIRBİS
//   Kahve                : KAHVELİDER, TAMMAVİ
//   Atıştırmalık         : MISIRKING, TEMİZ-YOL

type BrandSeed = {
  kod: string;
  ad: string;
  kategori: string;
  ciro30: number;
  musteriSayi: number;
  faturaSayisi: number;
  skus: { kod: number; ad: string; ciroPay: number; miktar: number; musteriSayi: number }[];
};

const BRANDS: BrandSeed[] = [
  {
    kod: "CIKOMASTER",
    ad: "ÇİKOMASTER",
    kategori: "Çikolata & Şekerleme",
    ciro30: 6_660_000,
    musteriSayi: 4_985,
    faturaSayisi: 6_331,
    skus: [
      { kod: 40101, ad: "ÇİKOMASTER Sütlü Tablet 80g", ciroPay: 0.34, miktar: 151_300, musteriSayi: 3_910 },
      { kod: 40102, ad: "ÇİKOMASTER Bitter %70 100g", ciroPay: 0.22, miktar: 70_900, musteriSayi: 2_484 },
      { kod: 40103, ad: "ÇİKOMASTER Fındıklı Bar 45g", ciroPay: 0.2, miktar: 188_200, musteriSayi: 3_242 },
      { kod: 40104, ad: "ÇİKOMASTER Draje Karışık 150g", ciroPay: 0.14, miktar: 55_000, musteriSayi: 1_711 },
      { kod: 40105, ad: "ÇİKOMASTER Mini Ekonomik 24'lü", ciroPay: 0.1, miktar: 35_500, musteriSayi: 1_140 },
    ],
  },
  {
    kod: "JELSTAR",
    ad: "JELSTAR",
    kategori: "Çikolata & Şekerleme",
    ciro30: 1_850_000,
    musteriSayi: 2_734,
    faturaSayisi: 3_472,
    skus: [
      { kod: 40201, ad: "JELSTAR Meyveli Jöle 80g", ciroPay: 0.4, miktar: 152_100, musteriSayi: 2_002 },
      { kod: 40202, ad: "JELSTAR Ekşi Şeker 60g", ciroPay: 0.28, miktar: 111_000, musteriSayi: 1_463 },
      { kod: 40203, ad: "JELSTAR Marshmallow 100g", ciroPay: 0.19, miktar: 53_100, musteriSayi: 924 },
      { kod: 40204, ad: "JELSTAR Mini Poşet 12'li", ciroPay: 0.13, miktar: 46_600, musteriSayi: 732 },
    ],
  },
  {
    kod: "GOFRETKING",
    ad: "GOFRETKING",
    kategori: "Bisküvi & Gofret",
    ciro30: 5_180_000,
    musteriSayi: 4_663,
    faturaSayisi: 5_922,
    skus: [
      { kod: 40301, ad: "GOFRETKING Fındıklı Gofret 36g", ciroPay: 0.31, miktar: 229_200, musteriSayi: 3_678 },
      { kod: 40302, ad: "GOFRETKING Kakaolu Gofret 40g", ciroPay: 0.26, miktar: 189_400, musteriSayi: 2_930 },
      { kod: 40303, ad: "GOFRETKING Karamelli Bar 32g", ciroPay: 0.18, miktar: 126_300, musteriSayi: 1_933 },
      { kod: 40304, ad: "GOFRETKING Aile Boy 8'li Kutu", ciroPay: 0.16, miktar: 52_400, musteriSayi: 1_496 },
      { kod: 40305, ad: "GOFRETKING Mini 24'lü Ekonomik", ciroPay: 0.09, miktar: 41_200, musteriSayi: 935 },
    ],
  },
  {
    kod: "CIKIRBIS",
    ad: "ÇIKIRBİS",
    kategori: "Bisküvi & Gofret",
    ciro30: 4_070_000,
    musteriSayi: 3_940,
    faturaSayisi: 5_004,
    skus: [
      { kod: 40401, ad: "ÇIKIRBİS Kakaolu Bisküvi 150g", ciroPay: 0.37, miktar: 138_100, musteriSayi: 2_831 },
      { kod: 40402, ad: "ÇIKIRBİS Sandviç Bisküvi 200g", ciroPay: 0.29, miktar: 100_500, musteriSayi: 2_202 },
      { kod: 40403, ad: "ÇIKIRBİS Tam Buğday 175g", ciroPay: 0.21, miktar: 74_400, musteriSayi: 1_612 },
      { kod: 40404, ad: "ÇIKIRBİS Mini Paket 30'lu", ciroPay: 0.13, miktar: 45_300, musteriSayi: 1_022 },
    ],
  },
  {
    kod: "KAHVELIDER",
    ad: "KAHVELİDER",
    kategori: "Kahve",
    ciro30: 2_960_000,
    musteriSayi: 2_894,
    faturaSayisi: 3_675,
    skus: [
      { kod: 40501, ad: "KAHVELİDER Filtre Kahve 250g", ciroPay: 0.33, miktar: 42_200, musteriSayi: 2_081 },
      { kod: 40502, ad: "KAHVELİDER 3'ü 1 Arada 24'lü", ciroPay: 0.27, miktar: 32_900, musteriSayi: 1_691 },
      { kod: 40503, ad: "KAHVELİDER Türk Kahvesi 100g", ciroPay: 0.22, miktar: 29_200, musteriSayi: 1_333 },
      { kod: 40504, ad: "KAHVELİDER Espresso Kapsül 10'lu", ciroPay: 0.11, miktar: 13_400, musteriSayi: 585 },
      { kod: 40505, ad: "KAHVELİDER Ofis Boy 1kg", ciroPay: 0.07, miktar: 5_100, musteriSayi: 309 },
    ],
  },
  {
    kod: "TAMMAVI",
    ad: "TAMMAVİ",
    kategori: "Kahve",
    ciro30: 2_960_000,
    musteriSayi: 3_055,
    faturaSayisi: 3_880,
    skus: [
      { kod: 40601, ad: "TAMMAVİ Kahve Kreması 200g", ciroPay: 0.42, miktar: 86_800, musteriSayi: 2_416 },
      { kod: 40602, ad: "TAMMAVİ Sütlü Granül 400g", ciroPay: 0.31, miktar: 51_200, musteriSayi: 1_776 },
      { kod: 40603, ad: "TAMMAVİ Stick 50'li Kutu", ciroPay: 0.27, miktar: 63_700, musteriSayi: 1_385 },
    ],
  },
  {
    kod: "MISIRKING",
    ad: "MISIRKING",
    kategori: "Atıştırmalık",
    ciro30: 3_330_000,
    musteriSayi: 3_618,
    faturaSayisi: 4_595,
    skus: [
      { kod: 40701, ad: "MISIRKING Tuzlu Cips 90g", ciroPay: 0.3, miktar: 148_000, musteriSayi: 2_792 },
      { kod: 40702, ad: "MISIRKING Karamelli Patlamış 80g", ciroPay: 0.25, miktar: 110_400, musteriSayi: 2_094 },
      { kod: 40703, ad: "MISIRKING Baharatlı Çubuk 100g", ciroPay: 0.23, miktar: 86_500, musteriSayi: 1_745 },
      { kod: 40704, ad: "MISIRKING Aile Boy 200g", ciroPay: 0.14, miktar: 41_300, musteriSayi: 1_222 },
      { kod: 40705, ad: "MISIRKING Mini 20'li Ekonomik", ciroPay: 0.08, miktar: 29_600, musteriSayi: 814 },
    ],
  },
  {
    kod: "TEMIZYOL",
    ad: "TEMİZ-YOL",
    kategori: "Atıştırmalık",
    ciro30: 3_330_000,
    musteriSayi: 2_653,
    faturaSayisi: 3_369,
    skus: [
      { kod: 40801, ad: "TEMİZ-YOL Fırınlanmış Cips 100g", ciroPay: 0.38, miktar: 118_300, musteriSayi: 1_983 },
      { kod: 40802, ad: "TEMİZ-YOL Kuruyemiş Karışık 150g", ciroPay: 0.34, miktar: 77_600, musteriSayi: 1_641 },
      { kod: 40803, ad: "TEMİZ-YOL Meyve Cipsi 60g", ciroPay: 0.28, miktar: 98_300, musteriSayi: 1_402 },
    ],
  },
  {
    kod: "ATISTIRMALIK",
    ad: "ATIŞTIRMALIK PL",
    kategori: "Atıştırmalık (private label)",
    ciro30: 2_590_000,
    musteriSayi: 3_296,
    faturaSayisi: 4_186,
    skus: [
      { kod: 40901, ad: "ATIŞTIRMALIK PL Karışık Kuruyemiş 150g", ciroPay: 0.36, miktar: 61_000, musteriSayi: 2_150 },
      { kod: 40902, ad: "ATIŞTIRMALIK PL Tuzlu Kraker 100g", ciroPay: 0.27, miktar: 72_400, musteriSayi: 1_820 },
      { kod: 40903, ad: "ATIŞTIRMALIK PL Mısır Cipsi 80g", ciroPay: 0.22, miktar: 58_600, musteriSayi: 1_540 },
      { kod: 40904, ad: "ATIŞTIRMALIK PL Mini Paket 20'li", ciroPay: 0.15, miktar: 18_300, musteriSayi: 960 },
    ],
  },
  {
    kod: "CAYEXPRESS",
    ad: "ÇAY EXPRESS",
    kategori: "Çay & Hot Drink",
    ciro30: 2_220_000,
    musteriSayi: 2_412,
    faturaSayisi: 3_063,
    skus: [
      { kod: 41001, ad: "ÇAY EXPRESS Siyah Çay 500g", ciroPay: 0.41, miktar: 21_800, musteriSayi: 1_760 },
      { kod: 41002, ad: "ÇAY EXPRESS Demlik Poşet 100'lü", ciroPay: 0.31, miktar: 15_400, musteriSayi: 1_310 },
      { kod: 41003, ad: "ÇAY EXPRESS Bitki Çayı 20'li", ciroPay: 0.16, miktar: 13_900, musteriSayi: 720 },
      { kod: 41004, ad: "ÇAY EXPRESS Sıcak Çikolata 1kg", ciroPay: 0.12, miktar: 4_100, musteriSayi: 410 },
    ],
  },
  {
    kod: "KONSERVEX",
    ad: "KONSERVEX",
    kategori: "Konserve & Bakliyat",
    ciro30: 1_850_000,
    musteriSayi: 2_171,
    faturaSayisi: 2_757,
    skus: [
      { kod: 41101, ad: "KONSERVEX Kuru Fasulye 400g", ciroPay: 0.34, miktar: 24_600, musteriSayi: 1_380 },
      { kod: 41102, ad: "KONSERVEX Nohut 400g", ciroPay: 0.27, miktar: 20_900, musteriSayi: 1_140 },
      { kod: 41103, ad: "KONSERVEX Domates Salça 830g", ciroPay: 0.25, miktar: 9_800, musteriSayi: 1_020 },
      { kod: 41104, ad: "KONSERVEX Bezelye 400g", ciroPay: 0.14, miktar: 10_700, musteriSayi: 610 },
    ],
  },
];

const now = new Date();
/** DEMO_DATE ile hizalı sabit sentetik "üretilme" anı — sızıntı riski yok (bu
 * dosya salt seed amaçlı, gerçek `sqlNow()`/DEMO_DATE zincirine bağlı değil). */
const GENERATED_AT = now.toISOString();

// dist bazında değil — demo'da `resolveTenantScope()` her zaman
// `distKods: null` (Panorama-scoping demo'da geçersiz) döndürdüğü için
// `inScope()` distId'den bağımsız her zaman true'dur; tüm satırlar `distId:
// null` (tek "merkez" bloğu) ile yazılabilir — gerçek çok-dist parçalanmasını
// taklit etmeye gerek yok.
const DIST_ID: number | null = null;

function buildBundle(): RawMarkaBundle {
  const portfolio: MarkaPortfolioRawRow[] = BRANDS.map((b) => ({
    markaKod: b.kod,
    marka: b.ad,
    distId: DIST_ID,
    ciro: b.ciro30,
    musteriSayi: b.musteriSayi,
    faturaSayisi: b.faturaSayisi,
  }));

  const topSkus: TopSkuRawRow[] = BRANDS.flatMap((b) =>
    b.skus.map((s) => ({
      urunKod: s.kod,
      ad: s.ad,
      marka: b.ad,
      distId: DIST_ID,
      ciro: Math.round(b.ciro30 * s.ciroPay),
      miktar: s.miktar,
      musteriSayi: s.musteriSayi,
    })),
  );

  const penetration: BrandPenetrationRawRow[] = BRANDS.map((b) => ({
    markaKod: b.kod,
    marka: b.ad,
    distId: DIST_ID,
    musteriSayi: b.musteriSayi,
  }));

  // Toplam aktif müşteri (son 30g fatura kesilen distinct) — markalar arası
  // örtüşme olduğundan basit toplamdan büyük olmalı (penetrasyon %'leri
  // makul aralıkta kalsın diye).
  const aktifToplam: AktifToplamRawRow[] = [{ distId: DIST_ID, toplam: 8_040 }];

  // Stratejik marka zoom kartları — tenant `strategicBrands` listesindeki
  // markalar (FMCG_DEMO_CONFIG); liste boşsa en büyük 3 marka (şekil dolu kalsın).
  const stratNames = new Set((getTenantConfig().strategicBrands ?? []).map((b) => b.toLocaleLowerCase("tr")));
  const stratBrands = stratNames.size
    ? BRANDS.filter((b) => stratNames.has(b.ad.toLocaleLowerCase("tr")))
    : BRANDS.slice(0, 3);
  const strategic: StrategicBrandDetailRawRow[] = stratBrands.flatMap((b) =>
    b.skus.slice(0, 3).map((s) => ({
      markaKod: b.kod,
      marka: b.ad,
      distId: DIST_ID,
      ciro: b.ciro30,
      musteriSayi: b.musteriSayi,
      faturaSayisi: b.faturaSayisi,
      urunKod: s.kod,
      skuAd: s.ad,
      skuCiro: Math.round(b.ciro30 * s.ciroPay),
    })),
  );

  // 30g / 90g / YTD pencere karşılaştırması — DEMO_DATE=2026-07-31 anchor:
  // 90g ≈ 30g*2.8 (yaz ivmesi), YTD = 1 Oca–31 Tem (212 gün ≈ 7.07 × 30g) →
  // marka bazlı ivmeye göre 30g*6.4..7.6.
  const windowComparison: BrandWindowRawRow[] = BRANDS.map((b) => ({
    markaKod: b.kod,
    marka: b.ad,
    distId: DIST_ID,
    ciro30: b.ciro30,
    ciro90: Math.round(b.ciro30 * (2.62 + ((b.kod.charCodeAt(0) + b.kod.length) % 7) * 0.06)),
    ciroYtd: Math.round(b.ciro30 * (6.4 + ((b.kod.charCodeAt(1) + b.kod.length) % 7) * 0.2)),
  }));

  return {
    portfolio,
    topSkus,
    penetration,
    aktifToplam,
    strategic,
    windowComparison,
    generatedAt: GENERATED_AT,
  };
}

// ---------- Dönem (preset) türetimi -----------------------------------------
// Preset bundle'ları 30g bundle'ından türetilir (bkz. demo-window.ts): ciro/
// miktar/fatura × revenueScale(w); marka/SKU/aktif müşteri sayıları tanımlı
// müşteri evreninin (segment.ts TOPLAM_MUSTERI) doygun reach() payı → alt-
// doğrusal, penetrasyon uzun pencerede doğal olarak artar. `windowComparison`
// (son 30g / 90g / YTD — core'da sabit pencereler) pencereden bağımsızdır.

/** Tanımlı müşteri evreni — segment.ts TOPLAM_MUSTERI ile aynı. */
const MUSTERI_EVRENI = DEMO_CUSTOMER_UNIVERSE;

function deriveMarkaBundle(base: RawMarkaBundle, w: DemoWindow): RawMarkaBundle {
  const r = windowRng("marka", w);
  const S = revenueScale(w);
  const reachCount = (n30: number, cap: number) =>
    Math.min(cap, Math.max(1, Math.round(MUSTERI_EVRENI * reach(n30 / MUSTERI_EVRENI, w))));

  const aktif30 = base.aktifToplam[0]?.toplam ?? 8_040;
  const aktifToplam: AktifToplamRawRow[] = base.aktifToplam.map((a) => ({
    ...a,
    toplam: reachCount(a.toplam, MUSTERI_EVRENI),
  }));
  const aktifCap = aktifToplam[0]?.toplam ?? aktif30;

  const pCiro = scaleColumn(base.portfolio.map((p) => p.ciro), S, r, 0.04, r.jit(0.015));
  const portfolio: MarkaPortfolioRawRow[] = base.portfolio.map((p, i) => ({
    ...p,
    ciro: pCiro[i]!,
    musteriSayi: reachCount(p.musteriSayi, aktifCap),
    faturaSayisi: Math.round(p.faturaSayisi * S * r.jit(0.04)),
  }));
  const byMarka = new Map(portfolio.map((p) => [p.marka, p]));
  const baseByMarka = new Map(base.portfolio.map((p) => [p.marka, p]));

  const topSkus: TopSkuRawRow[] = base.topSkus.map((t) => {
    const brand = byMarka.get(t.marka);
    const brand30 = baseByMarka.get(t.marka);
    const share = brand30 ? t.ciro / Math.max(brand30.ciro, 1) : 0;
    const ciro = brand ? Math.round(brand.ciro * share * r.jit(0.03)) : Math.round(t.ciro * S);
    return {
      ...t,
      ciro,
      miktar: Math.max(1, Math.round(t.miktar * (ciro / Math.max(t.ciro, 1)) * r.jit(0.01))),
      musteriSayi: reachCount(t.musteriSayi, brand?.musteriSayi ?? aktifCap),
    };
  });
  const skuByKod = new Map(topSkus.map((t) => [t.urunKod, t]));

  const penetration: BrandPenetrationRawRow[] = base.penetration.map((p) => ({
    ...p,
    musteriSayi: byMarka.get(p.marka)?.musteriSayi ?? reachCount(p.musteriSayi, aktifCap),
  }));

  const strategic: StrategicBrandDetailRawRow[] = base.strategic.map((s) => {
    const brand = byMarka.get(s.marka);
    const sku = s.urunKod != null ? skuByKod.get(s.urunKod) : undefined;
    return {
      ...s,
      ciro: brand?.ciro ?? Math.round(s.ciro * S),
      musteriSayi: brand?.musteriSayi ?? s.musteriSayi,
      faturaSayisi: brand?.faturaSayisi ?? s.faturaSayisi,
      skuCiro: sku?.ciro ?? (s.skuCiro != null ? Math.round(s.skuCiro * S) : null),
    };
  });

  return {
    portfolio,
    topSkus,
    penetration,
    aktifToplam,
    strategic,
    // Core: sabit son 30g / 90g / YTD pencereleri — seçili dönemden bağımsız.
    windowComparison: base.windowComparison,
    generatedAt: base.generatedAt,
  };
}

/**
 * `fmcg-demo` için Marka & SKU (Dashboard #4) cache satırını pre-bake eder.
 *
 * KESIN hedef: domain `"wietnauer-marka"`, key `"v3-none-all-30g"` — ekranın
 * DEFAULT açılışında `getWietnauerMarkaSnapshot()` içindeki `withCache()`
 * çağrısının okuduğu anahtarla birebir (bkz. dosya-üstü not).
 */
export function seedMarka(): void {
  const bundle = buildBundle();
  const stratKey = demoStratKey();
  cachedWrite("wietnauer-marka", `v3-${stratKey}-all-30g`, bundle, 1180);
  // GlobalDonemFilter preset'leri (mtd/ytd/q1/q2/q3): `v3-<strat>-all-<from>_<to>`.
  for (const w of PRESET_WINDOWS) {
    cachedWrite("wietnauer-marka", `v3-${stratKey}-all-${w.rangeKey}`, deriveMarkaBundle(bundle, w), 1180);
  }
}
