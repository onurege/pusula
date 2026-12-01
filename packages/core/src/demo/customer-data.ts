/**
 * Demo müşteri verisi — YALNIZ `demoData` tenant'ı (fmcg-demo) için.
 *
 * Harita müşterileri sentetik (`map_customers`, id 1000000–1001999) ve
 * arkalarında MSSQL/LLM yok. Müşteri kartındaki "Sipariş önerisi", "Öngörü"
 * ve "AI Analizi" panelleri bu modülün ürettiği DETERMİNİSTİK profil
 * üzerinden doldurulur: aynı müşteri id'si her zaman aynı marka/SKU
 * kırılımını, aynı gecikmeleri, aynı önerileri üretir (demo tutarlılığı).
 *
 * İçerik:
 *   - marka/SKU kataloğu (tools/demo-seed/marka.ts ile birebir kod/ad)
 *   - `map_customers` satır okuyucu (SQLite, salt-okunur SELECT)
 *   - müşteri başına seed'li RNG + profil (sahip olunan/bırakılan markalar,
 *     marka cirosu payları, SKU alt-kümeleri)
 *
 * Prod/gerçek tenant'ta HİÇ çağrılmaz — çağıranlar `getTenantConfig().demoData`
 * ile korur.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getLocalDb } from "../local-db.js";
import { currentDate, demoDate } from "../now.js";
import { getTenantConfig } from "../tenant/index.js";

export type DemoLocale = "tr" | "en";

// ---------------------------------------------------------------------------
// Repo kökü — SQLite dosyası `<root>/data/<sqliteFileName>`.
// ---------------------------------------------------------------------------

const __dirname = path.dirname(fileURLToPath(import.meta.url));
/** packages/core/src/demo → repo kökü (dist derlemesinde de aynı derinlik). */
const MODULE_REPO_ROOT = path.resolve(__dirname, "../../../..");

/**
 * Tenant SQLite'ının bulunduğu repo kökü. API servisi cwd = repo kökü ile
 * koşar; ama cwd farklıysa (ör. `apps/api` içinden başlatıldıysa) modülün
 * kendi konumundan türetilen köke düşer — böylece `data/` yanlış yerde
 * (boş bir yeni dosya olarak) açılmaz.
 */
export function resolveDemoRepoRoot(): string {
  const file = getTenantConfig().sqliteFileName;
  const cwd = process.cwd();
  if (existsSync(path.join(cwd, "data", file))) return cwd;
  return MODULE_REPO_ROOT;
}

// ---------------------------------------------------------------------------
// Tarih anchor'ı — DEMO_DATE (2026-07-31) yoksa currentDate().
// ---------------------------------------------------------------------------

