/**
 * Demo Cockpit modeli — `demoData` tenant'larının (fmcg-demo) MSSQL'siz
 * Komuta/Cockpit snapshot'larını ve Finans Agentı analizlerini üreten saf,
 * deterministik sentetik model.
 *
 * Tek bir 40 aylık toplam-satış serisi (trend × mevsimsellik × Ramazan ×
 * gürültü) bölge × müşteri grup kırılımı × marka paylarına bölünür; paylar
 * zamanla kayar (YoY / MoM üye bazında farklılaşır). Her panel ve her periyot
 * penceresi bu modelin toplamıdır → 30g/3A/6A/12A/YTD, aylık grafikler, KPI'lar
 * ve HER filtre kombinasyonu (bölge × kanal × ürün grubu) birbiriyle tutarlı.
 *
 * Model girdisi (map_customers + distribütör adları + 30g net ciro hedefi)
 * seed sırasında `komuta-demo/model-input-v1` cache girdisine yazılır
 * (tools/demo-seed/komuta.ts); runtime aynı girdiden modeli kurar → seed'in
 * önceden pişirdiği anahtarlar ile runtime'da hesaplanan kombinasyonlar
 * birebir aynı sayıları verir. Girdi yoksa (eski seed) map_customers +
 * map_distributors'tan deterministik olarak yeniden kurulur.
 *
 * READ-ONLY: yalnız SQLite cache/mirror tablolarını OKUR; MSSQL'e dokunmaz.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getLocalDb } from "../local-db.js";
import type {
  KomutaChannelMonthlyRow,
  KomutaChannelSlice,
  KomutaCustomerTypeBrandRow,
  KomutaCustomerTypeBrandSnapshot,
  KomutaFacets,
  KomutaHeatmapCell,
  KomutaHeatmapRow,
  KomutaKpiCard,
  KomutaLocale,
  KomutaMatrixRow,
  KomutaMonthlyBar,
  KomutaPortfolioRow,
  KomutaRegionRow,
  KomutaRep,
  KomutaSnapshot,
  KomutaTopDist,
  KomutaUpcomingEvent,
  ProductTier,
} from "../komuta.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "../../../..");

// ---------- Contract ----------------------------------------------------------

/** Demo modelinin çapası (seed'in DEMO_DATE'i). Tüm pencereler buna göre. */
export const KOMUTA_DEMO_DATE = "2026-07-31";
/** Model girdisinin cache adresi (seed yazar, runtime okur). */
export const KOMUTA_DEMO_INPUT_DOMAIN = "komuta-demo";
export const KOMUTA_DEMO_INPUT_KEY = "model-input-v1";

/** `periyotToPeriodDays("ytd")` evaluated at the demo anchor. */
export function komutaDemoYtdDays(): number {
  const today = new Date(`${KOMUTA_DEMO_DATE}T23:59:59`);
  const startOfYear = new Date(today.getFullYear(), 0, 1);
  const days = Math.round((today.getTime() - startOfYear.getTime()) / 86_400_000);
  return Math.max(1, days);
}

/** KomutaPeriyotDropdown codes → periodDays at the demo anchor. */
export const KOMUTA_DEMO_PERIODS: readonly { kod: string; days: number }[] = [
  { kod: "30g", days: 30 },
  { kod: "p3", days: 90 },
  { kod: "p6", days: 180 },
  { kod: "p12", days: 365 },
  { kod: "ytd", days: komutaDemoYtdDays() },
];

// ---------- Deterministic RNG -----------------------------------------------

function makeRng(seed: number) {
  let s = seed | 0;
  return () => {
    s ^= s << 13;
    s ^= s >> 17;
    s ^= s << 5;
    return ((s >>> 0) % 1_000_000_000) / 1_000_000_000;
  };
}

/** FNV-1a → [0, 1). Deterministic per-name jitter (finance agent). */
export function demoHash01(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0) / 4_294_967_296;
}

// ---------- Region master (data/geo/tr-province-region.json) ---------------

/** Same normalization as `normalizeProvince` (tr-regions.ts). */
export function demoNormalize(s: string): string {
  return s
    .replace(/İ/g, "I").replace(/ı/g, "I").replace(/i/g, "I")
    .replace(/Ş/g, "S").replace(/ş/g, "S")
    .replace(/Ğ/g, "G").replace(/ğ/g, "G")
    .replace(/Ü/g, "U").replace(/ü/g, "U")
    .replace(/Ö/g, "O").replace(/ö/g, "O")
    .replace(/Ç/g, "C").replace(/ç/g, "C")
    .toUpperCase()
    .trim();
}
/** Name-matching key: normalized + only A-Z/0-9 ("TEMİZ-YOL" → "TEMIZYOL"). */
export const demoMatchKey = (s: string) => demoNormalize(s).replace(/[^A-Z0-9]/g, "");

/** Same alias table as `canonicalProvince` (tr-regions.ts) — geojson names. */
const ALIAS_TO_CANONICAL: Record<string, string> = {
  AFYONKARAHISAR: "AFYON",
  ICEL: "MERSIN",
  "K.MARAS": "KAHRAMANMARAS",
  KMARAS: "KAHRAMANMARAS",
  URFA: "SANLIURFA",
};
const canonicalProvince = (norm: string) => ALIAS_TO_CANONICAL[norm] ?? norm;

type RegionMasterJson = { regions: Record<string, { color: string; provinces: string[] }> };
type DemoRegionMaster = { order: string[]; color: Map<string, string>; byProvince: Map<string, string> };
let regionMasterMemo: DemoRegionMaster | null = null;

function loadRegionMasterSync(): DemoRegionMaster {
  if (regionMasterMemo) return regionMasterMemo;
  const json = JSON.parse(
    fs.readFileSync(path.join(REPO_ROOT, "data/geo/tr-province-region.json"), "utf-8"),
  ) as RegionMasterJson;
  const order = Object.keys(json.regions);
  const color = new Map<string, string>();
  const byProvince = new Map<string, string>();
  for (const [region, info] of Object.entries(json.regions)) {
    color.set(region, info.color);
    for (const p of info.provinces) byProvince.set(demoNormalize(p), region);
  }
  regionMasterMemo = { order, color, byProvince };
  return regionMasterMemo;
}

// ---------- Static demo dimensions ------------------------------------------

/** Brand portfolio — same names/weights/case prices as tools/demo-seed/yonetim.ts
 *  (BRANDS) so Cockpit and the V3 screens show one portfolio. `g` = relative
 *  annual growth (drives YoY spread), `tier` = PREM/LUX/CORE badge. */
export const KOMUTA_DEMO_BRANDS: readonly {
  kod: string;
  ad: string;
  weight: number;
  koliFiyat: number;
  tier: ProductTier;
  g: number;
}[] = [
  { kod: "CIKOMASTER", ad: "ÇİKOMASTER", weight: 18, koliFiyat: 640, tier: "premium", g: 1.06 },
  { kod: "GOFRETKING", ad: "GOFRETKING", weight: 14, koliFiyat: 420, tier: "premium", g: 1.12 },
  { kod: "CIKIRBIS", ad: "ÇIKIRBİS", weight: 11, koliFiyat: 380, tier: "core", g: 1.01 },
  { kod: "MISIRKING", ad: "MISIRKING", weight: 9, koliFiyat: 310, tier: "premium", g: 1.18 },
  { kod: "TEMIZYOL", ad: "TEMİZ-YOL", weight: 9, koliFiyat: 860, tier: "core", g: 1.04 },
  { kod: "KAHVELIDER", ad: "KAHVELİDER", weight: 8, koliFiyat: 1_180, tier: "luxury", g: 0.84 },
  { kod: "TAMMAVI", ad: "TAMMAVİ", weight: 8, koliFiyat: 520, tier: "core", g: 0.95 },
  { kod: "ATISTIRMALIK", ad: "ATIŞTIRMALIK PL", weight: 7, koliFiyat: 260, tier: "value", g: 1.09 },
  { kod: "CAYEXPRESS", ad: "ÇAY EXPRESS", weight: 6, koliFiyat: 740, tier: "core", g: 0.93 },
  { kod: "JELSTAR", ad: "JELSTAR", weight: 5, koliFiyat: 290, tier: "value", g: 1.16 },
  { kod: "KONSERVEX", ad: "KONSERVEX", weight: 5, koliFiyat: 560, tier: "value", g: 0.9 },
];
const BRANDS = KOMUTA_DEMO_BRANDS;

