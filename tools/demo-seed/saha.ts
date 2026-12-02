/**
 * Wietnauer Dashboard #5 (Saha Operasyon) — offline demo seed.
 *
 * `packages/core/src/wietnauer-saha.ts` MSSQL'siz demo'da (`fmcg-demo`,
 * demoData:true) `withCache<RawSahaBundle>(CACHE_DOMAIN, cacheKey, ...)` ile
 * okunur. MSSQL yokken cache-miss → ekran hata verir. Bu script cache'i
 * pre-bake eder ki `getWietnauerSahaSnapshot()` hiç DB'ye dokunmasın.
 *
 * KESIN domain + key (wietnauer-saha.ts'ten doğrulandı):
 *   CACHE_DOMAIN  = "wietnauer-saha"
 *   CACHE_VERSION = "v9"
 *   cacheKey      = `${CACHE_VERSION}-${win.key}-${cityCacheTag(cities)}`
 *   - varsayılan istek (dateFrom/dateTo yok) → win.key = "30g"
 *   - demo merkez scope → cityCacheTag(null) = "all"
 *   ⇒ KESIN cache key: **"v9-30g-all"**
 *
 * v8 (md12): Panel B "aktif" penceresi seçili döneme (30g) bağlandı — `aktif`
 *   burada 30g fatura kesen müşteri olarak üretilir.
 * v9 (md-coverage-fix): `ziyaretEdilen` artık aktif ∩ ziyaret KESİŞİMİ —
 *   her satırda `ziyaretEdilen ≤ aktif`, `kapsamaPct ≤ 100`.
 * Segment etiketleri birleşik ek saha (tools/demo-seed/segment.ts
 * `EK_SAHA_LABELS`) — segment ekranındaki "Müşteri Ek Saha" paneliyle aynı.
 *
 * Tutarlılık zinciri: coverage (dist × segment) → dist kapsanan → dist
 * ziyaret edilen distinct müşteri → 30g ziyaret → visitDaily (gün × dist) →
 * conversion (rut içi/dışı toplamları visitDaily ile birebir) → reps (dist
 * toplamlarının temsilcilere bölüşümü) → distributors.
 *
 * Kullanım:
 *   TENANT=fmcg-demo npx tsx tools/demo-seed/saha.ts
 */

import { cachedWrite } from "@enroute/core";
import { EK_SAHA_LABELS, EK_SAHA_UNIVERSE } from "./segment";
import {
  PRESET_WINDOWS,
  WINDOW_30G,
  reach,
  splitTotal,
  windowDates,
  windowRng,
  workdayFactor,
  type DemoWindow,
} from "./demo-window";

// ---------- Sabitler ---------------------------------------------------------

const CACHE_DOMAIN = "wietnauer-saha";
const CACHE_KEY = "v9-30g-all";
/** Dönem preset'i cache key'i (`resolveWindowBounds` key = `${from}_${to}`). */
const windowCacheKey = (w: DemoWindow) => `v9-${w.rangeKey}-all`;

/** Demo "bugün" — DEMO_DATE=2026-07-31 anchor. Saha penceresi son 30 gün. */
const DEMO_DATE = "2026-07-31";

// Deterministik PRNG (xorshift32) — seed sabit, her çalıştırmada aynı sonuç.
function makeRng(seed: number) {
  let s = seed | 0;
  return () => {
    s ^= s << 13;
    s ^= s >> 17;
    s ^= s << 5;
    return ((s >>> 0) % 1_000_000_000) / 1_000_000_000;
  };
}
const rng = makeRng(20260731);
const rand = (min: number, max: number) => min + rng() * (max - min);

// ---------- Tipler (RawSahaBundle yapısal eşdeğeri) --------------------------
//
// wietnauer-saha.ts export etmediği için burada yerel kopya tutulur. Alan
// adları/tipler kaynak dosyayla (VisitDailyRow, VisitKpi7gRawRow,
// CoverageSegmentRow, RepPerformanceRow, VisitConversionRow,
// DistributorComparisonRow) birebir eşleşir.

type VisitDailyRawRow = {
  gun: string; // YYYY-MM-DD
  toplam: number;
  rutIci: number;
  rutDisi: number;
  distId: number | null;
};

