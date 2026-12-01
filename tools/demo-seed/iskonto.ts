/**
 * FMCG Demo seed — Ticari Yatırım & İskonto (Wietnauer Dashboard #7) pre-bake.
 *
 * `getWietnauerIskontoSnapshot` (packages/core/src/wietnauer-iskonto.ts)
 * MSSQL'e bakmadan önce `withCache(CACHE_DOMAIN, cacheKey, ...)` ile
 * `cache_entries` tablosunu kontrol eder. Demo tenant'ta (fmcg-demo) MSSQL
 * yok — bu yüzden aynı domain/key altına sentetik bir `RawIskontoBundle`
 * doğrudan `cachedWrite` ile yazılır (bkz. tools/seed-fmcg-demo.ts'teki komuta
 * snapshot pre-bake deseni).
 *
 * KESIN domain + key (packages/core/src/wietnauer-iskonto.ts ile birebir):
 *   CACHE_DOMAIN  = "wietnauer-iskonto"
 *   CACHE_VERSION = "v6"
 *   cacheKey (varsayılan görünüm, allowedCities=null/undefined, aralık ve
 *     `urunEkGrup` kategori filtresi yok) =
 *     `${CACHE_VERSION}-30g-${cityCacheTag(null)}` = "v6-30g-all"
 *   (cityCacheTag: `cities` null/undefined → "all")
 *
 * v6 bundle değişiklikleri (v5 seed'ine göre):
 *   - `segments`/`ekGrupSegments` ham alanları KALDIRILDI → yerine 4 segment
 *     boyutu: `segMusteriGrup`, `segEkSaha`, `segEkGrup`, `segGrupKirilim`
 *     (snapshot'taki `segments`/`ekGrupSegments` artık runtime'da
 *     `segEkSaha`/`segEkGrup`'tan türetiliyor). Her segment satırında
 *     `netHacim` (tenant birimi: koli adedi, "ad").
 *   - Marka satırına `brutPrev` (madde 16 — geçen yıl AYNI dönem iskonto
 *     oranı `iskontoOraniPctPrevYil` bundan hesaplanır).
 *
 * Kategori (`urunEkGrup`) facet'i (`urun-ek-grup-facet-v1`) BİLİNÇLİ OLARAK
 * BOŞ dizi seed'lenir: filtre dropdown'u gizlenir (IskontoFilterBar
 * `urunEkGruplar.length > 0`), seçilebilir kategori olmadığı için
 * `-eg<KOD>` cache key'lerine (miss → MSSQL'e düşecek) hiç gidilmez; boş
 * seed ayrıca facet loader'ının sayfa açılışında MSSQL bağlantı denemesini
 * (timeout bekleyişi) önler.
 *
 * `RawIskontoBundle` scope-free (tüm dist) ham satırlardan oluşur; public API
 * (`getWietnauerIskontoSnapshot`) bu ham satırları JS'te dist-scope + top-N +
 * segment collapse uygulayarak `WietnauerIskontoSnapshot`'a çevirir. Bu dosya
 * ham satırları (distId=null → merkez/tüm-dist görünümünde her satır scope'a
 * girer) üretir, agregasyon/etiketleme mantığına dokunmaz.
 *
 *   TENANT=fmcg-demo npx tsx tools/demo-seed/iskonto.ts
 */
import {
  cachedWrite,
  type DiscountSegmentRow,
  type DiscountTopCustomer,
  type UrunEkGrupFacet,
} from "@enroute/core";

// ---------- Cache sabitleri (wietnauer-iskonto.ts ile birebir) -------------

const CACHE_DOMAIN = "wietnauer-iskonto";
const CACHE_VERSION = "v6";
/** Varsayılan (şehir kısıtsız, aralık/kategori verilmemiş) görünümün cache key'i. */
const CACHE_KEY = `${CACHE_VERSION}-30g-all`;
/** `getIskontoUrunEkGrupFacets` cache key'i (wietnauer-iskonto.ts ile birebir). */
const FACET_CACHE_KEY = "urun-ek-grup-facet-v1";