/** Müşteri Grup Kırılımı (customerBreakdown) — Kanal filter + channelByType +
 *  Müşteri Grup × Marka. Names are language-neutral. `share` = revenue share,
 *  `countPct` = share of outlets, `g` = relative growth. */
export const KOMUTA_DEMO_SEGMENTS: readonly { kod: string; ad: string; share: number; countPct: number; g: number }[] = [
  { kod: "PRS", ad: "Prestige", share: 12, countPct: 5, g: 1.1 },
  { kod: "PRP", ad: "Premium Plus", share: 18, countPct: 11, g: 1.06 },
  { kod: "PRM", ad: "Premium", share: 26, countPct: 22, g: 1.0 },
  { kod: "STP", ad: "Standart Plus", share: 24, countPct: 29, g: 0.97 },
  { kod: "STD", ad: "Standart", share: 20, countPct: 33, g: 0.92 },
];
const SEGMENTS = KOMUTA_DEMO_SEGMENTS;

/** Müşteri grubu (TBLMUSTERIGRUP) — Kanal Mix donut + 12-month stacked chart.
 *  `mix[s]` = share within customer group SEGMENTS[s]. */
const CHANNELS: readonly { tr: string; en: string; g: number; mix: readonly number[] }[] = [
  { tr: "Zincir Market", en: "Chain Supermarket", g: 1.06, mix: [0.42, 0.39, 0.34, 0.27, 0.22] },
  { tr: "Bakkal", en: "Traditional Grocery", g: 0.95, mix: [0.08, 0.14, 0.24, 0.33, 0.39] },
  { tr: "Mini Market", en: "Mini Market", g: 1.03, mix: [0.12, 0.16, 0.19, 0.2, 0.2] },
  { tr: "Horeca", en: "HoReCa", g: 1.12, mix: [0.22, 0.15, 0.1, 0.07, 0.05] },
  { tr: "Okul Kantini", en: "School Canteen", g: 1.0, mix: [0.04, 0.06, 0.08, 0.09, 0.11] },
  { tr: "Hipermarket", en: "Hypermarket", g: 1.02, mix: [0.1, 0.07, 0.03, 0.02, 0.01] },
  { tr: "Petrol Market", en: "Forecourt Store", g: 0.98, mix: [0.02, 0.03, 0.02, 0.02, 0.02] },
];
/** komuta.ts `CHANNEL_COLORS` (donut). */
const CHANNEL_COLORS = ["#d4a857", "#58a6ff", "#c084fc", "#3fb950", "#f0c674"];

/** Relative region growth — spreads regional YoY across the map's colour buckets. */
const REGION_GROWTH: Record<string, number> = {
  Marmara: 1.06,
  Akdeniz: 1.02,
  Ege: 0.97,
  Karadeniz: 0.94,
  "İç Anadolu": 0.88,
  "Güneydoğu Anadolu": 0.81,
  "Doğu Anadolu": 0.74,
};

/** Same 8-region rotation as tools/demo-seed/yonetim.ts (dist `bolge`). Kıbrıs
 *  has no customers in the demo → those distributors are booked to Marmara. */
const DIST_REGION_ROTATION = [
  "Marmara", "Ege", "Akdeniz", "İç Anadolu",
  "Karadeniz", "Doğu Anadolu", "Güneydoğu Anadolu", "Kıbrıs",
] as const;

const REP_NAMES = [
  "Mehmet Aksan", "Ayşe Demir", "Burak Yıldız", "Selin Kaya", "Murat Çelik",
  "Zeynep Erdoğan", "Ahmet Aydın", "Elif Şahin", "Caner Polat", "Esra Doğan",
  "Tolga Arslan", "Pelin Öztürk", "Erkan Yılmaz", "Deniz Tekin", "Fatih Korkmaz",
  "İrem Güneş", "Berk Yavuz", "Sema Kara", "Ozan Erdem", "Buse Akın",
];

/** First qualifying event within 30 days of the anchor in data/calendar/tr-2026.json
 *  (kind dini/milli/okul) — what `fetchUpcomingEvent` returns at the anchor. */
const UPCOMING_EVENT = {
  date: "2026-08-30",
  kind: "milli",
  tr: "30 Ağustos Zafer Bayramı",
  en: "Victory Day (30 August)",
};

const MONTHS_TR = ["Oca", "Şub", "Mar", "Nis", "May", "Haz", "Tem", "Ağu", "Eyl", "Eki", "Kas", "Ara"];

/** Synthetic row labels the server emits in Turkish; EN demo gets English. */
export const KOMUTA_DEMO_OTHER = { tr: "Diğer", en: "Other" } as const;
const OTHER = KOMUTA_DEMO_OTHER;
const TOTAL = { tr: "Toplam", en: "Total" } as const;

// ---------- Time axis --------------------------------------------------------

const DAY_MS = 86_400_000;
const ANCHOR_UTC = Date.UTC(2026, 6, 31);
const ANCHOR_Y = 2026;
const ANCHOR_M = 6; // 0-based (July)
/** Months modelled back from the anchor month (k=0 → 2026-07). Covers the
 *  deepest window: portfolio twoYr = [-(730+366), -730) days. */
export const KOMUTA_DEMO_NM = 40;
const NM = KOMUTA_DEMO_NM;
const NOMINAL_GROWTH = 1.12; // total revenue YoY (nominal TL)
const PRICE_INFLATION = 1.12; // case price YoY → volume grows slower than revenue
const BASKET_GROWTH = 1.11; // avg invoice value YoY

const monthYm = (k: number) => {
  const idx = ANCHOR_Y * 12 + ANCHOR_M - k;
  return { y: Math.floor(idx / 12), m: idx % 12 };
};
const daysInMonth = (k: number) => {
  const { y, m } = monthYm(k);
  return new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
};
/** Years relative to the anchor month (negative = past). */
export const komutaDemoYears = (k: number) => -k / 12;
const tYears = komutaDemoYears;

const windowMemo = new Map<string, Float64Array>();
/** Month weights (fraction of each month inside [anchor+lower, anchor+upper)),
 *  i.e. komuta.ts `DATEADD(day, lower/upper, now)` windows. */
export function komutaDemoWindow(lower: number, upper: number): Float64Array {
  const memoKey = `${lower}:${upper}`;
  const hit = windowMemo.get(memoKey);
  if (hit) return hit;
  const w = new Float64Array(NM);
  for (let d = lower; d < upper; d++) {
    const dt = new Date(ANCHOR_UTC + d * DAY_MS);
    const k = ANCHOR_Y * 12 + ANCHOR_M - (dt.getUTCFullYear() * 12 + dt.getUTCMonth());
    if (k >= 0 && k < NM) w[k]! += 1 / daysInMonth(k);
  }
  windowMemo.set(memoKey, w);
  return w;
}
export const komutaDemoDot = (w: Float64Array, arr: ArrayLike<number>) => {
  let s = 0;
  for (let k = 0; k < NM; k++) s += w[k]! * (arr[k] ?? 0);
  return s;
};
const windowWeights = komutaDemoWindow;
const dot = komutaDemoDot;

/** komuta.ts `periodWindows` + the fixed matrix windows. */
function windowsFor(P: number) {
  return {
    son: windowWeights(-P, 1),
    onceki: windowWeights(-2 * P, -P),
    yoy: windowWeights(-(365 + P), -365),
    twoYr: windowWeights(-(730 + P), -730),
    ucAyOnce: windowWeights(-120, -90),
    ikiYilOnce: windowWeights(-760, -730),
  };
}

// ---------- Model -------------------------------------------------------------

/** Subset of a map_customers row the model needs (structural). */
export type KomutaDemoCustomer = {
  sehir: string;
  daysSinceLastSale: number | null;
  ciro30d: number;
  ciroYoy30d: number;
  fatura30d: number;
  faturaPrev30d: number;
};

export type KomutaDemoInput = {
  customers: readonly KomutaDemoCustomer[];
  /** Distributor names in seed order (map_distributors lng_kod order). */
  distributorNames: readonly string[];
  /** Calibration target: total net revenue of the last 30 days. */
  totalNet: number;
};

type City = { sehir: string; sehirNorm: string; r: number; base: number; g: number };

