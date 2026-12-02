/**
 * FMCG Demo seed — Wietnauer "Satış Performansı" ekranı (dashboard #2).
 *
 * Amaç: `fmcg-demo` tenant'ı (demoData:true, MSSQL'e bağlanmaz) için
 * `getWietnauerSatisSnapshot` içindeki `withCache` katmanının okuyacağı
 * `RawSatisBundle` şeklinde bir snapshot'ı `cache_entries` tablosuna direkt
 * yazar. Böylece demo'da endpoint canlı DB'ye gitmeden, önceden pişirilmiş
 * (pre-baked) veriyi cache'ten okur.
 *
 * KESIN cache anahtarı — `packages/core/src/wietnauer-satis.ts` okunarak
 * doğrulandı:
 *   - CACHE_DOMAIN = "wietnauer-satis"
 *   - CACHE_VERSION = "v7"  (v6: distLeaderboard `hacim`; v7: repLeaderboard
 *     `hacim` + dropSize `hacim`/`dropSizeHacim` — TL↔hacim toggle)
 *   - cacheKey = `${CACHE_VERSION}-30g-${cityCacheTag(cities)}${dateTag}`
 *   - Demo isteği `allowedCities` GEÇMEZ (merkez, açık erişim) → cities=null
 *     → `cityCacheTag(null)` = "all" (bkz. `packages/core/src/auth.ts`
 *     `cityCacheTag`: `if (!cities) return "all";`).
 *   - Demo isteği `dateFrom`/`dateTo` GEÇMEZ → `dateTag` = "" (boş — kod:
 *     `dateFrom || dateTo ? ... : ""`).
 *   → Nihai anahtar: **"v7-30g-all"**
 *
 * Kullanım:
 *   TENANT=fmcg-demo npx tsx tools/demo-seed/satis.ts
 *
 * NOT: Bu dosya `RawSatisBundle` (ve onun kullandığı `SatisRepRawRow`,
 * `AvgOrderTrendRawRow`) tiplerini YEREL olarak tanımlar çünkü kaynak
 * dosyada bu üç tip `export` edilmemiş (yalnızca `SatisDistRow`,
 * `SatisRepRow`, `DropSizeRow`, `NewCustomerRow`, `AvgOrderTrendPoint`,
 * `WietnauerSatisSnapshot` export ediliyor). Yerel tanımlar kaynaktaki
 * tanımlarla BİREBİR aynı tutulmalı (bkz. yorum referansları).
 */
import {
  cachedWrite,
  type SatisDistRow,
  type SatisRepRow,
  type DropSizeRow,
  type NewCustomerRow,
} from "@enroute/core";
import {
  PRESET_WINDOWS,
  WINDOW_30G,
  universeScale,
  prevPeriodGrowth,
  revenueScale,
  scaleColumn,
  windowRng,
  type DemoWindow,
} from "./demo-window";

// ---------- Yerel tip kopyaları (wietnauer-satis.ts ile birebir) -----------

/** wietnauer-satis.ts: `SatisRepRawRow` (export edilmemiş) */
type SatisRepRawRow = Omit<SatisRepRow, "rank"> & { distId: number | null };

/** wietnauer-satis.ts: `AvgOrderTrendRawRow` (export edilmemiş) */
type AvgOrderTrendRawRow = {
  distId: number;
  ayBaslangic: string;
  net: number;
  faturaSayi: number;
};

/** wietnauer-satis.ts: `RawSatisBundle` (export edilmemiş) */
type RawSatisBundle = {
  distLeaderboard: Omit<SatisDistRow, "rank" | "satisHizi">[];
  repLeaderboard: SatisRepRawRow[];
  dropSize: Omit<DropSizeRow, "rank">[];
  newCustomers: NewCustomerRow[];
  avgOrderTrendRaw: AvgOrderTrendRawRow[];
  generatedAt: string;
};

// ---------- Deterministik PRNG (mulberry32) --------------------------------
// Math.random yerine — demo rakamları her seed çalıştırmasında AYNI kalır
// (ekran screenshot/regresyon karşılaştırmaları için stabil).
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

const rand = mulberry32(20260915);

function randInt(min: number, max: number): number {
  return Math.floor(min + rand() * (max - min + 1));
}