type VisitKpi7gRawRow = {
  distId: number | null;
  ziyaret: number;
  uniqueMusteri: number;
  aktifRep: number;
  siparisli: number;
};

type CoverageRawRow = {
  distId: number | null;
  segment: string;
  ziyaretEdilen: number;
  aktif: number;
  kapsamaPct: number;
};

type RepPerformanceRawRow = {
  repId: number;
  distId: number | null;
  ad: string;
  distributor: string | null;
  ziyaret: number;
  uniqueMusteri: number;
  aktifMusteri: number;
  siparisliZiyaret: number;
  donusumPct: number;
  rutDisiPct: number;
};

type VisitConversionRawRow = {
  distId: number | null;
  tip: "Rut İçi" | "Rut Dışı";
  ziyaret: number;
  siparisli: number;
  faturali: number;
  irsaliyeli: number;
};

type DistributorComparisonRawRow = {
  distKod: number;
  distributor: string;
  bolge: string | null;
  aktifTemsilci: number;
  ziyaret: number;
  kapsananMusteri: number;
  donusumPct: number;
};

type RawSahaBundle = {
  visitDaily: VisitDailyRawRow[];
  kpi: VisitKpi7gRawRow[];
  coverage: CoverageRawRow[];
  reps: RepPerformanceRawRow[];
  conversion: VisitConversionRawRow[];
  distributors: DistributorComparisonRawRow[];
  generatedAt: string;
};

// ---------- Sentetik sabitler -------------------------------------------------

// tools/seed-fmcg-demo.ts / yonetim.ts / satis.ts ile AYNI 30 distribütör
// (id = 1000 + index) ve AYNI 8 bölge (REGIONS[i % 8]) — Yönetim Kurulu,
// Komuta haritası, Satış ve Saha ekranları aynı dist kimliklerini göstersin.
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

type SahaDist = { distKod: number; ad: string; bolge: string; weight: number; repCount: number };

/** Pareto ağırlıklı (yonetim.ts deseni) — büyük dist'te daha çok temsilci. */
const DISTRIBUTORS: readonly SahaDist[] = (() => {
  const raw = DISTRIBUTOR_NAMES.map((_, i) => Math.pow(0.905, i) * rand(0.82, 1.18));
  const sum = raw.reduce((a, b) => a + b, 0);
  return DISTRIBUTOR_NAMES.map((ad, i) => {
    const weight = raw[i]! / sum;
    return {
      distKod: 1000 + i,
      ad,
      bolge: REGIONS[i % REGIONS.length]!,
      weight,
      // ~88 temsilci toplam; en küçük dist'te en az 1.
      repCount: Math.max(1, Math.round(weight * 88)),
    };
  });
})();

const REP_FIRST_NAMES = [
  "Ahmet", "Mehmet", "Ayşe", "Fatma", "Emre", "Zeynep", "Burak", "Elif",
  "Can", "Deniz", "Selin", "Onur", "Murat", "Esra", "Tolga", "Pelin",
  "Kerem", "Buse", "Serkan", "Gamze", "Volkan", "İrem", "Caner", "Hande",
] as const;
const REP_LAST_NAMES = [
  "Yılmaz", "Kaya", "Demir", "Şahin", "Çelik", "Yıldız", "Aydın", "Öztürk",
  "Arslan", "Doğan", "Kılıç", "Aslan", "Polat", "Koç", "Kurt", "Özkan",
  "Erdem", "Bulut", "Toprak", "Yavuz", "Aktaş", "Uslu", "Tekin", "Korkmaz",
] as const;

/**
 * Panel B segmentleri — birleşik ek saha (`getCustomerBreakdownMeta()`),
 * tools/demo-seed/segment.ts `EK_SAHA_LABELS` ile birebir (aynı meta → aynı
 * etiket evreni). `aktif` = seçili dönemde (30g) fatura kesilen müşteri;
 * `kapsama` = aktifler içinde ziyaret de edilenlerin oranı (v9: KESİŞİM, ≤%100).
 * Σ aktif ≈ 8.0K — Yönetim Kurulu 30g aktif müşteri (Σ fkms) ile aynı mertebe.
 */