/** Demo "bugün" (YYYY-MM-DD). */
export function demoTodayIso(): string {
  const d = demoDate();
  if (d) return d;
  const now = currentDate();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** `iso` (YYYY-MM-DD) tarihinden `days` gün önce (YYYY-MM-DD, UTC-güvenli). */
export function isoDaysBefore(iso: string, days: number): string {
  const t = new Date(`${iso}T00:00:00Z`).getTime() - Math.round(days) * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

/** Demo çıktılarının deterministik "üretilme" anı — demo günü 09:00 (TR). */
export function demoGeneratedAt(): string {
  return `${demoTodayIso()}T06:00:00.000Z`;
}

// ---------------------------------------------------------------------------
// Katalog
// ---------------------------------------------------------------------------

export type DemoCategoryId =
  | "cikolata"
  | "biskuvi"
  | "kahve"
  | "atistirmalik"
  | "cay"
  | "konserve";

export const DEMO_CATEGORIES: Record<DemoCategoryId, { tr: string; en: string }> = {
  cikolata: { tr: "Çikolata & Şekerleme", en: "Chocolate & Confectionery" },
  biskuvi: { tr: "Bisküvi & Gofret", en: "Biscuits & Wafers" },
  kahve: { tr: "Kahve", en: "Coffee" },
  atistirmalik: { tr: "Atıştırmalık", en: "Snacks" },
  cay: { tr: "Çay & Sıcak İçecek", en: "Tea & Hot Drinks" },
  konserve: { tr: "Konserve & Bakliyat", en: "Canned & Pulses" },
};

export type DemoSku = { kod: number; ad: string; pay: number; koliFiyat: number };
export type DemoBrand = {
  kod: string;
  ad: string;
  kategori: DemoCategoryId;
  /** Portföy ağırlığı (tools/demo-seed/yonetim.ts BRANDS.weight). */
  weight: number;
  skus: DemoSku[];
};

function skus(koliFiyat: number, list: [number, string, number][]): DemoSku[] {
  return list.map(([kod, ad, pay]) => ({ kod, ad, pay, koliFiyat }));
}

/** tools/demo-seed/marka.ts BRANDS ile kod/ad/SKU birebir. */
export const DEMO_BRANDS: DemoBrand[] = [
  {
    kod: "CIKOMASTER", ad: "ÇİKOMASTER", kategori: "cikolata", weight: 18,
    skus: skus(640, [
      [40101, "ÇİKOMASTER Sütlü Tablet 80g", 0.34],
      [40102, "ÇİKOMASTER Bitter %70 100g", 0.22],
      [40103, "ÇİKOMASTER Fındıklı Bar 45g", 0.2],
      [40104, "ÇİKOMASTER Draje Karışık 150g", 0.14],
      [40105, "ÇİKOMASTER Mini Ekonomik 24'lü", 0.1],
    ]),
  },
  {
    kod: "GOFRETKING", ad: "GOFRETKING", kategori: "biskuvi", weight: 14,
    skus: skus(420, [
      [40301, "GOFRETKING Fındıklı Gofret 36g", 0.31],
      [40302, "GOFRETKING Kakaolu Gofret 40g", 0.26],
      [40303, "GOFRETKING Karamelli Bar 32g", 0.18],
      [40304, "GOFRETKING Aile Boy 8'li Kutu", 0.16],
      [40305, "GOFRETKING Mini 24'lü Ekonomik", 0.09],
    ]),
  },
  {
    kod: "CIKIRBIS", ad: "ÇIKIRBİS", kategori: "biskuvi", weight: 11,
    skus: skus(380, [
      [40401, "ÇIKIRBİS Kakaolu Bisküvi 150g", 0.37],
      [40402, "ÇIKIRBİS Sandviç Bisküvi 200g", 0.29],
      [40403, "ÇIKIRBİS Tam Buğday 175g", 0.21],
      [40404, "ÇIKIRBİS Mini Paket 30'lu", 0.13],
    ]),
  },
  {
    kod: "MISIRKING", ad: "MISIRKING", kategori: "atistirmalik", weight: 9,
    skus: skus(310, [
      [40701, "MISIRKING Tuzlu Cips 90g", 0.3],
      [40702, "MISIRKING Karamelli Patlamış 80g", 0.25],
      [40703, "MISIRKING Baharatlı Çubuk 100g", 0.23],
      [40704, "MISIRKING Aile Boy 200g", 0.14],
      [40705, "MISIRKING Mini 20'li Ekonomik", 0.08],
    ]),
  },
  {
    kod: "TEMIZYOL", ad: "TEMİZ-YOL", kategori: "atistirmalik", weight: 9,
    skus: skus(860, [
      [40801, "TEMİZ-YOL Fırınlanmış Cips 100g", 0.38],
      [40802, "TEMİZ-YOL Kuruyemiş Karışık 150g", 0.34],
      [40803, "TEMİZ-YOL Meyve Cipsi 60g", 0.28],
    ]),
  },
  {
    kod: "KAHVELIDER", ad: "KAHVELİDER", kategori: "kahve", weight: 8,
    skus: skus(1180, [
      [40501, "KAHVELİDER Filtre Kahve 250g", 0.33],
      [40502, "KAHVELİDER 3'ü 1 Arada 24'lü", 0.27],
      [40503, "KAHVELİDER Türk Kahvesi 100g", 0.22],
      [40504, "KAHVELİDER Espresso Kapsül 10'lu", 0.11],
      [40505, "KAHVELİDER Ofis Boy 1kg", 0.07],
    ]),
  },
  {
    kod: "TAMMAVI", ad: "TAMMAVİ", kategori: "kahve", weight: 8,
    skus: skus(520, [
      [40601, "TAMMAVİ Kahve Kreması 200g", 0.42],
      [40602, "TAMMAVİ Sütlü Granül 400g", 0.31],
      [40603, "TAMMAVİ Stick 50'li Kutu", 0.27],
    ]),
  },
  {
    kod: "ATISTIRMALIK", ad: "ATIŞTIRMALIK PL", kategori: "atistirmalik", weight: 7,
    skus: skus(260, [
      [40901, "ATIŞTIRMALIK PL Karışık Kuruyemiş 150g", 0.36],
      [40902, "ATIŞTIRMALIK PL Tuzlu Kraker 100g", 0.27],
      [40903, "ATIŞTIRMALIK PL Mısır Cipsi 80g", 0.22],
      [40904, "ATIŞTIRMALIK PL Mini Paket 20'li", 0.15],
    ]),
  },
  {
    kod: "CAYEXPRESS", ad: "ÇAY EXPRESS", kategori: "cay", weight: 6,
    skus: skus(740, [
      [41001, "ÇAY EXPRESS Siyah Çay 500g", 0.41],
      [41002, "ÇAY EXPRESS Demlik Poşet 100'lü", 0.31],
      [41003, "ÇAY EXPRESS Bitki Çayı 20'li", 0.16],
      [41004, "ÇAY EXPRESS Sıcak Çikolata 1kg", 0.12],
    ]),
  },
  {
    kod: "JELSTAR", ad: "JELSTAR", kategori: "cikolata", weight: 5,
    skus: skus(290, [
      [40201, "JELSTAR Meyveli Jöle 80g", 0.4],
      [40202, "JELSTAR Ekşi Şeker 60g", 0.28],
      [40203, "JELSTAR Marshmallow 100g", 0.19],
      [40204, "JELSTAR Mini Poşet 12'li", 0.13],
    ]),
  },
  {
    kod: "KONSERVEX", ad: "KONSERVEX", kategori: "konserve", weight: 5,
    skus: skus(560, [
      [41101, "KONSERVEX Kuru Fasulye 400g", 0.34],
      [41102, "KONSERVEX Nohut 400g", 0.27],
      [41103, "KONSERVEX Domates Salça 830g", 0.25],
      [41104, "KONSERVEX Bezelye 400g", 0.14],
    ]),
  },
];

export function categoryLabel(id: DemoCategoryId, locale: DemoLocale): string {
  return DEMO_CATEGORIES[id][locale];
}

// ---------------------------------------------------------------------------
// map_customers satırı
// ---------------------------------------------------------------------------

export type DemoRiskTier = "healthy" | "watch" | "risk" | "critical" | "unknown";

export type DemoCustomerRow = {
  id: number;
  unvan: string;
  kisaAd: string | null;
  sehir: string | null;
  ilce: string | null;
  bolge: string | null;
  distributor: string | null;
  distKod: number | null;
  ciro30: number;
  ciroPrev30: number;
  ciroT90: number;
  ciroYoy30: number;
  fatura30: number;
  faturaPrev30: number;
  urunGrup30: number;
  urunGrupPrev30: number;
  ziyaret90: number;
  daysSinceLastSale: number | null;
  daysSinceLastVisit: number | null;
  riskTier: DemoRiskTier;
  riskScore: number | null;
};

/** Akran/kohort büyüklükleri — aynı bölge / aynı şehir müşteri sayısı. */
export type DemoPeerContext = { regionPeers: number; cityPeers: number };

export type DemoCustomerContext = { row: DemoCustomerRow; peers: DemoPeerContext };

type RawRow = {
  id: number;
  unvan: string;
  kisa_ad: string | null;
  sehir: string | null;
  ilce: string | null;
  bolge: string | null;
  distributor: string | null;
  dist_kod: number | null;
  ciro_30d: number | null;
  ciro_prev_30d: number | null;
  ciro_t90: number | null;
  ciro_yoy_30d: number | null;
  fatura_30d: number | null;
  fatura_prev_30d: number | null;
  urun_grup_30d: number | null;
  urun_grup_prev_30d: number | null;
  ziyaret_90d: number | null;
  days_since_last_sale: number | null;
  days_since_last_visit: number | null;
  risk_tier_v2: string | null;
  risk_score: number | null;
};

const TIERS: readonly DemoRiskTier[] = ["healthy", "watch", "risk", "critical", "unknown"];

function toRow(r: RawRow): DemoCustomerRow {
  const tier = (TIERS as readonly string[]).includes(r.risk_tier_v2 ?? "")
    ? (r.risk_tier_v2 as DemoRiskTier)
    : "unknown";
  return {
    id: r.id,
    unvan: r.unvan,
    kisaAd: r.kisa_ad,
    sehir: r.sehir,
    ilce: r.ilce,
    bolge: r.bolge,
    distributor: r.distributor,
    distKod: r.dist_kod,
    ciro30: Number(r.ciro_30d ?? 0),
    ciroPrev30: Number(r.ciro_prev_30d ?? 0),
    ciroT90: Number(r.ciro_t90 ?? 0),
    ciroYoy30: Number(r.ciro_yoy_30d ?? 0),
    fatura30: Number(r.fatura_30d ?? 0),
    faturaPrev30: Number(r.fatura_prev_30d ?? 0),
    urunGrup30: Number(r.urun_grup_30d ?? 0),
    urunGrupPrev30: Number(r.urun_grup_prev_30d ?? 0),
    ziyaret90: Number(r.ziyaret_90d ?? 0),
    daysSinceLastSale: r.days_since_last_sale,
    daysSinceLastVisit: r.days_since_last_visit,
    riskTier: tier,
    riskScore: r.risk_score,
  };
}

/**
 * Tek müşterinin demo bağlamı (satır + akran sayıları). Bulunamazsa `null`.
 * Salt-okunur SELECT — SQLite'a hiçbir şey yazmaz.
 */
export function loadDemoCustomerContext(id: number): DemoCustomerContext | null {
  if (!Number.isFinite(id)) return null;
  const db = getLocalDb(resolveDemoRepoRoot());
  const raw = db
    .prepare(
      `SELECT id, unvan, kisa_ad, sehir, ilce, bolge, distributor, dist_kod,
              ciro_30d, ciro_prev_30d, ciro_t90, ciro_yoy_30d,
              fatura_30d, fatura_prev_30d, urun_grup_30d, urun_grup_prev_30d,
              ziyaret_90d, days_since_last_sale, days_since_last_visit,
              risk_tier_v2, risk_score
       FROM map_customers WHERE id = ?`,
    )
    .get(Math.floor(id)) as RawRow | undefined;
  if (!raw) return null;
  const counts = db
    .prepare(
      `SELECT
         SUM(CASE WHEN bolge = @bolge THEN 1 ELSE 0 END) AS regionPeers,
         SUM(CASE WHEN sehir = @sehir THEN 1 ELSE 0 END) AS cityPeers
       FROM map_customers WHERE id <> @id`,
    )
    .get({ bolge: raw.bolge ?? "", sehir: raw.sehir ?? "", id: raw.id }) as
    | { regionPeers: number | null; cityPeers: number | null }
    | undefined;
  return {
    row: toRow(raw),
    peers: {
      regionPeers: Number(counts?.regionPeers ?? 0),
      cityPeers: Number(counts?.cityPeers ?? 0),
    },
  };
}

// ---------------------------------------------------------------------------
// Deterministik RNG
// ---------------------------------------------------------------------------

function hash32(n: number, salt: number): number {
  let h = ((n >>> 0) ^ Math.imul(salt + 0x9e3779b9, 0x85ebca6b)) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b);
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35);
  return (h ^ (h >>> 16)) >>> 0;
}