function randFloat(min: number, max: number): number {
  return min + rand() * (max - min);
}

function pick<T>(arr: readonly T[]): T {
  return arr[randInt(0, arr.length - 1)] as T;
}

// ---------- FMCG sentetik referans verisi -----------------------------------

/** Demo "bugün" — fmcg-demo DEMO_DATE anchor'ı (bkz. now.ts `sqlNow`). Aylık
 * trend pencereleri bu tarihe göre kurulur (gerçek saat DEĞİL). */
const DEMO_DATE = "2026-07-31";

// tools/seed-fmcg-demo.ts / tools/demo-seed/yonetim.ts ile AYNI 8 bölge ve
// AYNI 30 distribütör (id = 1000 + index) — Yönetim Kurulu, Komuta haritası
// ve Satış Performansı ekranları aynı dist kimliklerini/isimlerini göstersin.
const REGIONS = [
  "Marmara", "Ege", "Akdeniz", "İç Anadolu",
  "Karadeniz", "Doğu Anadolu", "Güneydoğu Anadolu", "Marmara", // Kıbrıs yerine Marmara — Cockpit modeliyle aynı (Kıbrıs satışı yok)
] as const;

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

type DistDef = { id: number; ad: string; region: string; weight: number; koliFiyat: number };

/** Portföy 30g net ciro hedefi — Yönetim Kurulu (yonetim.ts TOTAL_NET ~37M) ile
 * aynı mertebe. */
const TOTAL_CIRO_30G = 37_000_000 + randFloat(-900_000, 900_000);

const DISTRIBUTORS: DistDef[] = (() => {
  // Üstel azalan (Pareto benzeri) ağırlık — yonetim.ts ile aynı desen.
  const raw = DISTRIBUTOR_NAMES.map((_, i) => Math.pow(0.958, i) * randFloat(0.82, 1.18));
  const sum = raw.reduce((a, b) => a + b, 0);
  return DISTRIBUTOR_NAMES.map((ad, i) => ({
    id: 1000 + i,
    ad,
    region: REGIONS[i % REGIONS.length]!,
    weight: raw[i]! / sum,
    // Hacim = koli adedi (tenant birimi "ad"). Dist başına ortalama net koli
    // fiyatı (₺) ürün karmasına göre değişir — pahalı (kahve/temizlik)
    // ağırlıklı dist'te hacim/ciro oranı düşük, atıştırmalık ağırlıklıda yüksek.
    koliFiyat: randFloat(420, 520),
  }));
})();

const REP_FIRST_NAMES = [
  "Ahmet",
  "Mehmet",
  "Ayşe",
  "Fatma",
  "Emre",
  "Zeynep",
  "Burak",
  "Elif",
  "Can",
  "Deniz",
  "Selin",
  "Onur",
  "Merve",
  "Kerem",
  "Gizem",
  "Serkan",
  "Aslı",
  "Volkan",
  "Pınar",
  "Barış",
];
const REP_LAST_NAMES = [
  "Yılmaz",
  "Kaya",
  "Demir",
  "Şahin",
  "Çelik",
  "Yıldız",
  "Aydın",
  "Öztürk",
  "Arslan",
  "Doğan",
  "Kılıç",
  "Aslan",
  "Çetin",
  "Koç",
  "Kurt",
];

// ---------- Distribütör Leaderboard ----------------------------------------

const distLeaderboard: Omit<SatisDistRow, "rank" | "satisHizi">[] = DISTRIBUTORS.map((d) => {
  const ciro = Math.round(TOTAL_CIRO_30G * d.weight);
  // 30g fatura kesilen distinct müşteri — ciro ağırlığıyla orantılı (~8.5K toplam).
  const musteriSayi = Math.max(40, Math.round(8_500 * d.weight * randFloat(0.85, 1.15)));
  const faturaSayi = Math.round(musteriSayi * randFloat(1.9, 2.7));
  const ortSepet = faturaSayi > 0 ? ciro / faturaSayi : 0;
  // v6 hacim: koli adedi = ciro / dist ortalama koli fiyatı.
  const hacim = Math.max(1, Math.round(ciro / d.koliFiyat));
  const deltaPct = randFloat(-14, 22);
  const prevCiro = Math.round(ciro / (1 + deltaPct / 100));
  return {
    id: d.id,
    ad: d.ad,
    region: d.region,
    ciro,
    hacim,
    musteriSayi,
    faturaSayi,
    ortSepet,
    prevCiro,
    deltaPct,
  };
}).sort((a, b) => b.ciro - a.ciro);