const SEGMENTLER: readonly { segment: string; aktif: number; kapsama: [number, number] }[] = [
  { segment: EK_SAHA_LABELS[0], aktif: 3_950, kapsama: [0.92, 0.97] },
  { segment: EK_SAHA_LABELS[1], aktif: 590, kapsama: [0.96, 0.995] },
  { segment: EK_SAHA_LABELS[2], aktif: 1_310, kapsama: [0.93, 0.98] },
  { segment: EK_SAHA_LABELS[3], aktif: 1_020, kapsama: [0.85, 0.92] },
  { segment: EK_SAHA_LABELS[4], aktif: 530, kapsama: [0.8, 0.9] },
  { segment: EK_SAHA_LABELS[5], aktif: 520, kapsama: [0.74, 0.86] },
  { segment: EK_SAHA_LABELS[6], aktif: 110, kapsama: [0.45, 0.65] },
];

/** Son 30 gün, DEMO_DATE dahil (2026-07-02 .. 2026-07-31). */
function last30Days(): string[] {
  const end = new Date(`${DEMO_DATE}T00:00:00Z`);
  const days: string[] = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date(end);
    d.setUTCDate(d.getUTCDate() - i);
    days.push(d.toISOString().slice(0, 10));
  }
  return days;
}

/** Bir toplamı ağırlıklara göre tamsayı parçalara böler (Σ parça = toplam). */
function splitInt(total: number, weights: readonly number[]): number[] {
  const sum = weights.reduce((a, b) => a + b, 0);
  const parts = weights.map((w) => Math.floor((total * w) / sum));
  let rest = total - parts.reduce((a, b) => a + b, 0);
  for (let i = 0; rest > 0; i = (i + 1) % parts.length, rest--) parts[i]! += 1;
  return parts;
}

// ---------- Bundle üretimi -----------------------------------------------------

