/**
 * Yönetici (merkez) mobil raporlama — bölge-scope'lu, SALT-OKUNUR.
 *
 * Mobil "yönetici modu" dashboard'un (Komuta Köprüsü) mobil-curated hali.
 * İŞ MANTIĞI TEKRARI YOK: aynı çekirdek `getKomutaSnapshot` çağrılır, yalnız
 * mobil ekrana sığacak küçük bir alt küme döndürülür. Veri kapsamı (hangi
 * distribütör/şehir) `scope` ile gelir — API katmanı bunu `resolveTenantScope`
 * ile OTURUMDAN türetir (sunucu-otoriter; client genişletemez).
 *
 * `mobile.ts` ST-scope değişmezini korusun diye AYRI dosya: bu modül merkez
 * kullanıcıya bölge toplamları sunar, tek temsilciye değil.
 */
import { getCockpitForesight } from "./cockpit-foresight.js";
import { getKomutaSnapshot, type KomutaKpiCard } from "./komuta.js";
import { getWietnauerMarkaSnapshot } from "./wietnauer-marka.js";
import { getWietnauerSahaSnapshot } from "./wietnauer-saha.js";

/** Oturumdan türetilen veri kapsamı (TenantScope'un API'ye lazım olan alt kümesi). */
export type ManagerScope = {
  distKods: number[] | null;
  cities: string[] | null;
};

export type ManagerRegionRow = {
  bolge: string;
  ciro: number;
  deltaPct: number | null;
  color: string;
};

export type ManagerTrendPoint = { ay: string; ciro: number };

export type ManagerKomuta = {
  generatedAt: string;
  /** Değerlerin birimi ("tl" | "9le") — UI suffix'i buradan. */
  unit: string;
  kpis: KomutaKpiCard[];
  bolgeler: ManagerRegionRow[];
  trend: ManagerTrendPoint[];
};

export type ManagerKomutaOptions = {
  unit?: "tl" | "9le";
  /** Tek dist'e drill-down (kapsam içindeyse); null → kapsamın tümü. */
  distId?: number | null;
  periodDays?: number;
};

/**
 * Komuta özeti (mobil): KPI şeridi + bölge kırılımı + aylık ciro trendi.
 * `forceRefresh` yok — hep sıcak cache'ten servis edilir (mobil ağır refresh
 * tetiklemez; dashboard'un varsayılan davranışıyla aynı).
 */
export async function getManagerKomuta(
  scope: ManagerScope,
  options: ManagerKomutaOptions = {},
): Promise<ManagerKomuta> {
  const snap = await getKomutaSnapshot({
    allowedDistKods: scope.distKods,
    allowedCities: scope.cities,
    distId: options.distId ?? null,
    unit: options.unit ?? "tl",
    periodDays: options.periodDays,
  });
  return {
    generatedAt: snap.generatedAt,
    unit: snap.unit,
    kpis: snap.kpis,
    bolgeler: snap.regions.map((r) => ({
      bolge: r.bolge,
      ciro: r.ciro,
      deltaPct: r.deltaPct,
      color: r.color,
    })),
    trend: snap.monthlyTrend.map((b) => ({ ay: b.ay, ciro: b.ciro })),
  };
}

// ---------------------------------------------------------------------------
// Saha ekibi (temsilci performansı) — bölge-scope'lu
// ---------------------------------------------------------------------------

export type ManagerSahaRep = {
  repId: number;
  ad: string;
  distributor: string | null;
  /** Son 30g ziyaret adedi. */
  ziyaret: number;
  /** Son 30g fatura kesilen distinct müşteri (aktif). */
  aktifMusteri: number;
  /** Strike rate: siparişli ziyaret / ziyaret * 100. */
  donusumPct: number;
  /** Rut dışı ziyaret oranı. */
  rutDisiPct: number;
  rank: number;
};

export type ManagerSaha = {
  generatedAt: string;
  /** Son 7g toplam ziyaret. */
  son7gZiyaret: number;
  /** Son 7g unique aktif temsilci. */
  son7gAktifTemsilci: number;
  /** Son 7g sipariş dönüşümü (strike rate) %. */
  son7gDonusumPct: number;
  /** Kapsama: ziyaret edilen aktif müşteri / aktif müşteri * 100. */
  kapsamaPct: number;
  kapsananMusteri: number;
  aktifMusteri: number;
  reps: ManagerSahaRep[];
};

export type ManagerSahaOptions = { distId?: number | null };

/**
 * Saha ekibi özeti (mobil): 7g KPI + kapsama + temsilci sıralaması.
 * Çekirdek `getWietnauerSahaSnapshot`'ı yeniden kullanır (Weitnauer tenant'ına
 * özel V3 modülü). Bölge-scope sunucu-otoriter (`scope`).
 */