// ---------- Satış Temsilcisi Leaderboard -----------------------------------
// Dist başına 2-5 temsilci; temsilci cirolarının toplamı dist cirosunun
// %92-98'i (kalan: temsilcisiz/merkez faturaları). Hacim = ciro / dist koli
// fiyatı (± temsilci ürün-karması gürültüsü) — v7 `repLeaderboard[].hacim`.

const repLeaderboard: SatisRepRawRow[] = [];
let repIdSeq = 5001;
for (const d of DISTRIBUTORS) {
  const distRow = distLeaderboard.find((x) => x.id === d.id)!;
  const repCount = d.weight > 0.05 ? randInt(4, 5) : d.weight > 0.025 ? randInt(3, 4) : randInt(2, 3);
  const shares = Array.from({ length: repCount }, () => randFloat(0.6, 1.4));
  const shareSum = shares.reduce((a, b) => a + b, 0);
  const coverage = randFloat(0.92, 0.98);
  for (let i = 0; i < repCount; i += 1) {
    const share = (shares[i]! / shareSum) * coverage;
    const ciro = Math.round(distRow.ciro * share);
    const hacim = Math.max(1, Math.round(ciro / (d.koliFiyat * randFloat(0.94, 1.06))));
    const musteriSayi = Math.max(8, Math.round(distRow.musteriSayi * share * randFloat(0.9, 1.1)));
    const faturaSayi = Math.round(musteriSayi * randFloat(1.8, 2.8));
    const ortSepet = faturaSayi > 0 ? ciro / faturaSayi : 0;
    const deltaPct = randFloat(-18, 26);
    const prevCiro = Math.round(ciro / (1 + deltaPct / 100));
    repLeaderboard.push({
      id: repIdSeq,
      ad: `${pick(REP_FIRST_NAMES)} ${pick(REP_LAST_NAMES)}`,
      distId: d.id,
      distAd: d.ad,
      region: d.region,
      ciro,
      hacim,
      musteriSayi,
      faturaSayi,
      ortSepet,
      prevCiro,
      deltaPct,
    });
    repIdSeq += 1;
  }
}
repLeaderboard.sort((a, b) => b.ciro - a.ciro);

// ---------- Drop Size (ciro / distinct müşteri) -----------------------------
// v7: `hacim` (ciro'nun twin'i) + `dropSizeHacim` (= hacim / musteriSayi).

const dropSize: Omit<DropSizeRow, "rank">[] = distLeaderboard
  .map((d) => ({
    id: d.id,
    ad: d.ad,
    region: d.region,
    ciro: d.ciro,
    hacim: d.hacim,
    musteriSayi: d.musteriSayi,
    dropSize: Math.round((d.ciro / Math.max(d.musteriSayi, 1)) * 100) / 100,
    dropSizeHacim: Math.round((d.hacim / Math.max(d.musteriSayi, 1)) * 100) / 100,
  }))
  .sort((a, b) => b.dropSize - a.dropSize);

// ---------- Yeni Müşteri Kazanımı (son 90g) --------------------------------

const newCustomers: NewCustomerRow[] = DISTRIBUTORS.map((d) => {
  const yeniMusteriSayi = Math.max(3, Math.round(randInt(250, 420) * d.weight * randFloat(0.7, 1.3)));
  const yeniMusteriCiro = Math.round(yeniMusteriSayi * randFloat(3_500, 12_000));
  return {
    distId: d.id,
    distAd: d.ad,
    region: d.region,
    yeniMusteriSayi,
    yeniMusteriCiro,
  };
}).sort((a, b) => b.yeniMusteriSayi - a.yeniMusteriSayi);

// ---------- Ortalama Sipariş Büyüklüğü Trendi (son 12 ay × dist) -----------
// Core penceresi: `>= DATEADD(month,-12, ay başı(sqlNow()))` .. `sqlNow()+1g`
// → DEMO_DATE=2026-07-31 için 2025-07 .. 2026-07 (13 takvim ayı; son ay tam).