function buildBundle(): RawSahaBundle {
  const days = last30Days();

  // ---- Panel B: segment × dist kapsama (aktif ∩ ziyaret) -------------------
  const coverage: CoverageRawRow[] = [];
  const distKapsanan = new Map<number, number>();
  const distAktif = new Map<number, number>();
  for (const seg of SEGMENTLER) {
    const parts = splitInt(
      seg.aktif,
      DISTRIBUTORS.map((d) => d.weight * rand(0.85, 1.15)),
    );
    DISTRIBUTORS.forEach((dist, i) => {
      const aktif = parts[i]!;
      if (aktif <= 0) return;
      const ziyaretEdilen = Math.min(aktif, Math.round(aktif * rand(seg.kapsama[0], seg.kapsama[1])));
      coverage.push({
        distId: dist.distKod,
        segment: seg.segment,
        ziyaretEdilen,
        aktif,
        kapsamaPct: aktif > 0 ? Number(((ziyaretEdilen / aktif) * 100).toFixed(2)) : 0,
      });
      distKapsanan.set(dist.distKod, (distKapsanan.get(dist.distKod) ?? 0) + ziyaretEdilen);
      distAktif.set(dist.distKod, (distAktif.get(dist.distKod) ?? 0) + aktif);
    });
  }

  // ---- Dist bazlı ziyaret evreni -------------------------------------------
  // Ziyaret edilen distinct müşteri = kapsanan (aktif ∩ ziyaret) + ziyaret
  // edilip bu dönemde fatura kesilmemiş müşteriler (+%8..18). Ortalama
  // ~2.2 ziyaret / müşteri / 30g.
  const distVisited = new Map<number, number>();
  const distVisits30 = new Map<number, number>();
  for (const dist of DISTRIBUTORS) {
    const kapsanan = distKapsanan.get(dist.distKod) ?? 0;
    const visited = Math.round(kapsanan * rand(1.08, 1.18));
    distVisited.set(dist.distKod, visited);
    distVisits30.set(dist.distKod, Math.round(visited * rand(2.0, 2.4)));
  }

  // ---- Panel A: günlük ziyaret trendi (dist bazlı ham satırlar) -----------
  // Hafta içi tam tempo, Cumartesi ~%35, Pazar ~%4.
  const dayFactor = (gun: string): number => {
    const dow = new Date(`${gun}T00:00:00Z`).getUTCDay();
    return dow === 0 ? 0.04 : dow === 6 ? 0.35 : 1;
  };
  const factorSum = days.reduce((a, g) => a + dayFactor(g), 0);
  const visitDaily: VisitDailyRawRow[] = [];
  const distRutDisiPay = new Map<number, number>();
  for (const dist of DISTRIBUTORS) {
    const target = distVisits30.get(dist.distKod) ?? 0;
    const base = target / factorSum;
    const rutDisiPay = rand(0.08, 0.18);
    distRutDisiPay.set(dist.distKod, rutDisiPay);
    let actual = 0;
    for (const gun of days) {
      const toplam = Math.round(base * dayFactor(gun) * rand(0.85, 1.15));
      if (toplam <= 0) continue;
      const rutDisi = Math.round(toplam * rutDisiPay * rand(0.7, 1.3));
      visitDaily.push({ gun, toplam, rutIci: toplam - rutDisi, rutDisi, distId: dist.distKod });
      actual += toplam;
    }
    distVisits30.set(dist.distKod, actual);
  }

  // ---- Panel D: rut içi/dışı dönüşüm (dist bazlı, visitDaily ile tutarlı) ---
  const conversion: VisitConversionRawRow[] = [];
  const distSiparisli = new Map<number, number>();
  for (const dist of DISTRIBUTORS) {
    const rows = visitDaily.filter((r) => r.distId === dist.distKod);
    const rutIci = rows.reduce((a, r) => a + r.rutIci, 0);
    const rutDisi = rows.reduce((a, r) => a + r.rutDisi, 0);
    let sip = 0;
    for (const [tip, ziyaret, rate] of [
      ["Rut İçi", rutIci, rand(0.58, 0.69)],
      ["Rut Dışı", rutDisi, rand(0.34, 0.5)],
    ] as const) {
      const siparisli = Math.round(ziyaret * rate);
      const faturali = Math.round(siparisli * rand(0.86, 0.95));
      const irsaliyeli = Math.round(faturali * rand(0.6, 0.8));
      conversion.push({ distId: dist.distKod, tip, ziyaret, siparisli, faturali, irsaliyeli });
      sip += siparisli;
    }
    distSiparisli.set(dist.distKod, sip);
  }

  // ---- Panel KPI: son 7g özet (dist bazlı) --------------------------------
  const last7Dates = new Set(days.slice(-7));
  const kpi: VisitKpi7gRawRow[] = DISTRIBUTORS.map((dist) => {
    const ziyaret = visitDaily
      .filter((r) => r.distId === dist.distKod && last7Dates.has(r.gun))
      .reduce((a, r) => a + r.toplam, 0);
    const donusum = (distSiparisli.get(dist.distKod) ?? 0) / Math.max(1, distVisits30.get(dist.distKod) ?? 0);
    return {
      distId: dist.distKod,
      ziyaret,
      uniqueMusteri: Math.round(ziyaret * rand(0.84, 0.92)),
      aktifRep: dist.repCount,
      siparisli: Math.round(ziyaret * donusum * rand(0.96, 1.04)),
    };
  });

  // ---- Panel C: temsilci performansı (dist toplamlarının bölüşümü) ---------
  const reps: RepPerformanceRawRow[] = [];
  let repSeq = 0;
  for (const dist of DISTRIBUTORS) {
    const w = Array.from({ length: dist.repCount }, () => rand(0.75, 1.25));
    const ziyaretParts = splitInt(distVisits30.get(dist.distKod) ?? 0, w);
    const uniqueParts = splitInt(distVisited.get(dist.distKod) ?? 0, w.map((x) => x * rand(0.9, 1.1)));
    const aktifParts = splitInt(distAktif.get(dist.distKod) ?? 0, w.map((x) => x * rand(0.9, 1.1)));
    const distDonusum = (distSiparisli.get(dist.distKod) ?? 0) / Math.max(1, distVisits30.get(dist.distKod) ?? 0);
    const distRutDisi = distRutDisiPay.get(dist.distKod) ?? 0.12;
    for (let k = 0; k < dist.repCount; k++) {
      const ziyaret = ziyaretParts[k]!;
      const siparisliZiyaret = Math.min(ziyaret, Math.round(ziyaret * distDonusum * rand(0.85, 1.15)));
      const rutDisiPct = Math.min(40, distRutDisi * 100 * rand(0.6, 1.4));
      const first = REP_FIRST_NAMES[(repSeq * 7 + 3) % REP_FIRST_NAMES.length]!;
      const last = REP_LAST_NAMES[(repSeq * 11 + 5) % REP_LAST_NAMES.length]!;
      reps.push({
        repId: 9000 + repSeq,
        distId: dist.distKod,
        ad: `${first} ${last}`,
        distributor: dist.ad,
        ziyaret,
        uniqueMusteri: uniqueParts[k]!,
        aktifMusteri: aktifParts[k]!,
        siparisliZiyaret,
        donusumPct: ziyaret > 0 ? Number(((siparisliZiyaret / ziyaret) * 100).toFixed(2)) : 0,
        rutDisiPct: Number(rutDisiPct.toFixed(2)),
      });
      repSeq++;
    }
  }

  // ---- Panel E: distribütör karşılaştırma (son 30g) -------------------------
  const distributors: DistributorComparisonRawRow[] = DISTRIBUTORS.map((dist) => {
    const ziyaret = distVisits30.get(dist.distKod) ?? 0;
    const siparisli = distSiparisli.get(dist.distKod) ?? 0;
    return {
      distKod: dist.distKod,
      distributor: dist.ad,
      bolge: dist.bolge,
      aktifTemsilci: dist.repCount,
      ziyaret,
      kapsananMusteri: distVisited.get(dist.distKod) ?? 0,
      donusumPct: ziyaret > 0 ? Number(((siparisli / ziyaret) * 100).toFixed(2)) : 0,
    };
  });

  return {
    visitDaily,
    kpi,
    coverage,
    reps,
    conversion,
    distributors,
    generatedAt: new Date().toISOString(),
  };
}

