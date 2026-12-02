/**
 * FMCG Demo seed — Yönetim Kurulu (Wietnauer Dashboard #1) pre-bake.
 *
 * `getWietnauerYonetimSnapshot` (packages/core/src/wietnauer-metrics.ts)
 * MSSQL'e bakmadan önce `withCache(CACHE_DOMAIN, cacheKey, ...)` ile
 * `cache_entries` tablosunu kontrol eder. Demo tenant'ta (fmcg-demo) MSSQL
 * yok — bu yüzden aynı domain/key altına sentetik bir `RawYonetimBundle`
 * doğrudan `cachedWrite` ile yazılır (bkz. tools/demo-seed/iskonto.ts'teki
 * aynı desen — bu dosya onun birebir eşleniği, farklı domain/key/şekil).
 *
 * Not: Yönetim Kurulu sayfası (apps/dashboard/app/v3/yonetim-kurulu/page.tsx)
 * İKİ endpoint çağırır:
 *   1) `getWietnauerYonetim` → `/api/wietnauer/yonetim` → bu dosyanın seed'lediği
 *      domain ("wietnauer", KESIN key "v8-30g-all").
 *   2) `getWietnauerIskonto` → `/api/wietnauer/iskonto` → AYRI domain
 *      ("wietnauer-iskonto", key "v6-30g-all") — bu ZATEN
 *      `tools/demo-seed/iskonto.ts` tarafından seed'leniyor (Ticari Yatırım
 *      dashboard'u ile paylaşılan aynı endpoint/cache-hit; page.tsx üstteki
 *      yorum bunu doğruluyor: "Endpoint aynı, ödediğin bedel cache hit.").
 *      Bu dosya o ikinci domain'e DOKUNMAZ.
 *
 * KESIN domain + key (packages/core/src/wietnauer-metrics.ts ile birebir):
 *   CACHE_DOMAIN  = "wietnauer"
 *   CACHE_VERSION = "v8"  (v8: madde 8 — TL↔hacim; `topDistributors[].hacim`,
 *                          `brands[].hacim`, `discount[].hacim` eklendi)
 *   cacheKey (varsayılan görünüm — allowedCities=null/undefined, dateFrom/
 *     dateTo yok → resolveWindowBounds fallback `win.key = "30g"`) =
 *     `${CACHE_VERSION}-${win.key}-${cityCacheTag(cities)}`
 *     = "v8-30g-all"
 *   (cityCacheTag: `cities` null/undefined → "all" — auth.ts:404-406;
 *    resolveWindowBounds: dateFrom/dateTo yoksa `key = "${fallbackDays}g"`
 *    = "30g" — now.ts:145-163; demo tenant `resolveTenantScope` merkez
 *    kullanıcıyı HER ZAMAN `{ distKods: null, cities: null }` ile döner —
 *    auth.ts:305-307 DOĞRULANDI.)
 *
 * `RawYonetimBundle` scope-free (tüm dist) ham satırlardan oluşur; public API
 * (`getWietnauerYonetimSnapshot`) bu ham satırları JS'te dist-scope + payPct/
 * kapsamPct/rank hesaplayarak `WietnauerYonetimSnapshot`'a çevirir. Bu dosya
 * ham satırları (distId=null / merkez scope her satırı kapsar) üretir,
 * agregasyon mantığına dokunmaz.
 *
 *   TENANT=fmcg-demo npx tsx tools/demo-seed/yonetim.ts
 */
import { cachedWrite, type TopDistributor } from "@enroute/core";
import {
  PRESET_WINDOWS,
  DEMO_CUSTOMER_UNIVERSE,
  reach,
  revenueScale,
  scaleColumn,
  windowRng,
  type DemoWindow,
} from "./demo-window";

// ---------- Cache sabitleri (wietnauer-metrics.ts ile birebir) -------------

const CACHE_DOMAIN = "wietnauer";
const CACHE_VERSION = "v8";
/** Varsayılan (şehir kısıtsız, aralık verilmemiş) görünümün cache key'i. */
const CACHE_KEY = `${CACHE_VERSION}-30g-all`;
/** Dönem preset'i (`resolveWindowBounds` key = `${from}_${to}`) cache key'i. */
const windowCacheKey = (w: DemoWindow) => `${CACHE_VERSION}-${w.rangeKey}-all`;

