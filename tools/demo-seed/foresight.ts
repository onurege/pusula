/**
 * FMCG Demo seed — Cockpit "Öngörü" bandı (sessizleşen müşteri hacim kaybı +
 * 30 günlük stok-tükenme kaybı).
 *
 * `packages/core/src/cockpit-foresight.ts` → `getCockpitForesight()`:
 *   withCache<ForesightDataset>("cockpit-foresight",
 *     `${CACHE_VERSION}-all-${cityCacheTag(allowedCities)}`)
 *   CACHE_VERSION = "v4"; demo scope `cities: null` → cityCacheTag(null) = "all"
 *   → Nihai anahtar: **"v4-all-all"**
 * Cache MISS'te loader MSSQL'e gider (fmcg-demo'da yok → 500). Bu modül
 * dataset'i ÖNCEDEN yazar.
 *
 * Stok yarısı (stockout) bu dataset'ten DEĞİL, stok ekranının kendi cache'inden
 * (`wietnauer-stok` / "v5-90g-all", `seedStok()`) `buildStockSection(stock.items,
 * unitVolumes)` ile türetilir. Bu yüzden:
 *   - distribütör evreni + bölge etiketleri + SKU id'leri, seedStok()'un O AN
 *     yazdığı cache'ten (cachedRead) okunur → stok seed'i değişse de (dist id,
 *     bölge adı, SKU kataloğu) öngörü bandı onunla tutarlı kalır. Bu yüzden
 *     `seedForesight` main()'de `seedStok()`'tan SONRA çağrılmalı.
 *   - unitVolumes: stok satırlarındaki HER skuId → 1 (tenant hacim birimi "ad";
 *     stok ekranındaki adet = öngörüdeki hacim, iki ekran aynı rakamı gösterir).
 *   - baselineRows: dist başına aylık hacim = (izlenen SKU'ların soldQty90d / 3)
 *     × portföy çarpanı. Çarpan, 30g stockout kaybının 1 aylık tabanın ~%7'si
 *     olacağı şekilde kalibre edilir (izlenen SKU'lar portföyün bir kısmı).
 *
 * Sessizleşen müşteriler (180→90 gün önce aldı, son 90 günde almadı):
 *   - Önce harita müşterileri (main()'in ürettiği `customers`): son satışı
 *     90–180 gün önce olanlar, aynı id/unvan/şehir ve sonSatis = anchor −
 *     daysSinceLastSale → harita ve öngörü aynı sessiz günü gösterir.
 *   - Hedef sayıya (~240) kadar haritada OLMAYAN sentetik müşterilerle
 *     tamamlanır (id 1_900_000+; şehir/bölge haritadaki dağılımdan).
 *   - Dist ataması bölge-tutarlı: müşterinin bölgesi stok evreninin bölge
 *     etiketine eşlenir (ör. "Doğu Anadolu" → "GÜNEYDOĞU"), müşterinin kendi
 *     distKod'u o bölgedeyse korunur, değilse bölgedeki dist'lerden biri
 *     (id-hash, deterministik).
 *   - Pareto hacim: aylık kayıp toplamı tabanın ~%2.5'i.
 *
 * Kullanım (main içinden, seedStok()'tan sonra):
 *   seedForesight(customers);
 */
import {
  cachedRead,
  cachedWrite,
  computeStockGap,
  demoDate,
  type DistMeta,
  type SilentRow,
  type WietnauerStockSkuRow,
} from "@enroute/core";

// ---------- Cache hedefi (cockpit-foresight.ts ile birebir) ----------------

const CACHE_DOMAIN = "cockpit-foresight";
const CACHE_KEY = "v4-all-all";
const STOCK_DOMAIN = "wietnauer-stok";
const STOCK_KEY = "v5-90g-all";
const DEFAULT_ANCHOR = "2026-07-31";

/** Sessiz müşteri hedef sayısı (harita + sentetik tamamlama). */
const SILENT_TARGET = 240;
/** Toplam sessiz aylık kayıp / toplam aylık taban. */
const SILENT_SHARE = 0.025;
/** 30g stockout kaybı / toplam aylık taban (portföy çarpanı kalibrasyonu). */
const STOCKOUT_SHARE = 0.07;

// ---------- Yerel tip kopyaları (cockpit-foresight.ts export etmiyor) ------