// ---------- Tip türetmeleri (packages/core/src/wietnauer-iskonto.ts) -------
// Ham satır tipleri core'da export EDİLMİYOR. Export edilen public tiplerden
// türetilebilenler (`DiscountSegmentRow`, `DiscountTopCustomer`) core'daki
// tanımla AYNI `Omit` ifadesiyle türetilir (core'a alan eklenince seed
// derleme zamanında kırılsın); diğerleri core tanımının BİREBİR kopyasıdır.

/** wietnauer-iskonto.ts: `DiscountOverallRawRow` */
type DiscountOverallRawRow = {
  distId: number | null;
  brut: number;
  iskonto: number;
  net: number;
  faturaCount: number;
  aktifMusteriCount: number;
};

/** wietnauer-iskonto.ts: `DiscountMonthlyRawRow` */
type DiscountMonthlyRawRow = {
  distId: number | null;
  yyyymm: string;
  brut: number;
  iskonto: number;
  net: number;
};

/** wietnauer-iskonto.ts: `DiscountBrandRawRow` (v6: `brutPrev` eklendi) */
type DiscountBrandRawRow = {
  markaKod: string;
  marka: string;
  distId: number | null;
  brut: number;
  net: number;
  netPrev: number;
  brutPrev: number;
};

/** wietnauer-iskonto.ts: `DiscountTopCustomerRawRow` */
type DiscountTopCustomerRawRow = Omit<DiscountTopCustomer, "rank" | "etiket" | "iskontoOraniPct"> & {
  distId: number | null;
};

/** wietnauer-iskonto.ts: `DiscountSegmentRawRow` (v6: `netHacim` eklendi) */
type DiscountSegmentRawRow = Omit<DiscountSegmentRow, "iskontoOraniPct"> & { distId: number | null };

/** wietnauer-iskonto.ts: `RawIskontoBundle` (v6) */
type RawIskontoBundle = {
  overall: DiscountOverallRawRow[];
  monthly: DiscountMonthlyRawRow[];
  brands: DiscountBrandRawRow[];
  topCustomers: DiscountTopCustomerRawRow[];
  segMusteriGrup: DiscountSegmentRawRow[];
  segEkSaha: DiscountSegmentRawRow[];
  segEkGrup: DiscountSegmentRawRow[];
  segGrupKirilim: DiscountSegmentRawRow[];
  generatedAt: string;
};

// ---------- Deterministik PRNG (seed-fmcg-demo.ts ile aynı desen) ----------

function makeRng(seed: number) {
  let s = seed | 0;
  return () => {
    s ^= s << 13;
    s ^= s >> 17;
    s ^= s << 5;
    return ((s >>> 0) % 1_000_000_000) / 1_000_000_000;
  };
}
const rng = makeRng(20260615);
const rand = (min: number, max: number) => min + rng() * (max - min);
const randInt = (min: number, max: number) => Math.floor(rand(min, max + 1));
function pick<T>(arr: readonly T[]): T {
  return arr[Math.floor(rng() * arr.length)]!;
}

// ---------- Sentetik veri havuzları -----------------------------------------

/** fmcg-demo DEMO_DATE anchor'ı — aylık trend bu tarihe göre kurulur. */
const DEMO_DATE = "2026-07-31";

/** Portföy ortalama net koli fiyatı (₺) — yonetim.ts marka karmasının
 * (koliFiyat × ağırlık) ağırlıklı ortalaması (~470 ₺). Segment `netHacim`
 * (koli adedi) = net / (bu fiyat × segment karma faktörü). */
const ORT_KOLI_FIYAT = 470;

const BRANDS: readonly { kod: string; ad: string; weight: number }[] = [
  { kod: "CIKOMASTER", ad: "ÇİKOMASTER", weight: 18 },
  { kod: "GOFRETKING", ad: "GOFRETKING", weight: 14 },
  { kod: "KAHVELIDER", ad: "KAHVELİDER", weight: 8 },
  { kod: "CIKIRBIS", ad: "ÇIKIRBİS", weight: 11 },
  { kod: "MISIRKING", ad: "MISIRKING", weight: 9 },
  { kod: "TAMMAVI", ad: "TAMMAVİ", weight: 8 },
  { kod: "TEMIZYOL", ad: "TEMİZ-YOL", weight: 9 },
  { kod: "JELSTAR", ad: "JELSTAR", weight: 5 },
  { kod: "KONSERVEX", ad: "KONSERVEX", weight: 5 },
  { kod: "ATISTIRMALIK", ad: "ATIŞTIRMALIK PL", weight: 7 },
  { kod: "CAYEXPRESS", ad: "ÇAY EXPRESS", weight: 6 },
];