const ANCHOR = new Date(`${DEMO_DATE}T00:00:00Z`);

function monthStartIso(monthsAgo: number): string {
  const d = new Date(Date.UTC(ANCHOR.getUTCFullYear(), ANCHOR.getUTCMonth() - monthsAgo, 1));
  return d.toISOString();
}

const avgOrderTrendRaw: AvgOrderTrendRawRow[] = [];
for (const d of DISTRIBUTORS) {
  const distRow = distLeaderboard.find((x) => x.id === d.id)!;
  // 30g ciro ≈ aylık ciro; büyüme trendi son aya doğru (son ay ≈ distRow.ciro).
  for (let m = 12; m >= 0; m -= 1) {
    const growth = 1 - m * 0.008;
    const monthIdx = new Date(monthStartIso(m)).getUTCMonth();
    // Hafif mevsimsellik: Ramazan/bayram (Mart) dönemi yüksek, Ocak düşük.
    const seasonal = monthIdx === 2 ? 1.12 : monthIdx === 0 ? 0.9 : 1.0;
    const noise = m === 0 ? 1 : randFloat(0.9, 1.1);
    const net = Math.round(distRow.ciro * growth * seasonal * noise);
    const faturaSayi = m === 0
      ? distRow.faturaSayi
      : Math.round(distRow.faturaSayi * growth * seasonal * randFloat(0.92, 1.08));
    avgOrderTrendRaw.push({
      distId: d.id,
      ayBaslangic: monthStartIso(m),
      net,
      faturaSayi,
    });
  }
}

// ---------- Bundle & seed fonksiyonu ----------------------------------------

// ---------- Dönem (preset) türetimi -----------------------------------------
// Core (wietnauer-satis.ts) aralık seçilince dist/temsilci/drop-size'ı seçili
// pencerede, `prevCiro`'yu hemen önceki EŞİT uzunluktaki pencerede hesaplar;
// Yeni Müşteri (son 90g) ve Ort. Sipariş Trendi (son 12 ay) pencereden
// bağımsızdır → 30g bundle'ıyla aynı. Türetim (bkz. demo-window.ts): ciro/
// hacim/fatura × revenueScale(w), distinct müşteri alt-doğrusal, delta =
// dist/temsilcinin 30g karakteri × (pencerenin model büyümesi / 30g'ninki)
// (önceki dönem veri-gün eşit — q3'te Temmuz ↔ Haziran, kısmi çeyrek
// düşüşü yerine like-for-like).

type DistRaw = Omit<SatisDistRow, "rank" | "satisHizi">;