export async function getManagerSaha(
  scope: ManagerScope,
  options: ManagerSahaOptions = {},
): Promise<ManagerSaha> {
  const snap = await getWietnauerSahaSnapshot({
    allowedDistKods: scope.distKods,
    allowedCities: scope.cities,
    distId: options.distId ?? null,
  });
  return {
    generatedAt: snap.generatedAt,
    son7gZiyaret: snap.kpi.son7gZiyaret,
    son7gAktifTemsilci: snap.kpi.son7gAktifTemsilci,
    son7gDonusumPct: snap.kpi.son7gDonusumPct,
    kapsamaPct: snap.coverage.kapsamaPct,
    kapsananMusteri: snap.coverage.totalZiyaretEdilen,
    aktifMusteri: snap.coverage.totalAktif,
    reps: snap.reps.map((r) => ({
      repId: r.repId,
      ad: r.ad,
      distributor: r.distributor,
      ziyaret: r.ziyaret,
      aktifMusteri: r.aktifMusteri,
      donusumPct: r.donusumPct,
      rutDisiPct: r.rutDisiPct,
      rank: r.rank,
    })),
  };
}

// ---------------------------------------------------------------------------
// İstisnalar / Öngörü — "bugün neye bakmalı" (risk odaklı), bölge-scope'lu
// ---------------------------------------------------------------------------

/** Mobil üst listede en yüksek riskli kayıt sayısı (sessiz müşteri / risk SKU). */
const FORESIGHT_TOP_N = 20;

export type ManagerForesightCustomer = {
  id: number;
  unvan: string;
  sehir: string | null;
  bolge: string | null;
  /** Son satıştan bu yana gün. */
  sessizGun: number;
  /** Sessiz dönem öncesi aylık hacim (kaybedilen). */
  monthlyVolume: number;
};

export type ManagerForesightSku = {
  skuId: number;
  skuName: string;
  brand: string | null;
  bolge: string | null;
  /** Projeksiyonlu kalan stok günü (yoksa null). */
  daysLeft: number | null;
  /** 30g ufukta tükenmeden kaybedilecek hacim. */
  lostVolume: number;
  confidence: "high" | "medium" | "low";
};

export type ManagerForesight = {
  generatedAt: string;
  volumeUnit: string;
  horizonDays: number;
  /** Aylık beklenen hacim tabanı — kayıpları orana çevirmek için. */
  baselineMonthlyVolume: number;
  silent: {
    customerCount: number;
    monthlyVolumeLoss: number;
    /** Kaybın %80'ini oluşturan müşteri sayısı (odak kümesi). */
    paretoCount: number;
    topCustomers: ManagerForesightCustomer[];
  };
  stockout: {
    skuCount: number;
    lostVolume: number;
    /** Düşük güvenli (stok verisi zayıf) SKU oranı — kayıp tahminine temkin payı. */
    lowConfidenceShare: number;
    topSkus: ManagerForesightSku[];
  };
};

export type ManagerForesightOptions = { distId?: number | null };

/**
 * İstisnalar/öngörü özeti (mobil): sessizleşen müşteri hacim kaybı + 30g stok-
 * tükenme kaybı, risk büyüklüğüne göre sıralı tek listeye indirgenmiş.
 * Çekirdek `getCockpitForesight` yeniden kullanılır; dist→müşteri/SKU kırılımı
 * mobil için bölge-etiketli düz listeye düzleştirilip global sıralanır.
 */
export async function getManagerForesight(
  scope: ManagerScope,
  options: ManagerForesightOptions = {},
): Promise<ManagerForesight> {
  const snap = await getCockpitForesight({
    allowedDistKods: scope.distKods,
    allowedCities: scope.cities,
    distId: options.distId ?? null,
  });

  const topCustomers = snap.silent.dists
    .flatMap((d) =>
      d.customers.map(
        (c): ManagerForesightCustomer => ({
          id: c.id,
          unvan: c.unvan,
          sehir: c.sehir,
          bolge: d.region,
          sessizGun: c.sessizGun,
          monthlyVolume: c.monthlyVolume,
        }),
      ),
    )
    .sort((a, b) => b.monthlyVolume - a.monthlyVolume)
    .slice(0, FORESIGHT_TOP_N);

  const topSkus = snap.stockout.dists
    .flatMap((d) =>
      d.skus.map(
        (s): ManagerForesightSku => ({
          skuId: s.skuId,
          skuName: s.skuName,
          brand: s.brand,
          bolge: d.region,
          daysLeft: s.daysLeft,
          lostVolume: s.lostVolume,
          confidence: s.confidence,
        }),
      ),
    )
    .sort((a, b) => b.lostVolume - a.lostVolume)
    .slice(0, FORESIGHT_TOP_N);

  return {
    generatedAt: snap.generatedAt,
    volumeUnit: snap.volumeUnit,
    horizonDays: snap.horizonDays,
    baselineMonthlyVolume: snap.baseline.monthlyVolume,
    silent: {
      customerCount: snap.silent.customerCount,
      monthlyVolumeLoss: snap.silent.monthlyVolumeLoss,
      paretoCount: snap.silent.paretoCount,
      topCustomers,
    },
    stockout: {
      skuCount: snap.stockout.skuCount,
      lostVolume: snap.stockout.lostVolume,
      lowConfidenceShare: snap.stockout.lowConfidenceShare,
      topSkus,
    },
  };
}