export type KomutaDemoModel = {
  regions: string[];
  regionColor: Map<string, string>;
  cities: City[];
  /** T[k] — total monthly revenue (all regions/groups/brands). */
  T: Float64Array;
  basket: Float64Array;
  /** [k][r] region share, [k][s] segment share. */
  regShare: Float64Array[];
  segShare: Float64Array[];
  /** [k][(r*S + s)*B + b] brand share given region & segment. */
  brandGiven: Float64Array[];
  /** [k][c] city share within its region. */
  cityGiven: Float64Array[];
  /** [k][s*C + ch] channel share within segment. */
  chanGiven: Float64Array[];
  dists: { ad: string; r: number; w: number; g: number; repShare: number }[];
  /** [k][d] distributor share within its home region. */
  distGiven: Float64Array[];
  reps: { ad: string; d: number; share: number; fJit: number }[];
  customers: { r: number; s: number; c: KomutaDemoCustomer }[];
};

export function buildKomutaDemoModel(input: KomutaDemoInput): KomutaDemoModel {
  const { customers, distributorNames } = input;
  // Fresh RNG per build → identical model (and numbers) on every run.
  const rng = makeRng(20260731);
  const rand = (min: number, max: number) => min + rng() * (max - min);
  const master = loadRegionMasterSync();
  const regions = master.order;
  const R = regions.length;
  const S = SEGMENTS.length;
  const B = BRANDS.length;
  const rIdx = new Map(regions.map((r, i) => [r, i]));
  const regionOf = (sehir: string) => master.byProvince.get(demoNormalize(sehir)) ?? null;

  // Cities + region bases from map_customers (ciro_30d).
  const cityMap = new Map<string, City>();
  const regBase = new Float64Array(R);
  for (const c of customers) {
    const region = regionOf(c.sehir);
    if (!region) continue;
    const r = rIdx.get(region)!;
    regBase[r]! += c.ciro30d;
    let city = cityMap.get(c.sehir);
    if (!city) {
      city = {
        sehir: c.sehir,
        sehirNorm: canonicalProvince(demoNormalize(c.sehir)),
        r,
        base: 0,
        g: rand(0.9, 1.1),
      };
      cityMap.set(c.sehir, city);
    }
    city.base += c.ciro30d;
  }
  const cities = [...cityMap.values()].sort((a, b) => b.base - a.base);

  // Customer → segment by revenue rank (biggest outlets = Prestige).
  const ranked = customers
    .map((c) => ({ c, region: regionOf(c.sehir) }))
    .filter((x): x is { c: KomutaDemoCustomer; region: string } => x.region != null)
    .sort((a, b) => b.c.ciro30d + b.c.ciroYoy30d - (a.c.ciro30d + a.c.ciroYoy30d));
  const cutoffs: number[] = [];
  let acc = 0;
  for (const seg of SEGMENTS) {
    acc += seg.countPct;
    cutoffs.push((acc / 100) * ranked.length);
  }
  const segCustomers = ranked.map((x, i) => ({
    r: rIdx.get(x.region)!,
    s: Math.min(S - 1, cutoffs.findIndex((cut) => i < cut)),
    c: x.c,
  }));

  // Static interaction tables (drawn once → identical across snapshots).
  const segBrandAff = SEGMENTS.map(() => BRANDS.map(() => rand(0.78, 1.22)));
  const bi = (kod: string) => BRANDS.findIndex((b) => b.kod === kod);
  segBrandAff[0]![bi("KAHVELIDER")] = 1.55; // Prestige outlets over-index on coffee
  segBrandAff[4]![bi("KAHVELIDER")] = 0.6;
  segBrandAff[4]![bi("ATISTIRMALIK")] = 1.5; // Standart outlets → private label
  const regBrandG = regions.map(() => BRANDS.map(() => rand(0.88, 1.14)));
  const ri = (name: string) => regions.indexOf(name);
  if (ri("Doğu Anadolu") >= 0) regBrandG[ri("Doğu Anadolu")]![bi("KAHVELIDER")] = 0.78;
  if (ri("Marmara") >= 0) regBrandG[ri("Marmara")]![bi("MISIRKING")] = 1.2;

  // Distributors: home region, within-region Pareto weight, growth.
  const dists = distributorNames.map((ad, i) => {
    const rot = DIST_REGION_ROTATION[i % DIST_REGION_ROTATION.length]!;
    const home = regBase[rIdx.get(rot) ?? 0]! > 0 ? rot : "Marmara";
    return {
      ad,
      r: rIdx.get(home) ?? 0,
      w: Math.pow(0.72, Math.floor(i / DIST_REGION_ROTATION.length)) * rand(0.8, 1.25),
      g: rand(0.88, 1.16),
      repShare: rand(0.3, 0.55),
    };
  });
  const reps = REP_NAMES.map((ad, i) => ({
    ad,
    d: dists.length > 0 ? i % dists.length : 0,
    share: rand(0.3, 0.55),
    fJit: rand(0.85, 1.15),
  }));

  // Monthly total series: trend × seasonality × Ramadan × noise.
  const SEASON = [0.95, 1.0, 1.08, 1.04, 1.0, 0.95, 0.93, 0.97, 1.07, 1.03, 1.0, 1.04];
  const T = new Float64Array(NM);
  const basket = new Float64Array(NM);
  for (let k = 0; k < NM; k++) {
    const { y, m } = monthYm(k);
    const ramazan =
      (y === 2026 && (m === 1 || m === 2)) || (y === 2025 && m === 2) || (y === 2024 && (m === 2 || m === 3))
        ? 1.07
        : 1;
    T[k] = Math.pow(NOMINAL_GROWTH, tYears(k)) * SEASON[m]! * ramazan * rand(0.97, 1.03);
    basket[k] = Math.pow(BASKET_GROWTH, tYears(k));
  }

  const norm = (a: Float64Array) => {
    let s = 0;
    for (const v of a) s += v;
    if (s > 0) for (let i = 0; i < a.length; i++) a[i]! /= s;
    return a;
  };
  const regShare: Float64Array[] = [];
  const segShare: Float64Array[] = [];
  const brandGiven: Float64Array[] = [];
  const cityGiven: Float64Array[] = [];
  const chanGiven: Float64Array[] = [];
  const distGiven: Float64Array[] = [];
  for (let k = 0; k < NM; k++) {
    const t = tYears(k);
    regShare.push(norm(Float64Array.from(regions, (r, i) => regBase[i]! * Math.pow(REGION_GROWTH[r] ?? 1, t))));
    segShare.push(norm(Float64Array.from(SEGMENTS, (s) => s.share * Math.pow(s.g, t))));
    const bg = new Float64Array(R * S * B);
    for (let r = 0; r < R; r++) {
      for (let s = 0; s < S; s++) {
        const row = new Float64Array(B);
        for (let b = 0; b < B; b++) {
          const br = BRANDS[b]!;
          row[b] = br.weight * Math.pow(br.g * regBrandG[r]![b]!, t) * segBrandAff[s]![b]!;
        }
        norm(row);
        bg.set(row, (r * S + s) * B);
      }
    }
    brandGiven.push(bg);
    const cg = new Float64Array(cities.length);
    const cityRegSum = new Float64Array(R);
    cities.forEach((c, i) => {
      cg[i] = c.base * Math.pow(c.g, t);
      cityRegSum[c.r]! += cg[i]!;
    });
    cities.forEach((c, i) => {
      if (cityRegSum[c.r]! > 0) cg[i]! /= cityRegSum[c.r]!;
    });
    cityGiven.push(cg);
    const ch = new Float64Array(S * CHANNELS.length);
    for (let s = 0; s < S; s++) {
      const row = norm(Float64Array.from(CHANNELS, (x) => x.mix[s]! * Math.pow(x.g, t)));
      ch.set(row, s * CHANNELS.length);
    }
    chanGiven.push(ch);
    const dg = new Float64Array(dists.length);
    const distRegSum = new Float64Array(R);
    dists.forEach((d, i) => {
      dg[i] = d.w * Math.pow(d.g, t);
      distRegSum[d.r]! += dg[i]!;
    });
    dists.forEach((d, i) => {
      if (distRegSum[d.r]! > 0) dg[i]! /= distRegSum[d.r]!;
    });
    distGiven.push(dg);
  }

  // Calibrate: last-30-day total (komuta `son` window for pd30) = the
  // portfolio's 30-day net revenue (Yönetim) — Cockpit and V3 tell one story.
  const target = input.totalNet;
  const raw30 = dot(windowWeights(-30, 1), T);
  const scaleT = raw30 > 0 ? target / raw30 : 1;
  for (let k = 0; k < NM; k++) T[k]! *= scaleT;
  // Basket: 30-day revenue / 30-day invoice count of the same customers.
  const fatura30 = customers.reduce((a, c) => a + c.fatura30d, 0);
  const b0 = fatura30 > 0 ? target / fatura30 : 2_500;
  const rawB = dot(windowWeights(-30, 1), basket) / dot(windowWeights(-30, 1), new Float64Array(NM).fill(1));
  for (let k = 0; k < NM; k++) basket[k]! *= b0 / rawB;

  return {
    regions,
    regionColor: master.color,
    cities,
    T,
    basket,
    regShare,
    segShare,
    brandGiven,
    cityGiven,
    chanGiven,
    dists,
    distGiven,
    reps,
    customers: segCustomers,
  };
}