// ---------- Tip türetmeleri (packages/core/src/wietnauer-metrics.ts) -------
// Ham satır tipleri core'da export EDİLMİYOR; mümkün olan her yerde export
// edilen public tiplerden (`TopDistributor`) `Omit` ile türetilir ki core'da
// alan eklenince (ör. v8 `hacim`) seed derleme zamanında kırılsın — sessizce
// eksik alanla cache'e yazılmasın. Export edilmeyen ikisi (`BrandRawRow`,
// `DiscountKpiRawRow`) core'daki tanımın BİREBİR kopyasıdır.

/** wietnauer-metrics.ts: `TopDistributorRawRow` (export edilmemiş) */
type TopDistributorRawRow = Omit<TopDistributor, "rank" | "payPct" | "kapsamPct">;

/** wietnauer-metrics.ts: `BrandRawRow` (export edilmemiş) */
type BrandRawRow = {
  markaKod: string;
  marka: string;
  distId: number | null;
  ciro: number;
  /** v8 — hacim (tenant birimi: koli adedi, "ad"). */
  hacim: number;
  musteriSayi: number;
};

/** wietnauer-metrics.ts: `DiscountKpiRawRow` (export edilmemiş) */
type DiscountKpiRawRow = {
  distId: number | null;
  brut: number;
  iskonto: number;
  net: number;
  /** v8 — hacim (tenant birimi: koli adedi) → snapshot `discount.netHacim`. */
  hacim: number;
  faturaCount: number;
  aktifMusteriCount: number;
};

/** wietnauer-metrics.ts: `RawYonetimBundle` (export edilmemiş) */
type RawYonetimBundle = {
  topDistributors: TopDistributorRawRow[];
  brands: BrandRawRow[];
  discount: DiscountKpiRawRow[];
  generatedAt: string;
};

// ---------- Deterministik PRNG (tools/demo-seed/iskonto.ts ile aynı desen) --

function makeRng(seed: number) {
  let s = seed | 0;
  return () => {
    s ^= s << 13;
    s ^= s >> 17;
    s ^= s << 5;
    return ((s >>> 0) % 1_000_000_000) / 1_000_000_000;
  };
}
const rng = makeRng(20260616);
const rand = (min: number, max: number) => min + rng() * (max - min);
const randInt = (min: number, max: number) => Math.floor(rand(min, max + 1));

// ---------- Sentetik veri havuzları -----------------------------------------
// Distribütör isim/id havuzu — tools/seed-fmcg-demo.ts DISTRIBUTOR_NAMES ile
// birebir (id = 1000 + index) ki komuta/map cache'iyle aynı dist kimlikleri
// tutarlı olsun.

const DISTRIBUTOR_NAMES = [
  "AKSAN GIDA DAĞITIM", "TAÇ DAĞITIM", "MAVİ DAĞITIM", "EGE GIDA",
  "ANADOLU TİCARET", "PINAR DAĞITIM", "GÜNDOĞAN GIDA", "BEREKET GIDA",
  "ALTIN DAĞITIM", "MARMARA TİCARET", "YILDIZ GIDA", "DOĞU GIDA",
  "BATI DAĞITIM", "GÜNEŞ GIDA", "ÇINAR DAĞITIM", "GÜVEN TİCARET",
  "USTA GIDA", "DENIZ GIDA", "ASLAN TİCARET", "EMRE DAĞITIM",
  "BÜYÜK GIDA", "FATİH GIDA", "OSMAN TİCARET", "CESUR GIDA",
  "ANATOLİA FOODS", "TURKDAY DAĞITIM", "PIRAMIT GIDA", "ZAFER TİCARET",
  "AY YILDIZ GIDA", "GÜNEŞ DAĞITIM",
] as const;

// tools/seed-fmcg-demo.ts REGION_COLORS ile aynı 8 coğrafi bölge.
const REGIONS = [
  "Marmara", "Ege", "Akdeniz", "İç Anadolu",
  "Karadeniz", "Doğu Anadolu", "Güneydoğu Anadolu", "Marmara", // Kıbrıs yerine Marmara — Cockpit modeliyle aynı (Kıbrıs satışı yok)
] as const;