export type DemoRng = {
  next(): number;
  range(lo: number, hi: number): number;
  int(lo: number, hi: number): number;
  pick<T>(arr: readonly T[]): T;
};

/** mulberry32 — müşteri id + kanal tuzu (salt) ile seed'lenir. */
export function demoRng(id: number, salt: number): DemoRng {
  let a = hash32(Math.floor(id), salt);
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    next,
    range: (lo, hi) => lo + (hi - lo) * next(),
    int: (lo, hi) => Math.floor(lo + (hi - lo + 1) * next()),
    pick: (arr) => arr[Math.floor(next() * arr.length) % arr.length]!,
  };
}

// ---------------------------------------------------------------------------
// Profil
// ---------------------------------------------------------------------------

export type DemoBrandHolding = {
  brand: DemoBrand;
  /** Son 30g cirodaki pay (0..1); bırakılan markalarda 0. */
  share: number;
  /** Müşterinin aldığı SKU'lar (365g). */
  skus: DemoSku[];
};

export type DemoCustomerProfile = {
  row: DemoCustomerRow;
  peers: DemoPeerContext;
  today: string;
  /** Son 30 günde alınan markalar — ciro payına göre azalan. */
  current: DemoBrandHolding[];
  /** 365g içinde alınmış ama son 30+ gündür alınmayan markalar. */
  dropped: DemoBrandHolding[];
  /** Hiç alınmamış markalar (portföy ağırlığına göre). */
  untouched: DemoBrand[];
  /** Aylık ortalama ciro (90g / 3). */
  monthlyBaseline: number;
  /** Ortalama sipariş aralığı (gün) — ziyaret ritminden. */
  orderCycleDays: number;
};