// ---------- Scope (any Cockpit filter combination) ----------------------------

/** Model indices of the Cockpit filters; null = not filtered. `empty` = a
 *  filter value the demo does not know → every number is 0. */
export type KomutaDemoScope = {
  region: number | null;
  segment: number | null;
  brand: number | null;
  empty?: boolean;
};

/** Cockpit filter values (facet kod or display name) → model indices. */
export function resolveKomutaDemoScope(
  model: KomutaDemoModel,
  filters: { bolge?: string | null; kanal?: string | null; urunGrup?: string | null },
): KomutaDemoScope {
  let empty = false;
  const find = <T,>(value: string | null | undefined, list: readonly T[], names: (x: T) => string[]): number | null => {
    const v = value?.trim();
    if (!v) return null;
    let i = list.findIndex((x) => names(x).includes(v));
    if (i < 0) {
      const key = demoMatchKey(v);
      i = list.findIndex((x) => names(x).some((n) => demoMatchKey(n) === key));
    }
    if (i < 0) empty = true;
    return i < 0 ? null : i;
  };
  const region = find(filters.bolge, model.regions, (r) => [r]);
  const segment = find(filters.kanal, SEGMENTS, (s) => [s.kod, s.ad]);
  const brand = find(filters.urunGrup, BRANDS, (b) => [b.kod, b.ad]);
  return empty ? { region, segment, brand, empty: true } : { region, segment, brand };
}

/** Monthly aggregates for one scope with a brand weight vector. */
type Agg = {
  tot: Float64Array;
  byR: Float64Array[]; // [r][k]
  byS: Float64Array[]; // [s][k]
  byB: Float64Array[]; // [b][k]
  byRB: Float64Array[]; // [r*B+b][k]
  bySB: Float64Array[]; // [s*B+b][k]
};

function aggregate(model: KomutaDemoModel, scope: KomutaDemoScope, brandW: readonly number[]): Agg {
  const R = model.regions.length;
  const S = SEGMENTS.length;
  const B = BRANDS.length;
  const mk = (n: number) => Array.from({ length: n }, () => new Float64Array(NM));
  const agg: Agg = { tot: new Float64Array(NM), byR: mk(R), byS: mk(S), byB: mk(B), byRB: mk(R * B), bySB: mk(S * B) };
  if (scope.empty) return agg;
  for (let k = 0; k < NM; k++) {
    const Tk = model.T[k]!;
    const rs = model.regShare[k]!;
    const ss = model.segShare[k]!;
    const bg = model.brandGiven[k]!;
    for (let r = 0; r < R; r++) {
      if (scope.region != null && scope.region !== r) continue;
      for (let s = 0; s < S; s++) {
        if (scope.segment != null && scope.segment !== s) continue;
        const base = Tk * rs[r]! * ss[s]!;
        for (let b = 0; b < B; b++) {
          const v = base * bg[(r * S + s) * B + b]! * brandW[b]!;
          if (v === 0) continue;
          agg.tot[k]! += v;
          agg.byR[r]![k]! += v;
          agg.byS[s]![k]! += v;
          agg.byB[b]![k]! += v;
          agg.byRB[r * B + b]![k]! += v;
          agg.bySB[s * B + b]![k]! += v;
        }
      }
    }
  }
  return agg;
}

/** Monthly revenue of one region × (optional segment) × brand set — exact
 *  (line-level) sums, used by the finance agent. */
export function komutaDemoSeries(
  model: KomutaDemoModel,
  r: number,
  s: number | null,
  brands: readonly number[] | null,
): Float64Array {
  const S = SEGMENTS.length;
  const B = BRANDS.length;
  const out = new Float64Array(NM);
  if (r < 0 || r >= model.regions.length) return out;
  const bs = brands ?? BRANDS.map((_, b) => b);
  for (let k = 0; k < NM; k++) {
    const base = model.T[k]! * model.regShare[k]![r]!;
    const bg = model.brandGiven[k]!;
    let v = 0;
    for (let si = 0; si < S; si++) {
      if (s != null && s !== si) continue;
      const segBase = base * model.segShare[k]![si]!;
      for (const b of bs) v += segBase * bg[(r * S + si) * B + b]!;
    }
    out[k] = v;
  }
  return out;
}

// ---------- Formatting (mirror of komuta.ts) ----------------------------------

function formatCompact(n: number): string {
  if (Math.abs(n) >= 1_000_000_000) return (n / 1_000_000_000).toFixed(1) + "Mr";
  if (Math.abs(n) >= 1_000_000) return (n / 1_000_000).toFixed(1) + "M";
  if (Math.abs(n) >= 1_000) return (n / 1_000).toFixed(1) + "K";
  return Math.round(n).toString();
}
const pctDelta = (now: number, prev: number) => (prev > 0 ? ((now - prev) / prev) * 100 : null);

// ---------- Snapshot builder --------------------------------------------------

/** Brand ranking of the default (unfiltered) Cockpit at `P` days: top 8 shown
 *  by name, the rest folded into "Diğer"/"Other" (matrix/heatmap/portfolio). */
export function komutaDemoTopBrands(model: KomutaDemoModel, P = 30): { top8: number[]; rest: number[] } {
  const A = aggregate(model, { region: null, segment: null, brand: null }, BRANDS.map(() => 1));
  const son = windowsFor(P).son;
  const mBu = BRANDS.map((_, b) => dot(son, A.byB[b]!));
  const order = BRANDS.map((_, b) => b).sort((a, b) => mBu[b]! - mBu[a]!);
  const top8 = order.filter((b) => mBu[b]! > 0).slice(0, 8);
  return { top8, rest: order.filter((b) => !top8.includes(b)) };
}