const COMPANY_HEADS = [
  "ASLAN", "GÜVEN", "ALTIN", "ZAFER", "MAVİ", "ANADOLU", "EGE", "GÜNEŞ",
  "AY", "YILDIZ", "DENİZ", "BÜYÜK", "SARP", "DOĞU", "BATU", "KARTAL",
  "BEREKET", "ÖZ", "MARMARA", "FATİH", "MERT", "DEMİR", "PINAR", "CESUR",
];
const COMPANY_TAILS = ["MARKET", "BAKKAL", "MİNİ MARKET", "GIDA", "ŞARKÜTERİ", "TİCARET"];
const CITIES = [
  "İstanbul", "Ankara", "İzmir", "Bursa", "Antalya", "Adana", "Konya",
  "Gaziantep", "Şanlıurfa", "Kocaeli", "Mersin", "Diyarbakır", "Kayseri",
  "Samsun", "Manisa",
];

/**
 * Segment boyutu tanımı: `weight` = portföy brüt payı (göreli), `oran` =
 * iskonto oranı bandı (%), `koliCarpan` = ürün karması etkisi (>1 → koli
 * başı pahalı ürün ağırlıklı → aynı ciroda daha az koli), `musteriCarpan`
 * = brüt payına göre müşteri yoğunluğu (bakkal çok müşteri/az ciro, zincir
 * az müşteri/çok ciro).
 */
type SegmentDef = {
  segment: string;
  weight: number;
  oran: [number, number];
  koliCarpan: number;
  musteriCarpan: number;
};

/** 1) Müşteri Grubu (TBLMUSTERIGRUP) — FMCG kanal grubu. */
const SEG_MUSTERI_GRUP: readonly SegmentDef[] = [
  { segment: "Geleneksel Kanal", weight: 41, oran: [11, 15], koliCarpan: 0.95, musteriCarpan: 1.6 },
  { segment: "Modern Kanal", weight: 33, oran: [14, 19], koliCarpan: 1.05, musteriCarpan: 0.25 },
  { segment: "Horeca", weight: 11, oran: [8, 12], koliCarpan: 1.2, musteriCarpan: 0.9 },
  { segment: "Toptan", weight: 10, oran: [16, 22], koliCarpan: 0.88, musteriCarpan: 0.2 },
  { segment: "Kurumsal", weight: 5, oran: [6, 10], koliCarpan: 1.1, musteriCarpan: 0.5 },
];

/** 2) Birleşik ek-saha (tenant müşteri kırılımı) — Müşteri Tipi; Müşteri
 * Segmentasyon seed'indeki (segment.ts MUSTERI_TIPI) etiketlerle aynı. */
const SEG_EK_SAHA: readonly SegmentDef[] = [
  { segment: "Zincir Market", weight: 37, oran: [14, 19], koliCarpan: 1.05, musteriCarpan: 0.15 },
  { segment: "Bakkal", weight: 24, oran: [10, 14], koliCarpan: 0.92, musteriCarpan: 2.1 },
  { segment: "Mini Market", weight: 18, oran: [11, 15], koliCarpan: 0.97, musteriCarpan: 1.3 },
  { segment: "Horeca", weight: 9, oran: [8, 12], koliCarpan: 1.2, musteriCarpan: 1.0 },
  { segment: "Hipermarket", weight: 8, oran: [15, 20], koliCarpan: 1.08, musteriCarpan: 0.06 },
  { segment: "(Tanımsız)", weight: 4, oran: [9, 16], koliCarpan: 1.0, musteriCarpan: 1.0 },
];

/** 3) Müşteri Ek Grup (TBLMUSTERIEKGRUP) — kuyruk uzun boyut; core ilk 5'i
 * tutup kalanını "Diğer (n)" satırında toplar (segment.ts EK_GRUP + ekler). */