// tools/demo-seed/iskonto.ts BRANDS ile birebir — marka katkı paneli aynı
// portföyü göstersin diye kod/ad/ağırlık tutarlı tutuldu.
// `koliFiyat`: v8 hacim (koli adedi, tenant birimi "ad") türetimi için marka
// başına ortalama net koli fiyatı (₺). Kahve/temizlik koli başı pahalı,
// atıştırmalık/jelibon ucuz — böylece hacim payı ciro payından anlamlı
// biçimde ayrışır (TL↔hacim toggle'ı demo'da farklı bir sıralama gösterir).
const BRANDS: readonly { kod: string; ad: string; weight: number; koliFiyat: number }[] = [
  { kod: "CIKOMASTER", ad: "ÇİKOMASTER", weight: 18, koliFiyat: 640 },
  { kod: "GOFRETKING", ad: "GOFRETKING", weight: 14, koliFiyat: 420 },
  { kod: "KAHVELIDER", ad: "KAHVELİDER", weight: 8, koliFiyat: 1_180 },
  { kod: "CIKIRBIS", ad: "ÇIKIRBİS", weight: 11, koliFiyat: 380 },
  { kod: "MISIRKING", ad: "MISIRKING", weight: 9, koliFiyat: 310 },
  { kod: "TAMMAVI", ad: "TAMMAVİ", weight: 8, koliFiyat: 520 },
  { kod: "TEMIZYOL", ad: "TEMİZ-YOL", weight: 9, koliFiyat: 860 },
  { kod: "JELSTAR", ad: "JELSTAR", weight: 5, koliFiyat: 290 },
  { kod: "KONSERVEX", ad: "KONSERVEX", weight: 5, koliFiyat: 560 },
  { kod: "ATISTIRMALIK", ad: "ATIŞTIRMALIK PL", weight: 7, koliFiyat: 260 },
  { kod: "CAYEXPRESS", ad: "ÇAY EXPRESS", weight: 6, koliFiyat: 740 },
];

// Portföy hedefleri — tools/demo-seed/iskonto.ts buildOverall() ile aynı
// mertebede (~42.5M brüt, ~13% iskonto oranı) ki iki dashboard'un KPI'ları
// (Toplam Net Ciro vs Ticari Yatırım brüt/net) tutarlı bir portföy hikâyesi
// anlatsın.
const TOTAL_BRUT = 43_000_000 + rand(-1_200_000, 1_200_000);
const ISKONTO_ORANI_PCT = rand(11, 15);
const TOTAL_ISKONTO = TOTAL_BRUT * (ISKONTO_ORANI_PCT / 100);
const TOTAL_NET = TOTAL_BRUT - TOTAL_ISKONTO;
/** Portföyün 30g net cirosu — Cockpit (komuta.ts) da bu toplama kalibre edilir. */
export const DEMO_TOTAL_NET = TOTAL_NET;

// ---------- Fetcher eşdeğeri üretim fonksiyonları ---------------------------
// Tümü tek "merkez" görünüm altında üretilir (distId=null veya demo dist id'leri
// — demo tenant `allowedDistKods=null` döndüğü için `inScope` her satırı zaten
// kapsıyor, bkz. wietnauer-metrics.ts `getWietnauerYonetimSnapshot`); dist
// bazlı yetki kırılımı demo'da gerekmiyor (RBAC merkez-only).
//
// Tutarlılık zinciri (snapshot'ta birbirine bağlı alanlar):
//   Σ brands.ciro            = TOTAL_NET          (marka katkı payları %100)
//   Σ brands.hacim           = TOTAL_HACIM        (hacimPayPct'ler %100)
//   Σ topDistributors.ciro   ≈ TOTAL_NET          (yuvarlama farkı)
//   Σ topDistributors.hacim  = TOTAL_HACIM
//   discount.netHacim        = TOTAL_HACIM
//   discount.faturaCount     = Σ topDistributors.faturaSayisi
//   discount.aktifMusteriCount = Σ topDistributors.fkms (30g fatura kesilen)

/**
 * Marka × ciro/hacim katkısı — dist kırılımı olmadan (distId=null) tek
 * satır/marka; `aggregateBrands` runtime'da markaKod bazında zaten GROUP BY
 * yapıyor, bu yüzden tek satır yeterli (tools/demo-seed/iskonto.ts
 * buildBrands() ile aynı desen). Ciro payları TOTAL_NET'e normalize edilir;
 * hacim = ciro / (koliFiyat ± %8 gürültü).
 */
function buildBrands(): BrandRawRow[] {
  const rawCiro = BRANDS.map((b) => b.weight * rand(0.85, 1.15));
  const rawSum = rawCiro.reduce((a, b) => a + b, 0);
  return BRANDS.map((b, i) => {
    const ciro = Math.round(TOTAL_NET * (rawCiro[i]! / rawSum));
    const hacim = Math.max(1, Math.round(ciro / (b.koliFiyat * rand(0.92, 1.08))));
    const musteriSayi = randInt(320, 380) + Math.round(b.weight * 55 * rand(0.85, 1.15));
    return {
      markaKod: b.kod,
      marka: b.ad,
      distId: null,
      ciro,
      hacim,
      musteriSayi,
    };
  });
}