function deriveSatisBundle(base: RawSatisBundle, w: DemoWindow): RawSatisBundle {
  const r = windowRng("satis", w);
  const S = revenueScale(w);
  // Distinct müşteri: portföy toplamının evrene doygun büyümesi (alt-doğrusal).
  const C = universeScale(base.distLeaderboard.reduce((a, d) => a + d.musteriSayi, 0), w);
  const growthShift = prevPeriodGrowth(w) / prevPeriodGrowth(WINDOW_30G);
  /** cur/prev çarpanı: 30g delta karakteri × pencere model büyüme farkı. */
  const delta = (d30: number, jit: number) =>
    Math.max(0.5, (1 + d30 / 100) * growthShift * r.jit(jit));

  const bd = base.distLeaderboard;
  const dCiro = scaleColumn(bd.map((d) => d.ciro), S, r, 0.05, r.jit(0.015));
  const distById = new Map<number, { base: DistRaw; row: DistRaw }>();
  const distLeaderboard: DistRaw[] = bd
    .map((d, i) => {
      const ciro = dCiro[i]!;
      const musteriSayi = Math.max(1, Math.round(d.musteriSayi * C));
      const faturaSayi = Math.max(musteriSayi, Math.round(d.faturaSayi * S * r.jit(0.04)));
      const f = delta(d.deltaPct, 0.04);
      const prevCiro = Math.round(ciro / f);
      const row: DistRaw = {
        ...d,
        ciro,
        hacim: Math.max(1, Math.round(ciro * (d.hacim / Math.max(d.ciro, 1)) * r.jit(0.01))),
        musteriSayi,
        faturaSayi,
        ortSepet: faturaSayi > 0 ? ciro / faturaSayi : 0,
        prevCiro,
        deltaPct: prevCiro > 0 ? ((ciro - prevCiro) / prevCiro) * 100 : 0,
      };
      distById.set(d.id, { base: d, row });
      return row;
    })
    .sort((a, b) => b.ciro - a.ciro);

  const repLeaderboard: SatisRepRawRow[] = base.repLeaderboard
    .map((rep) => {
      const dist = rep.distId != null ? distById.get(rep.distId) : undefined;
      const share = dist ? rep.ciro / Math.max(dist.base.ciro, 1) : 0;
      const ciro = dist ? Math.round(dist.row.ciro * share * r.jit(0.04)) : Math.round(rep.ciro * S);
      const musteriSayi = Math.max(1, Math.round(rep.musteriSayi * C));
      const faturaSayi = Math.max(musteriSayi, Math.round(rep.faturaSayi * S * r.jit(0.05)));
      const f = delta(rep.deltaPct, 0.05);
      const prevCiro = Math.round(ciro / f);
      return {
        ...rep,
        ciro,
        hacim: Math.max(1, Math.round(ciro * (rep.hacim / Math.max(rep.ciro, 1)) * r.jit(0.01))),
        musteriSayi,
        faturaSayi,
        ortSepet: faturaSayi > 0 ? ciro / faturaSayi : 0,
        prevCiro,
        deltaPct: prevCiro > 0 ? ((ciro - prevCiro) / prevCiro) * 100 : 0,
      };
    })
    .sort((a, b) => b.ciro - a.ciro);

  const dropSize: Omit<DropSizeRow, "rank">[] = distLeaderboard
    .map((d) => ({
      id: d.id,
      ad: d.ad,
      region: d.region,
      ciro: d.ciro,
      hacim: d.hacim,
      musteriSayi: d.musteriSayi,
      dropSize: Math.round((d.ciro / Math.max(d.musteriSayi, 1)) * 100) / 100,
      dropSizeHacim: Math.round((d.hacim / Math.max(d.musteriSayi, 1)) * 100) / 100,
    }))
    .sort((a, b) => b.dropSize - a.dropSize);

  return {
    distLeaderboard,
    repLeaderboard,
    dropSize,
    // Pencereden bağımsız paneller (core: son 90g / son 12 ay).
    newCustomers: base.newCustomers,
    avgOrderTrendRaw: base.avgOrderTrendRaw,
    generatedAt: base.generatedAt,
  };
}

/**
 * `wietnauer-satis` cache domaininde, demo isteğinin (cities=null) okuyacağı
 * KESIN anahtarlar altında `RawSatisBundle` snapshot'ları yazar.
 *
 * Varsayılan: "v7-30g-all"
 *   = `${CACHE_VERSION}-30g-${cityCacheTag(null)}${dateTag}`
 *   = "v7" + "-30g-" + "all" + ""  (bkz. dosya üstü yorum + kaynak doğrulaması)
 * Dönem preset'leri (mtd/ytd/q1/q2/q3): "v7-30g-all-<from>_<to>" (dateTag).
 */
export function seedSatis(): void {
  const bundle: RawSatisBundle = {
    distLeaderboard,
    repLeaderboard,
    dropSize,
    newCustomers,
    avgOrderTrendRaw,
    generatedAt: new Date().toISOString(),
  };
  cachedWrite("wietnauer-satis", "v7-30g-all", bundle, 900);
  for (const w of PRESET_WINDOWS) {
    cachedWrite("wietnauer-satis", `v7-30g-all-${w.dateFrom}_${w.dateTo}`, deriveSatisBundle(bundle, w), 900);
  }
}

// Doğrudan `npx tsx tools/demo-seed/satis.ts` ile çalıştırılırsa seed'i uygula.
if (import.meta.url === `file://${process.argv[1]}`) {
  seedSatis();
  // eslint-disable-next-line no-console
  console.log("[seed-satis] wietnauer-satis / v7-30g-all (+5 dönem preset'i) yazıldı.");
}