const SEG_EK_GRUP: readonly SegmentDef[] = [
  { segment: "MARKET", weight: 26, oran: [12, 17], koliCarpan: 1.0, musteriCarpan: 0.7 },
  { segment: "BAKKAL", weight: 22, oran: [10, 14], koliCarpan: 0.92, musteriCarpan: 2.0 },
  { segment: "MİNİ MARKET", weight: 15, oran: [11, 15], koliCarpan: 0.96, musteriCarpan: 1.3 },
  { segment: "FRANCHISE", weight: 12, oran: [13, 18], koliCarpan: 1.04, musteriCarpan: 0.4 },
  { segment: "HİPERMARKET", weight: 9, oran: [15, 20], koliCarpan: 1.08, musteriCarpan: 0.06 },
  { segment: "BÜFE", weight: 6, oran: [8, 12], koliCarpan: 0.85, musteriCarpan: 1.8 },
  { segment: "KANTİN", weight: 4, oran: [7, 11], koliCarpan: 0.82, musteriCarpan: 1.4 },
  { segment: "PASTANE", weight: 3, oran: [8, 12], koliCarpan: 1.15, musteriCarpan: 1.1 },
  { segment: "ŞARKÜTERİ", weight: 3, oran: [9, 13], koliCarpan: 1.1, musteriCarpan: 1.0 },
];

/** 4) Müşteri Grup Kırılımı (TBLMUSTERIGRUPKIRILIM) — değer segmenti;
 * segment.ts MUSTERI_GRUBU (Prestige/Premium/Standart/Ekonomik) ile aynı. */
const SEG_GRUP_KIRILIM: readonly SegmentDef[] = [
  { segment: "Prestige", weight: 30, oran: [7, 11], koliCarpan: 1.12, musteriCarpan: 0.25 },
  { segment: "Premium", weight: 29, oran: [10, 14], koliCarpan: 1.04, musteriCarpan: 0.6 },
  { segment: "Standart", weight: 26, oran: [13, 18], koliCarpan: 0.96, musteriCarpan: 1.4 },
  { segment: "Ekonomik", weight: 13, oran: [16, 23], koliCarpan: 0.88, musteriCarpan: 2.2 },
  { segment: "(Tanımsız)", weight: 2, oran: [9, 16], koliCarpan: 1.0, musteriCarpan: 1.0 },
];

function companyName(): string {
  return `${pick(COMPANY_HEADS)} ${pick(COMPANY_TAILS)}`;
}

// ---------- Fetcher eşdeğeri üretim fonksiyonları ---------------------------
// Tümü tek "merkez" dist (distId=null → `inScope` merkez görünümde her zaman
// true) altında üretilir; demo'da dist bazlı yetki kırılımı gerekmiyor (RBAC
// merkez-only).
//
// Tutarlılık: tüm segment boyutları AYNI 30g portföyün bölümlemesidir —
// her boyutta Σ brüt = overall.brut, Σ iskonto = overall.iskonto,
// Σ fatura = overall.faturaCount, Σ müşteri = overall.aktifMusteriCount.
// Aylık trendin son ayı (Temmuz 2026) overall 30g pencereyle aynı mertebede.

function buildOverall(): DiscountOverallRawRow {
  const brut = 42_500_000 + rand(-1_500_000, 1_500_000);
  const iskontoOraniPct = rand(11, 15); // sağlıklı bant
  const iskonto = brut * (iskontoOraniPct / 100);
  const net = brut - iskonto;
  return {
    distId: null,
    brut: Math.round(brut),
    iskonto: Math.round(iskonto),
    net: Math.round(net),
    faturaCount: randInt(18_000, 22_000),
    aktifMusteriCount: randInt(7_800, 9_200),
  };
}

/**
 * Son 12 ay (Ağu 2025 .. Tem 2026, DEMO_DATE ayı dahil). Son ay brüt/oranı
 * overall 30g penceresine yaslanır; geriye doğru hafif büyüme trendi +
 * mevsimsellik (Ramazan/bayram Şub-Mar: promosyon yoğun → oran yüksek; yaz
 * ayları atıştırmalık/içecek ağırlıklı hafif yüksek ciro).
 */