// ---------------------------------------------------------------------------
// Marka & kanal — portföy payı / penetrasyon (PoD) / ivme, bölge-scope'lu
// ---------------------------------------------------------------------------

/** Mobil üst listede gösterilecek en fazla marka. */
const MARKA_TOP_N = 20;

export type ManagerMarkaShareRow = {
  marka: string;
  /** Son 30g net ciro (₺). */
  ciro: number;
  /** Portföy içindeki ciro payı %. */
  payPct: number;
  musteriSayi: number;
  stratejik: boolean;
};

export type ManagerMarkaPenetrationRow = {
  marka: string;
  /** Bu markayı son 30g alan müşteri / toplam aktif müşteri %. */
  penetrasyonPct: number;
  musteriSayi: number;
  stratejik: boolean;
};

export type ManagerMarkaMomentumRow = {
  marka: string;
  /** Son 30g net ciro (₺). */
  ciro30: number;
  /** 90g pencere içinde son 30g'in payı % — ivme göstergesi (nötr ≈ %33). */
  son30Pay90Pct: number;
  stratejik: boolean;
};

export type ManagerMarka = {
  generatedAt: string;
  /** Portföy toplam ciro (son 30g, ₺) — pay paydası. */
  toplamCiro30: number;
  /** Aktif müşteri (son 30g) — penetrasyon paydası. */
  aktifMusteriToplam: number;
  /** En yüksek paylı marka ve payı (manşet). */
  topMarka: string | null;
  topMarkaPayPct: number;
  /** Stratejik markaların birleşik ciro payı %. */
  stratejikPayPct: number;
  /** Portföydeki (gerçek) marka sayısı — "Diğer"/dip-toplam hariç. */
  markaSayisi: number;
  share: ManagerMarkaShareRow[];
  penetration: ManagerMarkaPenetrationRow[];
  momentum: ManagerMarkaMomentumRow[];
};

export type ManagerMarkaOptions = {
  distId?: number | null;
  /** Stratejik marka adları (tenant config'ten; API katmanı geçirir). */
  strategicBrands?: string[];
};

/**
 * Marka & kanal özeti (mobil): portföy payı + penetrasyon (PoD) + ivme.
 * Çekirdek `getWietnauerMarkaSnapshot` yeniden kullanılır (Weitnauer tenant'ına
 * özel). "Diğer"/dip-toplam katlanmış satırlar atılır; her liste kendi ölçütüne
 * göre global sıralanıp ilk 20'ye indirgenir. Bölge-scope sunucu-otoriter.
 */
export async function getManagerMarka(
  scope: ManagerScope,
  options: ManagerMarkaOptions = {},
): Promise<ManagerMarka> {
  const snap = await getWietnauerMarkaSnapshot({
    allowedDistKods: scope.distKods,
    allowedCities: scope.cities,
    distId: options.distId ?? null,
    strategicBrands: options.strategicBrands ?? [],
  });

  // portfolio zaten ciro'ya göre azalan sıralı; "Diğer"/dip-toplam atılır.
  const realBrands = snap.portfolio.filter((r) => !r.isOther && !r.isTotal);
  const top = realBrands[0] ?? null;
  const stratejikPayPct = realBrands
    .filter((r) => r.isStratejik)
    .reduce((sum, r) => sum + r.payPct, 0);

  const share: ManagerMarkaShareRow[] = realBrands.slice(0, MARKA_TOP_N).map((r) => ({
    marka: r.marka,
    ciro: r.ciro,
    payPct: r.payPct,
    musteriSayi: r.musteriSayi,
    stratejik: r.isStratejik,
  }));

  const penetration: ManagerMarkaPenetrationRow[] = snap.penetration
    .filter((r) => !r.isOther && !r.isTotal)
    .sort((a, b) => b.penetrasyonPct - a.penetrasyonPct)
    .slice(0, MARKA_TOP_N)
    .map((r) => ({
      marka: r.marka,
      penetrasyonPct: r.penetrasyonPct,
      musteriSayi: r.musteriSayi,
      stratejik: r.isStratejik,
    }));

  // İvme: büyük markalar önce (ciro30 azalan); satır içinde hızlanıyor/yavaşlıyor
  // göstergesi son30Pay90Pct ile UI'da. Küçük marka gürültüsü böyle önlenir.
  const momentum: ManagerMarkaMomentumRow[] = [...snap.windowComparison]
    .sort((a, b) => b.ciro30 - a.ciro30)
    .slice(0, MARKA_TOP_N)
    .map((r) => ({
      marka: r.marka,
      ciro30: r.ciro30,
      son30Pay90Pct: r.son30Pay90Pct,
      stratejik: r.isStratejik,
    }));

  return {
    generatedAt: snap.generatedAt,
    toplamCiro30: snap.toplamCiro30,
    aktifMusteriToplam: snap.aktifMusteriToplam,
    topMarka: top ? top.marka : null,
    topMarkaPayPct: top ? top.payPct : 0,
    stratejikPayPct,
    markaSayisi: realBrands.length,
    share,
    penetration,
    momentum,
  };
}
