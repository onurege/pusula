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
import { EK_SAHA_LABELS } from "./segment";

// ---------- Sabitler ---------------------------------------------------------

const CACHE_DOMAIN = "wietnauer-saha";
const CACHE_KEY = "v9-30g-all";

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
  "Karadeniz", "Doğu Anadolu", "Güneydoğu Anadolu", "Kıbrıs",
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

/**
 * Saha Operasyon (Dashboard #5) demo cache'ini pre-bake eder.
 * `getWietnauerSahaSnapshot()` varsayılan parametrelerle çağrıldığında
 * MSSQL'e hiç dokunmadan bu snapshot'ı okur (cache hit, CACHE_KEY="v9-30g-all").
 */
export function seedSaha(): void {
  const bundle = buildBundle();
  cachedWrite(CACHE_DOMAIN, CACHE_KEY, bundle, 900);
  console.log(
    `[demo-seed/saha] cache_entries yazıldı: domain="${CACHE_DOMAIN}" key="${CACHE_KEY}" ` +
      `(visitDaily=${bundle.visitDaily.length}, reps=${bundle.reps.length}, ` +
      `distributors=${bundle.distributors.length}, coverage=${bundle.coverage.length}, ` +
      `conversion=${bundle.conversion.length})`,
  );
}

// Doğrudan `npx tsx tools/demo-seed/saha.ts` ile çalıştırıldığında otomatik seed et.
if (import.meta.url === `file://${process.argv[1]}`) {
  seedSaha();
}