function buildMonthly(overall: DiscountOverallRawRow): DiscountMonthlyRawRow[] {
  const rows: DiscountMonthlyRawRow[] = [];
  const anchor = new Date(`${DEMO_DATE}T00:00:00Z`);
  const baseOran = (overall.iskonto / Math.max(overall.brut, 1)) * 100;
  for (let m = 11; m >= 0; m--) {
    const d = new Date(Date.UTC(anchor.getUTCFullYear(), anchor.getUTCMonth() - m, 1));
    const month = d.getUTCMonth(); // 0=Oca
    const yyyymm = `${d.getUTCFullYear()}-${String(month + 1).padStart(2, "0")}`;
    const isRamazan = month === 1 || month === 2;
    const isYaz = month >= 5 && month <= 7;
    const seasonal = isRamazan ? 1.12 : isYaz ? 1.05 : month === 0 ? 0.88 : 1.0;
    const growth = 1 - m * 0.007;
    const brut = m === 0
      ? overall.brut * rand(1.0, 1.03)
      : overall.brut * growth * seasonal * rand(0.93, 1.07);
    const oranPct = m === 0
      ? baseOran + rand(-0.3, 0.3)
      : baseOran + (isRamazan ? rand(2, 3.5) : rand(-1.2, 1.2));
    const iskonto = brut * (oranPct / 100);
    rows.push({
      distId: null,
      yyyymm,
      brut: Math.round(brut),
      iskonto: Math.round(iskonto),
      net: Math.round(brut - iskonto),
    });
  }
  return rows;
}

/**
 * Marka × iskonto etkinliği (detay seviyesi) + geçen yıl aynı dönem
 * (madde 16): `netPrev`/`brutPrev` → core `yoyNetPct` ve
 * `iskontoOraniPctPrevYil` hesaplar. Geçen yıl oranı bu yılın ±3.5 puanı
 * içinde — bazı markalarda iskonto artmış (kırmızı), bazılarında azalmış.
 */
function buildBrands(overall: DiscountOverallRawRow): DiscountBrandRawRow[] {
  const raw = BRANDS.map((b) => b.weight * rand(0.85, 1.15));
  const rawSum = raw.reduce((a, b) => a + b, 0);
  // Detay-seviye brüt (birim fiyat × miktar) header brütünden biraz düşük.
  const detayBrut = overall.brut * rand(0.97, 1.0);
  return BRANDS.map((b, i) => {
    const brut = detayBrut * (raw[i]! / rawSum);
    // Stratejik/premium markalarda iskonto oranı düşük tutulur (sağlıklı),
    // generic/value kategorilerde daha yüksek (etkinlik yoğun).
    const oranPct = b.kod === "JELSTAR" || b.kod === "ATISTIRMALIK" ? rand(18, 26) : rand(8, 16);
    const net = brut * (1 - oranPct / 100);
    const netPrev = net * rand(0.82, 1.12); // YoY karışık — bazı markalar büyüyor bazı geriliyor
    const oranPrevPct = Math.max(2, oranPct + rand(-3.5, 3.5));
    const brutPrev = netPrev / (1 - oranPrevPct / 100);
    return {
      markaKod: b.kod,
      marka: b.ad,
      distId: null,
      brut: Math.round(brut),
      net: Math.round(net),
      netPrev: Math.round(netPrev),
      brutPrev: Math.round(brutPrev),
    };
  });
}

function buildTopCustomers(): DiscountTopCustomerRawRow[] {
  const rows: DiscountTopCustomerRawRow[] = [];
  for (let i = 0; i < 20; i++) {
    const brut = (900_000 - i * 32_000) * rand(0.85, 1.15);
    // Rank'a göre etiket dağılımı: ilk sıralarda "bağımlı" (yüksek iskonto
    // yemiş büyük müşteriler), ortada "sağlıklı", kuyrukta "premium".
    const oranPct = i < 6 ? rand(26, 38) : i < 14 ? rand(12, 24) : rand(4, 9);
    const iskonto = brut * (oranPct / 100);
    rows.push({
      id: 2_000_000 + i,
      distId: null,
      unvan: companyName(),
      sehir: pick(CITIES),
      brut: Math.round(brut),
      iskonto: Math.round(iskonto),
      net: Math.round(brut - iskonto),
      faturaSayisi: randInt(8, 45),
    });
  }
  return rows;
}