/**
 * md22/md23 eşdeğeri — 30 distribütör, üstel azalan (Pareto benzeri) ciro
 * dağılımı; ilk ~10 distribütör toplam cironun makul bir kısmını taşır
 * (KpiTile "Top 10 Konsantrasyon" kartı için gerçekçi ama alarm vermeyen
 * bir bant hedeflenir, ~42-50%; azalma katsayısı 0.958 — eski 0.905 ilk
 * 10'a ~%67 yüklüyordu).
 *
 * v8 hacim: portföy toplam hacmi (`totalHacim`, marka satırlarının toplamı)
 * dist'lere ciro ağırlığı × ürün-karması gürültüsü (±%12 — bazı dist'ler
 * ucuz koli ağırlıklı, bazıları pahalı) ile paylaştırılıp toplam korunur.
 */
function buildTopDistributors(totalHacim: number): TopDistributorRawRow[] {
  const n = DISTRIBUTOR_NAMES.length;
  const rawWeights = DISTRIBUTOR_NAMES.map((_, i) => Math.pow(0.958, i) * rand(0.82, 1.18));
  const weightSum = rawWeights.reduce((a, b) => a + b, 0);
  const hacimWeights = rawWeights.map((w) => w * rand(0.88, 1.12));
  const hacimWeightSum = hacimWeights.reduce((a, b) => a + b, 0);

  // faturaSayisi ve aktif müşteri portföy toplamları — discount KPI bu
  // satırların toplamından türetilir (bkz. buildDiscount).
  const totalFatura = randInt(19_500, 21_500);
  const totalAktifMusteri = randInt(10_400, 11_200);
  let faturaAssigned = 0;
  let aktifAssigned = 0;
  let hacimAssigned = 0;

  return DISTRIBUTOR_NAMES.map((ad, i) => {
    const w = rawWeights[i]! / weightSum;
    const ciro = Math.round(TOTAL_NET * w);
    const isLast = i === n - 1;
    const hacim = isLast
      ? Math.max(1, totalHacim - hacimAssigned)
      : Math.max(1, Math.round(totalHacim * (hacimWeights[i]! / hacimWeightSum)));
    hacimAssigned += hacim;
    const faturaSayisi = isLast
      ? Math.max(50, totalFatura - faturaAssigned)
      : Math.max(50, Math.round(totalFatura * w * rand(0.85, 1.15)));
    faturaAssigned += faturaSayisi;
    const aktifMusteriSayi = isLast
      ? Math.max(30, totalAktifMusteri - aktifAssigned)
      : Math.max(30, Math.round(totalAktifMusteri * w * rand(0.85, 1.15)));
    aktifAssigned += aktifMusteriSayi;
    // FKMS (fatura kesilen distinct müşteri) — portföyün %62-86'sı arası kapsam.
    const fkms = Math.min(aktifMusteriSayi, Math.round(aktifMusteriSayi * rand(0.62, 0.86)));
    return {
      id: 1000 + i,
      ad,
      bolge: REGIONS[i % REGIONS.length]!,
      ciro,
      hacim,
      faturaSayisi,
      aktifMusteriSayi,
      fkms,
    };
  });
}

/**
 * Son 30g brüt/iskonto/net/hacim portföy KPI — tek satır (distId=null, tüm
 * portföy). Fatura/aktif müşteri sayıları dist satırlarının toplamıdır
 * (aktif müşteri = 30g fatura kesilen distinct müşteri = Σ fkms).
 */
function buildDiscount(
  dists: readonly TopDistributorRawRow[],
  totalHacim: number,
): DiscountKpiRawRow[] {
  return [
    {
      distId: null,
      brut: Math.round(TOTAL_BRUT),
      iskonto: Math.round(TOTAL_ISKONTO),
      net: Math.round(TOTAL_NET),
      hacim: totalHacim,
      faturaCount: dists.reduce((a, d) => a + d.faturaSayisi, 0),
      aktifMusteriCount: dists.reduce((a, d) => a + d.fkms, 0),
    },
  ];
}