function clamp(n: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, n));
}

/** Ağırlıklı karıştırma (Efraimidis–Spirakis) — deterministik. */
function weightedShuffle<T>(items: readonly T[], weight: (t: T) => number, rng: DemoRng): T[] {
  return items
    .map((it) => ({ it, key: Math.pow(rng.next() || 1e-9, 1 / Math.max(weight(it), 0.01)) }))
    .sort((a, b) => b.key - a.key)
    .map((x) => x.it);
}

export function buildDemoCustomerProfile(
  row: DemoCustomerRow,
  peers: DemoPeerContext = { regionPeers: 200, cityPeers: 25 },
): DemoCustomerProfile {
  const rng = demoRng(row.id, 1);
  const ordered = weightedShuffle(DEMO_BRANDS, (b) => b.weight, rng);

  // 365g'de alınan marka sayısı: en az 3, en çok 9; son 30g'de alınan en az
  // 1 marka eksik → her müşteride en az 1 "bırakılan" marka olur.
  const histCount = clamp(Math.max(row.urunGrup30, row.urunGrupPrev30) + rng.int(1, 2), 3, 9);
  const curCount = clamp(row.urunGrup30 > 0 ? row.urunGrup30 : 1, 1, histCount - 1);
  const historical = ordered.slice(0, histCount);
  const untouched = ordered.slice(histCount);

  const pickSkus = (b: DemoBrand, n: number): DemoSku[] =>
    weightedShuffle(b.skus, (s) => s.pay, rng).slice(0, clamp(n, 1, b.skus.length));

  const curBrands = historical.slice(0, curCount);
  const rawShares = curBrands.map((b) => b.weight * rng.range(0.6, 1.5));
  const total = rawShares.reduce((a, b) => a + b, 0) || 1;
  const current: DemoBrandHolding[] = curBrands
    .map((b, i) => ({ brand: b, share: rawShares[i]! / total, skus: pickSkus(b, rng.int(2, 3)) }))
    .sort((a, b) => b.share - a.share);
  const dropped: DemoBrandHolding[] = historical
    .slice(curCount)
    .map((b) => ({ brand: b, share: 0, skus: pickSkus(b, rng.int(1, 2)) }));

  const visitsPerMonth = row.ziyaret90 / 3;
  const orderCycleDays = Math.round(
    clamp(visitsPerMonth > 0 ? 30 / visitsPerMonth : 18, 7, 21) * rng.range(1.0, 1.3),
  );

  return {
    row,
    peers,
    today: demoTodayIso(),
    current,
    dropped,
    untouched,
    monthlyBaseline: row.ciroT90 > 0 ? row.ciroT90 / 3 : Math.max(row.ciro30, row.ciroPrev30),
    orderCycleDays,
  };
}