/**
 * Bir segment boyutunu overall 30g portföyüne bölümler: brüt pay ağırlıkla
 * (±%10 gürültü), iskonto oran bandından çekilip Σ iskonto = overall.iskonto
 * olacak şekilde ölçeklenir; müşteri/fatura sayıları `musteriCarpan` ile
 * dağıtılıp toplamlara normalize edilir; `netHacim` = net / (ortalama koli
 * fiyatı × `koliCarpan`). Çıktı brüt DESC (core ayrıca sıralar).
 */
function buildSegmentDimension(
  defs: readonly SegmentDef[],
  overall: DiscountOverallRawRow,
): DiscountSegmentRawRow[] {
  const brutW = defs.map((d) => d.weight * rand(0.9, 1.1));
  const brutWSum = brutW.reduce((a, b) => a + b, 0);
  const brut = brutW.map((w) => overall.brut * (w / brutWSum));
  const rawIskonto = defs.map((d, i) => brut[i]! * (rand(d.oran[0], d.oran[1]) / 100));
  const iskontoScale = overall.iskonto / rawIskonto.reduce((a, b) => a + b, 0);
  const musteriW = defs.map((d, i) => brutW[i]! * d.musteriCarpan * rand(0.9, 1.1));
  const musteriWSum = musteriW.reduce((a, b) => a + b, 0);
  const faturaW = musteriW.map((w) => w * rand(0.85, 1.15));
  const faturaWSum = faturaW.reduce((a, b) => a + b, 0);
  return defs
    .map((d, i) => {
      const iskonto = rawIskonto[i]! * iskontoScale;
      const net = brut[i]! - iskonto;
      const musteriSayi = Math.max(1, Math.round(overall.aktifMusteriCount * (musteriW[i]! / musteriWSum)));
      const faturaSayisi = Math.max(
        musteriSayi,
        Math.round(overall.faturaCount * (faturaW[i]! / faturaWSum)),
      );
      return {
        segment: d.segment,
        distId: null,
        brut: Math.round(brut[i]!),
        iskonto: Math.round(iskonto),
        net: Math.round(net),
        netHacim: Math.max(1, Math.round(net / (ORT_KOLI_FIYAT * d.koliCarpan * rand(0.96, 1.04)))),
        musteriSayi,
        faturaSayisi,
      };
    })
    .sort((a, b) => b.brut - a.brut);
}

// ---------- Public API -------------------------------------------------------

/**
 * Ticari Yatırım & İskonto snapshot'ını üretip `cache_entries`'e pre-bake
 * yazar. `getWietnauerIskontoSnapshot` (packages/core/src/wietnauer-iskonto.ts)
 * varsayılan çağrıda (options boş → `allowedCities=null`, aralık/kategori yok)
 * tam bu domain+key altına bakar; MSSQL'e hiç gitmeden bu bundle'ı okur.
 * Aynı bundle Yönetim Kurulu'nun 4 segment panelini de besler.
 */
export function seedIskonto(): void {
  const overall = buildOverall();
  const bundle: RawIskontoBundle = {
    overall: [overall],
    monthly: buildMonthly(overall),
    brands: buildBrands(overall),
    topCustomers: buildTopCustomers(),
    segMusteriGrup: buildSegmentDimension(SEG_MUSTERI_GRUP, overall),
    segEkSaha: buildSegmentDimension(SEG_EK_SAHA, overall),
    segEkGrup: buildSegmentDimension(SEG_EK_GRUP, overall),
    segGrupKirilim: buildSegmentDimension(SEG_GRUP_KIRILIM, overall),
    generatedAt: new Date().toISOString(),
  };
  cachedWrite(CACHE_DOMAIN, CACHE_KEY, bundle, 900);
  // Kategori facet'i: bilinçli boş (bkz. dosya üstü not) — `UrunEkGrupFacet[]`.
  cachedWrite<UrunEkGrupFacet[]>(CACHE_DOMAIN, FACET_CACHE_KEY, [], 0);
}