/** cockpit-foresight.ts: `SilentCacheRow` (export edilmemiş). */
type SilentCacheRow = SilentRow & { sonSatis: string | null };
/** cockpit-foresight.ts: `ForesightDataset` (export edilmemiş). */
type ForesightDataset = {
  generatedAt: string;
  silentRows: SilentCacheRow[];
  distMeta: Array<[number, DistMeta]>;
  unitVolumes: Array<[number, number]>;
  baselineRows: Array<[number, number]>;
};

/** main()'deki `Customer`'ın kullanılan alt kümesi (yapısal uyum). */
export type ForesightSeedCustomer = {
  id: number;
  distKod: number;
  distributor: string;
  unvan: string;
  sehir: string;
  bolge: string;
  daysSinceLastSale: number | null;
  ciroYoy30d: number;
};

export type ForesightStockRow = Pick<
  WietnauerStockSkuRow,
  "distId" | "distName" | "region" | "skuId" | "soldQty90d" | "forecastDailyQty" | "daysLeft" | "projectedDaysLeft" | "riskTier"
>;

// ---------- Deterministik PRNG (mulberry32) --------------------------------

function mulberry32(seed: number) {
  let a = seed >>> 0;
  return function rand(): number {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hashInt(n: number): number {
  let h = (n ^ 0x9e3779b9) >>> 0;
  h = Math.imul(h ^ (h >>> 16), 0x85ebca6b) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

function addDaysIso(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + Math.round(days));
  return d.toISOString().slice(0, 10);
}

// ---------- Bölge eşleme ----------------------------------------------------

/** Türkçe karakter katlama + büyük harf + token'lara böl. */
function tokens(s: string): string[] {
  return s
    .replace(/[İIı]/g, "I")
    .replace(/[Şş]/g, "S")
    .replace(/[Ğğ]/g, "G")
    .replace(/[Üü]/g, "U")
    .replace(/[Öö]/g, "O")
    .replace(/[Çç]/g, "C")
    .toUpperCase()
    .split(/[^A-Z]+/)
    .filter(Boolean);
}

/** Müşteri bölgesi (harita, karma-harf) → stok evreni bölge etiketinde aranacak token dizileri (öncelik sırası). */
const REGION_CANDIDATES: Record<string, string[][]> = {
  MARMARA: [["MARMARA"], ["IST"], ["TRAKYA"]],
  EGE: [["EGE"]],
  AKDENIZ: [["AKDENIZ"]],
  "IC ANADOLU": [["IC", "ANADOLU"], ["ORTA", "ANADOLU"], ["ANADOLU"]],
  KARADENIZ: [["KARADENIZ"], ["ANADOLU"]],
  "DOGU ANADOLU": [["DOGU", "ANADOLU"], ["GUNEYDOGU"], ["GUNEY", "DOGU"], ["ANADOLU"]],
  "GUNEYDOGU ANADOLU": [["GUNEYDOGU"], ["GUNEY", "DOGU"], ["DOGU"]],
};

function containsSeq(hay: string[], needle: string[]): boolean {
  for (let i = 0; i + needle.length <= hay.length; i++) {
    if (needle.every((t, j) => hay[i + j] === t)) return true;
  }
  return false;
}

type DistDef = { id: number; name: string; region: string | null };

function distsForRegion(bolge: string, dists: DistDef[]): DistDef[] {
  const key = tokens(bolge).join(" ");
  const cands = REGION_CANDIDATES[key] ?? [tokens(bolge)];
  for (const cand of cands) {
    const hit = dists.filter((d) => d.region != null && containsSeq(tokens(d.region), cand));
    if (hit.length > 0) return hit;
  }
  return dists;
}

/** Stok yoksa yedek: harita dist'leri, bölge = Cockpit facet bölgelerinde round-robin. */
const FALLBACK_REGIONS = [
  "MARMARA", "EGE", "AKDENIZ", "İÇ ANADOLU", "MARMARA", "KARADENIZ", "GÜNEYDOĞU ANADOLU", "DOĞU ANADOLU",
] as const;

// ---------- Sentetik isim havuzu (seed-fmcg-demo.ts ile aynı evren) ---------

const NAME_HEADS = [
  "ASLAN", "GÜVEN", "ALTIN", "ZAFER", "MAVİ", "ANADOLU", "EGE", "GÜNEŞ", "AY", "YILDIZ",
  "DENİZ", "EMRE", "BÜYÜK", "SARP", "DOĞU", "BATU", "KARTAL", "BEREKET", "ÖZ", "AKDENİZ",
  "MARMARA", "CANER", "FATİH", "MERT", "OSMAN", "VEYSEL", "ÇINAR", "DEMİR", "PINAR", "TURGUT",
  "YEŞİL", "CESUR", "USTA", "UMUT", "SEVGİ", "HUZUR", "KUZEY", "ŞAHİN", "ERDEM", "KÖŞE",
] as const;
const NAME_TAILS = [
  "MARKET", "MARKET", "BAKKAL", "BAKKAL", "MİNİ MARKET", "MİNİ MARKET", "GIDA", "ŞARKÜTERİ",
  "TİCARET", "BÜFE", "SHOP", "EXPRESS", "PETROL & MARKET", "KAFE & RESTORAN", "PASTANE",
] as const;

// ---------- Saf üretici -----------------------------------------------------

/**
 * Dataset'i üretir (yan etkisiz; test/scratch için ayrı export).
 * @param anchorIso demo "bugün" (YYYY-MM-DD) — sonSatis buna göre geriye sayılır.
 */
export function buildForesightDataset(
  customers: readonly ForesightSeedCustomer[],
  stockRows: readonly ForesightStockRow[],
  anchorIso: string,
  /** Verilirse toplam aylık taban bu hacme (Cockpit 30g hacim KPI'ı) ölçeklenir. */
  targetMonthlyVolume?: number,
): ForesightDataset {
  const rand = mulberry32(20260731);
  const between = (a: number, b: number) => a + rand() * (b - a);

  // 1) Distribütör evreni — stok varsa stoktan (stockout bölge anahtarlarıyla birebir).
  const distById = new Map<number, DistDef>();
  for (const r of stockRows) {
    if (!distById.has(r.distId)) distById.set(r.distId, { id: r.distId, name: r.distName, region: r.region });
  }
  if (distById.size === 0) {
    const mapDists = new Map<number, string>();
    for (const c of customers) if (!mapDists.has(c.distKod)) mapDists.set(c.distKod, c.distributor);
    [...mapDists.entries()]
      .sort((a, b) => a[0] - b[0])
      .forEach(([id, name], i) =>
        distById.set(id, { id, name, region: FALLBACK_REGIONS[i % FALLBACK_REGIONS.length]! }),
      );
  }
  const dists = [...distById.values()].sort((a, b) => a.id - b.id);

  // 2) unitVolumes — stok satırlarındaki her SKU → 1 "ad".
  const skuIds = [...new Set(stockRows.map((r) => r.skuId))].sort((a, b) => a - b);
  const unitVolumes: Array<[number, number]> = skuIds.map((id) => [id, 1]);

  // 3) baselineRows — izlenen SKU aylık hacmi × portföy çarpanı.
  const tracked = new Map<number, number>();
  const lost = new Map<number, number>();
  for (const r of stockRows) {
    tracked.set(r.distId, (tracked.get(r.distId) ?? 0) + Math.max(0, r.soldQty90d) / 3);
    const gap = computeStockGap(r, 1);
    if (gap && gap.lostVolume > 0) lost.set(r.distId, (lost.get(r.distId) ?? 0) + gap.lostVolume);
  }
  const trackedVals = [...tracked.values()].filter((v) => v > 0).sort((a, b) => a - b);
  const medianTracked = trackedVals[Math.floor(trackedVals.length / 2)] ?? 0;
  const totalTracked = trackedVals.reduce((s, v) => s + v, 0);
  const totalLost = [...lost.values()].reduce((s, v) => s + v, 0);
  const factor =
    totalTracked > 0 && totalLost > 0
      ? Math.min(10, Math.max(1, totalLost / (STOCKOUT_SHARE * totalTracked)))
      : 3;
  let baselineRows: Array<[number, number]> = dists.map((d) => {
    const base = tracked.get(d.id) || medianTracked || between(8_000, 40_000);
    return [d.id, Math.round(base * factor * between(0.9, 1.12))];
  });
  // Cockpit tutarlılığı: taban toplamı Cockpit'in 30g hacmine eşitlenir; aynı
  // ölçek SKU birim hacmine de uygulanır → stockout kaybı tabana oranını korur.
  const rawBaseline = baselineRows.reduce((s, [, v]) => s + v, 0);
  const scale = targetMonthlyVolume && targetMonthlyVolume > 0 && rawBaseline > 0 ? targetMonthlyVolume / rawBaseline : 1;
  if (scale !== 1) {
    baselineRows = baselineRows.map(([id, v]): [number, number] => [id, Math.round(v * scale)]);
    for (const uv of unitVolumes) uv[1] = scale;
  }
  const totalBaseline = baselineRows.reduce((s, [, v]) => s + v, 0);

  // 4) Sessiz müşteriler — önce harita (90–180g), sonra sentetik tamamlama.
  type Cand = { id: number; unvan: string; sehir: string; bolge: string; distKod: number | null; days: number; weight: number };
  const cands: Cand[] = customers
    .filter((c) => c.daysSinceLastSale != null && c.daysSinceLastSale >= 90 && c.daysSinceLastSale <= 180)
    .map((c) => ({
      id: c.id,
      unvan: c.unvan,
      sehir: c.sehir,
      bolge: c.bolge,
      distKod: c.distKod,
      days: c.daysSinceLastSale!,
      weight: Math.max(1_500, c.ciroYoy30d) * between(0.7, 1.3),
    }));

  // Sentetik şehir/bölge havuzu = haritadaki müşteri dağılımı (frekans ağırlıklı).
  const cityPool = customers.map((c) => ({ sehir: c.sehir, bolge: c.bolge }));
  for (let i = 0; cands.length < SILENT_TARGET && cityPool.length > 0; i++) {
    const city = cityPool[Math.floor(rand() * cityPool.length)]!;
    const head = NAME_HEADS[Math.floor(rand() * NAME_HEADS.length)]!;
    const head2 = rand() < 0.2 ? ` ${NAME_HEADS[Math.floor(rand() * NAME_HEADS.length)]!}` : "";
    const tail = NAME_TAILS[Math.floor(rand() * NAME_TAILS.length)]!;
    cands.push({
      id: 1_900_000 + i,
      unvan: `${head}${head2} ${tail}`,
      sehir: city.sehir,
      bolge: city.bolge,
      distKod: null,
      // Yakın zamanda sessizleşen biraz daha yoğun (91..178g).
      days: 91 + Math.floor(Math.pow(rand(), 1.3) * 88),
      // Pareto: çoğu küçük, birkaç büyük müşteri.
      weight: 2_000 + Math.pow(rand(), 3) * 80_000,
    });
  }

  const totalWeight = cands.reduce((s, c) => s + c.weight, 0);
  const volPerWeight = totalWeight > 0 ? (totalBaseline * SILENT_SHARE) / totalWeight : 0;

  const silentRows: SilentCacheRow[] = cands.map((c) => {
    const inRegion = distsForRegion(c.bolge, dists);
    const own = c.distKod != null ? inRegion.find((d) => d.id === c.distKod) : undefined;
    const dist = own ?? inRegion[hashInt(c.id) % inRegion.length]!;
    const monthlyVolume = round2(c.weight * volPerWeight);
    // Önceki 90g cirosu (₺): 3 aylık hacim × koli fiyatı.
    const oncekiCiro = Math.round(monthlyVolume * 3 * between(380, 720));
    return {
      id: c.id,
      unvan: c.unvan,
      sehir: c.sehir,
      distId: dist.id,
      sessizGun: 0, // istek anında sonSatis'ten hesaplanır
      monthlyVolume,
      oncekiCiro,
      // Öğlen UTC → TR yerel 15:00; currentDate() = anchor 23:59:59 yerel → sessizGun = days.
      sonSatis: `${addDaysIso(anchorIso, -c.days)}T12:00:00.000Z`,
    };
  });

  const distMeta: Array<[number, DistMeta]> = dists.map((d) => [d.id, { distName: d.name, region: d.region }]);

  return {
    generatedAt: new Date(`${anchorIso}T06:00:00.000Z`).toISOString(),
    silentRows,
    distMeta,
    unitVolumes,
    baselineRows,
  };
}

// ---------- Seed fonksiyonu -------------------------------------------------

/**
 * "cockpit-foresight" / "v4-all-all" anahtarına dataset yazar.
 * `stockRows` verilmezse seedStok()'un yazdığı stok cache'inden okunur →
 * main()'de seedStok()'TAN SONRA çağrılmalı.
 */
export function seedForesight(
  customers: readonly ForesightSeedCustomer[],
  stockRows?: readonly ForesightStockRow[],
  targetMonthlyVolume?: number,
): void {
  const rows =
    stockRows ??
    cachedRead<{ allRows: WietnauerStockSkuRow[] }>(STOCK_DOMAIN, STOCK_KEY)?.payload.allRows ??
    [];
  const dataset = buildForesightDataset(customers, rows, demoDate() ?? DEFAULT_ANCHOR, targetMonthlyVolume);
  cachedWrite(CACHE_DOMAIN, CACHE_KEY, dataset, 1400);
}