// ---------------------------------------------------------------------------
// Biçimlendirme
// ---------------------------------------------------------------------------

export function fmtTl(n: number, locale: DemoLocale): string {
  const v = Math.round(n).toLocaleString(locale === "en" ? "en-US" : "tr-TR");
  return locale === "en" ? `₺${v}` : `${v} ₺`;
}

export function fmtInt(n: number, locale: DemoLocale): string {
  return Math.round(n).toLocaleString(locale === "en" ? "en-US" : "tr-TR");
}

/** Yüzde değişim; taban 0 ise null. */
export function pctChange(cur: number, prev: number): number | null {
  if (!(prev > 0)) return null;
  return ((cur - prev) / prev) * 100;
}

export function fmtPct(p: number, locale: DemoLocale): string {
  const v = Math.abs(Math.round(p));
  const sign = p >= 0 ? "+" : "-";
  return locale === "en" ? `${sign}${v}%` : `${sign}%${v}`;
}

export function tierLabel(tier: DemoRiskTier, locale: DemoLocale): string {
  const tr: Record<DemoRiskTier, string> = {
    healthy: "Sağlıklı",
    watch: "İzlemede",
    risk: "Riskli",
    critical: "Kritik",
    unknown: "Belirsiz",
  };
  const en: Record<DemoRiskTier, string> = {
    healthy: "Healthy",
    watch: "Watch",
    risk: "At risk",
    critical: "Critical",
    unknown: "Unknown",
  };
  return (locale === "en" ? en : tr)[tier];
}
