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