// ---------- Public API ------------------------------------------------------

// ---------- Dönem (preset) türetimi -----------------------------------------
// Preset bundle'ları 30g bundle'ından türetilir (bkz. demo-window.ts):
//   - visitDaily: pencerenin VERİ günleri (anchor'a kırpılmış — q3'te
//     07-01..07-31) × dist; dist ziyaret hacmi iş-günü ağırlığıyla ölçeklenir,
//     rut-dışı payı dist'in 30g karakteri;
//   - coverage `aktif` (pencerede fatura kesen) alt-doğrusal, kapsama oranı
//     30g bandında ±%2; kapsanan/ziyaret edilen distinct müşteri alt-doğrusal;
//   - dönüşüm oranları dist'in 30g oranları ±%3; temsilciler aynı kişiler,
//     30g payları korunur;
//   - kpi (core: sabit son 7g) pencereden bağımsız → 30g ile aynı.

function deriveSahaBundle(base: RawSahaBundle, w: DemoWindow): RawSahaBundle {
  const r = windowRng("saha", w);
  const days = windowDates(w);
  const workScale =
    days.reduce((a, g) => a + workdayFactor(g), 0) /
    windowDates(WINDOW_30G).reduce((a, g) => a + workdayFactor(g), 0);

  // Panel B — coverage (dist × segment).
  // `aktif` (pencerede fatura kesen) segment evrenine doygun büyür:
  // satır evreni = aktif30 / p30(segment).
  const segAktif30 = new Map<string, number>();
  for (const c of base.coverage) segAktif30.set(c.segment, (segAktif30.get(c.segment) ?? 0) + c.aktif);
  const segP30 = (seg: string) => {
    const a = segAktif30.get(seg) ?? 0;
    const u = EK_SAHA_UNIVERSE.get(seg) ?? a / 0.7;
    return Math.min(0.99, a / Math.max(u, 1));
  };
  const coverage: CoverageRawRow[] = base.coverage.map((c) => {
    const p30 = segP30(c.segment);
    const aktif = Math.max(1, Math.round((c.aktif / Math.max(p30, 1e-6)) * reach(p30, w)));
    const pct = Math.min(1, (c.ziyaretEdilen / Math.max(c.aktif, 1)) * r.jit(0.02));
    const ziyaretEdilen = Math.min(aktif, Math.round(aktif * pct));
    return {
      ...c,
      aktif,
      ziyaretEdilen,
      kapsamaPct: Number(((ziyaretEdilen / aktif) * 100).toFixed(2)),
    };
  });
  const sumBy = <T,>(rows: readonly T[], key: (x: T) => number | null, val: (x: T) => number) => {
    const m = new Map<number, number>();
    for (const x of rows) {
      const k = key(x);
      if (k != null) m.set(k, (m.get(k) ?? 0) + val(x));
    }
    return m;
  };
  const distKapsanan30 = sumBy(base.coverage, (c) => c.distId, (c) => c.ziyaretEdilen);
  const distKapsanan = sumBy(coverage, (c) => c.distId, (c) => c.ziyaretEdilen);
  const distAktif = sumBy(coverage, (c) => c.distId, (c) => c.aktif);

  const baseDist = new Map(base.distributors.map((d) => [d.distKod, d]));
  const baseConv = (distId: number, tip: string) =>
    base.conversion.find((c) => c.distId === distId && c.tip === tip);

  const visitDaily: VisitDailyRawRow[] = [];
  const conversion: VisitConversionRawRow[] = [];
  const distVisits = new Map<number, number>();
  const distVisited = new Map<number, number>();
  const distSiparisli = new Map<number, number>();
  const factorSum = days.reduce((a, g) => a + workdayFactor(g), 0);

  for (const dist of DISTRIBUTORS) {
    const b = baseDist.get(dist.distKod);
    const b30 = b?.ziyaret ?? 0;
    // Distinct ziyaret edilen müşteri — 30g'deki kapsanan→ziyaret oranı korunur.
    const k30 = distKapsanan30.get(dist.distKod) ?? 0;
    const visitedRatio = k30 > 0 ? (b?.kapsananMusteri ?? 0) / k30 : 1.12;
    distVisited.set(dist.distKod, Math.round((distKapsanan.get(dist.distKod) ?? 0) * visitedRatio));

    const baseRows = base.visitDaily.filter((v) => v.distId === dist.distKod);
    const t30 = baseRows.reduce((a, v) => a + v.toplam, 0);
    const rutDisiPay = t30 > 0 ? baseRows.reduce((a, v) => a + v.rutDisi, 0) / t30 : 0.12;
    const target = b30 * workScale * r.jit(0.03);
    const perDay = target / Math.max(factorSum, 1e-9);
    let rutIciSum = 0;
    let rutDisiSum = 0;
    for (const gun of days) {
      const toplam = Math.round(perDay * workdayFactor(gun) * r.rand(0.85, 1.15));
      if (toplam <= 0) continue;
      const rutDisi = Math.min(toplam, Math.round(toplam * rutDisiPay * r.rand(0.7, 1.3)));
      visitDaily.push({ gun, toplam, rutIci: toplam - rutDisi, rutDisi, distId: dist.distKod });
      rutIciSum += toplam - rutDisi;
      rutDisiSum += rutDisi;
    }
    distVisits.set(dist.distKod, rutIciSum + rutDisiSum);

    let sip = 0;
    for (const [tip, ziyaret] of [
      ["Rut İçi", rutIciSum],
      ["Rut Dışı", rutDisiSum],
    ] as const) {
      const bc = baseConv(dist.distKod, tip);
      const sipRate = bc && bc.ziyaret > 0 ? (bc.siparisli / bc.ziyaret) * r.jit(0.03) : 0.55;
      const fatRate = bc && bc.siparisli > 0 ? (bc.faturali / bc.siparisli) * r.jit(0.01) : 0.9;
      const irsRate = bc && bc.faturali > 0 ? (bc.irsaliyeli / bc.faturali) * r.jit(0.02) : 0.7;
      const siparisli = Math.min(ziyaret, Math.round(ziyaret * sipRate));
      const faturali = Math.min(siparisli, Math.round(siparisli * fatRate));
      const irsaliyeli = Math.min(faturali, Math.round(faturali * irsRate));
      conversion.push({ distId: dist.distKod, tip, ziyaret, siparisli, faturali, irsaliyeli });
      sip += siparisli;
    }
    distSiparisli.set(dist.distKod, sip);
  }

  // Temsilciler — aynı kişiler; dist toplamları 30g paylarıyla bölüşülür.
  const reps: RepPerformanceRawRow[] = [];
  for (const dist of DISTRIBUTORS) {
    const baseReps = base.reps.filter((x) => x.distId === dist.distKod);
    if (baseReps.length === 0) continue;
    const ziyaretParts = splitTotal(distVisits.get(dist.distKod) ?? 0, baseReps.map((x) => x.ziyaret * r.jit(0.04)));
    const uniqueParts = splitTotal(distVisited.get(dist.distKod) ?? 0, baseReps.map((x) => x.uniqueMusteri * r.jit(0.04)));
    const aktifParts = splitTotal(distAktif.get(dist.distKod) ?? 0, baseReps.map((x) => x.aktifMusteri * r.jit(0.04)));
    baseReps.forEach((x, k) => {
      const ziyaret = ziyaretParts[k]!;
      const rate = x.ziyaret > 0 ? x.siparisliZiyaret / x.ziyaret : 0.55;
      const siparisliZiyaret = Math.min(ziyaret, Math.round(ziyaret * rate * r.jit(0.04)));
      reps.push({
        ...x,
        ziyaret,
        uniqueMusteri: uniqueParts[k]!,
        aktifMusteri: aktifParts[k]!,
        siparisliZiyaret,
        donusumPct: ziyaret > 0 ? Number(((siparisliZiyaret / ziyaret) * 100).toFixed(2)) : 0,
        rutDisiPct: Number(Math.min(40, x.rutDisiPct * r.jit(0.1)).toFixed(2)),
      });
    });
  }

  const distributors: DistributorComparisonRawRow[] = base.distributors.map((d) => {
    const ziyaret = distVisits.get(d.distKod) ?? 0;
    const siparisli = distSiparisli.get(d.distKod) ?? 0;
    return {
      ...d,
      ziyaret,
      kapsananMusteri: distVisited.get(d.distKod) ?? 0,
      donusumPct: ziyaret > 0 ? Number(((siparisli / ziyaret) * 100).toFixed(2)) : 0,
    };
  });

  return {
    visitDaily,
    // Core: sabit son 7g KPI — seçili dönemden bağımsız.
    kpi: base.kpi,
    coverage,
    reps,
    conversion,
    distributors,
    generatedAt: base.generatedAt,
  };
}