export function buildKomutaDemoSnapshot(
  model: KomutaDemoModel,
  scope: KomutaDemoScope,
  P: number,
  locale: KomutaLocale,
  generatedAt: string,
  unit: KomutaSnapshot["unit"] = "tl",
): KomutaSnapshot {
  const isEn = locale === "en";
  const L = <T,>(x: { tr: T; en: T }) => (isEn ? x.en : x.tr);
  const R = model.regions.length;
  const S = SEGMENTS.length;
  const B = BRANDS.length;
  const W = windowsFor(P);

  // Panels: brand filter is invoice-scoped (other brands on the same invoices
  // count at a reduced weight); KPIs: brand filter is line-level (exact).
  const OTHER_LINES = 0.32;
  const panelW = BRANDS.map((_, b) => (scope.brand == null || scope.brand === b ? 1 : OTHER_LINES));
  const kpiW = BRANDS.map((_, b) => (scope.brand == null || scope.brand === b ? 1 : 0));
  const A = aggregate(model, scope, panelW);
  const K = scope.brand == null ? A : aggregate(model, scope, kpiW);

  // ----- KPIs (fetchKpis) -----
  const units = (agg: Agg, w: Float64Array) =>
    BRANDS.reduce((acc, br, b) => {
      let s = 0;
      for (let k = 0; k < NM; k++) s += (w[k]! * agg.byB[b]![k]!) / (br.koliFiyat * Math.pow(PRICE_INFLATION, tYears(k)));
      return acc + s;
    }, 0);
  const invoices = (w: Float64Array) => {
    let s = 0;
    for (let k = 0; k < NM; k++) s += (w[k]! * A.tot[k]!) / model.basket[k]!;
    return s;
  };
  const sonCiro = dot(W.son, K.tot);
  const oncekiCiro = dot(W.onceki, K.tot);
  const sonAdet = units(K, W.son);
  const oncekiAdet = units(K, W.onceki);
  const sonFatura = Math.round(invoices(W.son));
  const brandSon = BRANDS.map((_, b) => dot(W.son, K.byB[b]!));
  const detayTotal = brandSon.reduce((a, v) => a + v, 0);
  const topB = brandSon.reduce((best, v, b) => (v > brandSon[best]! ? b : best), 0);
  const topGrupPct = detayTotal > 0 ? (brandSon[topB]! / detayTotal) * 100 : 0;
  // Active outlets: map_customers activity inside the scope (region/segment),
  // × brand penetration when a product group is selected.
  const inScope = (x: KomutaDemoModel["customers"][number]) =>
    !scope.empty && (scope.region == null || x.r === scope.region) && (scope.segment == null || x.s === scope.segment);
  const scoped = model.customers.filter(inScope);
  const activeNow = scoped.filter(
    (x) => x.c.fatura30d > 0 || (x.c.daysSinceLastSale != null && x.c.daysSinceLastSale <= P),
  ).length;
  const activePrevRaw =
    P <= 30
      ? scoped.filter((x) => x.c.faturaPrev30d > 0).length
      : activeNow / (1 + 0.012 * Math.min(P, 365) / 30 / 4);
  const brandShareNow = scope.brand == null ? 1 : brandSon[scope.brand]! / Math.max(1, BRANDS.reduce((a, _, b) => a + dot(W.son, A.byB[b]!) / panelW[b]!, 0));
  const outletPen = scope.brand == null ? 1 : Math.min(0.95, 2.8 * brandShareNow);
  const sonMusteri = Math.round(activeNow * outletPen);
  const oncekiMusteri = Math.round(activePrevRaw * outletPen * (scope.brand == null ? 1 : 0.985));

  const volShort = "ad"; // fmcg-demo tenant volume.short
  const volShortDisplay = isEn ? "units" : volShort;
  const t = (tr: string, en: string) => (isEn ? en : tr);
  const pdTr = `${P} gün`;
  const pdEn = `${P}d`;
  const pdShortTr = `${P}g`;
  const deltaOf = (now: number, prev: number) => (prev > 0 ? { delta: ((now - prev) / prev) * 100 } : {});
  const kpis: KomutaKpiCard[] = [
    {
      id: "hacim",
      label: isEn ? `Total Volume (${volShortDisplay}) · ${pdEn}` : `Toplam Hacim (${volShort}) · ${pdTr}`,
      value: sonAdet,
      format: "count",
      unit: volShort,
      ...deltaOf(sonAdet, oncekiAdet),
      deltaSub: isEn
        ? `vs prev ${pdEn} (${Math.round(oncekiAdet).toLocaleString("tr-TR")} ${volShortDisplay})`
        : `vs önceki ${pdShortTr} (${Math.round(oncekiAdet).toLocaleString("tr-TR")} ${volShort})`,
    },
    {
      id: "ciro",
      label: t(`Toplam Net Ciro · ${pdTr}`, `Total Net Revenue · ${pdEn}`),
      value: sonCiro,
      format: "compact",
      unit: "₺",
      ...deltaOf(sonCiro, oncekiCiro),
      deltaSub: isEn
        ? `vs prev ${pdEn} (${formatCompact(oncekiCiro)} ₺)`
        : `vs önceki ${pdShortTr} (${formatCompact(oncekiCiro)} ₺)`,
    },
    {
      id: "top_marka",
      label: t(`Top Marka Payı · ${pdTr}`, `Top Brand Share · ${pdEn}`),
      value: topGrupPct,
      format: "percent",
      deltaSub: `${BRANDS[topB]!.ad} (${formatCompact(sonCiro * (topGrupPct / 100))} ₺)`,
    },
    {
      id: "musteri",
      label: t(`Aktif Satış Noktası · ${pdTr}`, `Active Outlets · ${pdEn}`),
      value: sonMusteri,
      format: "count",
      ...(oncekiMusteri > 0
        ? {
            delta: ((sonMusteri - oncekiMusteri) / oncekiMusteri) * 100,
            deltaSub: isEn
              ? `${sonMusteri - oncekiMusteri >= 0 ? "+" : ""}${(sonMusteri - oncekiMusteri).toLocaleString("tr-TR")} vs prev ${pdEn}`
              : `${sonMusteri - oncekiMusteri >= 0 ? "+" : ""}${(sonMusteri - oncekiMusteri).toLocaleString("tr-TR")} vs önceki ${pdShortTr}`,
          }
        : { deltaSub: t("geçmiş veri yok", "no prior data") }),
    },
    {
      id: "sepet",
      label: t(`Ortalama Sepet · ${pdTr}`, `Avg. Basket · ${pdEn}`),
      value: Math.round(sonFatura > 0 ? sonCiro / sonFatura : 0),
      format: "currency",
      unit: "₺",
      deltaSub: isEn
        ? `${sonFatura.toLocaleString("tr-TR")} invoices basis`
        : `${sonFatura.toLocaleString("tr-TR")} fatura üzerinden`,
    },
  ];

  // ----- Regions + city breakdown (fetchRegions: son vs YoY, all 8 regions) -----
  const regions: KomutaRegionRow[] = model.regions
    .map((bolge, r) => {
      const ciro = dot(W.son, A.byR[r]!);
      const ciroPrev = dot(W.yoy, A.byR[r]!);
      const cities = model.cities
        .map((c, ci) => {
          if (c.r !== r) return null;
          let now = 0;
          let prev = 0;
          for (let k = 0; k < NM; k++) {
            const v = A.byR[r]![k]! * model.cityGiven[k]![ci]!;
            now += W.son[k]! * v;
            prev += W.yoy[k]! * v;
          }
          return { sehir: c.sehir, sehirNorm: c.sehirNorm, ciro: now, ciroPrev: prev, deltaPct: pctDelta(now, prev) };
        })
        .filter((c): c is NonNullable<typeof c> => c != null && (c.ciro > 0 || c.ciroPrev > 0))
        .sort((a, b) => b.ciro - a.ciro);
      return {
        bolge,
        ciro,
        ciroPrev,
        deltaPct: pctDelta(ciro, ciroPrev),
        color: model.regionColor.get(bolge) ?? "#78716c",
        sehirler: cities.map((c) => c.sehir).sort((a, b) => a.localeCompare(b, "tr")),
        cities,
      };
    })
    .sort((a, b) => b.ciro - a.ciro);

  // ----- Channels (donut, top 5 of the selected period) -----
  const chanMonthly = CHANNELS.map((_, ch) => {
    const arr = new Float64Array(NM);
    for (let k = 0; k < NM; k++) {
      let v = 0;
      for (let s = 0; s < S; s++) v += A.byS[s]![k]! * model.chanGiven[k]![s * CHANNELS.length + ch]!;
      arr[k] = v;
    }
    return arr;
  });
  const chanSon = chanMonthly.map((arr) => dot(W.son, arr));
  const chanTotal = chanSon.reduce((a, v) => a + v, 0);
  const channels: KomutaChannelSlice[] = CHANNELS.map((c, ch) => ({ c, ch, ciro: chanSon[ch]! }))
    .filter((x) => x.ciro > 0)
    .sort((a, b) => b.ciro - a.ciro)
    .slice(0, 5)
    .map((x, i) => ({
      name: L(x.c),
      ciro: x.ciro,
      pct: chanTotal > 0 ? (x.ciro / chanTotal) * 100 : 0,
      color: CHANNEL_COLORS[i] ?? "#8b949e",
    }));

  // ----- 12-month panels (period-independent, like komuta.ts) -----
  const last12 = Array.from({ length: 12 }, (_, i) => 11 - i); // k = 11 … 0
  const ymKey = (k: number) => {
    const { y, m } = monthYm(k);
    return { yyyymm: `${y}-${String(m + 1).padStart(2, "0")}`, ay: MONTHS_TR[m]!, y, m };
  };
  const chan12 = chanMonthly.map((arr) => last12.reduce((a, k) => a + arr[k]!, 0));
  const topChan = new Set(
    CHANNELS.map((_, ch) => ch)
      .filter((ch) => chan12[ch]! > 0)
      .sort((a, b) => chan12[b]! - chan12[a]!)
      .slice(0, 5),
  );
  const channelMonthly: KomutaChannelMonthlyRow[] = [];
  const channelByType: KomutaChannelMonthlyRow[] = [];
  for (const k of last12) {
    const { yyyymm, ay } = ymKey(k);
    let other = 0;
    for (const ch of [...topChan].sort((a, b) => chan12[b]! - chan12[a]!)) {
      channelMonthly.push({ yyyymm, ay, kanal: L(CHANNELS[ch]!), ciro: chanMonthly[ch]![k]! });
    }
    CHANNELS.forEach((_, ch) => {
      if (!topChan.has(ch)) other += chanMonthly[ch]![k]!;
    });
    if (other > 0) channelMonthly.push({ yyyymm, ay, kanal: L(OTHER), ciro: other });
    SEGMENTS.forEach((seg, s) => {
      const v = A.byS[s]![k]!;
      if (v > 0) channelByType.push({ yyyymm, ay, kanal: seg.ad, ciro: v });
    });
  }
  const monthlyTrend: KomutaMonthlyBar[] = last12.map((k) => {
    const { yyyymm, ay, y, m } = ymKey(k);
    const ay1 = m + 1;
    return {
      yyyymm,
      ay,
      ciro: A.tot[k]!,
      ciroPrev: k + 12 < NM ? A.tot[k + 12]! : null,
      isRamazan: (y === 2026 && ay1 === 3) || (y === 2025 && ay1 === 3) || (y === 2024 && (ay1 === 3 || ay1 === 4)),
      isCurrent: k === 0,
      isSummer: ay1 >= 6 && ay1 <= 9,
    };
  });

  // ----- Matrix (Top 8 + Diğer + Toplam) -----
  const brandWin = (w: Float64Array) => BRANDS.map((_, b) => dot(w, A.byB[b]!));
  const mBu = brandWin(W.son);
  const mGa = brandWin(W.onceki);
  const mUc = brandWin(W.ucAyOnce);
  const mGy = brandWin(W.yoy);
  const mIy = brandWin(W.ikiYilOnce);
  const order = BRANDS.map((_, b) => b).sort((a, b) => mBu[b]! - mBu[a]!);
  const top8 = order.filter((b) => mBu[b]! > 0).slice(0, 8);
  const rest = order.filter((b) => !top8.includes(b));
  const trendOf = (yoy: number | null): KomutaMatrixRow["trend"] =>
    yoy == null ? "flat" : yoy >= 30 ? "rocket" : yoy >= 5 ? "up" : yoy <= -5 ? "down" : "flat";
  const mRow = (grup: string, tier: ProductTier, idx: number[], flags: { isOther?: true; isTotal?: true } = {}): KomutaMatrixRow => {
    const sum = (arr: number[]) => idx.reduce((a, b) => a + arr[b]!, 0);
    const buAy = sum(mBu);
    const gecenYil = sum(mGy);
    const yoyPct = pctDelta(buAy, gecenYil);
    return {
      grup,
      tier,
      buAy,
      gecenAy: sum(mGa),
      ucAyOnce: sum(mUc),
      gecenYil,
      ikiYilOnce: sum(mIy),
      yoyPct,
      trend: trendOf(yoyPct),
      ...flags,
    };
  };
  const matrix: KomutaMatrixRow[] = [
    ...top8.map((b) => mRow(BRANDS[b]!.ad, BRANDS[b]!.tier, [b])),
    ...(rest.length ? [mRow(L(OTHER), "value", rest, { isOther: true })] : []),
    mRow(L(TOTAL), "value", BRANDS.map((_, b) => b), { isTotal: true }),
  ];

  // ----- Heatmap (regions × Top 8 + Diğer, son vs YoY) -----
  const distCount = new Array<number>(R).fill(0);
  for (const d of model.dists) distCount[d.r]!++;
  const heatCols: { label: string; idx: number[] }[] = [
    ...top8.map((b) => ({ label: BRANDS[b]!.ad, idx: [b] })),
    ...(rest.length ? [{ label: L(OTHER), idx: rest }] : []),
  ];
  const bucketOf = (y: number | null): KomutaHeatmapCell["bucket"] =>
    y == null ? "flat" : y >= 25 ? "fire" : y >= 10 ? "hot" : y >= 3 ? "warm" : y >= -3 ? "flat" : y >= -15 ? "cool" : "cold";
  const heatmap: KomutaHeatmapRow[] = model.regions
    .map((bolge, r) => ({ bolge, r, son: dot(W.son, A.byR[r]!) }))
    .filter((x) => x.son > 0)
    .sort((a, b) => b.son - a.son)
    .slice(0, 8)
    .map(({ bolge, r }) => {
      const cells: KomutaHeatmapCell[] = heatCols.map((col) => {
        let son = 0;
        let prev = 0;
        for (const b of col.idx) {
          son += dot(W.son, A.byRB[r * B + b]!);
          prev += dot(W.yoy, A.byRB[r * B + b]!);
        }
        const yoyPct = pctDelta(son, prev);
        return { bolge, grup: col.label, yoyPct, bucket: bucketOf(yoyPct) };
      });
      const valid = cells.filter((c) => c.yoyPct != null);
      return {
        bolge,
        distSayisi: distCount[r]!,
        cells,
        rowAvgPct: valid.length ? valid.reduce((a, c) => a + c.yoyPct!, 0) / valid.length : null,
      };
    });

  // ----- Distributors + reps (son window) -----
  const avgBasket = dot(W.son, A.tot) / Math.max(1, invoices(W.son));
  const distSon = model.dists.map((d, di) => {
    let v = 0;
    for (let k = 0; k < NM; k++) v += W.son[k]! * A.byR[d.r]![k]! * model.distGiven[k]![di]!;
    return v;
  });
  const topDists: KomutaTopDist[] = model.dists
    .map((d, di) => ({ d, ciro: distSon[di]! }))
    .filter((x) => x.ciro > 0)
    .sort((a, b) => b.ciro - a.ciro)
    .slice(0, 8)
    .map((x, i) => ({
      ad: x.d.ad,
      bolge: model.regions[x.d.r] ?? null,
      ciro: x.ciro,
      faturaSayisi: Math.round(x.ciro / avgBasket),
      rank: i + 1,
    }));
  const reps: KomutaRep[] = model.reps
    .map((rep) => ({ rep, ciro: (distSon[rep.d] ?? 0) * rep.share }))
    .filter((x) => x.ciro > 0)
    .sort((a, b) => b.ciro - a.ciro)
    .slice(0, 8)
    .map((x, i) => ({
      ad: x.rep.ad,
      distributor: model.dists[x.rep.d]?.ad ?? null,
      ciro: x.ciro,
      faturaSayisi: Math.round((x.ciro / avgBasket) * x.rep.fJit),
      rank: i + 1,
    }));

  // ----- Portfolio (Top 8 + Diğer, son / 1y / 2y same-length windows) -----
  const pBu = mBu;
  const p1 = mGy;
  const p2 = brandWin(W.twoYr);
  const pRow = (grup: string, tier: ProductTier, idx: number[]): KomutaPortfolioRow => {
    const sum = (arr: number[]) => idx.reduce((a, b) => a + arr[b]!, 0);
    const bu = sum(pBu);
    const oneYearAgo = sum(p1);
    const twoYearsAgo = sum(p2);
    return { grup, tier, bu, oneYearAgo, twoYearsAgo, yoyPct: pctDelta(bu, oneYearAgo), twoYrPct: pctDelta(bu, twoYearsAgo) };
  };
  const portfolio: KomutaPortfolioRow[] = [
    ...top8.map((b) => pRow(BRANDS[b]!.ad, BRANDS[b]!.tier, [b])),
    pRow(L(OTHER), "value", rest),
  ];

  // ----- Müşteri Grup Kırılımı × Marka (son window, ciro + hacim) -----
  const ctbCols = heatCols.map((c) => ({ marka: c.label, idx: c.idx }));
  const segOrder = SEGMENTS.map((_, s) => s)
    .map((s) => ({ s, tot: dot(W.son, A.byS[s]!) }))
    .filter((x) => x.tot > 0)
    .sort((a, b) => b.tot - a.tot);
  const ctbRows: KomutaCustomerTypeBrandRow[] = segOrder.map(({ s }) => ({
    musteriTipi: SEGMENTS[s]!.ad,
    cells: ctbCols.map((col) => {
      let ciro = 0;
      let hacim = 0;
      for (const b of col.idx) {
        const arr = A.bySB[s * B + b]!;
        ciro += dot(W.son, arr);
        for (let k = 0; k < NM; k++) hacim += (W.son[k]! * arr[k]!) / (BRANDS[b]!.koliFiyat * Math.pow(PRICE_INFLATION, tYears(k)));
      }
      return { marka: col.marka, ciro, miktar: Math.round(hacim), hacim: Math.round(hacim) };
    }),
  }));
  if (ctbRows.length) {
    ctbRows.push({
      musteriTipi: L(TOTAL),
      isTotal: true,
      cells: ctbCols.map((col, i) => ({
        marka: col.marka,
        ciro: ctbRows.reduce((a, r) => a + r.cells[i]!.ciro, 0),
        miktar: ctbRows.reduce((a, r) => a + r.cells[i]!.miktar, 0),
        hacim: ctbRows.reduce((a, r) => a + r.cells[i]!.hacim, 0),
      })),
    });
  }
  const customerTypeBrand: KomutaCustomerTypeBrandSnapshot = ctbRows.length
    ? { markalar: ctbCols.map((c) => c.marka), rows: ctbRows }
    : { markalar: [], rows: [] };

  const upcomingEvent: KomutaUpcomingEvent = {
    name: L(UPCOMING_EVENT),
    date: UPCOMING_EVENT.date,
    daysAhead: Math.ceil((new Date(UPCOMING_EVENT.date).getTime() - new Date(`${KOMUTA_DEMO_DATE}T23:59:59`).getTime()) / DAY_MS),
    kind: UPCOMING_EVENT.kind,
  };

  const partial: Omit<KomutaSnapshot, "brief"> = {
    generatedAt,
    reelTL: false,
    demoDate: KOMUTA_DEMO_DATE,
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
  // Brief action owner: biggest distributor of each region (not just the top 8).
  const topDistByRegion = new Map<string, string>();
  model.dists
    .map((d, di) => ({ d, v: distSon[di]! }))
    .sort((a, b) => b.v - a.v)
    .forEach(({ d, v }) => {
      const region = model.regions[d.r]!;
      if (v > 0 && !topDistByRegion.has(region)) topDistByRegion.set(region, d.ad);
    });
  return { ...partial, brief: buildBrief(partial, P, locale, topDistByRegion) };
}

// ---------- Brief (deterministic stand-in for the nightly LLM note) ----------

/** Same 3-paragraph `<strong>` structure as komuta.ts `fetchBrief` asks the LLM
 *  for (Durum / Dikkat / Önümüzdeki dönem), written from the snapshot numbers. */
function buildBrief(
  snap: Omit<KomutaSnapshot, "brief">,
  P: number,
  locale: KomutaLocale,
  topDistByRegion: ReadonlyMap<string, string>,
): string {
  const isEn = locale === "en";
  const kpi = (id: string) => snap.kpis.find((k) => k.id === id);
  const hacim = kpi("hacim");
  const ciro = kpi("ciro");
  const musteri = kpi("musteri");
  if (!hacim || !ciro) return "";
  if (!(ciro.value > 0)) {
    return isEn
      ? `<strong>Status:</strong> No invoiced sales in the selected filter combination for this period.\n\n` +
          `<strong>Watch:</strong> There is no activity to compare year on year; the combination may not be served by any distributor.\n\n` +
          `<strong>Next period:</strong> Widen the filters (region, customer group or brand) to see where this portfolio sells.`
      : `<strong>Durum:</strong> Seçili filtre kombinasyonunda bu dönem faturalanmış satış yok.\n\n` +
          `<strong>Dikkat:</strong> Geçen yılla kıyaslanacak hareket bulunmuyor; kombinasyona hizmet veren distribütör olmayabilir.\n\n` +
          `<strong>Önümüzdeki dönem:</strong> Portföyün nerede satıldığını görmek için filtreleri (bölge, müşteri grubu veya marka) genişletin.`;
  }
  const compact = (n: number) => (isEn ? formatCompact(n).replace(/Mr$/, "B") : formatCompact(n));
  const pct = (n: number, digits = 1) => {
    const sign = n < 0 ? "-" : n > 0 ? "+" : "";
    return isEn ? `${sign}${Math.abs(n).toFixed(digits)}%` : `${sign}%${Math.abs(n).toFixed(digits)}`;
  };
  const money = (n: number) => `${compact(n)} ₺`;
  const signedMoney = (n: number) => `${n < 0 ? "-" : "+"}${compact(Math.abs(n))} ₺`;
  const unitsLabel = isEn ? "units" : "ad";
  const ytd = P === komutaDemoYtdDays();
  const periodTr = ytd ? "Yıl başından bu yana" : `Son ${P} günde`;
  const periodEn = ytd ? "Year to date" : `In the last ${P} days`;

  const hacimD = hacim.delta ?? 0;
  const ciroD = ciro.delta ?? 0;
  const musteriD = musteri?.delta ?? null;
  const perOutlet = musteriD != null ? ((1 + hacimD / 100) / (1 + musteriD / 100) - 1) * 100 : null;

  // Movers by absolute YoY impact: regions (or cities when one region is selected), brands.
  const withData = snap.regions.filter((r) => r.ciro > 0 || r.ciroPrev > 0);
  const movers =
    withData.length > 1
      ? withData.map((r) => ({ ad: r.bolge, delta: r.ciro - r.ciroPrev, pct: r.deltaPct }))
      : (withData[0]?.cities ?? []).map((c) => ({ ad: c.sehir, delta: c.ciro - c.ciroPrev, pct: c.deltaPct }));
  const sortedMovers = [...movers].sort((a, b) => a.delta - b.delta);
  const worst = sortedMovers[0];
  const best = sortedMovers[sortedMovers.length - 1];
  const groups = snap.matrix
    .filter((m) => !m.isOther && !m.isTotal)
    .map((m) => ({ ad: m.grup, delta: m.buAy - m.gecenYil, pct: m.yoyPct }))
    .sort((a, b) => a.delta - b.delta);
  const worstGroup = groups[0];
  const bestGroup = [...groups].sort((a, b) => (b.pct ?? -Infinity) - (a.pct ?? -Infinity))[0];
  const worstRegionName = withData.length > 1 ? worst?.ad : withData[0]?.bolge;
  const owner =
    (worstRegionName ? topDistByRegion.get(worstRegionName) : undefined) ?? snap.topDists[0]?.ad ?? (isEn ? "the regional distributor" : "bölge distribütörü");

  const moverTxt = (m: { ad: string; delta: number; pct: number | null } | undefined) =>
    m ? `${m.ad} ${signedMoney(m.delta)}${m.pct != null ? ` (${pct(m.pct)})` : ""}` : "";

  const p1 = isEn
    ? `<strong>Status:</strong> ${periodEn} volume reached ${compact(hacim.value)} ${unitsLabel}, ${pct(hacimD)} vs the previous period; net revenue ${money(ciro.value)} (${pct(ciroD)}). ` +
      (perOutlet != null && musteriD != null
        ? Math.abs(perOutlet) >= Math.abs(musteriD)
          ? `The change comes from volume per outlet (${pct(perOutlet)}); active outlets moved ${pct(musteriD)}.`
          : `The change comes from the active outlet base (${pct(musteriD)}); volume per outlet moved ${pct(perOutlet)}.`
        : "")
    : `<strong>Durum:</strong> ${periodTr} hacim ${compact(hacim.value)} ${unitsLabel} ile önceki döneme göre ${pct(hacimD)}; net ciro ${money(ciro.value)} (${pct(ciroD)}). ` +
      (perOutlet != null && musteriD != null
        ? Math.abs(perOutlet) >= Math.abs(musteriD)
          ? `Değişimin kaynağı nokta başı hacim (${pct(perOutlet)}); aktif satış noktası ${pct(musteriD)}.`
          : `Değişimin kaynağı aktif nokta tabanı (${pct(musteriD)}); nokta başı hacim ${pct(perOutlet)}.`
        : "");

  const worstIsLoss = worst != null && worst.delta < 0;
  const p2 = isEn
    ? `<strong>Watch:</strong> ` +
      (worstIsLoss
        ? `${moverTxt(worst)} year on year is the largest drag`
        : `Every area grows year on year; the slowest is ${moverTxt(worst)}`) +
      (worstGroup ? `, with ${moverTxt(worstGroup)} the weakest brand` : "") +
      `. ${best && best !== worst ? `${moverTxt(best)} offsets it.` : ""}`
    : `<strong>Dikkat:</strong> ` +
      (worstIsLoss
        ? `${moverTxt(worst)} ile geçen yıla göre en büyük kayıp`
        : `Tüm alanlar geçen yıla göre büyüyor; en yavaşı ${moverTxt(worst)}`) +
      (worstGroup ? `; markalarda en zayıf ${moverTxt(worstGroup)}` : "") +
      `. ${best && best !== worst ? `${moverTxt(best)} ile dengeliyor.` : ""}`;

  const p3 = isEn
    ? `<strong>Next period:</strong> ${owner} should review shelf space and order plans for ${worstGroup?.ad ?? "the weakest brand"} in ${worstRegionName ?? "the weakest region"} this week` +
      (bestGroup && bestGroup.pct != null && bestGroup.ad !== worstGroup?.ad
        ? `; extend ${bestGroup.ad}'s momentum (${pct(bestGroup.pct, 0)}) to the other areas this month.`
        : ".")
    : `<strong>Önümüzdeki dönem:</strong> ${worstRegionName ?? "En zayıf bölge"} için ${owner} bu hafta ${worstGroup?.ad ?? "en zayıf marka"} raf ve sipariş planını gözden geçirmeli` +
      (bestGroup && bestGroup.pct != null && bestGroup.ad !== worstGroup?.ad
        ? `; ${bestGroup.ad} ivmesi (${pct(bestGroup.pct, 0)}) bu ay diğer bölgelere yayılmalı.`
        : ".");

  return [p1.trim(), p2.trim(), p3.trim()].join("\n\n");
}

// ---------- Facets + region→city map ----------------------------------------

export function buildKomutaDemoFacets(model: KomutaDemoModel): {
  facets: KomutaFacets;
  regionCityMap: [string, string[]][];
} {
  const regionCityMap: [string, string[]][] = model.regions
    .map((region, r): [string, string[]] => [
      region,
      model.cities.filter((c) => c.r === r).map((c) => c.sehir).sort((a, b) => a.localeCompare(b, "tr")),
    ])
    .filter(([, cities]) => cities.length > 0);
  const facets: KomutaFacets = {
    bolgeler: regionCityMap.map(([region]) => ({ kod: region, ad: region })),
    kanallar: SEGMENTS.map((s) => ({ kod: s.kod, ad: s.ad })),
    urunGruplari: BRANDS.map((b) => ({ kod: b.kod, ad: b.ad })),
  };
  return { facets, regionCityMap };
}

/** Escape exactly like komuta.ts `escSql` (cache-key segment). */
const escKey = (v: string) => v.slice(0, 80).replace(/'/g, "''");

/** komuta.ts scopeKey for the demo (merkez scope, no city limit). */
export function komutaDemoScopeKey(filters: { bolge?: string | null; kanal?: string | null; urunGrup?: string | null }): string {
  return (
    "all-all" +
    (filters.bolge ? `-b${escKey(filters.bolge)}` : "") +
    (filters.kanal ? `-k${escKey(filters.kanal)}` : "") +
    (filters.urunGrup ? `-g${escKey(filters.urunGrup)}` : "")
  );
}

/** Default + one-filter views the seed pre-bakes (the Cockpit's first paint). */
export function komutaDemoSeedFilters(model: KomutaDemoModel): { bolge?: string; kanal?: string; urunGrup?: string }[] {
  const { facets } = buildKomutaDemoFacets(model);
  return [
    {},
    ...facets.bolgeler.map((b) => ({ bolge: b.kod })),
    ...facets.kanallar.map((k) => ({ kanal: k.kod })),
    ...facets.urunGruplari.map((u) => ({ urunGrup: u.kod })),
  ];
}

// ---------- Model input persistence + runtime loader --------------------------

/** Compact JSON form of `KomutaDemoInput` (cache payload). */
export type KomutaDemoInputPayload = {
  v: 1;
  totalNet: number;
  distributorNames: string[];
  /** [sehir, daysSinceLastSale, ciro30d, ciroYoy30d, fatura30d, faturaPrev30d] */
  customers: [string, number | null, number, number, number, number][];
};

export function encodeKomutaDemoInput(input: KomutaDemoInput): KomutaDemoInputPayload {
  return {
    v: 1,
    totalNet: input.totalNet,
    distributorNames: [...input.distributorNames],
    customers: input.customers.map((c) => [c.sehir, c.daysSinceLastSale, c.ciro30d, c.ciroYoy30d, c.fatura30d, c.faturaPrev30d]),
  };
}

export function decodeKomutaDemoInput(p: KomutaDemoInputPayload): KomutaDemoInput {
  return {
    totalNet: p.totalNet,
    distributorNames: p.distributorNames,
    customers: p.customers.map(([sehir, daysSinceLastSale, ciro30d, ciroYoy30d, fatura30d, faturaPrev30d]) => ({
      sehir,
      daysSinceLastSale,
      ciro30d,
      ciroYoy30d,
      fatura30d,
      faturaPrev30d,
    })),
  };
}

let modelMemo: { stamp: string; model: KomutaDemoModel } | null = null;

/**
 * Runtime model for demoData tenants. Reads the seed-persisted input
 * (`komuta-demo/model-input-v1`); falls back to map_customers + map_distributors
 * (calibrated to their own 30-day sum). Memoized per input version — a re-seed
 * is picked up on the next call without a restart.
 */
export function loadKomutaDemoModel(): KomutaDemoModel {
  const db = getLocalDb(REPO_ROOT);
  const row = db
    .prepare(`SELECT generated_at AS g FROM cache_entries WHERE domain = ? AND key = ?`)
    .get(KOMUTA_DEMO_INPUT_DOMAIN, KOMUTA_DEMO_INPUT_KEY) as { g: string } | undefined;
  let stamp: string;
  if (row) {
    stamp = `input:${row.g}`;
  } else {
    const s = db.prepare(`SELECT COUNT(*) AS n, TOTAL(ciro_30d) AS t, MAX(id) AS m FROM map_customers`).get() as {
      n: number;
      t: number;
      m: number | null;
    };
    stamp = `map:${s.n}:${s.t}:${s.m}`;
  }
  if (modelMemo && modelMemo.stamp === stamp) return modelMemo.model;

  let input: KomutaDemoInput | null = null;
  if (row) {
    const payload = db
      .prepare(`SELECT payload FROM cache_entries WHERE domain = ? AND key = ?`)
      .get(KOMUTA_DEMO_INPUT_DOMAIN, KOMUTA_DEMO_INPUT_KEY) as { payload: string } | undefined;
    try {
      const parsed = payload ? (JSON.parse(payload.payload) as KomutaDemoInputPayload) : null;
      if (parsed && parsed.v === 1 && Array.isArray(parsed.customers)) input = decodeKomutaDemoInput(parsed);
    } catch {
      input = null;
    }
  }
  if (!input) {
    const rows = db
      .prepare(
        `SELECT sehir, days_since_last_sale AS d, ciro_30d AS c, ciro_yoy_30d AS y, fatura_30d AS f, fatura_prev_30d AS fp
         FROM map_customers ORDER BY id`,
      )
      .all() as { sehir: string | null; d: number | null; c: number | null; y: number | null; f: number | null; fp: number | null }[];
    const customers: KomutaDemoCustomer[] = rows.map((r) => ({
      sehir: r.sehir ?? "",
      daysSinceLastSale: r.d,
      ciro30d: r.c ?? 0,
      ciroYoy30d: r.y ?? 0,
      fatura30d: r.f ?? 0,
      faturaPrev30d: r.fp ?? 0,
    }));
    const distributorNames = (
      db.prepare(`SELECT ad FROM map_distributors ORDER BY lng_kod`).all() as { ad: string }[]
    ).map((d) => d.ad);
    input = { customers, distributorNames, totalNet: customers.reduce((a, c) => a + c.ciro30d, 0) };
  }
  const model = buildKomutaDemoModel(input);
  modelMemo = { stamp, model };
  return model;
}
