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
import { getKomutaSnapshot, type KomutaKpiCard } from "./komuta.js";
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