/**
 * Saha Operasyon (Dashboard #5) demo cache'ini pre-bake eder.
 * `getWietnauerSahaSnapshot()` varsayılan parametrelerle çağrıldığında
 * MSSQL'e hiç dokunmadan bu snapshot'ı okur (cache hit, CACHE_KEY="v9-30g-all").
 */
export function seedSaha(): void {
  const bundle = buildBundle();
  cachedWrite(CACHE_DOMAIN, CACHE_KEY, bundle, 900);
  // GlobalDonemFilter preset'leri (mtd/ytd/q1/q2/q3): `v9-<from>_<to>-all`.
  for (const w of PRESET_WINDOWS) {
    cachedWrite(CACHE_DOMAIN, windowCacheKey(w), deriveSahaBundle(bundle, w), 900);
  }
  console.log(
    `[demo-seed/saha] cache_entries yazıldı: domain="${CACHE_DOMAIN}" key="${CACHE_KEY}" ` +
      `(visitDaily=${bundle.visitDaily.length}, reps=${bundle.reps.length}, ` +
      `distributors=${bundle.distributors.length}, coverage=${bundle.coverage.length}, ` +
      `conversion=${bundle.conversion.length}) + ${PRESET_WINDOWS.length} dönem preset'i`,
  );
}

// Doğrudan `npx tsx tools/demo-seed/saha.ts` ile çalıştırıldığında otomatik seed et.
if (import.meta.url === `file://${process.argv[1]}`) {
  seedSaha();
}