// ---------- Dönem (preset) türetimi -----------------------------------------
// Preset bundle'ları 30g bundle'ından türetilir (bkz. demo-window.ts): ciro/
// hacim/fatura × revenueScale(w), dist portföy müşterisi (aktifMusteriSayi)
// sabit evren, FKMS (pencerede fatura kesilen distinct müşteri) doygun
// reach() eğrisiyle alt-doğrusal büyür; iskonto oranı ±0.4 puan oynar.

function deriveYonetimBundle(base: RawYonetimBundle, w: DemoWindow): RawYonetimBundle {
  const r = windowRng("yonetim", w);
  const S = revenueScale(w);
  const d0 = base.discount[0]!;
  const net = Math.round(d0.net * S * r.jit(0.015));
  const oran = d0.iskonto / Math.max(d0.brut, 1) + r.rand(-0.004, 0.004);
  const brut = Math.round(net / (1 - oran));

  const brandCiro = scaleColumn(base.brands.map((b) => b.ciro), 1, r, 0.04, net / base.brands.reduce((a, b) => a + b.ciro, 0));
  const brands: BrandRawRow[] = base.brands.map((b, i) => ({
    ...b,
    ciro: brandCiro[i]!,
    hacim: Math.max(1, Math.round((brandCiro[i]! * (b.hacim / Math.max(b.ciro, 1))) * r.jit(0.015))),
    musteriSayi: Math.max(
      1,
      Math.round(DEMO_CUSTOMER_UNIVERSE * reach(b.musteriSayi / DEMO_CUSTOMER_UNIVERSE, w)),
    ),
  }));
  const totalHacim = brands.reduce((a, b) => a + b.hacim, 0);

  const td = base.topDistributors;
  const distCiro = scaleColumn(td.map((d) => d.ciro), 1, r, 0.05, net / td.reduce((a, d) => a + d.ciro, 0));
  const distHacim = scaleColumn(
    td.map((d, i) => distCiro[i]! * (d.hacim / Math.max(d.ciro, 1))),
    1,
    r,
    0.015,
    totalHacim / td.reduce((a, d, i) => a + distCiro[i]! * (d.hacim / Math.max(d.ciro, 1)), 0),
  );
  const distFatura = scaleColumn(td.map((d) => d.faturaSayisi), S, r, 0.04);
  const topDistributors: TopDistributorRawRow[] = td.map((d, i) => {
    const p30 = d.fkms / Math.max(d.aktifMusteriSayi, 1);
    const fkms = Math.min(
      d.aktifMusteriSayi,
      Math.round(d.aktifMusteriSayi * reach(p30, w)),
    );
    return {
      ...d,
      ciro: distCiro[i]!,
      hacim: Math.max(1, distHacim[i]!),
      faturaSayisi: Math.max(fkms, distFatura[i]!),
      fkms,
    };
  });

  return {
    topDistributors,
    brands,
    discount: [
      {
        distId: null,
        brut,
        iskonto: brut - net,
        net,
        hacim: totalHacim,
        faturaCount: topDistributors.reduce((a, d) => a + d.faturaSayisi, 0),
        aktifMusteriCount: topDistributors.reduce((a, d) => a + d.fkms, 0),
      },
    ],
    generatedAt: base.generatedAt,
  };
}

// ---------- Public API -------------------------------------------------------

/**
 * Yönetim Kurulu snapshot'ını üretip `cache_entries`'e pre-bake yazar.
 * `getWietnauerYonetimSnapshot` (packages/core/src/wietnauer-metrics.ts)
 * varsayılan çağrıda (options boş → `allowedCities=null`, `distId=null`,
 * aralık yok) `v8-30g-all` altına bakar; GlobalDonemFilter preset'lerinde
 * (mtd/ytd/q1/q2/q3) `v8-<from>_<to>-all` altına — beşi de burada yazılır.
 * MSSQL'e hiç gitmeden bu bundle'ları okur.
 */
export function seedYonetim(): void {
  const brands = buildBrands();
  const totalHacim = brands.reduce((a, b) => a + b.hacim, 0);
  const topDistributors = buildTopDistributors(totalHacim);
  const bundle: RawYonetimBundle = {
    topDistributors,
    brands,
    discount: buildDiscount(topDistributors, totalHacim),
    generatedAt: new Date().toISOString(),
  };
  cachedWrite(CACHE_DOMAIN, CACHE_KEY, bundle, 850);
  for (const w of PRESET_WINDOWS) {
    cachedWrite(CACHE_DOMAIN, windowCacheKey(w), deriveYonetimBundle(bundle, w), 850);
  }
}
